import { randomBytes } from "node:crypto";
import { askDeepSeek, botKey, runBotTurn } from "@roft/bot";
import { applyAction, projectView, topWindow, windowIdOf, type Action } from "@roft/engine";
import {
  projectEventsForSeat,
  serializeMessage,
  type ActionAckErrorCode,
  type RoomMember,
  type RoomMetaOp,
  type ServerMessage,
  type StoredRoomEvent,
} from "@roft/protocol";
import type { AuthUser, BotRuntimeOptions, RoomRecord, RoomStore } from "./types.ts";

export interface RoomConnection {
  readonly id: string;
  readonly user: AuthUser;
  send(payload: string): void;
}

export interface RoomActorOptions {
  store: RoomStore;
  record: RoomRecord;
  bot?: BotRuntimeOptions;
  rng?: () => number;
  nowMs?: () => number;
  onEmpty?: (roomId: string) => void;
  onClosed?: (roomId: string) => void;
}

export type SubmitActionOutcome =
  | { ok: true; version: number; idempotent?: true }
  | { ok: false; code: ActionAckErrorCode; reason: string };

const csprng = (): number => randomBytes(4).readUInt32BE(0) / 2 ** 32;
const DEFAULT_MAX_BOT_CALLS = 300;
const TIMEOUT_LEEWAY_MS = 25;

/**
 * 单个房间的权威协调器（Room Actor）。
 *
 * 继承并升级原架构的 5 条核心原则：
 * 1. 纯函数引擎：直接调用 `@roft/engine::applyAction` / `projectView`；
 * 2. 隐私隔离：逐座位投影 `ClientSnapshot` 与 `ClientEvent`，永不广播全量 `GameState`；
 * 3. 真相落库：所有变更经 `RoomStore` 串行队列 + CAS 乐观锁 + 幂等键持久化；
 * 4. 服务端权威超时：监听 `topWindow(state).deadline` 自动触发 `claimTimeout`，彻底解决全员掉线卡死；
 * 5. 人机同路径：进程内调用 `@roft/bot::runBotTurn`，通过同一 `submitAction` 管线落库并推送。
 */
export class RoomActor {
  private readonly store: RoomStore;
  private readonly botOpts: BotRuntimeOptions;
  private readonly rng: () => number;
  private readonly nowMs: () => number;
  private readonly onEmpty?: (roomId: string) => void;
  private readonly onClosed?: (roomId: string) => void;

  private record: RoomRecord;
  private readonly conns = new Map<string, RoomConnection>();
  private readonly idempotencyCache = new Map<string, number>();
  private localBotClaimedVersion = -1;
  private localBotCalls = 0;
  private queue: Promise<void> = Promise.resolve();
  private windowTimer: ReturnType<typeof setTimeout> | null = null;
  private botRunning = false;
  private botDirty = false;
  private disposed = false;

  constructor(opts: RoomActorOptions) {
    this.store = opts.store;
    this.record = opts.record;
    this.botOpts = opts.bot ?? {};
    this.rng = opts.rng ?? csprng;
    this.nowMs = opts.nowMs ?? Date.now;
    this.onEmpty = opts.onEmpty;
    this.onClosed = opts.onClosed;
    this.scheduleWindowTimeout();
  }

  get roomId(): string {
    return this.record.info.id;
  }

  get roomCode(): string {
    return this.record.info.code;
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  hasUser(userId: string): boolean {
    return this.record.members.some((m) => m.userId === userId);
  }

  /** 将所有状态变更串行化到本房间单队列，避免并发内存竞态。 */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 玩家入座（或重连）并下发全量 `room.sync`。 */
  join(conn: RoomConnection, reqId?: string): Promise<{ ok: true; seat: number } | { ok: false; reason: string }> {
    return this.enqueue(async () => {
      if (this.disposed) return { ok: false, reason: "room_not_found" };
      const joined = await this.store.joinRoom(this.roomId, conn.user);
      if (!joined.ok) return joined;

      const memberChanged =
        joined.room.info.version !== this.record.info.version ||
        joined.room.members.length !== this.record.members.length;
      this.record = joined.room;
      this.conns.set(conn.id, conn);

      this.sendSync(conn, joined.seat, reqId);
      if (memberChanged) {
        if (this.record.info.status === "lobby") {
          this.syncAllConnections(conn.id);
        } else {
          this.broadcastMembers(conn.id);
        }
      }
      this.broadcastPresence();
      this.scheduleWindowTimeout();
      this.maybeKickBots();
      return { ok: true, seat: joined.seat };
    });
  }

  /** 仅断开连接（不拔座位，允许断线重连）。 */
  detach(connId: string): void {
    if (!this.conns.delete(connId)) return;
    if (!this.disposed) {
      this.broadcastPresence();
      if (this.conns.size === 0 && !this.windowTimer && !this.botRunning) {
        this.onEmpty?.(this.roomId);
      }
    }
  }

  /** 玩家主动退出房间（仅大厅或终局允许，对局中拒绝）。 */
  leave(conn: RoomConnection): Promise<{ ok: true } | { ok: false; reason: string }> {
    return this.enqueue(async () => {
      if (this.disposed) return { ok: true };
      const res = await this.store.leaveRoom(this.roomId, conn.user.id);
      if (!res.ok) return res;

      this.conns.delete(conn.id);
      if (res.deleted) {
        this.broadcastAll({ type: "room.closed", roomId: this.roomId, reason: "all_humans_left" });
        this.dispose();
        this.onClosed?.(this.roomId);
        return { ok: true };
      }

      if (res.room) {
        this.record = res.room;
        if (this.record.info.status === "lobby") {
          this.syncAllConnections();
        } else {
          this.broadcastMembers();
        }
      }
      this.broadcastPresence();
      return { ok: true };
    });
  }

  /** 处理房间层元操作（准备 / 加 Bot / 踢 Bot / 再来一局）。 */
  handleMeta(
    userId: string,
    op: RoomMetaOp,
  ): Promise<{ ok: true; version?: number } | { ok: false; reason: string }> {
    return this.enqueue(async () => {
      if (this.disposed) return { ok: false, reason: "room_not_found" };
      switch (op.op) {
        case "toggleReady": {
          if (this.record.info.status !== "lobby") return { ok: false, reason: "not_in_lobby" };
          const res = await this.store.toggleReady(this.roomId, userId, op.ready);
          if (!res.ok) return res;
          this.record = res.room;
          this.broadcastMembers();
          return { ok: true };
        }
        case "addBot": {
          const res = await this.store.addBot(this.roomId, userId);
          if (!res.ok) return res;
          this.record = res.room;
          this.syncAllConnections();
          return { ok: true, version: this.record.info.version };
        }
        case "removeBot": {
          if (op.userId === userId) return { ok: false, reason: "not_a_bot" };
          const res = await this.store.leaveRoom(this.roomId, userId, op.userId);
          if (!res.ok) return res;
          if (res.deleted) {
            this.broadcastAll({ type: "room.closed", roomId: this.roomId, reason: "all_humans_left" });
            this.dispose();
            this.onClosed?.(this.roomId);
            return { ok: true };
          }
          if (res.room) {
            this.record = res.room;
            this.syncAllConnections();
          }
          return { ok: true, version: this.record.info.version };
        }
        case "restartGame": {
          const res = await this.store.restartRoom(this.roomId, userId, op.expectedVersion);
          if (!res.ok) return res;
          this.record = res.room;
          this.idempotencyCache.clear();
          this.localBotClaimedVersion = -1;
          this.localBotCalls = 0;
          this.clearWindowTimer();
          this.syncAllConnections();
          return { ok: true, version: this.record.info.version };
        }
      }
    });
  }

  /**
   * 引擎动作唯一写入口（人类客户端、服务端超时定时器、AI Bot 全部走这一条路）。
   */
  submitAction(req: {
    actorUserId: string;
    expectedVersion: number;
    idempotencyKey: string;
    action: Action;
    /** 服务端内部触发（如权威超时定时器）绕过客户端在座校验，按指定座位落账。 */
    systemSeat?: number;
  }): Promise<SubmitActionOutcome> {
    return this.enqueue(async () => {
      if (this.disposed) return { ok: false, code: "BAD_REQUEST", reason: "room_not_found" };

      // 1. 幂等预检查：先查热内存缓存（0ms）；仅当版本落后（可能是重连/重启后重放）才回源查 DB，
      //    正常首提直达 commitAction（由 DB 唯一约束兜底），直接省掉每步 1 趟跨网 DB RTT。
      const cachedVersion = this.idempotencyCache.get(req.idempotencyKey);
      if (cachedVersion !== undefined) {
        return { ok: true, version: cachedVersion, idempotent: true };
      }
      if (this.record.state.version !== req.expectedVersion) {
        const replay = await this.store.findIdempotentAction(this.roomId, req.idempotencyKey);
        if (replay) {
          this.rememberIdempotency(req.idempotencyKey, replay.version);
          return { ok: true, version: replay.version, idempotent: true };
        }
      }

      // 2. 座位认定：由服务端权威认定，绝不信任客户端传来的 seat
      let seat: number;
      if (req.systemSeat !== undefined) {
        seat = req.systemSeat;
      } else {
        const member = this.record.members.find((m) => m.userId === req.actorUserId);
        if (!member) return { ok: false, code: "FORBIDDEN", reason: "not_a_member" };
        seat = member.seat;
      }

      // 3. 房主开局权限校验
      if (req.action.type === "startGame" && req.actorUserId !== this.record.info.hostUserId) {
        return { ok: false, code: "FORBIDDEN", reason: "not_the_host" };
      }

      // 4. 乐观锁版本预检查（防旧牌面盲打）
      if (this.record.state.version !== req.expectedVersion) {
        return { ok: false, code: "VERSION_CONFLICT", reason: "version_conflict" };
      }

      // 5. 执行纯函数规则引擎
      const result = applyAction(
        this.record.state,
        { ...req.action, seat },
        { rng: this.rng, now: new Date(this.nowMs()).toISOString() },
      );
      if (result.rejected) {
        return { ok: false, code: "REJECTED", reason: result.rejected.reason };
      }

      const finished = result.state.phase === "finished";
      const newStatus =
        req.action.type === "startGame" ? "playing" : finished ? "finished" : null;

      // 6. 原子落库（CAS + state + events + status + 终局统计）
      const committed = await this.store.commitAction({
        roomId: this.roomId,
        actorUserId: req.actorUserId,
        expectedVersion: req.expectedVersion,
        idempotencyKey: req.idempotencyKey,
        state: result.state,
        events: result.events,
        newStatus,
        ...(finished ? { finishedResult: result } : {}),
      });
      if (!committed.ok) {
        return committed.conflict
          ? { ok: false, code: "VERSION_CONFLICT", reason: "version_conflict" }
          : { ok: false, code: "INTERNAL", reason: committed.reason };
      }

      if (committed.idempotent) {
        this.rememberIdempotency(req.idempotencyKey, committed.version);
        return { ok: true, version: committed.version, idempotent: true };
      }

      this.rememberIdempotency(req.idempotencyKey, committed.version);

      // 7. 更新内存权威状态并按座位精准推送脱敏快照 + 事件
      this.record = {
        ...this.record,
        info: {
          ...this.record.info,
          version: committed.version,
          status: committed.status,
        },
        state: { ...result.state, version: committed.version },
        recentEvents: [...this.record.recentEvents, ...committed.storedEvents].slice(-80),
      };

      this.broadcastUpdate(committed.storedEvents);
      this.scheduleWindowTimeout();
      this.maybeKickBots();

      return { ok: true, version: committed.version };
    });
  }

  private rememberIdempotency(key: string, version: number): void {
    this.idempotencyCache.set(key, version);
    if (this.idempotencyCache.size > 256) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest) this.idempotencyCache.delete(oldest);
    }
  }

  /** 释放定时器与连接引用（停服或空房回收时调用）。 */
  dispose(): void {
    this.disposed = true;
    this.clearWindowTimer();
    this.conns.clear();
  }

  // ────────────────────────────────────── 广播与视图投影

  private membersWithOnline(): RoomMember[] {
    const online = new Set<string>();
    for (const c of this.conns.values()) online.add(c.user.id);
    return this.record.members.map((m) => ({
      ...m,
      online: m.isBot || online.has(m.userId),
    }));
  }

  private sendSync(conn: RoomConnection, seat: number, reqId?: string): void {
    const msg: ServerMessage = {
      type: "room.sync",
      ...(reqId ? { reqId } : {}),
      room: this.record.info,
      members: this.membersWithOnline(),
      version: this.record.state.version,
      snapshot: projectView(this.record.state, seat),
      recentEvents: projectEventsForSeat(this.record.recentEvents, seat),
    };
    conn.send(serializeMessage(msg));
  }

  private syncAllConnections(excludeConnId?: string): void {
    for (const conn of this.conns.values()) {
      if (conn.id === excludeConnId) continue;
      const m = this.record.members.find((x) => x.userId === conn.user.id);
      if (m) this.sendSync(conn, m.seat);
    }
  }

  private broadcastUpdate(storedEvents: StoredRoomEvent[]): void {
    // 缓存同座位多连接（同一玩家双端/重连重叠时只算一次 projectView）
    const payloadBySeat = new Map<number, string>();
    for (const conn of this.conns.values()) {
      const m = this.record.members.find((x) => x.userId === conn.user.id);
      if (!m) continue;
      let raw = payloadBySeat.get(m.seat);
      if (!raw) {
        const msg: ServerMessage = {
          type: "room.update",
          roomId: this.roomId,
          status: this.record.info.status,
          version: this.record.state.version,
          snapshot: projectView(this.record.state, m.seat),
          events: projectEventsForSeat(storedEvents, m.seat),
        };
        raw = serializeMessage(msg);
        payloadBySeat.set(m.seat, raw);
      }
      conn.send(raw);
    }
  }

  private broadcastMembers(excludeConnId?: string): void {
    const raw = serializeMessage({
      type: "room.members",
      roomId: this.roomId,
      room: this.record.info,
      members: this.membersWithOnline(),
    });
    for (const conn of this.conns.values()) {
      if (conn.id !== excludeConnId) conn.send(raw);
    }
  }

  private broadcastPresence(): void {
    const onlineUserIds = [...new Set([...this.conns.values()].map((c) => c.user.id))];
    const raw = serializeMessage({
      type: "room.presence",
      roomId: this.roomId,
      onlineUserIds,
    });
    for (const conn of this.conns.values()) conn.send(raw);
  }

  private broadcastAll(msg: ServerMessage): void {
    const raw = serializeMessage(msg);
    for (const conn of this.conns.values()) conn.send(raw);
  }

  // ────────────────────────────────────── 服务端权威窗口超时定时器

  private clearWindowTimer(): void {
    if (this.windowTimer !== null) {
      clearTimeout(this.windowTimer);
      this.windowTimer = null;
    }
  }

  /**
   * 只要栈顶挂着反应窗口，就在服务端按 `deadline` 挂一枚精确超时器。
   * 到点自动派发 `claimTimeout`，彻底解决旧架构「全员掉线导致窗口永不结算」的缺陷。
   */
  private scheduleWindowTimeout(): void {
    this.clearWindowTimer();
    if (this.disposed || this.record.state.phase === "finished") return;

    const w = topWindow(this.record.state);
    const wid = windowIdOf(this.record.state);
    if (!w || !wid) return;

    const expectedVersion = this.record.state.version;
    const delayMs = Math.max(10, Date.parse(w.deadline) - this.nowMs() + TIMEOUT_LEEWAY_MS);
    const actorUserId = this.record.members[0]?.userId ?? this.record.info.hostUserId;

    this.windowTimer = setTimeout(() => {
      this.windowTimer = null;
      if (this.disposed) return;
      void this.submitAction({
        actorUserId,
        expectedVersion,
        idempotencyKey: `sys:timeout:${this.roomId}:${expectedVersion}:${wid}`,
        action: { type: "claimTimeout", seat: 0, windowId: wid },
        systemSeat: 0,
      }).catch((err) => {
        console.error(`[RoomActor ${this.roomCode}] timeout claim failed:`, err);
      });
    }, delayMs);
  }

  // ────────────────────────────────────── 进程内 AI 驱动（人机同路径）

  private maybeKickBots(): void {
    if (this.disposed || !this.record.info.hasBots || this.record.info.status !== "playing") return;
    if (this.botRunning) {
      this.botDirty = true;
      return;
    }
    this.botRunning = true;
    void this.runBotsLoop();
  }

  private async runBotsLoop(): Promise<void> {
    try {
      do {
        this.botDirty = false;
        if (this.disposed || this.record.info.status !== "playing") break;

        const nameOf = (seat: number) =>
          this.record.members.find((m) => m.seat === seat)?.username ?? `座位${seat + 1}`;
        const userOf = (seat: number) =>
          this.record.members.find((m) => m.seat === seat)?.userId ?? "";

        await runBotTurn({
          loadState: async () => (this.disposed ? null : this.record.state),
          isBot: (seat) => Boolean(this.record.members.find((m) => m.seat === seat)?.isBot),
          nameOf,
          claim: async (version) => {
            // 未配外部 LLM 时直接走内存单实例认领，省去每个 AI 回合 1 趟 Supabase RPC RTT
            if (!this.botOpts.apiKey && !this.botOpts.askModel) {
              if (this.localBotClaimedVersion >= version) return null;
              this.localBotClaimedVersion = version;
              this.localBotCalls += 1;
              return this.localBotCalls;
            }
            return this.store.claimBotStep(this.roomId, version);
          },
          commit: async ({ seat, version, action }) => {
            const res = await this.submitAction({
              actorUserId: userOf(seat),
              expectedVersion: version,
              idempotencyKey: botKey(this.roomId, version, seat),
              action,
            });
            if (res.ok) return { ok: true, status: 200, idempotent: res.idempotent };
            const status = res.code === "VERSION_CONFLICT" ? 409 : res.code === "REJECTED" ? 400 : 500;
            return { ok: false, status, reason: res.reason };
          },
          askModel: async (view, options, budgetMs) => {
            if (this.botOpts.askModel) {
              return this.botOpts.askModel(view, options, budgetMs, nameOf);
            }
            if (!this.botOpts.apiKey) return null;
            return (
              await askDeepSeek(view, options, budgetMs, {
                apiKey: this.botOpts.apiKey,
                model: this.botOpts.model,
                nameOf,
              })
            ).action;
          },
          nowMs: this.nowMs,
          maxCallsPerRoom: this.botOpts.maxCallsPerRoom ?? DEFAULT_MAX_BOT_CALLS,
        });
      } while (this.botDirty && !this.disposed && this.record.info.status === "playing");
    } catch (err) {
      console.error(`[RoomActor ${this.roomCode}] bot loop error:`, err);
    } finally {
      this.botRunning = false;
      if (!this.disposed && this.conns.size === 0 && !this.windowTimer) {
        this.onEmpty?.(this.roomId);
      }
    }
  }
}
