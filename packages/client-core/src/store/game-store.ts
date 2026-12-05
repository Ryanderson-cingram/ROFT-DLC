import type { Action, Card, Color, Face, ShuffleChoice, SkillBehavior } from "@roft/engine";
import type { ClientEvent, EmoteId, RoomMetaOp, ServerMessage } from "@roft/protocol";
import { planEventCues } from "../motion/event-cues.ts";
import { GameTransport, type ActionSendResult, type EventsPageResult, type MetaSendResult } from "../transport/ws-client.ts";
import { diffHand, sortHand } from "../view-model/cards.ts";
import { dockSlots, type DockSlots } from "../view-model/dock-slots.ts";
import { humanReason } from "../view-model/reasons.ts";
import { buildLogLines, type LogLine } from "../view-model/room-log.ts";
import {
  confirmPickMany,
  createPickManyPending,
  prepareActionIntent,
  preparePlayCards,
  resolvePendingColor,
  resolvePendingDeclare,
  resolvePendingShuffleMode,
  togglePendingCard,
  type IntentResolution,
} from "./pending.ts";
import type { GameStoreState } from "./types.ts";

const MAX_EVENTS = 2000;
const MAX_CUES = 64;

export type StoreListener = () => void;

/**
 * 端无关的响应式对局核心 Store。
 *
 * 严格遵循 `subscribe` + `getState`（不可变快照引用）契约，可直接接入：
 * - Web React 19：`useSyncExternalStore(store.subscribe, store.getState)`
 * - Taro 4 微信小程序：`useSyncExternalStore(store.subscribe, store.getState)`
 * - 纯 Node 无 UI 测试：直接断言 `store.getState()`
 */
export class GameStore {
  private readonly transport: GameTransport;
  private readonly listeners = new Set<StoreListener>();
  private readonly unsubscribeTransport: () => void;
  private state: GameStoreState;

  constructor(transport: GameTransport) {
    this.transport = transport;
    this.state = {
      connection: transport.connectionState,
      user: null,
      room: null,
      members: [],
      snapshot: null,
      events: [],
      hasOlderEvents: false,
      loadingOlderEvents: false,
      handDelta: { addedIds: [], removedIds: [] },
      cues: [],
      pending: null,
      inFlightAction: null,
      pendingMetaOp: null,
      lastEmote: null,
      error: null,
      roomClosedReason: null,
      submitting: false,
    };

    this.unsubscribeTransport = transport.subscribe({
      onStateChange: (connection) => this.patch({ connection }),
      onAuthError: (reason) =>
        this.patch({ error: { kind: "auth", reason, text: humanReason(reason) } }),
      onMessage: (msg) => this.onServerMessage(msg),
    });
  }

  getState = (): GameStoreState => this.state;

  subscribe = (listener: StoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  destroy(): void {
    this.unsubscribeTransport();
    this.transport.disconnect();
    this.listeners.clear();
  }

  // ────────────────────────────────────── 连接与房间生命周期

  connect(): void {
    this.transport.connect();
  }

  disconnect(): void {
    this.transport.disconnect();
  }

  /** 小程序 `onShow` / 浏览器切回前台时调用：断链立即重连，在线则拉齐最新快照。 */
  resume(): void {
    this.transport.resume();
  }

  async joinRoom(roomCode: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    this.patch({ error: null, roomClosedReason: null });
    const res = await this.transport.joinRoom(roomCode);
    if (!res.ok) {
      this.patch({ error: { kind: "sync", reason: res.reason, text: humanReason(res.reason) } });
    }
    return res;
  }

  async leaveRoom(): Promise<MetaSendResult> {
    const res = await this.transport.leaveRoom();
    if (res.ok) {
      this.patch({
        room: null,
        members: [],
        snapshot: null,
        events: [],
        hasOlderEvents: false,
        loadingOlderEvents: false,
        cues: [],
        pending: null,
        inFlightAction: null,
        pendingMetaOp: null,
        lastEmote: null,
        handDelta: { addedIds: [], removedIds: [] },
      });
    } else {
      this.patch({ error: { kind: "action", reason: res.reason, text: humanReason(res.reason) } });
    }
    return res;
  }

  toggleReady(ready?: boolean): Promise<MetaSendResult> {
    return this.runMeta({ op: "toggleReady", ...(ready !== undefined ? { ready } : {}) });
  }

  addBot(): Promise<MetaSendResult> {
    return this.runMeta({ op: "addBot" });
  }

  removeBot(userId: string): Promise<MetaSendResult> {
    return this.runMeta({ op: "removeBot", userId });
  }

  startGame(): Promise<ActionSendResult> {
    const seat =
      this.state.members.find((m) => m.userId === this.state.user?.id)?.seat ??
      this.state.snapshot?.youSeat ??
      0;
    return this.submitDirect({ type: "startGame", seat });
  }

  restartGame(): Promise<MetaSendResult> {
    const version = Math.max(this.state.snapshot?.version ?? 0, this.state.room?.version ?? 0);
    return this.runMeta({ op: "restartGame", expectedVersion: version });
  }

  /** 对局内随时发送快捷表情（仅 `status === "playing"` 放行，旁路直发）。 */
  sendEmote(emoteId: EmoteId): boolean {
    if (this.state.room?.status !== "playing") return false;
    return this.transport.sendEmote(emoteId);
  }

  // ────────────────────────────────────── 牌桌交互与动作提交

  /** 触发任意动作（自动识别是否需要补客户端输入，无需各端重复判断）。 */
  async triggerAction(action: Action): Promise<ActionSendResult | null> {
    const snap = this.state.snapshot;
    if (!snap) return null;
    return this.applyResolution(prepareActionIntent(snap, action));
  }

  /** 牌面点击出牌快捷入口（支持单张、并列多张及技能修饰符）。 */
  async playCards(
    cards: Card[],
    opts: { mode?: ShuffleChoice; modifiers?: SkillBehavior[] } = {},
  ): Promise<ActionSendResult | null> {
    const snap = this.state.snapshot;
    if (!snap) return null;
    return this.applyResolution(preparePlayCards(snap, cards, opts));
  }

  startPickMany(): void {
    const snap = this.state.snapshot;
    if (!snap) return;
    const next = createPickManyPending(snap);
    if (next) this.patch({ pending: next });
  }

  async togglePendingCard(cardId: string): Promise<ActionSendResult | null> {
    const { snapshot, pending } = this.state;
    if (!snapshot || !pending) return null;
    if (pending.kind !== "pickDiscardCost" && pending.kind !== "pickMany") return null;
    return this.applyResolution(togglePendingCard(snapshot, pending, cardId));
  }

  async pickShuffleMode(mode: ShuffleChoice): Promise<ActionSendResult | null> {
    const { snapshot, pending } = this.state;
    if (!snapshot || pending?.kind !== "shuffleMode") return null;
    return this.applyResolution(resolvePendingShuffleMode(snapshot, pending, mode));
  }

  async pickColor(color: Color): Promise<ActionSendResult | null> {
    const { snapshot, pending } = this.state;
    if (!snapshot || (pending?.kind !== "color" && pending?.kind !== "cancelColor")) return null;
    return this.applyResolution(resolvePendingColor(snapshot, pending, color));
  }

  async pickDeclaration(color: Color, face: Face): Promise<ActionSendResult | null> {
    const { snapshot, pending } = this.state;
    if (!snapshot || pending?.kind !== "declare") return null;
    return this.applyResolution(resolvePendingDeclare(snapshot, pending, color, face));
  }

  async confirmPickMany(): Promise<ActionSendResult | null> {
    const { snapshot, pending } = this.state;
    if (!snapshot || pending?.kind !== "pickMany") return null;
    return this.applyResolution(confirmPickMany(snapshot, pending));
  }

  cancelPending(): void {
    if (this.state.pending !== null) this.patch({ pending: null });
  }

  /** 渐进拉取更早的历史事件页（走统一长连接协议 `room.events.fetch`，Web 与小程序共用）。 */
  async loadOlderEvents(limit = 30): Promise<EventsPageResult | null> {
    if (!this.state.room || this.state.loadingOlderEvents || !this.state.hasOlderEvents) {
      return null;
    }
    const earliestSeq = this.state.events[0]?.seq;
    if (earliestSeq === undefined || earliestSeq <= 1) {
      if (this.state.hasOlderEvents) this.patch({ hasOlderEvents: false });
      return null;
    }

    const roomId = this.state.room.id;
    this.patch({ loadingOlderEvents: true });
    const res = await this.transport.fetchEventsPage({ beforeSeq: earliestSeq, limit });
    if (this.state.room?.id !== roomId) return res;

    if (!res.ok) {
      this.patch({ loadingOlderEvents: false });
      return res;
    }

    const merged = mergeEvents(res.events, this.state.events);
    const nextEarliest = merged[0]?.seq ?? 0;
    this.patch({
      events: merged,
      hasOlderEvents: res.hasMore && res.events.length > 0 && nextEarliest > 1,
      loadingOlderEvents: false,
    });
    return res;
  }

  /** UI 层完成某条动效演出后消费掉对应 Cue。 */
  ackCue(cueId: string): void {
    const next = this.state.cues.filter((c) => c.id !== cueId);
    if (next.length !== this.state.cues.length) this.patch({ cues: next });
  }

  clearCues(): void {
    if (this.state.cues.length > 0) this.patch({ cues: [] });
  }

  clearError(): void {
    if (this.state.error !== null) this.patch({ error: null });
  }

  // ────────────────────────────────────── 派生视图辅助

  nameOf = (seat: number): string => {
    const m = this.state.members.find((x) => x.seat === seat);
    return m?.username ?? `座位 ${seat + 1}`;
  };

  sortedHand(): Card[] {
    return this.state.snapshot ? sortHand(this.state.snapshot.yourHand) : [];
  }

  slots(): DockSlots | null {
    return this.state.snapshot ? dockSlots(this.state.snapshot, this.nameOf) : null;
  }

  logLines(): LogLine[] {
    return buildLogLines(this.state.events, this.nameOf);
  }

  // ────────────────────────────────────── 内部消息与状态归约

  private async runMeta(op: RoomMetaOp): Promise<MetaSendResult> {
    if (this.state.pendingMetaOp !== null) {
      return { ok: false, reason: "meta_in_flight" };
    }
    this.patch({ pendingMetaOp: op, error: null });
    try {
      const res = await this.transport.sendMeta(op);
      if (!res.ok) {
        this.patch({
          pendingMetaOp: null,
          error: { kind: "action", reason: res.reason, text: humanReason(res.reason) },
        });
      } else {
        this.patch({ pendingMetaOp: null });
      }
      return res;
    } catch {
      this.patch({
        pendingMetaOp: null,
        error: { kind: "action", reason: "network", text: humanReason("network") },
      });
      return { ok: false, reason: "network" };
    }
  }

  private async applyResolution(resolution: IntentResolution): Promise<ActionSendResult | null> {
    if (resolution.kind === "noop") return null;
    if (resolution.kind === "pending") {
      this.patch({ pending: resolution.next, error: null });
      return null;
    }
    return this.submitDirect(resolution.action);
  }

  private async submitDirect(action: Action): Promise<ActionSendResult> {
    const snap = this.state.snapshot;
    if (!snap) return { ok: false, code: "NETWORK", reason: "not_in_room" };

    this.patch({ pending: null, error: null, submitting: true, inFlightAction: action });
    const expectedVersion = Math.max(snap.version, this.state.room?.version ?? 0);
    const res = await this.transport.sendAction(expectedVersion, action);
    const shouldClearInFlight =
      !res.ok ||
      res.idempotent === true ||
      (this.state.snapshot !== null && this.state.snapshot.version >= res.version);
    this.patch({
      submitting: false,
      ...(shouldClearInFlight ? { inFlightAction: null } : {}),
    });

    if (!res.ok) {
      const isSync = res.code === "VERSION_CONFLICT" || res.code === "NETWORK" || res.code === "TIMEOUT";
      this.patch({
        error: {
          kind: isSync ? "sync" : "action",
          reason: res.reason,
          text:
            res.code === "VERSION_CONFLICT"
              ? "桌面刚变过，看一眼再重来。"
              : humanReason(res.reason),
        },
      });
      if (res.code === "VERSION_CONFLICT") {
        this.transport.resume();
      }
    }
    return res;
  }

  private onServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case "auth.ok":
        this.patch({ user: msg.user });
        return;

      case "room.sync": {
        const sameRoom = this.state.room?.id === msg.room.id;
        const prevHand = this.state.snapshot?.yourHand ?? [];
        const handDelta =
          this.state.snapshot && sameRoom
            ? diffHand(prevHand, msg.snapshot.yourHand)
            : { addedIds: [], removedIds: [] };
        const canKeepLoadedHistory =
          sameRoom &&
          msg.room.status !== "lobby" &&
          this.state.events.length > 0 &&
          msg.recentEvents.length > 0 &&
          msg.recentEvents[0].seq >= this.state.events[0].seq;
        const events = mergeEvents(canKeepLoadedHistory ? this.state.events : [], msg.recentEvents);
        const earliestSeq = events[0]?.seq ?? 0;
        this.patch({
          room: msg.room,
          members: msg.members,
          snapshot: msg.snapshot,
          events,
          hasOlderEvents: earliestSeq > 1,
          loadingOlderEvents: false,
          handDelta,
          pending: null,
          inFlightAction: null,
          ...(!sameRoom ? { lastEmote: null } : {}),
          roomClosedReason: null,
        });
        return;
      }

      case "room.update": {
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        const prevHand = this.state.snapshot?.yourHand ?? [];
        const handDelta = diffHand(prevHand, msg.snapshot.yourHand);
        const freshCues = planEventCues(msg.events, msg.snapshot.youSeat);
        const versionChanged = this.state.snapshot?.version !== msg.version;
        const events = mergeEvents(this.state.events, msg.events);
        const earliestSeq = events[0]?.seq ?? 0;
        this.patch({
          room: this.state.room
            ? { ...this.state.room, version: msg.version, status: msg.status }
            : this.state.room,
          snapshot: msg.snapshot,
          events,
          hasOlderEvents: this.state.hasOlderEvents || earliestSeq > 1,
          handDelta,
          cues: freshCues.length ? [...this.state.cues, ...freshCues].slice(-MAX_CUES) : this.state.cues,
          pending: versionChanged ? null : this.state.pending,
          inFlightAction: versionChanged ? null : this.state.inFlightAction,
        });
        return;
      }

      case "room.members":
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        this.patch({ room: msg.room, members: msg.members });
        return;

      case "room.presence": {
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        const online = new Set(msg.onlineUserIds);
        const members = this.state.members.map((m) => ({
          ...m,
          online: m.isBot || online.has(m.userId),
        }));
        this.patch({ members });
        return;
      }

      case "room.emote": {
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        this.patch({
          lastEmote: {
            seat: msg.seat,
            emoteId: msg.emoteId,
            seq: msg.seq,
            sentAt: msg.sentAt,
          },
        });
        return;
      }

      case "room.closed":
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        this.patch({
          roomClosedReason: msg.reason,
          pending: null,
          inFlightAction: null,
        });
        return;

      case "error":
        this.patch({
          error: { kind: "sync", reason: msg.reason, text: humanReason(msg.reason) },
        });
        return;
    }
  }

  private patch(partial: Partial<GameStoreState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener();
  }
}

function mergeEvents(existing: readonly ClientEvent[], incoming: readonly ClientEvent[]): ClientEvent[] {
  if (incoming.length === 0) return existing as ClientEvent[];
  const bySeq = new Map<number, ClientEvent>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_EVENTS);
}
