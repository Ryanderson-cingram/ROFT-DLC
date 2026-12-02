/**
 * 反应窗口类型、强类型 `WindowFrame` 联合与统一处理器契约。
 *
 * 所有挂起的反应窗口均作为 `WindowFrame` 压入 `GameState.resolutionStack`（单一真相源），
 * 并按 `publicContext`（安全公开面）与 `privateContext`（引擎内部暗信息/续跑指令）显式隔离。
 *
 * 新增窗口类型只需：
 * 1. 将新类型加入 `WindowType` 与 `WindowFrame` 联合；
 * 2. 在 `windows/registry.ts` 的 `WINDOW_REGISTRY` 中注册对应的 `WindowHandler`。
 * TypeScript 编译期穷尽检查确保 legalActions / respond / timeout / project 不会遗漏任何一处。
 */
import type { SkillData } from "../skills/draw-passives.ts";
import type { DrawRequest } from "../skills/primitives/draw-modifier.ts";
import type {
  Action,
  ApplyResult,
  Card,
  Color,
  Ctx,
  DrawDiscardResume,
  Face,
  GameState,
  Phase,
  ResumeSpec,
  ShuffleChoice,
} from "../types.ts";

export type WindowType =
  | "skillDraft"
  | "punishStack"
  | "diceTakeover"
  | "soulHarvest"
  | "swapReturn"
  | "interrupt"
  | "drawDiscard"
  | "drawOffer"
  | "alliance"
  | "handOver"
  | "shuffleCancel"
  | "chooseColor";

/**
 * 窗口结算语义：
 * - `first_wins`：任一 actor 响应或超时即关闭窗口（惩罚、劫营、接管、洗牌取消等）
 * - `collect_all`：收集全部 actor 各自交卷后关闭（开局抽 3 选 1）
 * - `sequential`：队列逐个轮转响应（影歌①攒魂）
 */
export type WindowSemantics = "first_wins" | "collect_all" | "sequential";

export type RespondAction = Extract<Action, { type: "respond" }>;

/** 所有 `WindowFrame` 共享的公共骨架与显式公/私上下文分区。 */
export interface WindowFrameBase<
  T extends WindowType,
  Pub extends Record<string, unknown>,
  Priv extends Record<string, unknown>,
> {
  kind: "window";
  windowType: T;
  /**
   * 冻结的窗口 id。缺席 = 按 `windowIdOf` 的默认（由 version 派生）。
   * 只有 U6/U7 那两个「涨版本但保留窗口」的动作会写它（`freezeTopWindowId`），
   * 免得抓一次漏喊就把全场正在响应的人打成 `stale_window`。
   */
  id?: string;
  actors: number[];
  deadline: string;
  defaultChoice: string;
  resume: Phase;
  /** 本窗口打开时所处的游戏阶段，用于嵌套内层窗口结完后恢复外层窗口的真实阶段。 */
  activePhase?: Phase;
  /** 可选自定义窗口时限（毫秒）；嵌套恢复刷新 deadline 时沿用，缺省回退 `defaultWindowMs`。 */
  durationMs?: number;
  /** 可直接投影进快照（或经 handler 二次加工）的安全公开上下文。 */
  publicContext: Pub;
  /** 引擎内部暗信息与续跑指令——绝不直接投影进 `ClientSnapshot`。 */
  privateContext: Priv;
}

/** S1 开局抽 3 选 1：每人候选技能列表属暗信息，仅向本人投影自己的候选。 */
export type SkillDraftWindowFrame = WindowFrameBase<
  "skillDraft",
  Record<string, never>,
  { options: string[][] }
>;

/** P1 惩罚叠链/吃下窗口：`project` 按视角附加 `eatDice`（伤逝）。 */
export type PunishStackWindowFrame = WindowFrameBase<
  "punishStack",
  { total: number },
  Record<string, never>
>;

/** 强袭♦1② 掷骰接管窗口：`values`/`reason`/`target` 公开，`resume` 为引擎内部续跑指令。 */
export type DiceTakeoverWindowFrame = WindowFrameBase<
  "diceTakeover",
  { seat: number; reason: string; values: number[]; target?: number },
  { resume: ResumeSpec }
>;

/** 影歌♦3① 攒魂窗口：宣言与已摸张数公开，`queue` 与 `effectKey` 为内部记账。 */
export type SoulHarvestWindowFrame = WindowFrameBase<
  "soulHarvest",
  { seat: number; declared: { color: Color; face: Face }; drawn: number },
  { queue: number[]; effectKey: string }
>;

/** 司夜♣3② 还牌窗口：谁跟谁换公开，`cardId`（盲抽结果）为暗信息。 */
export type SwapReturnWindowFrame = WindowFrameBase<
  "swapReturn",
  { seat: number; target: number },
  { cardId: string }
>;

/** 劫营♦10 打断窗口：刚落地牌组与是否并列公开，`dice`（强袭倍率骰数）为内部续跑参数。 */
export type InterruptWindowFrame = WindowFrameBase<
  "interrupt",
  { seat: number; cards: Card[]; isParallel: boolean },
  { dice: number }
>;

/** 摸 N 弃 N 弃牌窗口：弃牌数公开，`drawnIds`（超时默认）与 `resume` 为暗信息/内部续跑。 */
export type DrawDiscardWindowFrame = WindowFrameBase<
  "drawDiscard",
  { seat: number; picks: number },
  { drawnIds: string[]; resume: DrawDiscardResume }
>;

/** 合纵/连横② 与神授♥5 的「要不要摸 N 弃 N」询问窗口：`req`/`resume` 为内部续跑。 */
export type DrawOfferWindowFrame = WindowFrameBase<
  "drawOffer",
  { seat: number; picks: number },
  { req: DrawRequest; resume: DrawDiscardResume }
>;

/** 合纵/连横① 结盟窗口（V3 暗信息）：发起方公开，被问者 `target` 与 `actors` 仅对本人可见。 */
export type AllianceWindowFrame = WindowFrameBase<
  "alliance",
  { by: number },
  { target: number }
>;

/** 近卫♥6 吃完惩罚后的交牌窗口：交给谁与上限均由公开惩罚链导出。 */
export type HandOverWindowFrame = WindowFrameBase<
  "handOver",
  { seat: number; target: number; max: number },
  Record<string, never>
>;

/** 洗牌牌（05 §2b）取消窗口：`actors`（谁手上有洗牌牌）仅对本人可见。 */
export type ShuffleCancelWindowFrame = WindowFrameBase<
  "shuffleCancel",
  { seat: number },
  { choice?: ShuffleChoice }
>;

/** 通用四色选色窗口（如专精♥9 亮出翻到无色底牌时自选专精色，06-Q72 方案 A）。只暴露牌面与颜色，不暴露牌堆暗牌内部 id。 */
export type ChooseColorWindowFrame = WindowFrameBase<
  "chooseColor",
  { seat: number; skillId: string; revealedCard?: Pick<Card, "color" | "face"> },
  Record<string, never>
>;

export type WindowFrame =
  | SkillDraftWindowFrame
  | PunishStackWindowFrame
  | DiceTakeoverWindowFrame
  | SoulHarvestWindowFrame
  | SwapReturnWindowFrame
  | InterruptWindowFrame
  | DrawDiscardWindowFrame
  | DrawOfferWindowFrame
  | AllianceWindowFrame
  | HandOverWindowFrame
  | ShuffleCancelWindowFrame
  | ChooseColorWindowFrame;

export type WindowFrameOf<T extends WindowType> = Extract<WindowFrame, { windowType: T }>;

/** 投影到 `ClientSnapshot.activeWindow` 的统一脱敏窗口视图。 */
export interface ProjectedWindow {
  id: string;
  type: WindowType;
  actors: number[];
  deadline: string;
  defaultChoice: string;
  resume: Phase;
  context: Record<string, unknown>;
}

export interface WindowHandler<T extends WindowType = WindowType> {
  readonly type: T;
  readonly semantics: WindowSemantics;
  /** 当前座位在该窗口内的合法响应动作（不含 UNO 通用动作，由外层统一拼接）。 */
  legalActions(state: GameState, seat: number, windowId: string, data: SkillData): Action[];
  /** 经通用校验（窗口存在 / windowId 匹配 / 是 actor）后的响应结算。 */
  respond(state: GameState, action: RespondAction, ctx: Ctx, data: SkillData): ApplyResult;
  /** 经通用校验（窗口存在 / windowId 匹配 / 已过 deadline）后的超时兜底结算。 */
  timeout(state: GameState, ctx: Ctx, data: SkillData): ApplyResult;
  /** 将该窗口帧投影为对 `seat` 安全可见的 `ProjectedWindow`（绝不泄露 `privateContext`）。 */
  project(frame: WindowFrameOf<T>, state: GameState, seat: number): ProjectedWindow;
}
