import type { DeepPartial, EngineConfig } from "./config.ts";
import type { ResolutionFrame, TriggerEvent, TriggerEventOf, TriggerEventType } from "./runtime/types.ts";
import type { DrawEventFilter } from "./skills/primitives/draw-modifier.ts";
import type { StatusId, StatusInstance } from "./skills/primitives/status-registry.ts";
import type { SkillBehavior } from "./skills/types.ts";
import type { ProjectedWindow, WindowFrame, WindowFrameOf, WindowType } from "./windows/types.ts";
export type { ResolutionFrame, TriggerEvent, TriggerEventOf, TriggerEventType } from "./runtime/types.ts";
export type { SkillBehavior } from "./skills/types.ts";
export type { ProjectedWindow, WindowFrame, WindowFrameOf, WindowType } from "./windows/types.ts";

/**
 * 座位级永久摸牌修正（独立于技能持有的玩家属性/buff，如八门♠8 回合末赋予的「所有摸牌 +1」，06-Q73）：
 * - 属于玩家自身属性，不被血棘封印压制，也不随未来技能更换/失去而消失；
 * - 直接并入 `drawModifiersFor` 走 02 §7 L0–L6 层级归约，零特判。
 */
export interface SeatDrawModifier {
  readonly layer: "L2" | "L3" | "L4" | "L5";
  readonly value: number;
  readonly source: string;
  readonly sourceSkill?: string;
  readonly appliesTo?: readonly DrawEventFilter[];
}

/**
 * 可序列化延迟触发效果（MTG Delayed Triggered Effect）：
 * 由主动发动按技能定义数据登记，在指定触发点（如回合末 `turn_ended`）一次性结算并消费，
 * 结算后即刻落地为玩家状态或座位级永久属性，不依赖后续技能状态。
 */
export interface DelayedEffect {
  readonly trigger: "turn_ended";
  readonly seat: number;
  readonly sourceSkill?: string;
  readonly grants?: readonly StatusId[];
  readonly seatModifiers?: readonly SeatDrawModifier[];
}
export type Phase = "lobby" | "dealing" | "turnStart" | "play" | "afterPlay" | "finished";

export type RulePack = "base" | "gods";
/** 房间配置。由 Edge 在建房时写进 `GameState`，引擎不查库（S1：技能获取 MVP 只有抽 3 选 1）。 */
export interface RoomConfig {
  rulePack: RulePack;
  skillDraft: "draft3";
  /** 可选：按房间覆写引擎基础规则参数（默认取 `DEFAULT_ENGINE_CONFIG`）。 */
  engine?: DeepPartial<EngineConfig>;
}
export type Color = "R" | "G" | "B" | "Y";
/** 牌面。数字牌 0–9；功能牌 +2/停/转；无色牌 变色/+4；诸神包 毒/洗牌。 */
export type Face =
  | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
  | "+2" | "skip" | "rev"
  | "wild" | "+4"
  | "poison" | "shuffle";
/** `color === null` = 无色牌（变色 / +4 / 毒 / 洗牌）。`id` 在一副牌内唯一。 */
export interface Card { id: string; color: Color | null; face: Face }

/** 一局开跑后的牌桌。`lobby` 阶段没有牌桌，故 `GameState.board` 可选。 */
export interface Board {
  rulePack: RulePack;
  drawPile: Card[];
  /** 出牌堆：正常打出的牌，`[0]` 是牌顶（跟牌目标）。03 §1 / 06-Q55：牌河分堆。 */
  playedPile: Card[];
  /** 弃牌堆：被技能等弃掉的牌。不影响牌顶与跟色；洗回时与出牌堆（除顶）一起回摸牌堆。 */
  discardPile: Card[];
  /**
   * U8：本局已经洗回摸牌堆几次。缺席 = 0。上限 `MAX_RESHUFFLES`（2）——
   * 洗满之后摸牌堆再见底就是平局（`phase: "finished"` 且 `winner` 缺席）。
   */
  reshuffles?: number;
  /** 按座位下标。 */
  hands: Card[][];
  /** 跟色比的是这个，不是牌堆顶那张牌的原色（打过变色牌后两者不同）。 */
  activeColor: Color | null;
  /**
   * 跟的**牌面**比的是这个。缺席/null = 跟牌堆顶那张牌的牌面（单张出牌一律如此）。
   * 并列♥4 的 4 张/6 张形状里跟牌目标不是堆顶那张（04 ♥4：4 张跟所打的数、6 张跟其中最大的数），
   * 所以要像 `activeColor` 一样显式记一笔，而不是让每个判定点自己去猜堆顶。
   */
  activeFace?: Face | null;
  currentSeat: number;
  direction: 1 | -1;
  saidUno: boolean[];
  /**
   * U6：**本回合按过 UNO 键**的座位。与 `saidUno`（声明此刻有效）是两件事——
   * 上一个回合末成立并存续的声明结转进来时 `saidUno` 为真而这里为假，
   * 于是它既不享受「回合内不清」的豁免、也不再被交回合的虚喊结算追罚一次。
   * 每次换手时由 `passTurn` 清零。缺席（老状态）一律当作没按过。
   */
  unoThisTurn?: boolean[];
  /**
   * U7b：刚交出回合的那个座位在 `until` 之前抓不得（补喊宽限）。
   * 由 `applyAction` 出口的 `settleUnoGrace` 在每次回合交接时重写（离场者 = 动作前的 currentSeat），
   * 所以永远只有**一个**座位在宽限里。
   * 缺席 = 还没轮转过（开局第一个回合）。
   */
  unoGrace?: { seat: number; until: string };
  /** S2 一人一技能：持有的技能 id，未持有为 null。持有 ≠ 亮出。 */
  skills: (string | null)[];
  /** V3/V4：亮出后被动才生效、主动才可发动。未亮出的技能对局面毫无影响。 */
  revealed: boolean[];
  /**
   * V7：本回合已发动过一条主动的座位。V6 亮出不占次数、V8 被动触发不占次数，
   * 所以只有「发动」写这里。回合切换时清空。
   */
  activatedThisTurn: boolean[];
  /**
   * 通用计数标记（03 §5）：魂/盗/异/形/颠/陨。按座位存，键是标记名。
   * 做成通用表而不是每技能一个计数器，是因为「颠可当作异/盗/魂/形」本身就要求它们同构。
   */
  marks: Record<string, number>[];
  /**
   * 同 `marks` 的形状，但记的是**累计花掉多少**（只增不减）。缺席 = 谁都还没花过（老局读作 `{}`）。
   * `marks` 只剩余额，答不出 UI 要的「魂 3/6 · 已花 2」；两处同进同出，见
   * `skills/primitives/marks.ts::spendMarks`（用替代标记顶替时按**实际扣掉的那个标记名**记账）。
   */
  marksSpent?: Record<string, number>[];
  /**
   * `once: "once"` 的子效果用掉没有（01-S15 影歌①「整局一次」）。按座位存 effectKey 集合。
   * 缺席 = 谁都还没用过。S18c「重新获得技能则次数重置」到时候清这个座位的表即可。
   */
  usedOnce?: Record<string, true>[];
  /**
   * 回合序号，`passTurn` 每交接一次 +1（缺席 = 0）。只给 `legal.ts::turnPassed` 用：
   * 回合交回同一个人时 currentSeat 看不出交接过。不投影进快照。
   */
  turn?: number;
  /**
   * 结构化状态列表（03 §4）：五彩/恋战/心盲/领域/同命/封印…按座位存。
   * 互斥、不叠层、状态免疫、同源上限与生命周期解除统一由 `status-registry` + `statuses` 原语实施。
   * 封印的施加者直接存在 `StatusInstance.bySeat` 中，不再维护平行的 `sealedBy` 账本。
   */
  statuses: StatusInstance[][];
  /**
   * 座位级永久摸牌属性（06-Q73：如八门♠8 回合末获得的「所有摸牌 +1」）。
   * 按座位存；独立于技能本身（封印不停、换/失技能不消失）。缺席 = 尚无座位级修正。
   */
  seatModifiers?: SeatDrawModifier[][];
  /**
   * 待触发的延迟效果队列（如八门♠8 发动①后待本回合末一次性结算的五彩与 +1）。
   * 一次性消费，清空后置为 `undefined`。
   */
  delayedEffects?: DelayedEffect[];
  /** U1：刚摸到且可打的那张牌；非 null 时本回合只能打它或结束回合。 */
  drawnPlayable?: Card | null;
  punish?: PunishChain;
  /**
   * 「某个技能当前选中的那个分支」（02 §6 的 `option_of`），按**技能 id** 存一份。
   * 第一批用户是吟游♣5 的四支歌声：技能全场唯一 ⇒ 同一技能只可能有一支生效，
   * 后选覆盖先选（06-Q66 的兜底口径）。封印只压制读取、**不清值**（06-Q65）。
   */
  chosen?: Record<string, { key: string; seat: number }>;
  /**
   * 合纵♠5 / 连横♠6① 的结盟（01-S13/S13b，语义见 06-Q70）。
   * **缺席 = 还没问过**——一锤定音就靠这一条：任一方先亮出时问一次，答完这个字段就写死了。
   */
  alliance?: Alliance;
  /**
   * 拒绝结盟的座位号（仅服务端留存，绝不投影进 `ClientSnapshot`）。
   * 拒绝者保持未亮出状态（V3），`allianceRefused.public` 不能暴露其座位号；
   * 终局统计（`alliancesRefused` / `loneWolfWin`）从这里读取。
   */
  allianceRefusedBy?: number;
  /**
   * 01-S14b 的连击账：每个座位「这个回合 / 上一个自己的回合」有没有打出过功能牌。
   * 出牌时置 `thisTurn`，交回合时轮转（见 `skills/alliance.ts`）。缺席 = 都没打过。
   * **无条件记**，与谁亮着什么无关——连横可能中途才亮出来。
   */
  funcPlay?: { thisTurn: boolean; lastTurn: boolean }[];
  /** 缺席 + `phase: "finished"` = **平局**（U8：洗满 2 次后牌堆再度见底且无人打完）。共同胜利时为首位主胜者（`= winners[0]`）。 */
  winner?: number;
  /** 终局全部获胜座位（单胜为 `[winner]`，共同胜利为 `[primaryWinner, ...coWinners]`；平局或未终局缺席）。 */
  winners?: number[];
}

/**
 * 洗牌牌卡面三选一里能从 `playCards` 打出的两个（05 §2b）。
 * 选项③「取消」是**响应**，只能从 `shuffleCancel` 窗口打出，所以不在这个联合里。
 */
export type ShuffleChoice = "shuffle" | "drawDiscard";

/**
 * 摸 N 弃 N 弃完之后接着跑哪条流程（03 §2 的窗口对多个技能共用，收场各不相同）。
 * `afterFace` = 洗牌②弃完接着跑这次出牌的收尾；`afterPunish` = 忍戒♠J 弃完把回合交出去；
 * `afterSkill` = 八门♠8① 弃完回到自己的回合（还没出牌，回合不交）。合纵♠5 到时候加自己的一支。
 */
export type DrawDiscardResume = { kind: "afterFace" } | { kind: "afterPunish" } | { kind: "afterSkill" };

/**
 * 合纵♠5 / 连横♠6 的结盟态（01-S13b / 06-Q70）。一锤定音，所以只会被写一次：
 * `allied: true` → 两人整副手牌已互换，此后双方回合开始都能再换（占 V7），②对双方关闭；
 * `allied: false` → 当场没相应，此后双方各吃各的②，不再问第二次。
 */
export type Alliance = { allied: true; seats: [number, number] } | { allied: false };

/**
 * 骰子定了之后要干什么。**必须是可序列化的数据**（不是闭包）：GameState 要存库、要重放。
 * 每个用到掷骰的技能加一个成员，并在 `runtime/stepper.ts` 里处理。
 */
export type ResumeSpec =
  /** 强袭①：`seat` 打出的那张 `face` 的段贡献 = 面值 × 点数，进链后照常开惩罚窗口。 */
  | { kind: "assault"; seat: number; face: "+2" | "+4" }
  /**
   * 司夜①：`seat` 打出无色牌后按点数获「盗」。`face: "+4"` = 那张是 +4，获盗结算完
   * 接着开惩罚窗口；null = 变色牌，直接交回合。
   */
  | { kind: "nightlord"; seat: number; face: "+4" | null }
  /** 血棘①：`seat` 掷骰放血，`target`（被他封印的那个人）摸等量。 */
  | { kind: "bloodthorn"; seat: number; target: number }
  /** 伤逝♥10（06-Q74）：`seat` 吃下惩罚时掷骰，经强袭②接管窗口定案后再按点数求和摸牌。 */
  | { kind: "damnation"; seat: number; chain: PunishChain };

/** P6：每段贡献在打出进链时结算，只作用于自己那一张，所以逐段存。 */
export interface PunishSegment {
  seat: number;
  face: "+2" | "+4";
  draw: number;
  /**
   * 这一段在牌桌上呈现的颜色（+2 = 牌本身的色；+4 = 打出者定的色；远星♦J「视为」的那段 =
   * 所弃代价牌的色，04 ♦J）。**不能让 UI 从 `playedPile` 回推**：远星的「视为打出」一张牌都
   * 不进牌河（见 `actions/punish.ts::settleFarstar` 的 06-Q55 注释），链里会有一段在牌河上
   * 找不到对应的牌。缺席 = 本字段落地之前存下来的老链。
   */
  color?: Color | null;
}
export interface PunishChain { initiator: number; segments: PunishSegment[]; total: number }

export interface GameState {
  version: number;
  phase: Phase;
  seats: { userId: string }[];
  /** 建房时写入。缺省（老房间）按基础包处理。 */
  config?: RoomConfig;
  /**
   * 可序列化结算栈（LIFO，栈顶 = 最后一个元素）。
   * 同时作为**全部挂起反应窗口与多步续跑流程的唯一真相源**（栈顶 `WindowFrame` 即当前活动窗口）。
   * 栈空或终局时清为 `undefined`。
   * **绝不投影进 `ClientSnapshot`**（引擎内部续跑栈，包含 `privateContext` 等暗信息）。
   */
  resolutionStack?: ResolutionFrame[];
  /**
   * 上一个动作批次里的**最后一次**掷骰（`diceRolled` 的公开面），没掷就缺席——下一个动作一落地就换掉或清掉。
   * 由 `index.ts::recordDice` 在 applyAction 出口写，牌桌上的骰子读它。里面没有暗信息。
   */
  lastDice?: RolledDice;
  board?: Board;
}

/** 一次掷骰的公开面（点数当众掷）。`target` = 按点数摸牌的人（血棘①的被封者），没有就缺席。 */
export interface RolledDice {
  seat: number;
  reason: string;
  values: number[];
  /** 触发本次掷骰的已亮出技能 id（供客户端统一取名，无需在 UI 硬编码前缀映射）。 */
  skillId?: string;
  /** 本次掷骰使用的骰面集合（来自 `EngineConfig.dice.sides`，默认 `[0, 1, 2]`）。 */
  sides?: readonly number[];
  target?: number;
  /**
   * 这一掷落地那一批的版本号（`recordDice` 盖的戳）。UI 拿它当重播动画的 key：
   * 补喊/抓漏喊也涨版本，但骰子还是那一掷，不该再播一次。
   */
  rolledAt?: number;
}

export type Action =
  | { type: "startGame"; seat: number }
  | {
      type: "playCards";
      seat: number;
      cardIds: string[];
      chosenColor?: Color;
      mode?: ShuffleChoice;
      modifiers?: SkillBehavior[];
    }
  | { type: "callUno"; seat: number }
  | { type: "catchUno"; seat: number; target: number }
  | { type: "drawCard"; seat: number }
  | { type: "endTurn"; seat: number }
  | { type: "claimTimeout"; seat: number; windowId: string }
  | {
      type: "respond";
      seat: number;
      windowId: string;
      choice: string;
      cardIds?: string[];
      chosenColor?: Color;
    }
  | { type: "revealSkill"; seat: number }
  | {
      type: "activateSkill";
      seat: number;
      effectKey: string;
      target?: number;
      cardIds?: string[];
      declared?: { color: Color; face: Face };
    };

export interface EngineEvent {
  type: string;
  public: Record<string, unknown>;
  /** 只给这个座位看的信息（如他摸到的牌）。落 room_events.private_payload，列级 grant 已排除 authenticated。 */
  private?: { seat: number; payload: Record<string, unknown> };
  /**
   * 谁都不发，只为审计与重放留档——典型是洗牌后的牌序。
   * 绝不能放进 `public`：那等于把整个牌堆的顺序告诉所有人。
   */
  audit?: Record<string, unknown>;
}

/** 他人只剩公开计数——手牌牌面不进这个结构。 */
export interface SnapshotPlayer {
  seat: number;
  userId: string;
  handCount: number;
  saidUno: boolean;
  /** 自己的技能自己总看得见（含未亮出）；别人的只有亮出后才非 null。 */
  skillId: string | null;
  /** 亮没亮出是公开信息（亮出动作本身有公开事件）。 */
  revealed: boolean;
  /** 03 §5 的计数标记（魂/盗/…）。获得与花费都有公开事件，所以计数本身是公开信息。 */
  marks: Record<string, number>;
  /** 本局累计花掉的标记（同 `marks` 的公开性——`marksSpent` 事件是公开的）。没花过是 `{}`。 */
  marksSpent: Record<string, number>;
  /**
   * 03 §4 的结构化状态（封印/五彩/…，含 `bySeat` 等公开元信息）。
   * 封印施加者直接读取 `{ id: "封印", bySeat }`，不再冗余投影 `sealedBy`。
   */
  statuses: StatusInstance[];
  /** 座位级永久摸牌属性（06-Q73：如八门回合末赋予的「所有摸牌 +1」），缺席表示无。 */
  seatModifiers?: SeatDrawModifier[];
  /**
   * V7：本回合发动过主动没有。发动本身有公开事件（`skillActivated`），所以是公开信息；
   * UI 的技能弹窗拿它写「本回合主动 0/1」。
   */
  activatedThisTurn: boolean;
  ascensions: number;
}

/** 发给单个座位的视角快照；客户端只渲染它，永远不自己判规则。 */
export interface ClientSnapshot {
  version: number;
  phase: Phase;
  youSeat: number;
  yourHand: Card[];
  players: SnapshotPlayer[];
  currentSeat: number | null;
  direction: 1 | -1;
  activeColor: Color | null;
  playedTop: Card | null;
  /**
   * 跟牌目标的**牌面**：并列♥4 的 4 张/6 张打完后它不等于 `playedTop.face`
   * （6 张同色跟最大数、4 张同数跟打出者定的色）。UI 拿它写提示，别自己从堆顶推。
   */
  followFace: Face;
  /**
   * 你此刻能不能一次打多张（并列♥4 已亮出且没被压制）。
   * 合法的多张组合会组合爆炸，`legalActions` 不枚举它们——所以这个能力位是 UI 唯一的合法信号。
   */
  canPlayMultiple: boolean;
  /**
   * 你为一张**无色牌**（变色 / +4 / 毒 / 洗牌）定色时必须选的颜色；`null` = 四色随便选。
   */
  wildColorLock: Color | null;
  /** 弃牌堆全公开（02 §5），完整给：旧在前、新在后。 */
  discardPile: Card[];
  /** 出牌堆，`[0]` 是**牌顶**——新→旧，与 `discardPile` 的旧→新方向相反。 */
  playedPile: Card[];
  /** 标记上限：标记名 → 上限，来自技能定义的 `mark_cap`（04 围栏块）。 */
  marksCap: Record<string, number>;
  drawPileCount: number;
  drawnPlayable?: Card | null;
  punish?: PunishChain;
  /**
   * 当前活动反应窗口的统一脱敏投影（由 `WINDOW_REGISTRY[type].project` 生成）。
   * 取代原散落的 `pendingWindow` / `windowId` / `soulHarvest` / `swap` / `shufflePending` /
   * `drawDiscard` / `drawOffer` / `handOver` / `draftOptions` / `eatDice`。
   */
  activeWindow?: ProjectedWindow;
  /**
   * 牌桌上的骰子：接管窗口挂着时由栈顶 `diceTakeover` 帧导出，否则是上一个动作批次的最后一次掷骰（`GameState.lastDice`）。
   */
  dice?: RolledDice;
  /** 结盟态（谁跟谁）。结盟当众成立，是公开信息；缺席 = 还没问过或没结成。 */
  alliance?: Alliance;
  /** 当前选中的技能分支（吟游♣5 的歌声）。当众选的，全场公开。 */
  chosen?: Record<string, { key: string; seat: number }>;
  /** U7b 补喊宽限：`seat` 在 `until`（ISO）之前抓不得。 */
  unoGrace?: { seat: number; until: string };
  /** `phase === "finished"` 且这里缺席 = 平局，UI 要按「无赢家」写文案（U8）。共同胜利时为首位主胜者（`= winners[0]`）。 */
  winner?: number;
  /** 终局全部获胜座位（共同胜利如合纵+连横时含多位获胜者；平局或未终局缺席）。 */
  winners?: number[];
  legalActions: Action[];
  /** 按 action 类型给出的「为什么现在不能」人话（UI 的 L2 层）。 */
  disabledReasons: Record<string, string>;
}

export interface Ctx { rng: () => number; now: string }
export interface ApplyResult { state: GameState; events: EngineEvent[]; rejected?: { reason: string } }
