import { DEFAULT_ENGINE_CONFIG } from "./config.ts";
import { isNumberCard, isWild } from "./deck.ts";
import { isPlayable, queryCardPlayability, queryColorLock } from "./queries/playability.ts";
import { clearStack, topWindow } from "./runtime/stack.ts";
import type { EngineConfig } from "./config.ts";
import type { ApplyResult, Board, Card, Color, GameState, PunishChain } from "./types.ts";

export { isNumberCard, isPlayable, isWild };

export const reject = (state: GameState, reason: string): ApplyResult => ({ state, events: [], rejected: { reason } });

/**
 * 窗口 id 默认由版本号与栈顶窗口类型派生，所以窗口关闭或替换（version++）后旧 id 立刻失效。
 * 例外是 U6/U7 那两个不走 commit 的动作：它们 version+1 却保留窗口，会凭空作废别人手上的
 * id。所以 `uno.ts::bump` 在涨版本前调 `freezeTopWindowId` 冻住 id，这里认冻结值优先。
 */
export const windowIdOf = (state: GameState): string | undefined => {
  const w = topWindow(state);
  return w && (w.id ?? `w${state.version}:${w.windowType}`);
};

/** U6：这个座位**本回合按过** UNO 键吗。老状态没有这一格，一律当作没按过。 */
export const calledThisTurn = (b: Board, seat: number): boolean => b.unoThisTurn?.[seat] ?? false;

/**
 * U6（2026-08-01 改判）：声明的作用域是「你的这个回合」。
 * 回合内怎么波动都不清，交回合那一刻由 `passTurn` 统一结算；回合之外沿用旧口径——
 * 手牌一离开 1 张立刻作废。
 */
export const syncUno = (board: Board): Board => ({
  ...board,
  saidUno: board.saidUno.map(
    (v, i) => v && ((i === board.currentSeat && calledThisTurn(board, i)) || board.hands[i].length === 1),
  ),
});

/** U8：默认一局最多洗回次数（单一数据源在 `DEFAULT_ENGINE_CONFIG.deck.maxReshuffles`）。 */
export const MAX_RESHUFFLES = DEFAULT_ENGINE_CONFIG.deck.maxReshuffles;

/** U7b：默认交回合后补喊宽限（单一数据源在 `DEFAULT_ENGINE_CONFIG.timers.unoGraceMs`）。 */
export const UNO_GRACE_MS = DEFAULT_ENGINE_CONFIG.timers.unoGraceMs;

/** 默认反应窗口时限（单一数据源在 `DEFAULT_ENGINE_CONFIG.timers.defaultWindowMs`）。 */
export const WINDOW_MS = DEFAULT_ENGINE_CONFIG.timers.defaultWindowMs;

/**
 * U8 平局条件：洗满上限次数之后摸牌堆再度见底，且还没有人获胜。
 */
export const stalemate = (b: Board, cfg: EngineConfig = DEFAULT_ENGINE_CONFIG) =>
  b.winner === undefined && b.drawPile.length === 0 && (b.reshuffles ?? 0) >= cfg.deck.maxReshuffles;

/**
 * 把牌桌换成新的，version + 1；输入 state 永不修改。
 * 不再擅自抹除 `resolutionStack` 下方的无关帧——窗口关闭通过显式 `popWindow` 完成；
 * 仅在进入终局（`phase === "finished"`）时统一清空整个结算栈。
 * U6 的「回合外已喊随手牌数作废」也在这里统一执行，没有哪条路径能绕开。
 */
export const commit = (state: GameState, board: Board, phase: GameState["phase"] = state.phase): GameState => {
  const next: GameState = {
    ...state,
    version: state.version + 1,
    phase,
    board: syncUno(board),
  };
  return phase === "finished" ? clearStack(next) : next;
};

/**
 * **这个座位**此刻能不能打出这张牌 = U1/U3 接得上 + 03 §4 的状态限制 + 专精色放宽。
 */
export function playableFor(b: Board, seat: number, c: Card): boolean {
  return queryCardPlayability(b, seat, c);
}

/**
 * 无色牌定色限制（专精 / 五彩 / 行进曲三合一）。
 */
export function requiredColor(b: Board, seat: number): Color | null {
  return queryColorLock(b, seat)?.color ?? null;
}

export const colorLocked = (b: Board, seat: number, chosen: Color | undefined): boolean => {
  const need = requiredColor(b, seat);
  return !!need && chosen !== need;
};

/**
 * 从**自己**手牌里挑 `ids` 那几张：张数在 `[min, max]`、都在手上、没有重复。
 */
export function pickFromHand(b: Board, seat: number, ids: string[], min: number, max: number): Card[] | string {
  if (ids.length < min || ids.length > max || new Set(ids).size !== ids.length) return "bad_shape";
  const cards = ids.map((id) => b.hands[seat].find((c) => c.id === id));
  return cards.some((c) => !c) ? "not_in_hand" : (cards as Card[]);
}

export const nextSeat = (b: Board, from = b.currentSeat, step = 1) => {
  const n = b.hands.length;
  return (((from + b.direction * step) % n) + n) % n;
};

/**
 * 交出回合。V7 的「每回合一条主动」额度在这里清零，U6 声明结算也在这里完成。
 */
export const passTurn = (
  b: Board,
  from = b.currentSeat,
  step = 1,
): Pick<Board, "currentSeat" | "activatedThisTurn" | "saidUno" | "unoThisTurn" | "turn"> => ({
  currentSeat: nextSeat(b, from, step),
  activatedThisTurn: b.activatedThisTurn.map(() => false),
  saidUno: b.saidUno.map((v, i) => v && b.hands[i].length === 1),
  unoThisTurn: b.saidUno.map(() => false),
  turn: (b.turn ?? 0) + 1,
});

/** 这次动作有没有交接回合。 */
export const turnPassed = (b0: Board, b1: Board) =>
  b1.currentSeat !== b0.currentSeat || (b1.turn ?? 0) !== (b0.turn ?? 0);

/** P4：顶为 +2 可接 +2 或 +4；P5：顶为 +4 只能接 +4。 */
export function canStackOnChain(card: Card, chain: PunishChain): boolean {
  if (card.face !== "+2" && card.face !== "+4") return false;
  return chain.segments[chain.segments.length - 1].face === "+2" || card.face === "+4";
}

/** 记一笔「这条 `once: once` 的子效果用掉了」（01-S15）。 */
export const markUsedOnce = (b: Board, seat: number, effectKey: string): Board => ({
  ...b,
  usedOnce: (b.usedOnce ?? b.hands.map(() => ({}))).map((entry, i) =>
    i === seat ? { ...entry, [effectKey]: true } : entry,
  ),
});
