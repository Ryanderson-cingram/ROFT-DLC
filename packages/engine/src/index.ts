import { resolveConfig } from "./config.ts";
import { punishDiceFor } from "./actions/dice.ts";
import { drawCard, drawCards, drawEvents, endTurn, giveTo } from "./actions/draw.ts";
import { mayDeclineDraw } from "./skills/gift.ts";
import { revealAllowedOutOfTurn, revealConditionsMet } from "./skills/reveal.ts";
import { callUno, catchable, catchLands, catchUno } from "./actions/uno.ts";
import { PLAY_MODIFIERS, playCards } from "./actions/play-cards.ts";
import { canStack, punishFace } from "./actions/punish.ts";
import { SHUFFLE_CHOICES } from "./actions/shuffle-card.ts";
import { activateSkill, isActivatableEffect, revealSkill } from "./actions/skill.ts";
import { startGame } from "./actions/start-game.ts";
import { calledThisTurn, reject, stalemate, turnPassed, windowIdOf } from "./legal.ts";
import { canPayEffectCost } from "./queries/cost.ts";
import { queryColorLock, queryHandPlayability } from "./queries/playability.ts";
import { clearStack, topWindow } from "./runtime/stack.ts";
import { dispatchTurnEndTriggers } from "./runtime/stepper.ts";
import { SKILL_DATA } from "./skills/data.ts";
import { handlerFor } from "./skills/handlers.ts";
import { liveDef } from "./skills/live.ts";
import { multiPlayAllowed } from "./skills/primitives/playability.ts";
import { isSkillSealed } from "./skills/primitives/suppression.ts";
import { winnersOf } from "./skills/victory.ts";
import {
  claimWindowTimeout, projectActiveWindow, respondWindow, windowLegalActions,
} from "./windows/registry.ts";
import type { EngineConfig } from "./config.ts";
import type { Action, ApplyResult, Card, ClientSnapshot, Ctx, GameState, RolledDice } from "./types.ts";

export * from "./types.ts";
export { DEFAULT_ENGINE_CONFIG, resolveConfig } from "./config.ts";
export type { ColoredFace, DeepPartial, EngineConfig } from "./config.ts";
export { PLAY_MODIFIERS } from "./actions/play-cards.ts";
export { PUNISH_RESPONSE_PLUGINS } from "./actions/punish-plugins.ts";
export type { PunishResponsePlugin } from "./actions/punish-plugins.ts";
export {
  closeTopWindow, commitExposedWindow, freezeTopWindowId, popWindow, pushWindow, replaceTopWindow, topWindow, topWindowOf,
} from "./windows/helpers.ts";
export type { WindowFrameSpec } from "./windows/helpers.ts";
export { projectActiveWindow, WINDOW_REGISTRY } from "./windows/registry.ts";
export type {
  ProjectedWindow, WindowFrame, WindowFrameOf, WindowHandler, WindowSemantics, WindowType,
} from "./windows/types.ts";
export { BEHAVIOR_PRECONDITIONS, canPayEffectCost } from "./queries/cost.ts";
export { queryCardPlayability, queryColorLock, queryHandPlayability, queryPlayability } from "./queries/playability.ts";
export type { ColorLock, ColorLockKind, PlayabilityQuery } from "./queries/playability.ts";
export { PRIORITY_TIERS, priorityOfEffect } from "./skills/primitives/draw-modifier.ts";
export type { PriorityTier } from "./skills/primitives/draw-modifier.ts";
export { isStatusId, STATUS_IDS, STATUS_REGISTRY } from "./skills/primitives/status-registry.ts";
export type {
  StatusExclusiveGroup, StatusExpiry, StatusId, StatusInstance, StatusLiftTrigger, StatusSpec,
} from "./skills/primitives/status-registry.ts";
export {
  applyStatusGrant, canGrantStatus, getStatus, grantStatus, hasStatus, liftStatusesOnTrigger,
  RAINBOW, removeStatus, SEALED, statusIdsOf, statusSourceOf, statusTargetsBy,
} from "./skills/primitives/statuses.ts";
export type { GrantStatusOptions, GrantStatusResult, LiftStatusesResult } from "./skills/primitives/statuses.ts";
import { COLORS } from "./deck.ts";
export { buildDeck, shuffle } from "./deck.ts";
export { isPlayable, windowIdOf } from "./legal.ts";
export { cardLabel, CHOICE_LABEL, choiceLabel, colorLabel, faceLabel } from "./label.ts";
export { resolveWinners, VICTORY_RESOLVERS, winnersOf } from "./skills/victory.ts";
export type { VictoryResolver } from "./skills/victory.ts";
export { skills as loadedSkills } from "./skills/registry.ts";
export { DICE_RESUME_HANDLERS, L6_PROCEDURE_HANDLERS } from "./runtime/continuations.ts";
export { dispatchTurnEndTriggers, runResolutionStack } from "./runtime/stepper.ts";
export {
  bindingsFor, collectBehaviorActors, executeTriggerFrame, TRIGGER_REGISTRY,
} from "./runtime/triggers.ts";
export type {
  BehaviorScope, TriggerActor, TriggerBinding, TriggerContext, TriggerResult, TriggerStepOutcome,
} from "./runtime/triggers.ts";

/** 标记上限表（标记名 → 上限），来自各技能定义的 `mark_cap`（04 围栏块 / 02 §6）。 */
const MARKS_CAP: Readonly<Record<string, number>> = Object.fromEntries(
  [...SKILL_DATA.byId.values()].flatMap((d) => (d.effects ?? []).flatMap((e) => Object.entries(e.mark_cap ?? {}))),
);
const marksCap = () => MARKS_CAP;

const cardIdList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const seatNo = (v: unknown, n: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < n;

/** 信任边界：只管形状与值域，永不抛异常。 */
function malformed(state: GameState, action: Action): string | null {
  if (!seatNo(action.seat, state.seats.length)) return "invalid_seat";
  switch (action.type) {
    case "playCards":
      if (!cardIdList(action.cardIds)) return "bad_card_ids";
      if (action.chosenColor !== undefined && !COLORS.includes(action.chosenColor)) return "bad_color";
      if (action.mode !== undefined && !SHUFFLE_CHOICES.includes(action.mode))
        return "bad_shuffle_choice";
      if (action.modifiers !== undefined) {
        if (
          !Array.isArray(action.modifiers) ||
          !action.modifiers.every((m) => typeof m === "string" && PLAY_MODIFIERS.has(m)) ||
          new Set(action.modifiers).size !== action.modifiers.length
        )
          return "bad_modifiers";
      }
      return null;
    case "catchUno":
      return seatNo(action.target, state.seats.length) ? null : "bad_target";
    case "respond":
      if (typeof action.windowId !== "string") return "stale_window";
      if (typeof action.choice !== "string") return "bad_choice";
      if (action.chosenColor !== undefined && !COLORS.includes(action.chosenColor)) return "bad_color";
      return action.cardIds === undefined || cardIdList(action.cardIds) ? null : "bad_card_ids";
    case "claimTimeout":
      return typeof action.windowId === "string" ? null : "stale_window";
    case "activateSkill":
      if (typeof action.effectKey !== "string") return "unknown_effect";
      if (action.target !== undefined && !seatNo(action.target, state.seats.length)) return "bad_target";
      if (action.cardIds !== undefined && !cardIdList(action.cardIds)) return "bad_card_ids";
      if (action.declared !== undefined) {
        const d = action.declared as unknown;
        if (
          typeof d !== "object" ||
          d === null ||
          Array.isArray(d) ||
          typeof (d as Record<string, unknown>).color !== "string" ||
          typeof (d as Record<string, unknown>).face !== "string"
        )
          return "bad_declaration";
      }
      return null;
    default:
      return null;
  }
}

/** 收场：U8 的平局判定 + 终局事件 `gameEnded`。 */
function settleEnd(before: GameState, r: ApplyResult, cfg: EngineConfig): ApplyResult {
  if (r.rejected) return r;
  let { state, events } = r;
  const handedOff = !before.board || (state.board !== undefined && turnPassed(before.board, state.board));
  if (
    state.phase === "turnStart" &&
    !topWindow(state) &&
    state.board &&
    handedOff &&
    stalemate(state.board, cfg)
  )
    state = clearStack({ ...state, phase: "finished" });
  if (state.phase === "finished" && before.phase !== "finished") {
    const winners = winnersOf(state.board);
    events = [...events, {
      type: "gameEnded",
      public: winners.length === 0
        ? { reason: "deck_exhausted" }
        : { winner: winners[0], winners },
    }];
  }
  return state === r.state && events === r.events ? r : { ...r, state, events };
}

/** U6 交回合结算：本回合喊过、但交回合那一刻手牌不是 1 张 → 罚摸 `cfg.cards.unoMiscallDraw`。 */
function settleUnoCall(before: GameState, r: ApplyResult, ctx: Ctx, cfg: EngineConfig): ApplyResult {
  const b0 = before.board;
  const b1 = r.state.board;
  if (r.rejected || !b0 || !b1) return r;
  const seat = b0.currentSeat;
  if (!turnPassed(b0, b1)) return r;
  if (!calledThisTurn(b0, seat) || b1.hands[seat].length === 1) return r;

  const { board, drawn, reshuffledOrder } = drawCards(
    b1,
    { kind: "rule", base: cfg.cards.unoMiscallDraw, seat, reason: "unoPenalty" },
    ctx.rng,
    [],
    cfg,
  );
  if (drawn.length === 0) return r;
  return {
    ...r,
    state: { ...r.state, board: { ...board, hands: giveTo(board, seat, drawn) } },
    events: [...r.events, { type: "unoMiscalled", public: { seat } }, ...drawEvents(seat, drawn, reshuffledOrder)],
  };
}

/** U7b 交回合后的补喊宽限：只保护刚交出回合的那个座位 = 动作之前的 `currentSeat`。 */
function settleUnoGrace(before: GameState, r: ApplyResult, ctx: Ctx, cfg: EngineConfig): ApplyResult {
  const b0 = before.board;
  const b1 = r.state.board;
  if (r.rejected || !b0 || !b1 || !turnPassed(b0, b1)) return r;
  const unoGrace = { seat: b0.currentSeat, until: new Date(Date.parse(ctx.now) + cfg.timers.unoGraceMs).toISOString() };
  return { ...r, state: { ...r.state, board: { ...b1, unoGrace } } };
}

export function applyAction(state: GameState, action: Action, ctx: Ctx): ApplyResult {
  const bad = action && typeof action === "object" ? malformed(state, action) : "unknown_action";
  if (bad) return { state, events: [], rejected: { reason: bad } };
  const cfg = resolveConfig(state.config);
  return recordDice(
    action,
    settleEnd(
      state,
      settleUnoCall(
        state,
        settleUnoGrace(state, dispatchTurnEndTriggers(state, dispatch(state, action, ctx), ctx), ctx, cfg),
        ctx,
        cfg,
      ),
      cfg,
    ),
  );
}

/** 牌桌上的骰子：把这一批事件里最后一次掷骰记到 `state.lastDice`，这一批没掷就清掉。 */
function recordDice(action: Action, r: ApplyResult): ApplyResult {
  if (r.rejected) return r;
  if (action.type === "callUno" || action.type === "catchUno") return r;
  const rolled = r.events.filter((e) => e.type === "diceRolled").at(-1)?.public as RolledDice | undefined;
  const { lastDice: stale, ...state } = r.state;
  if (!rolled && !stale) return r;
  if (!rolled) return { ...r, state };
  const { seat, reason, values, target, skillId, sides } = rolled;
  const lastDice: RolledDice = {
    seat,
    reason,
    values,
    ...(skillId ? { skillId } : {}),
    ...(Array.isArray(sides) && sides.length > 0 ? { sides } : {}),
    ...(target === undefined ? {} : { target }),
    rolledAt: r.state.version,
  };
  return { ...r, state: { ...state, lastDice } };
}

function dispatch(state: GameState, action: Action, ctx: Ctx): ApplyResult {
  if (state.phase === "finished") return reject(state, "wrong_phase");
  switch (action.type) {
    case "startGame":
      return startGame(state, ctx);
    case "playCards":
      return playCards(state, action, ctx);
    case "drawCard":
      return drawCard(state, action.seat, ctx);
    case "endTurn":
      return endTurn(state, action.seat, ctx);
    case "respond":
      return respondWindow(state, action, ctx);
    case "claimTimeout":
      return claimWindowTimeout(state, action, ctx);
    case "callUno":
      return callUno(state, action.seat, ctx);
    case "catchUno":
      return catchUno(state, action, ctx);
    case "revealSkill":
      return revealSkill(state, action.seat, ctx);
    case "activateSkill":
      return activateSkill(state, action, ctx);
    default:
      return { state, events: [], rejected: { reason: "unknown_action" } };
  }
}

/** 这个座位此刻能做的事。客户端的「可打高亮」一律来自这里，不许自己判合法性。 */
export function legalActions(state: GameState, seat: number): Action[] {
  const b = state.board;
  if (!b || state.phase === "finished") return [];

  const cfg = resolveConfig(state.config);
  const unoActions: Action[] = [];
  if (state.phase !== "dealing") {
    if (!b.saidUno[seat]) unoActions.push({ type: "callUno", seat });
    b.hands.forEach((_h, target) => {
      if (target !== seat && catchable(state, target) && catchLands(b, target, cfg))
        unoActions.push({ type: "catchUno", seat, target });
    });
  }

  const w = topWindow(state);
  if (w) {
    if (!w.actors.includes(seat)) return unoActions;
    const windowId = windowIdOf(state)!;
    return [...windowLegalActions(state, seat, windowId), ...unoActions];
  }

  const seatDef = b.skills[seat] ? SKILL_DATA.byId.get(b.skills[seat]!) : undefined;
  const canReveal =
    state.phase !== "lobby" &&
    state.phase !== "dealing" &&
    !!b.skills[seat] && !b.revealed[seat] && !isSkillSealed(b, seat, seatDef) &&
    revealConditionsMet(b, seat, seatDef) &&
    (seat === b.currentSeat || revealAllowedOutOfTurn(b, seat, seatDef));
  const skillActions: Action[] = canReveal ? [{ type: "revealSkill", seat }] : [];

  if (seat !== b.currentSeat) return [...skillActions, ...unoActions];

  const fullDef = seatDef;
  const activeDef = liveDef(b, seat, SKILL_DATA, { mode: "active" });
  const activations: Action[] =
    activeDef && state.phase === "turnStart"
      ? (activeDef.effects ?? [])
          .filter(
            (e) =>
              isActivatableEffect(e) &&
              !(e.stacks_with_turn_limit !== false && b.activatedThisTurn[seat]) &&
              (e.window ?? "turn_start") === "turn_start" &&
              !!handlerFor(e) &&
              !(e.once === "once" && b.usedOnce?.[seat]?.[e.key]) &&
              canPayEffectCost(b, seat, activeDef, e),
          )
          .flatMap((e): Action[] => {
            if (e.behavior === "steal_swap") {
              return b.hands.flatMap((h, target): Action[] =>
                target !== seat && h.length > 0
                  ? [{ type: "activateSkill", seat, effectKey: e.key, target }]
                  : [],
              );
            }
            const options = (fullDef?.effects ?? []).filter((o) => o.option_of === e.key);
            const keys = options.length ? options.map((o) => o.key) : [e.key];
            return keys.map((effectKey) => ({ type: "activateSkill", seat, effectKey }));
          })
      : [];

  const assaultOn = punishDiceFor(b, seat, SKILL_DATA) > 0;
  const assaultVariant = (cards: Card[]): Action[] =>
    assaultOn
      ? cards.filter(punishFace).map((c): Action => ({
          type: "playCards",
          seat,
          cardIds: [c.id],
          modifiers: ["assault_dice"],
        }))
      : [];

  if (b.drawnPlayable)
    return [
      { type: "playCards", seat, cardIds: [b.drawnPlayable.id] },
      ...assaultVariant([b.drawnPlayable]),
      { type: "endTurn", seat },
      ...unoActions,
    ];
  if (b.punish) {
    const stackable = b.hands[seat].filter((c) => canStack(c, b.punish!));
    const plays = stackable.map((c): Action => ({ type: "playCards", seat, cardIds: [c.id] }));
    return [...skillActions, ...plays, ...assaultVariant(stackable), ...unoActions];
  }

  const { playable, skillPlayable } = queryHandPlayability(b, seat, SKILL_DATA);
  const plays = playable.map((c): Action => ({ type: "playCards", seat, cardIds: [c.id] }));
  const assaultPlays = assaultVariant(playable);
  const skillPlays = skillPlayable.map((c): Action => ({
    type: "playCards",
    seat,
    cardIds: [c.id],
    modifiers: ["card_value_boost"],
  }));
  const passTurnAction: Action[] =
    playable.length === 0 && mayDeclineDraw(b, seat, { kind: "rule", base: 1, seat })
      ? [{ type: "endTurn", seat }]
      : [];
  return [
    ...skillActions,
    ...activations,
    ...plays,
    ...assaultPlays,
    ...skillPlays,
    { type: "drawCard", seat },
    ...passTurnAction,
    ...unoActions,
  ];
}

/** 视角投影：只有 `seat` 自己的手牌进快照，活动窗口统一委托 `WINDOW_REGISTRY[type].project`。 */
export function projectView(state: GameState, seat: number): ClientSnapshot {
  const b = state.board;
  const top = topWindow(state);
  const dice: RolledDice | undefined = top?.windowType === "diceTakeover"
    ? {
        ...top.publicContext,
        ...(state.lastDice?.skillId ? { skillId: state.lastDice.skillId } : {}),
        ...(state.lastDice?.sides ? { sides: state.lastDice.sides } : {}),
        ...(state.lastDice?.rolledAt !== undefined ? { rolledAt: state.lastDice.rolledAt } : {}),
      }
    : state.lastDice;
  return {
    version: state.version,
    phase: state.phase,
    youSeat: seat,
    yourHand: b?.hands[seat] ?? [],
    players: state.seats.map((s, i) => ({
      seat: i,
      userId: s.userId,
      handCount: b?.hands[i].length ?? 0,
      saidUno: b?.saidUno[i] ?? false,
      skillId: (i === seat || b?.revealed[i] ? b?.skills[i] : null) ?? null,
      revealed: b?.revealed[i] ?? false,
      marks: b?.marks[i] ?? {},
      marksSpent: b?.marksSpent?.[i] ?? {},
      statuses: b ? b.statuses[i] : [],
      ...(b?.seatModifiers?.[i]?.length ? { seatModifiers: b.seatModifiers[i] } : {}),
      activatedThisTurn: b?.activatedThisTurn[i] ?? false,
      ascensions: 0,
    })),
    currentSeat: b?.currentSeat ?? null,
    direction: b?.direction ?? 1,
    activeColor: b?.activeColor ?? null,
    playedTop: b?.playedPile[0] ?? null,
    followFace: b ? (b.activeFace ?? b.playedPile[0].face) : "0",
    canPlayMultiple: b ? multiPlayAllowed(b, seat, SKILL_DATA) : false,
    wildColorLock: b ? (queryColorLock(b, seat, SKILL_DATA)?.color ?? null) : null,
    discardPile: b?.discardPile ?? [],
    playedPile: b?.playedPile ?? [],
    marksCap: marksCap(),
    drawPileCount: b?.drawPile.length ?? 0,
    drawnPlayable: b && seat === b.currentSeat ? (b.drawnPlayable ?? null) : null,
    punish: b?.punish,
    activeWindow: projectActiveWindow(state, seat),
    dice,
    alliance: b?.alliance,
    chosen: b?.chosen,
    unoGrace: b?.unoGrace,
    winner: b?.winner,
    winners: b?.winners,
    legalActions: legalActions(state, seat),
    disabledReasons: disabledReasons(state, seat),
  };
}

function disabledReasons(_state: GameState, _seat: number): Record<string, string> {
  return {};
}
