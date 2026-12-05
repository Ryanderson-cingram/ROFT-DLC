import type { Action } from "@roft/engine";
import {
  PROTOCOL_VERSION,
  serializeMessage,
  type ActionAckErrorCode,
  type ClientEvent,
  type ClientMessage,
  type EmoteId,
  type RoomMetaOp,
  type ServerMessage,
} from "@roft/protocol";
import type { ConnectionState, SocketLike, TransportListener, TransportOptions } from "./types.ts";

/** 生成跨端幂等键（兼容浏览器、Node 与微信小程序无 `crypto.randomUUID` 环境）。 */
export function newIdempotencyKey(): string {
  const c = (globalThis as unknown as {
    crypto?: { randomUUID?: () => string; getRandomValues?: (arr: Uint8Array) => Uint8Array };
  }).crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type ActionSendResult =
  | { ok: true; version: number; idempotent?: true }
  | { ok: false; code: ActionAckErrorCode | "NETWORK" | "TIMEOUT"; reason: string };

export type MetaSendResult =
  | { ok: true; version?: number }
  | { ok: false; reason: string };

export type EventsPageResult =
  | { ok: true; events: ClientEvent[]; hasMore: boolean }
  | { ok: false; reason: string };

interface InFlight {
  resolve: (msg: ServerMessage) => void;
  reject: (err: { code: "NETWORK" | "TIMEOUT"; reason: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 8_000;
const DEFAULT_RECONNECT_DELAYS = [400, 1000, 2000, 4000, 8000] as const;
const DEFAULT_ACK_TIMEOUT_MS = 6_000;
const DEFAULT_ACTION_RETRY_DELAYS = [200, 600] as const;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 跨端长连接传输管理器（Web & Taro 4 小程序共用）。
 *
 * 职责：
 * - 自动 `auth` 握手与协议版本协商；
 * - 应用层 `ping/pong` 心跳与假死检测；
 * - 指数退避断线重连，并在重连成功后自动 `room.join` 拉取权威 `room.sync`；
 * - 小程序 `onShow` / 浏览器切回前台时提供 `resume()` 一键自愈；
 * - 对带 `idempotencyKey` 的动作在瞬时断链/超时时复用同 key 安全重试。
 */
export class GameTransport {
  private readonly opts: Required<
    Pick<
      TransportOptions,
      "heartbeatIntervalMs" | "heartbeatTimeoutMs" | "reconnectDelaysMs" | "ackTimeoutMs" | "actionRetryDelaysMs"
    >
  > &
    TransportOptions;

  private readonly listeners = new Set<TransportListener>();
  private socket: SocketLike | null = null;
  private state: ConnectionState = "idle";
  private manualClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private activeRoomCode: string | null = null;
  private reqSeq = 0;
  private readonly inFlight = new Map<string, InFlight>();

  constructor(opts: TransportOptions) {
    this.opts = {
      ...opts,
      heartbeatIntervalMs: opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS,
      heartbeatTimeoutMs: opts.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
      reconnectDelaysMs: opts.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS,
      ackTimeoutMs: opts.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS,
      actionRetryDelaysMs: opts.actionRetryDelaysMs ?? DEFAULT_ACTION_RETRY_DELAYS,
    };
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  subscribe(listener: TransportListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  connect(): void {
    this.manualClose = false;
    if (this.state === "connecting" || this.state === "authenticating" || this.state === "connected") return;
    this.openSocket(false);
  }

  disconnect(): void {
    this.manualClose = true;
    this.activeRoomCode = null;
    this.clearTimers();
    this.rejectAllInFlight("NETWORK", "disconnected");
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.close(1000, "client_disconnect");
      } catch {
        // ignore
      }
    }
    this.setState("closed");
  }

  /**
   * 切回前台恢复钩子（小程序 `onShow` / 浏览器 `visibilitychange`）：
   * - 已断开/重连中 → 立刻取消退避等待，马上重连；
   * - 仍显示连接中 → 立即发一次心跳并触发当前房间 `room.join` 拉齐权威快照。
   */
  resume(): void {
    if (this.manualClose) return;
    if (this.state === "connected") {
      this.sendPing();
      if (this.activeRoomCode) {
        this.rawSend({ type: "room.join", reqId: this.nextReqId(), roomCode: this.activeRoomCode });
      }
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.state !== "connecting" && this.state !== "authenticating") {
      this.openSocket(true);
    }
  }

  async joinRoom(roomCode: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const normalized = roomCode.trim().toUpperCase();
    this.activeRoomCode = normalized;
    if (this.state !== "connected") {
      this.connect();
      return { ok: true };
    }
    try {
      const reply = await this.sendRequest({ type: "room.join", reqId: this.nextReqId(), roomCode: normalized });
      if (reply.type === "room.sync") return { ok: true };
      if (reply.type === "error") return { ok: false, reason: reply.reason };
      return { ok: true };
    } catch (err) {
      const e = err as { reason?: string };
      return { ok: false, reason: e.reason ?? "network" };
    }
  }

  async leaveRoom(): Promise<MetaSendResult> {
    if (this.state !== "connected") {
      this.activeRoomCode = null;
      return { ok: true };
    }
    try {
      const reply = await this.sendRequest({ type: "room.leave", reqId: this.nextReqId() });
      if (reply.type === "meta.ack") {
        if (reply.ok) {
          this.activeRoomCode = null;
          return { ok: true, version: reply.version };
        }
        return { ok: false, reason: reply.reason };
      }
      return { ok: false, reason: reply.type === "error" ? reply.reason : "unknown" };
    } catch (err) {
      const e = err as { reason?: string };
      return { ok: false, reason: e.reason ?? "network" };
    }
  }

  async sendMeta(op: RoomMetaOp): Promise<MetaSendResult> {
    if (this.state !== "connected") return { ok: false, reason: "disconnected" };
    try {
      const reply = await this.sendRequest({ type: "room.meta", reqId: this.nextReqId(), ...op });
      if (reply.type === "meta.ack") {
        return reply.ok ? { ok: true, version: reply.version } : { ok: false, reason: reply.reason };
      }
      return { ok: false, reason: reply.type === "error" ? reply.reason : "unknown" };
    } catch (err) {
      const e = err as { reason?: string };
      return { ok: false, reason: e.reason ?? "network" };
    }
  }

  /** 发送瞬态表情（Fire-and-Forget，无 ACK 等待与重试，不阻塞出牌通道）。 */
  sendEmote(emoteId: EmoteId): boolean {
    if (this.state !== "connected") return false;
    this.rawSend({ type: "room.emote", emoteId });
    return true;
  }

  /** 通过同一长连接分页拉取更早的脱敏房间事件（Web 与小程序共用，零独立 HTTP 鉴权通道）。 */
  async fetchEventsPage(opts: { beforeSeq?: number; limit?: number } = {}): Promise<EventsPageResult> {
    if (this.state !== "connected") return { ok: false, reason: "disconnected" };
    try {
      const reply = await this.sendRequest({
        type: "room.events.fetch",
        reqId: this.nextReqId(),
        ...(opts.beforeSeq !== undefined ? { beforeSeq: opts.beforeSeq } : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      });
      if (reply.type === "room.events.page") {
        return { ok: true, events: reply.events, hasMore: reply.hasMore };
      }
      return { ok: false, reason: reply.type === "error" ? reply.reason : "unknown" };
    } catch (err) {
      const e = err as { reason?: string };
      return { ok: false, reason: e.reason ?? "network" };
    }
  }

  /**
   * 发送引擎动作。遇到瞬时断链或超时时复用同一个 `idempotencyKey` 自动重试；
   * 遇到确定性结果（`REJECTED`、`FORBIDDEN`、`VERSION_CONFLICT`）立刻返回，不盲目重放。
   */
  async sendAction(
    expectedVersion: number,
    action: Action,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<ActionSendResult> {
    const attempt = async (): Promise<ActionSendResult> => {
      if (this.state !== "connected") {
        return { ok: false, code: "NETWORK", reason: "disconnected" };
      }
      try {
        const reply = await this.sendRequest({
          type: "room.action",
          reqId: this.nextReqId(),
          idempotencyKey,
          expectedVersion,
          action,
        });
        if (reply.type === "action.ack") {
          return reply.ok
            ? { ok: true, version: reply.version, ...(reply.idempotent ? { idempotent: true } : {}) }
            : { ok: false, code: reply.code, reason: reply.reason };
        }
        if (reply.type === "error") {
          return { ok: false, code: "INTERNAL", reason: reply.reason };
        }
        return { ok: false, code: "INTERNAL", reason: "unexpected_reply" };
      } catch (err) {
        const e = err as { code?: "NETWORK" | "TIMEOUT"; reason?: string };
        return { ok: false, code: e.code ?? "NETWORK", reason: e.reason ?? "network" };
      }
    };

    let res = await attempt();
    for (const delay of this.opts.actionRetryDelaysMs) {
      if (res.ok || (res.code !== "NETWORK" && res.code !== "TIMEOUT" && res.code !== "INTERNAL")) {
        break;
      }
      await sleep(delay);
      res = await attempt();
    }
    return res;
  }

  // ────────────────────────────────────── 内部连接状态机

  private nextReqId(): string {
    this.reqSeq += 1;
    return `c${this.reqSeq}`;
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const l of this.listeners) l.onStateChange?.(next);
  }

  private openSocket(isReconnect: boolean): void {
    this.clearTimers();
    this.setState(isReconnect ? "reconnecting" : "connecting");

    const sock = this.opts.createSocket(this.opts.url);
    this.socket = sock;

    sock.onOpen(() => {
      if (this.socket !== sock) return;
      this.setState("authenticating");
      void Promise.resolve(this.opts.getToken())
        .then((token) => {
          if (this.socket !== sock) return;
          this.rawSend({
            type: "auth",
            reqId: this.nextReqId(),
            token,
            protocolVersion: PROTOCOL_VERSION,
          });
        })
        .catch(() => {
          if (this.socket !== sock) return;
          for (const l of this.listeners) l.onAuthError?.("unauthenticated");
          sock.close(4001, "token_fetch_failed");
        });
    });

    sock.onMessage((raw) => {
      if (this.socket !== sock) return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(raw) as ServerMessage;
      } catch {
        return;
      }
      this.handleMessage(msg);
    });

    sock.onError(() => {
      // onClose 会统一触发退避重连
    });

    sock.onClose(() => {
      if (this.socket !== sock) return;
      this.socket = null;
      this.clearHeartbeat();
      this.rejectAllInFlight("NETWORK", "disconnected");
      if (this.manualClose) {
        this.setState("closed");
        return;
      }
      this.scheduleReconnect();
    });
  }

  private handleMessage(msg: ServerMessage): void {
    if (msg.type === "pong") {
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      return;
    }

    if (msg.type === "auth.ok") {
      this.reconnectAttempt = 0;
      const roomToRejoin = this.activeRoomCode;
      this.setState("connected");
      this.startHeartbeat();
      if (roomToRejoin) {
        this.rawSend({ type: "room.join", reqId: this.nextReqId(), roomCode: roomToRejoin });
      }
    } else if (msg.type === "auth.error") {
      this.manualClose = true;
      for (const l of this.listeners) l.onAuthError?.(msg.reason);
      this.socket?.close(4001, msg.reason);
    }

    if ("reqId" in msg && typeof msg.reqId === "string") {
      const pending = this.inFlight.get(msg.reqId);
      if (pending) {
        this.inFlight.delete(msg.reqId);
        clearTimeout(pending.timer);
        pending.resolve(msg);
      }
    }

    for (const l of this.listeners) l.onMessage?.(msg);
  }

  private rawSend(msg: ClientMessage): void {
    this.socket?.send(serializeMessage(msg));
  }

  private sendRequest(msg: ClientMessage & { reqId: string }): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inFlight.delete(msg.reqId);
        reject({ code: "TIMEOUT" as const, reason: "timeout" });
      }, this.opts.ackTimeoutMs);
      this.inFlight.set(msg.reqId, { resolve, reject, timer });
      try {
        this.rawSend(msg);
      } catch {
        this.inFlight.delete(msg.reqId);
        clearTimeout(timer);
        reject({ code: "NETWORK" as const, reason: "network" });
      }
    });
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => this.sendPing(), this.opts.heartbeatIntervalMs);
  }

  private sendPing(): void {
    if (this.state !== "connected" || !this.socket) return;
    if (this.pongTimer) return;
    this.rawSend({ type: "ping", ts: Date.now() });
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      // 心跳超时：主动断开假死连接，交由 onClose 触发重连
      this.socket?.close(4000, "heartbeat_timeout");
    }, this.opts.heartbeatTimeoutMs);
  }

  private scheduleReconnect(): void {
    this.setState("reconnecting");
    const idx = Math.min(this.reconnectAttempt, this.opts.reconnectDelaysMs.length - 1);
    const delay = this.opts.reconnectDelaysMs[idx];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose) this.openSocket(true);
    }, delay);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private rejectAllInFlight(code: "NETWORK" | "TIMEOUT", reason: string): void {
    for (const [id, p] of this.inFlight) {
      this.inFlight.delete(id);
      clearTimeout(p.timer);
      p.reject({ code, reason });
    }
  }
}
