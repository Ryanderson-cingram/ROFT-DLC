import { randomBytes } from "node:crypto";
import { askDeepSeek, botKey, runBotTurn } from "@roft/bot";
import { applyAction, projectView, topWindow, windowIdOf, type Action } from "@roft/engine";
import {
  isEmoteId,
  projectEventsForSeat,
  serializeMessage,
  type ActionAckErrorCode,
  type ClientEvent,
  type EmoteId,
  type RoomMember,
  type RoomMetaOp,
  type ServerMessage,
  type StoredRoomEvent,
} from "@roft/protocol";
import { RoomPersistQueue, type PersistFailure } from "./persist-queue.ts";
import type { AuthUser, BotRuntimeOptions, CommitActionInput, RoomRecord, RoomStore } from "./types.ts";

export interface RoomConnection {
  readonly id: string;
  readonly user: AuthUser;
  send(payload: string): void;
}

export interface RoomActorOptions {
  store: RoomStore;
  record: RoomRecord;
  bot?: BotRuntimeOptions;
  /** 可选分布式 Bot 步认领器；单实例权威 Actor 下缺省走零网络开销的内存单调认领。 */
  claimBotStep?: (roomId: string, version: number) => Promise<number | null>;
  /** 可选持久化队列重试退避配置（测试可注入短退避）。 */
  persistRetryDelaysMs?: readonly number[];
  rng?: () => number;
  nowMs?: () => number;
  onEmpty?: (roomId: string) => void;
  onClosed?: (roomId: string) => void;
}

export type SubmitActionOutcome =
  | { ok: true; version: number; idempotent?: true }
  | { ok: false; code: ActionAckErrorCode; reason: string };

export type EventsPageOutcome =
  | { ok: true; events: ClientEvent[]; hasMore: boolean }
  | { ok: false; reason: string };

const csprng = (): number => randomBytes(4).readUInt32BE(0) / 2 ** 32;
const DEFAULT_MAX_BOT_CALLS = 300;
const TIMEOUT_LEEWAY_MS = 25;
const MAX_HOT_EVENTS = 120;
const MAX_IDEMPOTENCY_CACHE = 256;
const EMOTE_COOLDOWN_MS = 2500;
const EMOTE_WINDOW_MS = 30_000;
const EMOTE_WINDOW_MAX = 6;

/**
 * 单个房间的权威协调器（In-Memory Authoritative Room Actor）。
 *
 * 遵循卡牌/桌游权威服架构标准：
 * 1. 纯函数引擎：直接调用 `@roft/engine::applyAction` / `projectView`；
 * 2. 隐私隔离：逐座位投影 `ClientSnapshot` 与 `ClientEvent`，永不广播全量 `GameState`；
 * 3. 热态权威 + Write-Behind 持久化队列：对局中动作在校验通过后立即广播（0ms DB 阻塞），
 *    同时经 `RoomPersistQueue` 严格按版本 FIFO 异步落库；终局、成员变更、重开与优雅停服前统一 `flush()` 屏障保证零丢步；
 * 4. 不可恢复落库异常自动回源重同步（`recoverFromStore`），保障高可用；
 * 5. 服务端权威超时 + 进程内同路径 AI 驱动（无外部配置特判）。
 */
export class RoomActor {
  private readonly store: RoomStore;
  private readonly botOpts: BotRuntimeOptions;
  private readonly externalBotClaimer?: (roomId: string, version: number) => Promise<number | null>;
  private readonly rng: () => number;
  private readonly nowMs: () => number;
  private readonly onEmpty?: (roomId: string) => void;
  private readonly onClosed?: (roomId: string) => void;
  private readonly persistQueue: RoomPersistQueue;

  private record: RoomRecord;
  private lastEventSeq: number;
  private persistedSeq: number;
  private persistedVersion: number;
  private readonly conns = new Map<string, RoomConnection>();
  private readonly idempotencyCache = new Map<string, number>();
  private readonly emoteHistoryBySeat = new Map<number, number[]>();
  private emoteSeq = 0;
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
    this.externalBotClaimer = opts.claimBotStep;
    this.rng = opts.rng ?? csprng;
    this.nowMs = opts.nowMs ?? Date.now;
    this.onEmpty = opts.onEmpty;
    this.onClosed = opts.onClosed;

    this.lastEventSeq = opts.record.recentEvents.at(-1)?.seq ?? 0;
    this.persistedSeq = this.lastEventSeq;
    this.persistedVersion = opts.record.info.version;

    this.persistQueue = new RoomPersistQueue({
      commit: (job) => this.store.commitAction(job),
      retryDelaysMs: opts.persistRetryDelaysMs,
      onCommitted: (_job, res) => {
        if (res.version > this.persistedVersion) this.persistedVersion = res.version;
        const tailSeq = res.storedEvents.at(-1)?.seq;
        if (tailSeq !== undefined && tailSeq > this.persistedSeq) this.persistedSeq = tailSeq;
      },
      onUnrecoverableError: (failure) => this.handlePersistFailure(failure),
    });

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

  get pendingPersistCount(): number {
    return this.persistQueue.pendingCount;
  }

  hasUser(userId: string): boolean {
    return this.record.members.some((m) => m.userId === userId);
  }

  /**
   * 瞬态快捷表情旁路信道：
   * - 不进入 `this.queue`、不修改 `GameState` / `version`、不写 `RoomPersistQueue`；
   * - 严格校验开局态（`status === "playing"`）、在座成员、白名单枚举与服务端权威限频（2.5s CD + 30s 最多 6 次）。
   */
  sendEmote(userId: string, emoteId: EmoteId): boolean {
    if (this.disposed) return false;
    if (this.record.info.status !== "playing") return false;
    if (!isEmoteId(emoteId)) return false;

    const member = this.record.members.find((m) => m.userId === userId && !m.isBot);
    if (!member) return false;

    const now = this.nowMs();
    const cutoff = now - EMOTE_WINDOW_MS;
    const prev = this.emoteHistoryBySeat.get(member.seat) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    const last = recent.at(-1);
    if ((last !== undefined && now - last < EMOTE_COOLDOWN_MS) || recent.length >= EMOTE_WINDOW_MAX) {
      this.emoteHistoryBySeat.set(member.seat, recent);
      return false;
    }

    recent.push(now);
    this.emoteHistoryBySeat.set(member.seat, recent);
    this.emoteSeq += 1;
    this.broadcastAll({
      type: "room.emote",
      roomId: this.roomId,
      seat: member.seat,
      emoteId,
      seq: this.emoteSeq,
      sentAt: now,
    });
    return true;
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

  /** 刷新屏障：等待当前房间队列与全部 Write-Behind 持久化任务落盘完成。 */
  async flush(): Promise<boolean> {
    await this.queue;
    return this.persistQueue.flush();
  }

  /** 玩家入座（或热态断线重连）并下发全量 `room.sync`。 */
  join(conn: RoomConnection, reqId?: string): Promise<{ ok: true; seat: number } | { ok: false; reason: string }> {
    return this.enqueue(async () => {
      if (this.disposed) return { ok: false, reason: "room_not_found" };

      // 已在座成员热态重连：直接从权威内存同步，0ms DB 阻塞且绝不被尚未落盘的旧 DB 状态回滚
      const existing = this.record.members.find((m) => m.userId === conn.user.id);
      if (existing) {
        if (!existing.isBot && conn.user.username && existing.username !== conn.user.username) {
          existing.username = conn.user.username;
        }
        this.conns.set(conn.id, conn);
        this.sendSync(conn, existing.seat, reqId);
        this.broadcastPresence();
        this.scheduleWindowTimeout();
        this.maybeKickBots();
        return { ok: true, seat: existing.seat };
      }

      // 新成员入座：先冲刷待写队列确保数据库版本一致，再原子占座
      await this.persistQueue.flush();
      const joined = await this.store.joinRoom(this.roomId, conn.user);
      if (!joined.ok) return joined;

      const memberChanged =
        joined.room.info.version !== this.record.info.version ||
        joined.room.members.length !== this.record.members.length;
      this.replaceRecordFromStore(joined.room);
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
      await this.persistQueue.flush();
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
        this.replaceRecordFromStore(res.room);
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
      await this.persistQueue.flush();

      switch (op.op) {
        case "toggleReady": {
          if (this.record.info.status !== "lobby") return { ok: false, reason: "not_in_lobby" };
          const res = await this.store.toggleReady(this.roomId, userId, op.ready);
          if (!res.ok) return res;
          this.replaceRecordFromStore(res.room);
          this.broadcastMembers();
          return { ok: true };
        }
        case "addBot": {
          const res = await this.store.addBot(this.roomId, userId);
          if (!res.ok) return res;
          this.replaceRecordFromStore(res.room);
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
            this.replaceRecordFromStore(res.room);
            this.syncAllConnections();
          }
          return { ok: true, version: this.record.info.version };
        }
        case "restartGame": {
          const res = await this.store.restartRoom(this.roomId, userId, op.expectedVersion);
          if (!res.ok) return res;
          this.persistQueue.reset();
          this.replaceRecordFromStore(res.room);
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
   * 统一分页读取房间历史事件（按调用者座位脱敏投影）：
   * - 命中热内存窗口直接 0ms 返回；
   * - 更早历史按水位决定是否需要 flush 后回源存储分页。
   */
  async loadEventsPage(
    userId: string,
    opts: { beforeSeq?: number; limit?: number } = {},
  ): Promise<EventsPageOutcome> {
    if (this.disposed) return { ok: false, reason: "room_not_found" };
    const member = this.record.members.find((m) => m.userId === userId);
    if (!member) return { ok: false, reason: "not_a_member" };

    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 30)));
    const hot = this.record.recentEvents;
    const earliestHotSeq = hot[0]?.seq ?? 0;

    if (opts.beforeSeq === undefined) {
      if (hot.length > limit || earliestHotSeq <= 1) {
        const hasMore = hot.length > limit;
        const slice = hot.slice(-limit);
        return { ok: true, events: projectEventsForSeat(slice, member.seat), hasMore };
      }
      await this.persistQueue.flush();
      const page = await this.store.loadEventsPage(this.roomId, { limit });
      return { ok: true, events: projectEventsForSeat(page.events, member.seat), hasMore: page.hasMore };
    }

    const memOlder = hot.filter((e) => e.seq < opts.beforeSeq!);
    if (memOlder.length > limit || (earliestHotSeq <= 1 && hot.length > 0)) {
      const hasMore = memOlder.length > limit;
      const slice = memOlder.slice(-limit);
      return { ok: true, events: projectEventsForSeat(slice, member.seat), hasMore };
    }

    // 请求游标严格早于热缓存下界时，目标事件早已持久化，无需阻塞在最新待写动作上
    if (opts.beforeSeq > this.persistedSeq) {
      await this.persistQueue.flush();
    }
    const page = await this.store.loadEventsPage(this.roomId, { beforeSeq: opts.beforeSeq, limit });
    return { ok: true, events: projectEventsForSeat(page.events, member.seat), hasMore: page.hasMore };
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

      // 1. 幂等检查：先查热内存缓存（0ms）；仅版本落后且缓存未命中（如进程冷重启后的旧重试）才回源查 DB
      const cachedVersion = this.idempotencyCache.get(req.idempotencyKey);
      if (cachedVersion !== undefined) {
        return { ok: true, version: cachedVersion, idempotent: true };
      }
      if (this.record.state.version !== req.expectedVersion) {
        await this.persistQueue.flush();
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

      // 4. 乐观锁版本校验（防旧牌面盲打）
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

      const commitInput: CommitActionInput = {
        roomId: this.roomId,
        actorUserId: req.actorUserId,
        expectedVersion: req.expectedVersion,
        idempotencyKey: req.idempotencyKey,
        state: result.state,
        events: result.events,
        newStatus,
        ...(finished ? { finishedResult: result } : {}),
      };

      // 6a. 终局动作走强一致屏障：先排空历史待写队列，再同步提交终局状态 + 统计/成就
      if (finished) {
        const flushed = await this.persistQueue.flush();
        if (!flushed) {
          return { ok: false, code: "INTERNAL", reason: "persist_failed" };
        }
        const committed = await this.store.commitAction(commitInput);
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
        const tailSeq = committed.storedEvents.at(-1)?.seq ?? this.lastEventSeq;
        this.lastEventSeq = Math.max(this.lastEventSeq, tailSeq);
        this.persistedSeq = this.lastEventSeq;
        this.persistedVersion = committed.version;

        this.record = {
          ...this.record,
          info: {
            ...this.record.info,
            version: committed.version,
            status: committed.status,
          },
          state: { ...result.state, version: committed.version },
          recentEvents: [...this.record.recentEvents, ...committed.storedEvents].slice(-MAX_HOT_EVENTS),
        };

        this.broadcastUpdate(committed.storedEvents);
        this.clearWindowTimer();
        return { ok: true, version: committed.version };
      }

      // 6b. 对局热路径：内存权威立刻推进并广播（0ms DB 等待），同步入队 FIFO Write-Behind 持久化
      const nextVersion = req.expectedVersion + 1;
      const nextStatus = newStatus ?? this.record.info.status;
      const storedEvents: StoredRoomEvent[] = result.events.map((ev) => {
        this.lastEventSeq += 1;
        return {
          seq: this.lastEventSeq,
          roomVersion: nextVersion,
          type: ev.type,
          public: ev.public ?? {},
          ...(ev.private ? { private: ev.private } : {}),
        };
      });

      this.rememberIdempotency(req.idempotencyKey, nextVersion);
      this.record = {
        ...this.record,
        info: {
          ...this.record.info,
          version: nextVersion,
          status: nextStatus,
        },
        state: { ...result.state, version: nextVersion },
        recentEvents: [...this.record.recentEvents, ...storedEvents].slice(-MAX_HOT_EVENTS),
      };

      this.broadcastUpdate(storedEvents);
      this.persistQueue.enqueue(commitInput);
      this.scheduleWindowTimeout();
      this.maybeKickBots();

      return { ok: true, version: nextVersion };
    });
  }

  /** 立即释放定时器与连接引用（同步版本，用于已确认刷盘后的清理）。 */
  dispose(): void {
    this.disposed = true;
    this.clearWindowTimer();
    this.conns.clear();
  }

  /** 优雅释放：先停定时器并等待 Write-Behind 队列全部落盘，再清理连接引用。 */
  async disposeAsync(): Promise<void> {
    this.disposed = true;
    this.clearWindowTimer();
    await this.flush();
    this.conns.clear();
  }

  // ────────────────────────────────────── 内部状态与自愈

  private replaceRecordFromStore(room: RoomRecord): void {
    this.record = room;
    this.lastEventSeq = room.recentEvents.at(-1)?.seq ?? 0;
    this.persistedSeq = this.lastEventSeq;
    this.persistedVersion = room.info.version;
  }

  private rememberIdempotency(key: string, version: number): void {
    this.idempotencyCache.set(key, version);
    if (this.idempotencyCache.size > MAX_IDEMPOTENCY_CACHE) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest) this.idempotencyCache.delete(oldest);
    }
  }

  /** 持久化队列发生不可恢复失败时：回源加载数据库权威真相并全员重同步，杜绝内存与存储分叉。 */
  private handlePersistFailure(failure: PersistFailure): Promise<void> {
    console.error(
      `[RoomActor ${this.roomCode}] unrecoverable persist failure (v${failure.job.expectedVersion} -> ${failure.reason}), resyncing from store`,
    );
    return this.enqueue(async () => {
      if (this.disposed) return;
      const fresh = await this.store.loadRoomById(this.roomId);
      if (!fresh) {
        this.broadcastAll({ type: "room.closed", roomId: this.roomId, reason: "persist_recovery_missing" });
        this.dispose();
        this.onClosed?.(this.roomId);
        return;
      }
      this.persistQueue.reset();
      this.replaceRecordFromStore(fresh);
      this.idempotencyCache.clear();
      this.localBotClaimedVersion = -1;
      this.syncAllConnections();
      this.scheduleWindowTimeout();
      this.maybeKickBots();
    });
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
   * 到点自动派发 `claimTimeout`，彻底解决「全员掉线导致窗口永不结算」的缺陷。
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

  private async claimBotVersion(version: number): Promise<number | null> {
    if (this.externalBotClaimer) {
      return this.externalBotClaimer(this.roomId, version);
    }
    if (this.localBotClaimedVersion >= version) return null;
    this.localBotClaimedVersion = version;
    this.localBotCalls += 1;
    return this.localBotCalls;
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
          claim: (version) => this.claimBotVersion(version),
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
