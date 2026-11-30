/**
 * 近卫♥6（04 ♥6 / 01-P11/P12 / 02 §7 L6）。
 *
 * 交牌窗口上下文存于栈顶 `handOver` `WindowFrame`（`publicContext: { seat, target, max }`），
 * 不再挂载 `Board.handOver`。
 */
import { pickFromHand, reject, windowIdOf } from "../legal.ts";
import { deferToStack, popWindow } from "../runtime/stack.ts";
import { pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import { HAND_OVER } from "./primitives/draw-modifier.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { DrawProcedure } from "./primitives/draw-modifier.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState, PunishChain } from "../types.ts";

const GIVE = "give";
export const KEEP = "keep";

export function handOverPlan(
  procedures: readonly DrawProcedure[],
  chain: PunishChain,
  b: Board,
  seat: number,
): { target: number; max: number } | null {
  const p = procedures.find((x) => x.procedure === HAND_OVER);
  if (!p) return null;
  if (chain.total < (p.values.L6 ?? 0)) return null;
  const target = chain.initiator;
  if (target === seat) return null;
  const max = Math.min(chain.segments.length * (p.values.give ?? 0), b.hands[seat].length);
  return max > 0 ? { target, max } : null;
}

/** 开交牌窗口：压入 `handOver` `WindowFrame`。 */
export function openHandOver(
  state: GameState,
  b: Board,
  seat: number,
  plan: { target: number; max: number },
  ctx: Ctx,
  before: EngineEvent[] = [],
): ApplyResult {
  const next = pushWindow(
    state,
    b,
    {
      windowType: "handOver",
      actors: [seat],
      defaultChoice: KEEP,
      resume: "turnStart",
      publicContext: { seat, target: plan.target, max: plan.max },
      privateContext: {},
    },
    ctx,
    "afterPlay",
  );
  return {
    state: next,
    events: [
      ...before,
      {
        type: "handOverOpened",
        public: {
          windowId: windowIdOf(next), seat, target: plan.target, max: plan.max,
          deadline: topWindow(next)!.deadline,
        },
      },
    ],
  };
}

/** 交牌窗口的结算。 */
export function settleHandOver(
  state: GameState,
  action: { choice: string; cardIds?: string[] },
  ctx: Ctx,
): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "handOver");
  if (!w) return reject(state, "no_window");
  if (action.choice !== GIVE && action.choice !== KEEP) return reject(state, "bad_choice");
  const { seat, target, max } = w.publicContext;

  if (action.choice === KEEP) return finish(state, b, seat, ctx, [{ type: "handOverKept", public: { seat } }]);

  const picked = pickFromHand(b, seat, action.cardIds ?? [], 1, max);
  if (typeof picked === "string") return reject(state, picked);
  const gone = new Set(picked.map((c) => c.id));
  const moved: Board = {
    ...b,
    hands: b.hands.map((h, i) =>
      i === seat ? h.filter((c) => !gone.has(c.id)) : i === target ? [...h, ...picked] : h,
    ),
  };
  return finish(state, moved, seat, ctx, [
    { type: "cardsHandedOver", public: { seat, target, count: picked.length } },
  ]);
}

const finish = (state: GameState, b: Board, seat: number, _ctx: Ctx, events: EngineEvent[]): ApplyResult => {
  const popped = popWindow(state);
  const below = popped.resolutionStack ?? [];
  const hasCont = below.length > 0 && below[below.length - 1].kind !== "window";
  const stack: readonly ResolutionFrame[] = hasCont
    ? below
    : [...below, { kind: "passTurn", from: seat }];
  return deferToStack(popped, b, "afterPlay", stack, events);
};

export const handOverActions = (seat: number, windowId: string) => [
  { type: "respond" as const, seat, windowId, choice: GIVE, cardIds: [] },
  { type: "respond" as const, seat, windowId, choice: KEEP },
];
