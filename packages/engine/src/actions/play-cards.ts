import { resolveConfig } from "../config.ts";
import { colorLocked, isNumberCard, isWild, playableFor, reject } from "../legal.ts";
import { deferToStack, topWindow } from "../runtime/stack.ts";
import { runResolutionStack } from "../runtime/stepper.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { liveDef } from "../skills/live.ts";
import { multiPlayAllowed, overridesCardValue, valueOverrideFor } from "../skills/primitives/playability.ts";
import { liftSeal } from "./bloodthorn.ts";
import { punishDiceFor } from "./dice.ts";
import { canStack, extendChain, punishFace } from "./punish.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillBehavior } from "../skills/types.ts";
import type {
  ApplyResult, Board, Card, Color, Ctx, EngineEvent, Face, GameState, ShuffleChoice,
} from "../types.ts";

export { settleEmptyHand, settleWin } from "./endgame.ts";

/** `playCards.modifiers` 接受的出牌修饰行为白名单。 */
export const PLAY_MODIFIERS: ReadonlySet<SkillBehavior> = new Set<SkillBehavior>([
  "card_value_boost",
  "assault_dice",
]);

/** 打完之后下家要跟的目标。`face: null` = 跟牌堆顶那张的牌面（单张出牌一律如此）。 */
interface Follow { color: Color | null; face: Face | null }

export function playCards(
  state: GameState,
  action: {
    seat: number;
    cardIds: string[];
    chosenColor?: Color;
    mode?: ShuffleChoice;
    modifiers?: SkillBehavior[];
  },
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const b = state.board;
  if (!b) return reject(state, "not_started");
  if (topWindow(state)) return reject(state, "pending_window");
  if (state.phase !== "turnStart" && state.phase !== "play") return reject(state, "wrong_phase");
  if (action.seat !== b.currentSeat) return reject(state, "not_your_turn");

  if (action.modifiers !== undefined) {
    if (
      !Array.isArray(action.modifiers) ||
      !action.modifiers.every((m) => typeof m === "string" && PLAY_MODIFIERS.has(m)) ||
      new Set(action.modifiers).size !== action.modifiers.length
    )
      return reject(state, "bad_modifiers");
  }
  const mods = action.modifiers ?? [];
  const wantBoost = mods.includes("card_value_boost");
  const wantAssault = mods.includes("assault_dice");

  const hand = b.hands[action.seat];
  const cards = action.cardIds.map((id) => hand.find((c) => c.id === id));
  if (cards.some((c) => !c) || new Set(action.cardIds).size !== cards.length) return reject(state, "not_in_hand");
  if (action.mode && !(cards.length === 1 && cards[0]!.face === "shuffle"))
    return reject(state, "shuffle_choice_not_allowed");
  if (cards.length !== 1) return playParallel(state, b, action, cards as Card[], wantBoost, wantAssault, ctx, data);

  const card = cards[0]!;
  if (b.drawnPlayable && b.drawnPlayable.id !== card.id) return reject(state, "must_play_drawn_or_end");
  if (b.punish && !canStack(card, b.punish)) return reject(state, "must_stack");
  if (!isWild(card) && action.chosenColor) return reject(state, "color_not_allowed");
  if (isWild(card) && !action.chosenColor) return reject(state, "color_required");
  if (isWild(card) && colorLocked(b, action.seat, action.chosenColor)) return reject(state, "color_locked");
  if (card.face === "shuffle" && !action.mode) return reject(state, "shuffle_choice_required");

  const lift = punishFace(card) && !b.punish ? liftSeal(b, action.seat) : null;
  const board = lift?.board ?? b;
  const before = lift?.events ?? [];

  if (wantAssault && !(punishFace(card) && assaultDice(board, action.seat, data) > 0))
    return reject(state, "assault_unavailable");

  const follow: Follow = { color: action.chosenColor ?? card.color, face: null };
  if (playableFor(board, action.seat, card)) {
    if (wantBoost && !liveDef(board, action.seat, data, { mode: "active" })?.effects?.some(overridesCardValue))
      return reject(state, "modifier_unavailable");
    return resolvePlay(state, board, action, card, follow, wantAssault, ctx, before, data);
  }

  const used = wantBoost ? useValueOverride(board, action.seat, card, data) : null;
  if (!used) return reject(state, "illegal_card");
  if ("rejected" in used) return reject(state, used.rejected);
  return resolvePlay(state, used.board, action, card, follow, wantAssault, ctx, [...before, ...used.events], data);
}

/** 并列♥4：一次打出 2 / 4 / 6 张。 */
function playParallel(
  state: GameState,
  b: Board,
  action: { seat: number; chosenColor?: Color },
  cards: Card[],
  wantBoost: boolean,
  wantAssault: boolean,
  ctx: Ctx,
  data: SkillData,
): ApplyResult {
  if (b.drawnPlayable) return reject(state, "must_play_drawn_or_end");
  if (b.punish) return reject(state, "must_stack");
  if (wantAssault) return reject(state, "assault_unavailable");
  if (wantBoost) return reject(state, "illegal_card");
  if (!multiPlayAllowed(b, action.seat, data))
    return reject(state, "single_card_only");
  if (action.chosenColor && cards.length !== 4) return reject(state, "color_not_allowed");

  const follow = parallelShape(cards, action.chosenColor);
  if (!follow) return reject(state, "bad_shape");
  if (!follow.color) return reject(state, "color_required");
  if (!playableFor(b, action.seat, cards[0]))
    return reject(state, "illegal_card");
  return placeParallel(state, b, action.seat, cards, follow, ctx, action.chosenColor, data);
}

/** 并列整组落地（04 ♥4 的 2026-08-02 改判）：统一经 `card_played_pre_settle` 触发总线收尾。 */
export function placeParallel(
  state: GameState,
  b: Board,
  seat: number,
  cards: Card[],
  follow: Follow,
  ctx: Ctx,
  chosenColor?: Color,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const ids = new Set(cards.map((c) => c.id));
  const board: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === seat ? h.filter((c) => !ids.has(c.id)) : h)),
    playedPile: [...[...cards].reverse(), ...b.playedPile],
    activeColor: follow.color,
    activeFace: follow.face,
    drawnPlayable: null,
  };
  const events: EngineEvent[] = [playedEvent(seat, cards, chosenColor)];
  const frame: ResolutionFrame = {
    kind: "trigger",
    event: {
      type: "card_played_pre_settle",
      seat,
      cards,
      isParallel: true,
      dice: 0,
      ...(chosenColor ? { chosenColor } : {}),
    },
  };
  return runResolutionStack(
    deferToStack(state, board, "afterPlay", [...(state.resolutionStack ?? []), frame], events),
    ctx,
    data,
  );
}

const playedEvent = (seat: number, cards: Card[], chosenColor?: Color): EngineEvent => ({
  type: "cardPlayed",
  public: { seat, cards, chosenColor: chosenColor ?? null },
});

function parallelShape(cards: Card[], chosenColor?: Color): Follow | null {
  if (!cards.every(isNumberCard)) return null;
  const sameFace = cards.every((c) => c.face === cards[0].face);
  const sameColor = cards.every((c) => c.color === cards[0].color);
  if (cards.length === 2 && sameFace && sameColor) return { color: cards[0].color, face: cards[0].face };
  if (cards.length === 4 && sameFace) return { color: chosenColor ?? null, face: cards[0].face };
  if (cards.length === 6 && sameColor)
    return { color: cards[0].color, face: cards.reduce((m, c) => (Number(c.face) > Number(m.face) ? c : m)).face };
  return null;
}

const assaultDice = (b: Board, seat: number, data: SkillData) => punishDiceFor(b, seat, data);

function useValueOverride(
  b: Board,
  seat: number,
  card: Card,
  data: SkillData,
): { board: Board; events: EngineEvent[] } | { rejected: string } | null {
  const id = b.skills[seat];
  const ov = valueOverrideFor(b, seat, card, data);
  if (!ov || String(ov.value) !== (b.activeFace ?? b.playedPile[0].face)) return null;

  if (!ov.effect.stacks_with_turn_limit) return { board: b, events: [] };
  if (b.activatedThisTurn[seat]) return { rejected: "already_activated" };
  return {
    board: { ...b, activatedThisTurn: b.activatedThisTurn.map((x, i) => (i === seat ? true : x)) },
    events: [{ type: "skillActivated", public: { seat, skillId: id, effectKey: ov.effect.key } }],
  };
}

/** 单张出牌的结算：落地牌面后推入 `card_played_pre_settle` 触发帧，交由触发总线统一派发。 */
function resolvePlay(
  state: GameState,
  b: Board,
  action: { seat: number; chosenColor?: Color; mode?: ShuffleChoice },
  card: Card,
  follow: Follow,
  wantAssault: boolean,
  ctx: Ctx,
  before: EngineEvent[] = [],
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const { seat, chosenColor } = action;
  const hands = b.hands.map((h, i) => (i === seat ? h.filter((c) => c.id !== card.id) : h));
  const face = punishFace(card);
  const dice = face && wantAssault ? assaultDice(b, seat, data) : 0;
  const played: Board = {
    ...b,
    hands,
    playedPile: [card, ...b.playedPile],
    activeColor: follow.color,
    activeFace: follow.face,
    direction: card.face === "rev" ? ((b.direction * -1) as 1 | -1) : b.direction,
    drawnPlayable: null,
    punish: face && !dice ? extendChain(b.punish, seat, face, follow.color, undefined, resolveConfig(state.config)) : b.punish,
  };
  const events: EngineEvent[] = [...before, playedEvent(seat, [card], chosenColor)];
  const frame: ResolutionFrame = {
    kind: "trigger",
    event: {
      type: "card_played_pre_settle",
      seat,
      cards: [card],
      isParallel: false,
      dice,
      ...(chosenColor ? { chosenColor } : {}),
      ...(action.mode ? { mode: action.mode } : {}),
    },
  };
  return runResolutionStack(
    deferToStack(state, played, "afterPlay", [...(state.resolutionStack ?? []), frame], events),
    ctx,
    data,
  );
}
