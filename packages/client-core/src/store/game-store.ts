import type { Action, Card, Color, Face, ShuffleChoice, SkillBehavior } from "@roft/engine";
import type { ClientEvent, RoomMetaOp, ServerMessage } from "@roft/protocol";
import { planEventCues } from "../motion/event-cues.ts";
import { GameTransport, type ActionSendResult, type MetaSendResult } from "../transport/ws-client.ts";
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

const MAX_EVENTS = 200;
const MAX_CUES = 48;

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
      handDelta: { addedIds: [], removedIds: [] },
      cues: [],
      pending: null,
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
        cues: [],
        pending: null,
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
    this.patch({ error: null });
    const res = await this.transport.sendMeta(op);
    if (!res.ok) {
      this.patch({ error: { kind: "action", reason: res.reason, text: humanReason(res.reason) } });
    }
    return res;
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

    this.patch({ pending: null, error: null, submitting: true });
    const expectedVersion = Math.max(snap.version, this.state.room?.version ?? 0);
    const res = await this.transport.sendAction(expectedVersion, action);
    this.patch({ submitting: false });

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
        const prevHand = this.state.snapshot?.yourHand ?? [];
        const handDelta =
          this.state.snapshot && this.state.room?.id === msg.room.id
            ? diffHand(prevHand, msg.snapshot.yourHand)
            : { addedIds: [], removedIds: [] };
        this.patch({
          room: msg.room,
          members: msg.members,
          snapshot: msg.snapshot,
          events: mergeEvents([], msg.recentEvents),
          handDelta,
          pending: null,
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
        this.patch({
          room: this.state.room
            ? { ...this.state.room, version: msg.version, status: msg.status }
            : this.state.room,
          snapshot: msg.snapshot,
          events: mergeEvents(this.state.events, msg.events),
          handDelta,
          cues: freshCues.length ? [...this.state.cues, ...freshCues].slice(-MAX_CUES) : this.state.cues,
          pending: versionChanged ? null : this.state.pending,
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

      case "room.closed":
        if (this.state.room && this.state.room.id !== msg.roomId) return;
        this.patch({
          roomClosedReason: msg.reason,
          pending: null,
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
