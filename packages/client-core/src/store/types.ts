import type { Action, Card, ClientSnapshot, ShuffleChoice, SkillBehavior } from "@roft/engine";
import type { ClientEvent, EmoteId, RoomInfo, RoomMember, RoomMetaOp } from "@roft/protocol";
import type { EventCue } from "../motion/event-cues.ts";
import type { ConnectionState } from "../transport/types.ts";
import type { HandDelta } from "../view-model/cards.ts";
import type { RespondAction } from "../view-model/legal.ts";

/** 瞬态表情广播载荷（不进事件日志、不进快照持久化，仅驱动座位气泡与轻音效）。 */
export interface SeatEmote {
  readonly seat: number;
  readonly emoteId: EmoteId;
  readonly seq: number;
  readonly sentAt: number;
}

export interface ChannelError {
  text: string;
  kind: "action" | "sync" | "auth";
  reason: string;
}

/**
 * 提交前的客户端待补完输入态（可辨识联合：类型上保证同一时刻至多存在一个面板/选牌态）。
 * 取代旧版页面中散落的多个 `useState`，Web 与 Taro 4 小程序完全共用。
 */
export type PendingInput =
  /** 变色 / +4 / 洗牌 / 并列 4 张同数：本地定色后随 `playCards` 一并提交。 */
  | { kind: "color"; cards: Card[]; mode?: ShuffleChoice; modifiers?: SkillBehavior[] }
  /** 洗牌牌卡面二选一（①洗牌 / ②摸一弃一），选完接着进入 `color`。 */
  | { kind: "shuffleMode"; cards: Card[]; modifiers?: SkillBehavior[] }
  /** 洗牌③取消牌也要定色：补上 `chosenColor` 后提交原 `respond`。 */
  | { kind: "cancelColor"; action: RespondAction }
  /** 技能弃牌代价（如恒心♠1 弃 1 张，支持扩展至弃 N 张）。 */
  | { kind: "pickDiscardCost"; effectKey: string; required: number; picked: string[] }
  /** 影歌♦3①：当众宣言一张色 + 数。 */
  | { kind: "declare"; effectKey: string }
  /** 手牌多选态：并列♥4 多打 / 摸 N 弃 N 弃牌 / 近卫♥6 交牌。 */
  | {
      kind: "pickMany";
      purpose: "parallel" | "drawDiscard" | "handOver";
      picked: string[];
      min: number;
      max: number;
    };

export interface GameStoreState {
  connection: ConnectionState;
  user: { id: string; username: string } | null;
  room: RoomInfo | null;
  members: RoomMember[];
  snapshot: ClientSnapshot | null;
  /** 房间事件流（按 seq 升序去重，支持沿 `loadOlderEvents` 向前渐进加载）。 */
  events: ClientEvent[];
  /** 服务端是否还存在更早的历史事件可供渐进加载。 */
  hasOlderEvents: boolean;
  /** 是否正在通过长连接拉取更早的历史事件页。 */
  loadingOlderEvents: boolean;
  /** 上一帧相比前帧的手牌增删 id（用于手牌入场/离场动效）。 */
  handDelta: HandDelta;
  /** 待消费的动效演出队列（UI 层按 `selectPresentationFrame` 串行播放并调用 `ackCue` 消费）。 */
  cues: EventCue[];
  pending: PendingInput | null;
  /** 已通过输入校验、正在飞向服务端的在途动作（乐观反馈唯一真相源，UI 零规则重复）。 */
  inFlightAction: Action | null;
  /** 正在飞向服务端的房间元操作（添加/请离 AI、准备、开局、重开），供 UI 展示精确 loading 与防连点。 */
  pendingMetaOp: RoomMetaOp | null;
  /** 最近一次收到的瞬态表情广播（UI 按 `seq` 去重并按座位单槽展示 2.4s）。 */
  lastEmote: SeatEmote | null;
  error: ChannelError | null;
  roomClosedReason: string | null;
  submitting: boolean;
}
