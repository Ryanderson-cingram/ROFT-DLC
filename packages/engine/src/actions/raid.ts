/**
 * 劫营♦10（04 ♦10 / 01-G5 / 03 glossary / 06-Q34 / 06-Q56）。
 *
 * 挂起上下文统一存于栈顶 `interrupt` `WindowFrame`（`publicContext: { seat, cards, isParallel }`、
 * `privateContext: { dice }`），彻底消除原 `Board.parallelPending` 与 `Board.playPending`。
 */
import { resolveConfig } from "../config.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { commit, isNumberCard, passTurn, reject, windowIdOf } from "../legal.ts";
import { deferToStack, popWindow, withStack } from "../runtime/stack.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { commitExposedWindow, pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect } from "../skills/types.ts";
import type { Action, ApplyResult, Board, Card, Ctx, EngineEvent, GameState } from "../types.ts";

export const RAID = "raid";
export const PASS = "pass";

export const isRaid = (e: SkillEffect) => e.behavior === "raid_interrupt";

function raidEffect(b: Board, seat: number, data: SkillData): SkillEffect | undefined {
  return liveDef(b, seat, data)?.effects?.find(isRaid);
}

const canRaid = (c: Card, top: Card) =>
  isNumberCard(c) && c.color === top.color && c.face === top.face;

const canRaidAny = (c: Card, tops: Card[]) => tops.some((t) => canRaid(c, t));

/** `seat` 手中是否有牌可以打断刚落地的 `tops`（供 `TRIGGER_REGISTRY` 的 `raid_interrupt` 绑定调用）。 */
export const canSeatRaid = (b: Board, seat: number, tops: Card[]): boolean =>
  b.hands[seat].some((c) => canRaidAny(c, tops));

export function raidActors(b: Board, seat: number, tops: Card[], data: SkillData = SKILL_DATA): number[] {
  return b.hands.flatMap((h, i) =>
    i !== seat && raidEffect(b, i, data) && h.some((c) => canRaidAny(c, tops)) ? [i] : [],
  );
}

/** 由出牌路径在一张牌或一组并列牌落地、且确实有人截得动时调用。 */
export function openRaidWindow(
  state: GameState,
  board: Board,
  seat: number,
  actors: number[],
  cards: Card[],
  isParallel: boolean,
  dice: number,
  ctx: Ctx,
  before: EngineEvent[],
): ApplyResult {
  const next = pushWindow(
    state,
    board,
    {
      windowType: "interrupt",
      actors,
      defaultChoice: PASS,
      resume: "turnStart",
      publicContext: { seat, cards, isParallel },
      privateContext: { dice },
    },
    ctx,
    "afterPlay",
  );
  return {
    state: next,
    events: [
      ...before,
      {
        type: "raidWindowOpened",
        public: { windowId: windowIdOf(next), actors, seat, cards, deadline: topWindow(next)!.deadline },
      },
    ],
  };
}

/** 窗口结算：`pass`（含超时）= 弹出窗口继续原出牌续跑；`raid` = 打断并取消原出牌续跑。 */
export function settleRaid(
  state: GameState,
  action: { seat: number; choice: string; cardIds?: string[] },
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "interrupt");
  if (!w) return reject(state, "no_window");
  const { seat: victim, cards, isParallel } = w.publicContext;
  const { dice } = w.privateContext;

  if (action.choice === PASS) {
    const passed: EngineEvent[] = [{ type: "raidPassed", public: { seat: action.seat } }];
    const popped = popWindow(state);
    const below = popped.resolutionStack ?? [];
    const hasCont = below.length > 0 && below[below.length - 1].kind !== "window";
    const stack: readonly ResolutionFrame[] = hasCont
      ? below
      : [
          ...below,
          isParallel
            ? { kind: "passTurn", from: victim }
            : {
                kind: "trigger",
                event: { type: "card_face_settled", seat: victim, card: cards[0] ?? b.playedPile[0], dice },
              },
        ];
    return deferToStack(popped, b, "afterPlay", stack, passed);
  }
  if (action.choice !== RAID) return reject(state, "bad_choice");

  const e = raidEffect(b, action.seat, data);
  if (!e) return reject(state, "skill_unavailable");
  const played = action.cardIds?.length === 1
    ? b.hands[action.seat].find((c) => c.id === action.cardIds![0])
    : undefined;
  if (!played) return reject(state, "not_in_hand");
  if (!canRaidAny(played, cards)) return reject(state, "bad_choice");

  const interrupted: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === action.seat ? h.filter((c) => c.id !== played.id) : h)),
    playedPile: [played, ...b.playedPile],
    activeColor: played.color,
    activeFace: null,
    drawnPlayable: null,
  };
  if (interrupted.hands[action.seat].length === 0 && isNumberCard(played)) {
    return {
      state: commit(state, { ...interrupted, punish: undefined, winner: action.seat }, "finished"),
      events: [{ type: "raided", public: { by: action.seat, target: victim, card: played, voided: 0, won: true } }],
    };
  }
  const cfg = resolveConfig(state.config);
  const r = drawCards(
    interrupted,
    { kind: "skill", base: paramsOfEffect(e).counts.draws ?? 0, seat: victim, initiator: action.seat },
    ctx.rng,
    [],
    cfg,
  );
  const drawn: Board = { ...r.board, hands: giveTo(r.board, victim, r.drawn) };
  const passed = passTurn(drawn, action.seat);
  const board: Board = {
    ...drawn,
    ...passed,
    activatedThisTurn: passed.activatedThisTurn.map((v, i) => (i === action.seat ? true : v)),
  };
  // 弹出 `interrupt` 窗口并摘掉被劫营作废的那条原出牌续跑帧（保留更下层的无关帧或外层窗口）
  const popped = popWindow(state);
  const below = popped.resolutionStack ?? [];
  const topBelow = below[below.length - 1];
  const remaining =
    topBelow &&
    ((topBelow.kind === "trigger" &&
      topBelow.event.type === "card_played_pre_settle" &&
      topBelow.event.seat === victim) ||
      (topBelow.kind === "passTurn" && topBelow.from === victim))
      ? below.slice(0, -1)
      : below;
  const events: EngineEvent[] = [
    { type: "raided", public: { by: action.seat, target: victim, card: played, voided: 0, won: false } },
    ...drawEvents(victim, r.drawn, r.reshuffledOrder),
  ];
  const nextTop = remaining[remaining.length - 1];
  if (nextTop && nextTop.kind !== "window") {
    return deferToStack(withStack(popped, remaining), board, "turnStart", remaining, events);
  }
  if (nextTop && nextTop.kind === "window") {
    return {
      state: commitExposedWindow(withStack(popped, remaining), board, "turnStart", remaining, ctx),
      events,
    };
  }
  return {
    state: withStack(commit(withStack(popped, remaining), board, "turnStart"), remaining),
    events,
  };
}

/** 打断窗口里的合法动作：每张截得动的牌各一条，外加放弃。 */
export function raidActions(state: GameState, seat: number, windowId: string): Action[] {
  const b = state.board!;
  const w = topWindowOf(state, "interrupt");
  const tops = w?.publicContext.cards ?? [b.playedPile[0]];
  return [
    ...b.hands[seat]
      .filter((c) => canRaidAny(c, tops))
      .map((c): Action => ({ type: "respond", seat, windowId, choice: RAID, cardIds: [c.id] })),
    { type: "respond", seat, windowId, choice: PASS },
  ];
}
