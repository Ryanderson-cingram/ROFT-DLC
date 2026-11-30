import type { Action, Card, ClientSnapshot, Color } from "@roft/engine";

export type PlayCardsAction = Extract<Action, { type: "playCards" }>;
export type RespondAction = Extract<Action, { type: "respond" }>;
export type ActivateSkillAction = Extract<Action, { type: "activateSkill" }>;

/** 该出牌动作是否为强袭♦1①「掷骰打」变体。 */
export const isAssaultPlay = (a: Action): boolean =>
  a.type === "playCards" && !!a.modifiers?.includes("assault_dice");

/** 该出牌动作是否为精英♥3「点数 +1」技能出牌。 */
export const isSkillBoostPlay = (a: Action): boolean =>
  a.type === "playCards" && !!a.modifiers?.includes("card_value_boost");

// ────────────────────────────────────── activeWindow 强类型投影读取器

/** 开局抽 3 选 1 的本座位候选技能 ID 列表。 */
export const draftOptionsOf = (s: ClientSnapshot): string[] => {
  if (s.activeWindow?.type !== "skillDraft") return [];
  const opts = s.activeWindow.context.options;
  return Array.isArray(opts) ? (opts as string[]) : [];
};

/** 伤逝♥10 吃下惩罚时要掷的骰子颗数（仅当本视角在 punishStack 响应者中时存在）。 */
export const eatDiceOf = (s: ClientSnapshot): number | undefined => {
  if (s.activeWindow?.type !== "punishStack") return undefined;
  const n = s.activeWindow.context.eatDice;
  return typeof n === "number" && n > 0 ? n : undefined;
};

/** 摸 N 弃 N 窗口要求弃掉的张数。 */
export const drawDiscardPicksOf = (s: ClientSnapshot): number | undefined => {
  if (s.activeWindow?.type !== "drawDiscard") return undefined;
  const n = s.activeWindow.context.picks;
  return typeof n === "number" ? n : 1;
};

/** 摸 N 弃 N 询问窗口（合纵/连横②、神授♥5）给出的张数。 */
export const drawOfferPicksOf = (s: ClientSnapshot): number | undefined => {
  if (s.activeWindow?.type !== "drawOffer") return undefined;
  const n = s.activeWindow.context.picks;
  return typeof n === "number" ? n : 1;
};

/** 近卫♥6 交牌窗口的上限张数与目标座位（链首）。 */
export const handOverContextOf = (s: ClientSnapshot): { max: number; target: number } | undefined => {
  if (s.activeWindow?.type !== "handOver") return undefined;
  const { max, target } = s.activeWindow.context;
  return {
    max: typeof max === "number" ? max : 1,
    target: typeof target === "number" ? target : 0,
  };
};

// ────────────────────────────────────── 手牌高亮与动作索引（客户端零规则）

/** 点牌即打的常规出牌 / 精英改点出牌（不含强袭掷骰打变体，后者独立进命令坞中槽）。 */
export function playActionsOf(s: ClientSnapshot): Map<string, PlayCardsAction> {
  return new Map(
    s.legalActions.flatMap((a) =>
      a.type === "playCards" && !isAssaultPlay(a) ? a.cardIds.map((id) => [id, a] as const) : [],
    ),
  );
}

/** 按牌给出的 respond 动作（远星弃代价 / 劫营打断 / 洗牌③取消）。 */
export function costActionsOf(s: ClientSnapshot): Map<string, RespondAction> {
  const w = s.activeWindow;
  return new Map(
    w?.type === "punishStack" || w?.type === "interrupt" || w?.type === "shuffleCancel"
      ? s.legalActions.flatMap((a) =>
          a.type === "respond" && a.cardIds ? a.cardIds.map((id) => [id, a] as const) : [],
        )
      : [],
  );
}

/** 司夜②还牌窗口：从手牌里挑 1 张交上去（`respond.choice` 即牌 id）。 */
export function handPickActionsOf(s: ClientSnapshot): Map<string, RespondAction> {
  const w = s.activeWindow;
  return new Map(
    w?.type === "swapReturn"
      ? s.legalActions.flatMap((a) => (a.type === "respond" ? [[a.choice, a] as const] : []))
      : [],
  );
}

/** 无色牌定色锁（来自快照 `wildColorLock`，不自己判规则；省略 `card` 时返回当前全局定色锁）。 */
export const wildColorLockFor = (s: ClientSnapshot, card?: Card | null): Color | null =>
  card === undefined ? s.wildColorLock : card?.color === null ? s.wildColorLock : null;

/** 当前手牌中全部应该高亮可点的牌 id 集合。 */
export function playableIds(s: ClientSnapshot): Set<string> {
  return new Set([
    ...playActionsOf(s).keys(),
    ...costActionsOf(s).keys(),
    ...handPickActionsOf(s).keys(),
  ]);
}
