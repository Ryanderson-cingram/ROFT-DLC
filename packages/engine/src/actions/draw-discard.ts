/**
 * 摸 N 弃 N（03 §2，规则制定人 2026-08-02）——**一个窗口**：
 * 一次摸满 N 张，再从**摸完之后的整副手牌**里挑 N 张弃掉，不是 N 个「摸 1 弃 1」。
 *
 * 所有中间态（`picks` / `drawnIds` / `req` / `resume`）统一存放在栈顶 `drawDiscard` /
 * `drawOffer` `WindowFrame` 中，按公私面显式隔离。
 */
import { resolveConfig } from "../config.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { pickFromHand, reject, windowIdOf } from "../legal.ts";
import { deferToStack, popWindow, withStack } from "../runtime/stack.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { mayDeclineDraw } from "../skills/gift.ts";
import { pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { DrawModifier, DrawRequest } from "../skills/primitives/draw-modifier.ts";
import type {
  ApplyResult, Board, Ctx, DrawDiscardResume, EngineEvent, GameState,
} from "../types.ts";

/** 正常提交：要弃的那几张走 `cardIds`。 */
export const DISCARD = "discard";
/** 超时弃哪几张——哨兵而不是牌 id，避免向公开窗口泄露刚摸到的牌。 */
const DISCARD_DRAWN = "drawn";

/** 栈顶是否已有外层流程压好的非窗口续跑帧（如 `trigger` / `punishL6Procedure` / `passTurn`）。 */
const hasContinuationOnTop = (state: GameState): boolean => {
  const stack = state.resolutionStack;
  return !!stack && stack.length > 0 && stack[stack.length - 1].kind !== "window";
};

/**
 * 解析摸弃窗口结束后的结算栈：若栈顶已有外层非窗口续跑帧则原样沿用；
 * 否则在现有栈（可能含外层 `WindowFrame`）之上压入 `drawDiscardResume` 帧交由 `stepper` 推进。
 */
const resumeStackOf = (
  state: GameState,
  seat: number,
  resume: DrawDiscardResume,
): readonly ResolutionFrame[] =>
  hasContinuationOnTop(state)
    ? state.resolutionStack!
    : [...(state.resolutionStack ?? []), { kind: "drawDiscardResume", seat, resume }];

/**
 * 摸 N 张、把牌给他、开弃牌窗口。回合还没移交——`resume` 指定弃完之后接着跑哪条流程。
 */
export function openDrawDiscard(
  state: GameState,
  b: Board,
  seat: number,
  req: DrawRequest,
  resume: DrawDiscardResume,
  ctx: Ctx,
  before: EngineEvent[] = [],
  data: SkillData = SKILL_DATA,
  mods: readonly DrawModifier[] = [],
): ApplyResult {
  const withResume = withStack(state, resumeStackOf(state, seat, resume));
  if (mayDeclineDraw(b, seat, req, data)) return openDrawOffer(withResume, b, seat, req, resume, ctx, before);
  return drawAndDiscard(withResume, b, seat, req, resume, ctx, before, data, mods);
}

/** 真的摸、真的开弃牌窗口。「要不要」那一步已经问过（或不必问）才走到这里。 */
function drawAndDiscard(
  state: GameState,
  b: Board,
  seat: number,
  req: DrawRequest,
  resume: DrawDiscardResume,
  ctx: Ctx,
  before: EngineEvent[] = [],
  data: SkillData = SKILL_DATA,
  mods: readonly DrawModifier[] = [],
): ApplyResult {
  const cfg = resolveConfig(state.config);
  const r = drawCards(b, req, ctx.rng, mods, cfg);
  const drawn: Board = { ...r.board, hands: giveTo(r.board, seat, r.drawn) };
  const events = [...before, ...drawEvents(seat, r.drawn, r.reshuffledOrder, r.resolution.replacedBy)];
  const stack = resumeStackOf(state, seat, resume);

  const picks = Math.min(req.base, r.drawn.length);
  if (picks === 0) return deferToStack(state, drawn, "afterPlay", stack, events);

  const next = pushWindow(
    withStack(state, stack),
    drawn,
    {
      windowType: "drawDiscard",
      actors: [seat],
      defaultChoice: DISCARD_DRAWN,
      resume: "turnStart",
      publicContext: { seat, picks },
      privateContext: { drawnIds: r.drawn.map((c) => c.id), resume },
    },
    ctx,
    "afterPlay",
    cfg,
  );
  return {
    state: next,
    events: [
      ...events,
      {
        type: "drawDiscardOpened",
        public: { windowId: windowIdOf(next), seat, picks, deadline: topWindow(next)!.deadline },
      },
    ],
  };
}

/**
 * 弃牌窗口的结算。由 `windows/registry.ts` 在通用校验之后转来。
 * 正常提交：`choice: "discard"` + `cardIds` 恰好 `picks` 张；超时：哨兵 `"drawn"`。
 */
export function settleDrawDiscard(
  state: GameState,
  action: { choice: string; cardIds?: string[] },
  _ctx: Ctx,
): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "drawDiscard");
  if (!w) return reject(state, "no_window");
  const { seat, picks } = w.publicContext;
  const { drawnIds, resume } = w.privateContext;
  if (action.choice !== DISCARD && action.choice !== DISCARD_DRAWN) return reject(state, "bad_choice");

  const ids = action.choice === DISCARD_DRAWN ? drawnIds.slice(0, picks) : (action.cardIds ?? []);
  const picked = pickFromHand(b, seat, ids, picks, picks);
  if (typeof picked === "string") return reject(state, picked);
  const cards = picked;

  const gone = new Set(ids);
  const discarded: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === seat ? h.filter((c) => !gone.has(c.id)) : h)),
    discardPile: [...b.discardPile, ...cards],
  };
  const popped = popWindow(state);
  return deferToStack(
    popped,
    discarded,
    "afterPlay",
    resumeStackOf(popped, seat, resume),
    [{ type: "cardsDiscarded", public: { seat, cards } }],
  );
}

/** 窗口里的合法动作：**一条模板**。 */
export const drawDiscardActions = (seat: number, windowId: string) => [
  { type: "respond" as const, seat, windowId, choice: DISCARD, cardIds: [] },
];

// ────────────────────────────────────── 「要不要这次摸 N 弃 N」的窗口

const TAKE = "take";
/** 不要。超时也走它——两条规则的默认都是「不打扰牌桌」。 */
const DECLINE = "decline";

export function openDrawOffer(
  state: GameState,
  b: Board,
  seat: number,
  req: DrawRequest,
  resume: DrawDiscardResume,
  ctx: Ctx,
  before: EngineEvent[] = [],
): ApplyResult {
  const stack = resumeStackOf(state, seat, resume);
  const next = pushWindow(
    withStack(state, stack),
    b,
    {
      windowType: "drawOffer",
      actors: [seat],
      defaultChoice: DECLINE,
      resume: "play",
      publicContext: { seat, picks: req.base },
      privateContext: { req, resume },
    },
    ctx,
    "afterPlay",
  );
  return {
    state: next,
    events: [
      ...before,
      {
        type: "drawOfferOpened",
        public: { windowId: windowIdOf(next), seat, picks: req.base, deadline: topWindow(next)!.deadline },
      },
    ],
  };
}

/** 结算「要不要」。要 → 照常摸 N 弃 N；不要 → 一张不摸，交由结算栈跑收场。 */
export function settleDrawOffer(state: GameState, action: { choice: string }, ctx: Ctx): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "drawOffer");
  if (!w) return reject(state, "no_window");
  if (action.choice !== TAKE && action.choice !== DECLINE) return reject(state, "bad_choice");
  const { seat } = w.publicContext;
  const { req, resume } = w.privateContext;
  const popped = popWindow(state);
  const stack = resumeStackOf(popped, seat, resume);

  if (action.choice === DECLINE) {
    return deferToStack(popped, b, "afterPlay", stack, [{ type: "drawOfferDeclined", public: { seat } }]);
  }
  return drawAndDiscard(withStack(popped, stack), b, seat, req, resume, ctx, [], SKILL_DATA);
}

/** 窗口里的两条动作：要 / 不要。 */
export const drawOfferActions = (seat: number, windowId: string) => [
  { type: "respond" as const, seat, windowId, choice: TAKE },
  { type: "respond" as const, seat, windowId, choice: DECLINE },
];
