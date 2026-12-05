import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import type { DeepPartial, EngineConfig, RulePack } from "@roft/engine";
import {
  isClientIdempotencyKey,
  parseClientMessage,
  projectEventsForSeat,
  PROTOCOL_VERSION,
  serializeMessage,
  type ClientMessage,
  type ServerMessage,
} from "@roft/protocol";
import { RoomActor, type RoomConnection } from "./room-actor.ts";
import type { GuestTokenIssuer } from "./guest-auth.ts";
import type { AuthUser, AuthVerifier, BotRuntimeOptions, RoomRecord, RoomStore } from "./types.ts";

export interface GameGatewayOptions {
  store: RoomStore;
  verifyAuth: AuthVerifier;
  /** 可选：开启 `POST /api/auth/guest` 游客快速登录入口（Web & 小程序免注册试玩）。 */
  guestAuth?: GuestTokenIssuer;
  bot?: BotRuntimeOptions;
  rng?: () => number;
  nowMs?: () => number;
  /** 允许的 CORS 源（默认 `*`，生产环境可收窄为前端域名）。 */
  corsOrigin?: string;
}

interface SocketSession {
  id: string;
  ws: WebSocket;
  user: AuthUser | null;
  roomId: string | null;
  closed: boolean;
  queue: Promise<void>;
}

const MAX_BODY_BYTES = 32 * 1024;

function isFiniteRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

/** 仅允许安全有界的计时器覆写，阻止通过建房接口注入恶意 deck/seats/handSize 配置导致死循环或刷榜。 */
function sanitizeRoomEngineConfig(raw: unknown): DeepPartial<EngineConfig> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: DeepPartial<EngineConfig> = {};

  if (src.draft && typeof src.draft === "object" && !Array.isArray(src.draft)) {
    const d = src.draft as Record<string, unknown>;
    if (isFiniteRange(d.windowMs, 50, 120_000)) {
      out.draft = { windowMs: d.windowMs };
    }
  }
  if (src.timers && typeof src.timers === "object" && !Array.isArray(src.timers)) {
    const t = src.timers as Record<string, unknown>;
    const timers: NonNullable<DeepPartial<EngineConfig>["timers"]> = {};
    if (isFiniteRange(t.defaultWindowMs, 50, 120_000)) timers.defaultWindowMs = t.defaultWindowMs;
    if (isFiniteRange(t.unoGraceMs, 50, 15_000)) timers.unoGraceMs = t.unoGraceMs;
    if (Object.keys(timers).length > 0) out.timers = timers;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sendMsg(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(serializeMessage(msg));
  }
}

function writeJson(res: ServerResponse, status: number, body: unknown, corsOrigin: string): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": corsOrigin,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) return null;
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function bearerToken(req: IncomingMessage): string | null {
  const raw = req.headers.authorization;
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

/**
 * ROFT-DLC 长连接游戏网关：
 * - HTTP：`/health`、`POST /api/rooms`（建房）
 * - WebSocket：`/ws`（鉴权、入房/断线重连同步、引擎动作、房间元操作、心跳）
 */
export class GameGateway {
  private readonly store: RoomStore;
  private readonly verifyAuth: AuthVerifier;
  private readonly guestAuth?: GuestTokenIssuer;
  private readonly botOpts?: BotRuntimeOptions;
  private readonly rng?: () => number;
  private readonly nowMs: () => number;
  private readonly corsOrigin: string;

  private readonly httpServer: Server;
  private readonly wss: WebSocketServer;
  private readonly actors = new Map<string, RoomActor>();
  private readonly actorsByCode = new Map<string, RoomActor>();
  private readonly sessions = new Set<SocketSession>();

  constructor(opts: GameGatewayOptions) {
    this.store = opts.store;
    this.verifyAuth = opts.verifyAuth;
    this.guestAuth = opts.guestAuth;
    this.botOpts = opts.bot;
    this.rng = opts.rng;
    this.nowMs = opts.nowMs ?? Date.now;
    const rawCors = (opts.corsOrigin ?? "*").trim();
    this.corsOrigin = rawCors === "*" ? "*" : rawCors.replace(/\/+$/, "") || "*";

    this.httpServer = createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        console.error("[GameGateway] HTTP error:", err);
        if (!res.headersSent) writeJson(res, 500, { error: "internal_error" }, this.corsOrigin);
      });
    });

    this.wss = new WebSocketServer({
      server: this.httpServer,
      path: "/ws",
      maxPayload: MAX_BODY_BYTES,
    });
    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
  }

  /** 启动监听；`port = 0` 时由系统分配随机端口（便于并行测试）。 */
  listen(port = 8787, host = "0.0.0.0"): Promise<{ host: string; port: number }> {
    return new Promise((resolve, reject) => {
      this.httpServer.once("error", reject);
      this.httpServer.listen(port, host, () => {
        this.httpServer.off("error", reject);
        const addr = this.httpServer.address() as AddressInfo;
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  /** 优雅停服：先冲刷全部房间的 Write-Behind 持久化队列，再释放定时器与连接。 */
  async close(): Promise<void> {
    const activeActors = [...this.actors.values()];
    this.actors.clear();
    this.actorsByCode.clear();
    await Promise.all(activeActors.map((actor) => actor.disposeAsync()));
    for (const session of this.sessions) {
      try {
        session.ws.close(1001, "server_shutdown");
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
  }

  /** 暴露给运维与测试的实时指标。 */
  stats(): { activeRooms: number; connections: number } {
    return { activeRooms: this.actors.size, connections: this.sessions.size };
  }

  // ────────────────────────────────────── HTTP

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": this.corsOrigin,
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      writeJson(res, 200, { ok: true, protocolVersion: PROTOCOL_VERSION, ...this.stats() }, this.corsOrigin);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/auth/guest") {
      if (!this.guestAuth) {
        writeJson(res, 403, { reason: "guest_auth_disabled" }, this.corsOrigin);
        return;
      }
      const body = await readJsonBody(req);
      if (!body) {
        writeJson(res, 400, { reason: "bad_request" }, this.corsOrigin);
        return;
      }
      const issued = this.guestAuth.issue(typeof body.username === "string" ? body.username : undefined);
      writeJson(res, 201, issued, this.corsOrigin);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/auth/me") {
      const token = bearerToken(req);
      if (!token) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      const user = await this.verifyAuth(token);
      if (!user) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      writeJson(res, 200, { user }, this.corsOrigin);
      return;
    }

    const eventsMatch =
      req.method === "GET" ? /^\/api\/rooms\/([A-Za-z0-9]{4,12})\/events$/.exec(url.pathname) : null;
    if (eventsMatch) {
      const token = bearerToken(req);
      if (!token) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      const user = await this.verifyAuth(token);
      if (!user) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      const beforeRaw = url.searchParams.get("beforeSeq");
      const limitRaw = url.searchParams.get("limit");
      const beforeSeq = beforeRaw && /^\d+$/.test(beforeRaw) ? Number(beforeRaw) : undefined;
      const limit = limitRaw && /^\d+$/.test(limitRaw) ? Math.max(1, Math.min(50, Number(limitRaw))) : 30;
      const hotActor = this.actorsByCode.get(eventsMatch[1].toUpperCase());
      if (hotActor) {
        const page = await hotActor.loadEventsPage(user.id, { beforeSeq, limit });
        if (!page.ok) {
          writeJson(res, page.reason === "not_a_member" ? 403 : 404, { reason: page.reason }, this.corsOrigin);
          return;
        }
        writeJson(res, 200, { events: page.events, hasMore: page.hasMore }, this.corsOrigin);
        return;
      }
      const record = await this.store.loadRoomByCode(eventsMatch[1].toUpperCase());
      if (!record) {
        writeJson(res, 404, { reason: "room_not_found" }, this.corsOrigin);
        return;
      }
      const member = record.members.find((m) => m.userId === user.id);
      if (!member) {
        writeJson(res, 403, { reason: "not_a_member" }, this.corsOrigin);
        return;
      }
      const page = await this.store.loadEventsPage(record.info.id, { beforeSeq, limit });
      writeJson(
        res,
        200,
        {
          events: projectEventsForSeat(page.events, member.seat),
          hasMore: page.hasMore,
        },
        this.corsOrigin,
      );
      return;
    }

    const roomPreviewMatch = req.method === "GET" ? /^\/api\/rooms\/([A-Za-z0-9]{4,12})$/.exec(url.pathname) : null;
    if (roomPreviewMatch) {
      const code = roomPreviewMatch[1].toUpperCase();
      const record = await this.store.loadRoomByCode(code);
      if (!record) {
        writeJson(res, 404, { reason: "room_not_found" }, this.corsOrigin);
        return;
      }
      writeJson(
        res,
        200,
        {
          code: record.info.code,
          status: record.info.status,
          rulePack: record.info.rulePack,
          memberCount: record.members.length,
          maxSeats: 4,
        },
        this.corsOrigin,
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/rooms") {
      const token = bearerToken(req);
      if (!token) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      const user = await this.verifyAuth(token);
      if (!user) {
        writeJson(res, 401, { reason: "unauthenticated" }, this.corsOrigin);
        return;
      }
      const body = await readJsonBody(req);
      if (!body) {
        writeJson(res, 400, { reason: "bad_request" }, this.corsOrigin);
        return;
      }
      const rulePack: RulePack = body.rulePack === "gods" ? "gods" : "base";
      const engineConfig = sanitizeRoomEngineConfig(body.engineConfig);
      const record = await this.store.createRoom(user, { rulePack, engineConfig });
      writeJson(
        res,
        201,
        { roomId: record.info.id, code: record.info.code, seat: 0, rulePack: record.info.rulePack },
        this.corsOrigin,
      );
      return;
    }

    writeJson(res, 404, { error: "not_found" }, this.corsOrigin);
  }

  // ────────────────────────────────────── WebSocket

  private enqueueSession(session: SocketSession, task: () => Promise<void>): void {
    session.queue = session.queue
      .then(() => {
        if (session.closed) return;
        return task();
      })
      .catch((err) => {
        console.error("[GameGateway] message handler error:", err);
        sendMsg(session.ws, { type: "error", code: "INTERNAL", reason: "internal_error" });
      });
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const session: SocketSession = {
      id: randomUUID(),
      ws,
      user: null,
      roomId: null,
      closed: false,
      queue: Promise.resolve(),
    };
    this.sessions.add(session);

    // 支持查询串 `?token=...` 免一次首包往返（小程序 `wx.connectSocket` 也兼容），纳入单连接串行队列
    const url = new URL(req.url ?? "/ws", "http://localhost");
    const queryToken = url.searchParams.get("token");
    if (queryToken) {
      this.enqueueSession(session, () => this.authenticate(session, queryToken));
    }

    ws.on("message", (data) => {
      const raw = typeof data === "string" ? data : data.toString("utf8");
      const msg = parseClientMessage(raw);
      if (!msg) {
        sendMsg(ws, { type: "error", code: "BAD_FRAME", reason: "invalid_message" });
        return;
      }
      this.enqueueSession(session, () => this.dispatchMessage(session, msg));
    });

    ws.on("close", () => {
      session.closed = true;
      this.sessions.delete(session);
      if (session.roomId) {
        const actor = this.actors.get(session.roomId);
        actor?.detach(session.id);
        session.roomId = null;
      }
    });
  }

  private async authenticate(session: SocketSession, token: string, reqId?: string): Promise<void> {
    if (session.user) {
      sendMsg(session.ws, {
        type: "auth.error",
        ...(reqId ? { reqId } : {}),
        reason: "already_authenticated",
      });
      return;
    }
    let user: AuthUser | null = null;
    try {
      user = await this.verifyAuth(token);
    } catch (err) {
      console.error("[GameGateway] verifyAuth error:", err);
      sendMsg(session.ws, { type: "auth.error", ...(reqId ? { reqId } : {}), reason: "auth_unavailable" });
      return;
    }
    if (session.closed) return;
    if (!user) {
      sendMsg(session.ws, { type: "auth.error", ...(reqId ? { reqId } : {}), reason: "unauthenticated" });
      return;
    }
    session.user = user;
    sendMsg(session.ws, {
      type: "auth.ok",
      ...(reqId ? { reqId } : {}),
      protocolVersion: PROTOCOL_VERSION,
      user: { id: user.id, username: user.username },
    });
  }

  private async dispatchMessage(session: SocketSession, msg: ClientMessage): Promise<void> {
    if (msg.type === "ping") {
      sendMsg(session.ws, { type: "pong", ts: msg.ts, serverTime: this.nowMs() });
      return;
    }
    if (msg.type === "auth") {
      if (msg.protocolVersion !== undefined && msg.protocolVersion !== PROTOCOL_VERSION) {
        sendMsg(session.ws, {
          type: "auth.error",
          ...(msg.reqId ? { reqId: msg.reqId } : {}),
          reason: "protocol_version_mismatch",
        });
        return;
      }
      await this.authenticate(session, msg.token, msg.reqId);
      return;
    }

    if (!session.user) {
      sendMsg(session.ws, {
        type: "error",
        reqId: "reqId" in msg ? msg.reqId : undefined,
        code: "UNAUTHENTICATED",
        reason: "unauthenticated",
      });
      return;
    }

    switch (msg.type) {
      case "room.join": {
        let actor = this.actorsByCode.get(msg.roomCode);
        if (!actor) {
          const record = await this.store.loadRoomByCode(msg.roomCode);
          if (!record) {
            sendMsg(session.ws, {
              type: "error",
              reqId: msg.reqId,
              code: "NOT_FOUND",
              reason: "room_not_found",
            });
            return;
          }
          actor = this.getOrCreateActor(record);
        }
        // 切换房间前先从旧房解绑连接
        if (session.roomId && session.roomId !== actor.roomId) {
          this.actors.get(session.roomId)?.detach(session.id);
          session.roomId = null;
        }
        const conn = this.asRoomConn(session);
        const joined = await actor.join(conn, msg.reqId);
        if (session.closed) {
          actor.detach(session.id);
          return;
        }
        if (!joined.ok) {
          sendMsg(session.ws, {
            type: "error",
            reqId: msg.reqId,
            code: "JOIN_REJECTED",
            reason: joined.reason,
          });
          return;
        }
        session.roomId = actor.roomId;
        return;
      }

      case "room.events.fetch": {
        if (!session.roomId) {
          sendMsg(session.ws, {
            type: "error",
            reqId: msg.reqId,
            code: "BAD_REQUEST",
            reason: "not_in_room",
          });
          return;
        }
        const actor = this.actors.get(session.roomId);
        if (!actor) {
          sendMsg(session.ws, {
            type: "error",
            reqId: msg.reqId,
            code: "NOT_FOUND",
            reason: "room_not_found",
          });
          return;
        }
        const page = await actor.loadEventsPage(session.user.id, {
          beforeSeq: msg.beforeSeq,
          limit: msg.limit,
        });
        if (!page.ok) {
          sendMsg(session.ws, {
            type: "error",
            reqId: msg.reqId,
            code: page.reason === "not_a_member" ? "FORBIDDEN" : "NOT_FOUND",
            reason: page.reason,
          });
          return;
        }
        sendMsg(session.ws, {
          type: "room.events.page",
          reqId: msg.reqId,
          roomId: actor.roomId,
          events: page.events,
          hasMore: page.hasMore,
        });
        return;
      }

      case "room.leave": {
        if (!session.roomId) {
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: true });
          return;
        }
        const actor = this.actors.get(session.roomId);
        if (!actor) {
          session.roomId = null;
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: true });
          return;
        }
        const res = await actor.leave(this.asRoomConn(session));
        if (!res.ok) {
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: false, reason: res.reason });
          return;
        }
        session.roomId = null;
        sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: true });
        return;
      }

      case "room.meta": {
        if (!session.roomId) {
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: false, reason: "not_in_room" });
          return;
        }
        const actor = this.actors.get(session.roomId);
        if (!actor) {
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: false, reason: "room_not_found" });
          return;
        }
        const res = await actor.handleMeta(session.user.id, msg);
        if (!res.ok) {
          sendMsg(session.ws, { type: "meta.ack", reqId: msg.reqId, ok: false, reason: res.reason });
          return;
        }
        sendMsg(session.ws, {
          type: "meta.ack",
          reqId: msg.reqId,
          ok: true,
          ...(res.version !== undefined ? { version: res.version } : {}),
        });
        return;
      }

      case "room.emote": {
        if (!session.roomId) return;
        const actor = this.actors.get(session.roomId);
        actor?.sendEmote(session.user.id, msg.emoteId);
        return;
      }

      case "room.action": {
        if (!session.roomId) {
          sendMsg(session.ws, {
            type: "action.ack",
            reqId: msg.reqId,
            ok: false,
            code: "BAD_REQUEST",
            reason: "not_in_room",
          });
          return;
        }
        if (!isClientIdempotencyKey(msg.idempotencyKey)) {
          sendMsg(session.ws, {
            type: "action.ack",
            reqId: msg.reqId,
            ok: false,
            code: "BAD_REQUEST",
            reason: "bad_idempotency_key",
          });
          return;
        }
        const actor = this.actors.get(session.roomId);
        if (!actor) {
          sendMsg(session.ws, {
            type: "action.ack",
            reqId: msg.reqId,
            ok: false,
            code: "BAD_REQUEST",
            reason: "room_not_found",
          });
          return;
        }
        const res = await actor.submitAction({
          actorUserId: session.user.id,
          expectedVersion: msg.expectedVersion,
          idempotencyKey: msg.idempotencyKey,
          action: msg.action,
        });
        if (!res.ok) {
          sendMsg(session.ws, {
            type: "action.ack",
            reqId: msg.reqId,
            ok: false,
            code: res.code,
            reason: res.reason,
          });
          return;
        }
        sendMsg(session.ws, {
          type: "action.ack",
          reqId: msg.reqId,
          ok: true,
          version: res.version,
          ...(res.idempotent ? { idempotent: true } : {}),
        });
        return;
      }
    }
  }

  private asRoomConn(session: SocketSession): RoomConnection {
    return {
      id: session.id,
      user: session.user!,
      send: (payload: string) => {
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.send(payload);
        }
      },
    };
  }

  private getOrCreateActor(record: RoomRecord): RoomActor {
    const existing = this.actors.get(record.info.id);
    if (existing) return existing;
    const actor = new RoomActor({
      store: this.store,
      record,
      bot: this.botOpts,
      rng: this.rng,
      nowMs: this.nowMs,
      onEmpty: (roomId) => {
        const cur = this.actors.get(roomId);
        if (!cur || cur.connectionCount > 0) return;
        // 空房回收前先冲刷 Write-Behind 队列，冲刷后再次确认无新连接再销毁
        void cur.flush().then(() => {
          const latest = this.actors.get(roomId);
          if (latest === cur && cur.connectionCount === 0 && cur.pendingPersistCount === 0) {
            cur.dispose();
            this.actors.delete(roomId);
            this.actorsByCode.delete(cur.roomCode);
          }
        });
      },
      onClosed: (roomId) => {
        const cur = this.actors.get(roomId);
        if (cur) this.actorsByCode.delete(cur.roomCode);
        this.actors.delete(roomId);
      },
    });
    this.actors.set(record.info.id, actor);
    this.actorsByCode.set(actor.roomCode, actor);
    return actor;
  }
}
