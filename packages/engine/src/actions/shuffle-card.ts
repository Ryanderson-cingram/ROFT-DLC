/**
 * 洗牌牌（05 §2b「洗牌（3 张）」+ 2026-07-31 的四条裁定）。
 *
 * 卡面：**三选一并决定颜色**
 *   ① 洗牌     —— 合并并打乱所有玩家手牌，从下家开始每名玩家依次获得一张牌（03 §6）
 *   ② 摸一弃一 —— 先摸后弃，弃哪张开窗口自选（03 §2 的 N = 1 特例，走 `draw-discard.ts`）
 *   ③ 取消     —— 取消一次其他玩家的①，取消者不进回合、从取消者下家继续（照抄劫营 01-G5）
 *
 * 取消窗口上下文统一存于栈顶 `shuffleCancel` `WindowFrame`，不再挂载 `Board.shufflePending`。
 */
import { resolveConfig } from "../config.ts";
import { shuffle } from "../deck.ts";
import { openDrawDiscard } from "./draw-discard.ts";
import { settleEmptyHand, settleWin } from "./endgame.ts";
import { calledThisTurn, colorLocked, commit, nextSeat, passTurn, reject, windowIdOf } from "../legal.ts";
import { deferToStack, popWindow, withStack } from "../runtime/stack.ts";
import { commitExposedWindow, pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type {
  Action, ApplyResult, Board, Card, Color, Ctx, EngineEvent, GameState, ShuffleChoice,
} from "../types.ts";

/** 卡面三选一里能从 `playCards` 打出的两个。③是响应，只能从 `shuffleCancel` 窗口打出。 */
export const SHUFFLE_CHOICES: readonly ShuffleChoice[] = ["shuffle", "drawDiscard"];

/** 取消窗口的两个响应。`pass`（含超时）= 让①照常执行。 */
const CANCEL = "cancel";
const PASS = "pass";

const isShuffleCard = (c: Card) => c.face === "shuffle";

/** 打出洗牌牌的入口，由 `runtime/triggers.ts`（`card_face_effect`）调用。 */
export function playShuffleCard(
  state: GameState,
  b: Board,
  seat: number,
  choice: ShuffleChoice,
  ctx: Ctx,
  before: EngineEvent[],
  data: SkillData,
): ApplyResult {
  if (choice === "drawDiscard") {
    return openDrawDiscard(
      state, b, seat, { kind: "rule", base: 1, seat }, { kind: "afterFace" }, ctx, before, data,
    );
  }

  const actors = b.hands.flatMap((h, i) => (i !== seat && h.some(isShuffleCard) ? [i] : []));
  if (actors.length > 0) {
    const next = pushWindow(
      state,
      b,
      {
        windowType: "shuffleCancel",
        actors,
        defaultChoice: PASS,
        resume: "turnStart",
        publicContext: { seat },
        privateContext: { choice },
      },
      ctx,
      "afterPlay",
    );
    return {
      state: next,
      events: [
        ...before,
        {
          type: "shuffleCancelWindowOpened",
          // actors 是「谁手上有洗牌牌」的暗信息：不进 public payload
          public: { windowId: windowIdOf(next), seat, deadline: topWindow(next)!.deadline },
        },
      ],
    };
  }
  return redistribute(state, b, seat, ctx, before);
}

/** 选项①的重分（03 §6）：合并全体手牌 → 打乱 → 从打出者下家开始逐张轮流发。 */
function redistribute(
  state: GameState,
  b: Board,
  seat: number,
  ctx: Ctx,
  before: EngineEvent[],
): ApplyResult {
  const pool = shuffle(b.hands.flat(), ctx.rng);
  const hands: Card[][] = b.hands.map(() => []);
  const start = nextSeat(b, seat);
  pool.forEach((c, i) => hands[nextSeat(b, start, i)].push(c));

  const board: Board = {
    ...b,
    hands,
    saidUno: b.saidUno.map((v, i) => v && i === seat && calledThisTurn(b, i)),
  };
  const event: EngineEvent = {
    type: "handsShuffled",
    public: { seat, counts: hands.map((h) => h.length) },
    audit: { order: pool.map((c) => c.id), deal: hands.map((h) => h.map((c) => c.id)) },
  };
  const below = state.resolutionStack ?? [];
  const hasCont = below.length > 0 && below[below.length - 1].kind !== "window";
  const stack: readonly ResolutionFrame[] = hasCont
    ? below
    : [...below, { kind: "trigger", event: { type: "card_face_settled", seat, card: b.playedPile[0], dice: 0 } }];
  return deferToStack(state, board, "afterPlay", stack, [...before, event]);
}

/** `shuffleCancel` 窗口的结算。先到先得：一人取消，窗口即关。 */
export function settleShuffleCancel(
  state: GameState,
  action: { seat: number; choice: string; cardIds?: string[]; chosenColor?: Color },
  ctx: Ctx,
): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "shuffleCancel");
  if (!w) return reject(state, "no_window");
  const victim = w.publicContext.seat;

  if (action.choice === PASS) return redistribute(popWindow(state), b, victim, ctx, []);
  if (action.choice !== CANCEL) return reject(state, "bad_choice");

  const cancelCard = action.cardIds?.length === 1
    ? b.hands[action.seat].find((c) => c.id === action.cardIds![0])
    : undefined;
  if (!cancelCard) return reject(state, "not_in_hand");
  if (!isShuffleCard(cancelCard)) return reject(state, "bad_choice");
  if (!action.chosenColor) return reject(state, "color_required");
  if (colorLocked(b, action.seat, action.chosenColor)) return reject(state, "color_locked");

  const placed: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === action.seat ? h.filter((c) => c.id !== cancelCard.id) : h)),
    playedPile: [cancelCard, ...b.playedPile],
    activeColor: action.chosenColor,
    activeFace: null,
    drawnPlayable: null,
  };
  const events: EngineEvent[] = [{
    type: "shuffleCancelled",
    public: { by: action.seat, target: victim, card: cancelCard, color: action.chosenColor },
  }];

  const cfg = resolveConfig(state.config);
  const v = settleEmptyHand(placed, victim, ctx, cfg);

  const win = settleWin(v.board, action.seat, cancelCard);
  if (win)
    return {
      state: commit(state, { ...win.board, punish: undefined, winner: action.seat }, "finished"),
      events: [...events, ...v.events, ...win.events],
    };
  const c = settleEmptyHand(v.board, action.seat, ctx, cfg);
  const all = [...events, ...v.events, ...c.events];

  // 弹出 `shuffleCancel` 并摘掉被取消的出牌触发帧（保留更下层的无关帧或外层窗口）
  const popped = popWindow(state);
  const below = popped.resolutionStack ?? [];
  const topBelow = below[below.length - 1];
  const remaining =
    topBelow &&
    topBelow.kind === "trigger" &&
    (topBelow.event.type === "card_played_pre_settle" || topBelow.event.type === "card_face_settled") &&
    topBelow.event.seat === victim
      ? below.slice(0, -1)
      : below;
  const nextBoard: Board = { ...c.board, ...passTurn(c.board, action.seat) };
  const nextTop = remaining[remaining.length - 1];
  if (nextTop && nextTop.kind !== "window") {
    return deferToStack(withStack(popped, remaining), nextBoard, "turnStart", remaining, all);
  }
  if (nextTop && nextTop.kind === "window") {
    return {
      state: commitExposedWindow(withStack(popped, remaining), nextBoard, "turnStart", remaining, ctx),
      events: all,
    };
  }
  return {
    state: withStack(commit(withStack(popped, remaining), nextBoard, "turnStart"), remaining),
    events: all,
  };
}

/** 取消窗口里的合法动作：每张洗牌牌各一条 + 放弃。 */
export const shuffleCancelActions = (b: Board, seat: number, windowId: string): Action[] => [
  ...b.hands[seat]
    .filter(isShuffleCard)
    .map((c): Action => ({ type: "respond", seat, windowId, choice: CANCEL, cardIds: [c.id] })),
  { type: "respond", seat, windowId, choice: PASS },
];
