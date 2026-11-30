/**
 * 可序列化结算栈（Resolution Stack）的帧类型与领域触发事件（TriggerEvent）定义。
 *
 * 所有帧与触发事件必须是**纯 JSON 可序列化的数据**（无闭包、无 Map/Set、无函数引用），
 * 挂载在 `GameState.resolutionStack`（LIFO，栈顶 = 数组最后一个元素），绝不投影进 `ClientSnapshot`。
 *
 * 所有挂起的反应窗口亦作为 `WindowFrame` 压入本栈，使其成为多步流程与反应窗口的唯一真相源。
 */
import type { DrawProcedure } from "../skills/primitives/draw-modifier.ts";
import type { Card, Color, DrawDiscardResume, PunishChain, ResumeSpec, ShuffleChoice } from "../types.ts";
import type { WindowFrame } from "../windows/types.ts";

/**
 * 标准领域触发事件（全量 JSON 可序列化，可直接嵌入 `ResolutionFrame` 持久化）。
 * 由 `runtime/triggers.ts` 的 `TRIGGER_REGISTRY` 按显式优先级与 APNAP 顺位统一派发。
 */
export type TriggerEvent =
  /** 单张或并列出牌落地后的前结算触发（判胜 → 记账/获标记 → 劫营 → 摸弃询问 → 牌面效果 → 推进） */
  | {
      type: "card_played_pre_settle";
      seat: number;
      cards: Card[];
      isParallel: boolean;
      dice: number;
      chosenColor?: Color;
      mode?: ShuffleChoice;
    }
  /** 牌面效果结完后的后结算触发（U5 末牌补摸 → 司夜获盗 → 强袭/惩罚窗口 → 交回合） */
  | { type: "card_face_settled"; seat: number; card: Card; dice: number }
  /** 技能亮出触发（亮出定色 / 结盟响应） */
  | { type: "skill_revealed"; seat: number; skillId: string }
  /** 回合交接触发（功能牌连击账轮转 / 回合末赋状态） */
  | { type: "turn_ended"; seat: number };

export type TriggerEventType = TriggerEvent["type"];
export type TriggerEventOf<T extends TriggerEventType> = Extract<TriggerEvent, { type: T }>;

export type ResolutionFrame =
  /** 反应窗口帧（单一真相源）：栈顶为它时 `runResolutionStack` 暂停并等待响应或超时 */
  | WindowFrame
  /** 通用领域事件触发帧：经 `TRIGGER_REGISTRY` 按优先级逐条派发，支持跨反应窗口恢复 `nextIndex` */
  | { kind: "trigger"; event: TriggerEvent; nextIndex?: number }
  /** 掷骰（含强袭②接管窗口）定出最终点数后的续跑 */
  | { kind: "diceResume"; resume: ResumeSpec; values: number[] }
  /** 摸 N 弃 N / 摸牌询问窗口（`drawDiscard` / `drawOffer`）结完后的续跑 */
  | { kind: "drawDiscardResume"; seat: number; resume: DrawDiscardResume }
  /** 惩罚吃下后的单条 L6 后置程序（按优先级顺序逐条压栈执行，支持多条 L6 依次结算） */
  | { kind: "punishL6Procedure"; seat: number; chain: PunishChain; procedure: DrawProcedure; count: number }
  /** 交出回合（`passTurn` → `turnStart`） */
  | { kind: "passTurn"; from: number; step?: number };
