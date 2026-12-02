import { DEFAULT_ENGINE_CONFIG, resolveConfig } from "../config.ts";
import { applySeal } from "./bloodthorn.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { canStackOnChain, markUsedOnce, nextSeat, pickFromHand, reject, windowIdOf } from "../legal.ts";
import { damnationDice, damnationModifierFromValues, rollDamnation } from "../skills/damnation.ts";
import { SKILL_DATA } from "../skills/data.ts";
import {
  acceptDiscardCount, DISSENT, dissentEffect, dissentMarksAvailable, isAccept, payDissent,
} from "../skills/dissent.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import type { DrawModifier } from "../skills/primitives/draw-modifier.ts";
import { spendMarks } from "../skills/primitives/marks.ts";
import { punishBase } from "../skills/specialty.ts";
import { canPayEffectCost } from "../queries/cost.ts";
import { closeTopWindow, popWindow, pushWindow, topWindow } from "../windows/helpers.ts";
import type { EngineConfig } from "../config.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect } from "../skills/types.ts";
import type { Action, ApplyResult, Board, Card, Color, Ctx, EngineEvent, GameState, PunishChain } from "../types.ts";

/** P1：惩罚 = 仅因 +2 / +4 的摸牌（默认基数来自 `DEFAULT_ENGINE_CONFIG.cards.punishDraw`）。 */
export const PUNISH_DRAW = DEFAULT_ENGINE_CONFIG.cards.punishDraw;
export type PunishFace = keyof typeof PUNISH_DRAW;
export const punishFace = (c: Card): PunishFace | null =>
  c.face === "+2" || c.face === "+4" ? c.face : null;

/** P4：顶为 +2 可接 +2 或 +4；P5：顶为 +4 只能接 +4。 */
export function canStack(card: Card, chain: PunishChain): boolean {
  return canStackOnChain(card, chain);
}

/** P6/P11：逐段累加惩罚链。 */
export function extendChain(
  chain: PunishChain | undefined,
  seat: number,
  face: PunishFace,
  color: Color | null,
  draw?: number,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
): PunishChain {
  const amount = draw ?? cfg.cards.punishDraw[face];
  const segments = [...(chain?.segments ?? []), { seat, face, draw: amount, color }];
  return {
    initiator: chain?.initiator ?? seat,
    segments,
    total: segments.reduce((n, s) => n + s.draw, 0),
  };
}

/** 打出 +2/+4 后压入 `punishStack` `WindowFrame`，等下家决定叠还是吃。 */
export function openPunishWindow(state: GameState, board: Board, seat: number, ctx: Ctx): ApplyResult {
  const victim = nextSeat(board, seat);
  const total = board.punish!.total;
  const withWindow = pushWindow(
    state,
    board,
    {
      windowType: "punishStack",
      actors: [victim],
      defaultChoice: "accept",
      resume: "play",
      publicContext: { total },
      privateContext: {},
    },
    ctx,
    "afterPlay",
  );
  return {
    state: withWindow,
    events: [{
      type: "punishWindowOpened",
      public: {
        windowId: windowIdOf(withWindow), actors: [victim], total,
        deadline: topWindow(withWindow)!.deadline,
      },
    }],
  };
}

/** 强袭①的续跑（`ResumeSpec.kind === "assault"`）：骰子定了再延链开惩罚窗口。 */
export function resumeAssault(
  state: GameState,
  board: Board,
  spec: { seat: number; face: PunishFace },
  values: number[],
  ctx: Ctx,
): ApplyResult {
  const cfg = resolveConfig(state.config);
  const chain = extendChain(
    board.punish, spec.seat, spec.face, board.activeColor, cfg.cards.punishDraw[spec.face] * values[0], cfg,
  );
  return openPunishWindow(state, { ...board, punish: chain }, spec.seat, ctx);
}

const CHOICES = ["stack", "accept"];
export const SOUL_SKIP = "soul-skip";

export function soulSkipEffect(b: Board, seat: number, data: SkillData = SKILL_DATA): SkillEffect | undefined {
  const def = liveDef({ ...b, currentSeat: seat }, seat, data, { mode: "active" });
  if (!def) return undefined;
  return def.effects?.find(
    (e) => e.behavior === "soul_skip" && canPayEffectCost(b, seat, def, e),
  );
}

const FARSTAR = "farstar";

function farstarEffect(b: Board, seat: number, data: SkillData): SkillEffect | undefined {
  return liveDef(b, seat, data)?.effects?.find(isFarstar);
}

export const isFarstar = (e: SkillEffect) => e.behavior === "farstar_stack";

const tailFace = (chain: PunishChain): PunishFace => chain.segments[chain.segments.length - 1].face;

const isCost = (c: Card, b: Board, tail: PunishFace) =>
  tail === "+2" ? (c.face === "skip" || c.face === "rev") && c.color === b.activeColor : c.face === "+2";

/** 弃代价牌，视为自己也叠了一张进链，链传给下家。 */
export function settleFarstar(
  state: GameState,
  seat: number,
  cardIds: string[],
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const b = state.board!;
  const chain = b.punish;
  if (!chain) return reject(state, "no_punish");
  const e = farstarEffect(b, seat, data);
  if (!e) return reject(state, "skill_unavailable");
  const face = tailFace(chain);
  const p = paramsOfEffect(e);
  const need = p.counts.discard ?? 0;
  const picked = pickFromHand(b, seat, cardIds, need, need);
  if (typeof picked === "string" || picked.some((c) => !isCost(c, b, face)))
    return reject(state, "cost_unpayable");
  const paid = picked;

  const ids = new Set(cardIds);
  const discarded: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === seat ? h.filter((c) => !ids.has(c.id)) : h)),
    discardPile: [...b.discardPile, ...paid],
    activeColor: paid[0].color,
  };
  const cfg = resolveConfig(state.config);
  const r = drawCards(discarded, { kind: "skill", base: p.counts.draws ?? 0, seat, initiator: seat }, ctx.rng, [], cfg);
  const board: Board = {
    ...r.board,
    hands: giveTo(r.board, seat, r.drawn),
    punish: extendChain(chain, seat, face, paid[0].color, undefined, cfg),
    drawnPlayable: null,
  };
  const opened = openPunishWindow(popWindow(state), board, seat, ctx);
  return {
    ...opened,
    events: [
      { type: "farstarUsed", public: { seat, discarded: paid, as: face, color: paid[0].color } },
      ...drawEvents(seat, r.drawn, r.reshuffledOrder),
      ...opened.events,
    ],
  };
}

export function farstarActions(b: Board, seat: number, windowId: string, data: SkillData = SKILL_DATA): Action[] {
  if (!b.punish || !farstarEffect(b, seat, data)) return [];
  const face = tailFace(b.punish);
  return b.hands[seat]
    .filter((c) => isCost(c, b, face))
    .map((c): Action => ({ type: "respond", seat, windowId, choice: FARSTAR, cardIds: [c.id] }));
}

export function dissentActions(b: Board, seat: number, windowId: string, data: SkillData = SKILL_DATA): Action[] {
  const one: Action[] = dissentEffect(b, seat, data)
    ? [{ type: "respond", seat, windowId, choice: DISSENT }]
    : [];
  const n = dissentMarksAvailable(b, seat, data);
  return [
    ...one,
    ...Array.from({ length: n }, (_x, i): Action => ({
      type: "respond", seat, windowId, choice: `accept:${i + 1}`,
    })),
  ];
}

export function punishStackActions(b: Board, seat: number, windowId: string, data: SkillData = SKILL_DATA): Action[] {
  const choices = ["stack", "accept"].filter(
    (c) => c !== "stack" || (b.punish != null && b.hands[seat].some((card) => canStack(card, b.punish!))),
  );
  if (soulSkipEffect(b, seat, data)) choices.push(SOUL_SKIP);
  return [
    ...choices.map((choice): Action => ({ type: "respond", seat, windowId, choice })),
    ...farstarActions(b, seat, windowId, data),
    ...dissentActions(b, seat, windowId, data),
  ];
}

export function settlePunishStack(
  state: GameState,
  action: { seat: number; choice: string; cardIds?: string[] },
  ctx: Ctx,
): ApplyResult {
  if (action.choice === FARSTAR) return settleFarstar(state, action.seat, action.cardIds ?? [], ctx);
  const ok = CHOICES.includes(action.choice) || isAccept(action.choice) ||
    action.choice === SOUL_SKIP || action.choice === DISSENT;
  if (!ok) return reject(state, "bad_choice");
  return settle(state, action.seat, action.choice, ctx);
}

export function settlePunishTimeout(state: GameState, ctx: Ctx): ApplyResult {
  const w = topWindow(state)!;
  return settle(state, w.actors[0], w.defaultChoice, ctx);
}

export const eatDice = (b: Board, seat: number, chain: PunishChain): number =>
  damnationDice(applySeal(b, chain.initiator, seat).board, seat, chain);

function finishPunishAccept(
  boardIn: Board,
  seat: number,
  chain: PunishChain,
  mods: readonly DrawModifier[],
  ctx: Ctx,
  cfg: EngineConfig,
): { board: Board; events: EngineEvent[]; l6Frames: ResolutionFrame[] } {
  const { base, skip } = punishBase(boardIn, seat, chain);
  const { board, drawn, reshuffledOrder, resolution } = skip
    ? { board: boardIn, drawn: [], reshuffledOrder: null, resolution: { count: 0, procedures: [] } }
    : drawCards(boardIn, { kind: "punish", base, seat }, ctx.rng, mods, cfg);
  const eaten: Board = {
    ...board,
    hands: giveTo(board, seat, drawn),
    punish: undefined,
    drawnPlayable: null,
  };
  const l6Frames: ResolutionFrame[] = [...resolution.procedures]
    .reverse()
    .map((procedure): ResolutionFrame => ({
      kind: "punishL6Procedure",
      seat,
      chain,
      procedure,
      count: resolution.count,
    }));
  return {
    board: eaten,
    events: skip ? [] : drawEvents(seat, drawn, reshuffledOrder, resolution.replacedBy),
    l6Frames,
  };
}

/**
 * 伤逝♥10 的掷骰续跑（06-Q74 裁定 A）：骰子定案（原掷或强袭②接管重掷）后，
 * 按最终点数求和经 L1 替换完成摸牌、清链，并返回后续 L6 程序与交回合指令。
 */
export function resumeDamnation(
  board: Board,
  spec: { seat: number; chain: PunishChain },
  values: number[],
  ctx: Ctx,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
  data: SkillData = SKILL_DATA,
): { board: Board; events: EngineEvent[]; l6Frames: ResolutionFrame[] } {
  const mods = damnationModifierFromValues(board, spec.seat, values, data);
  return finishPunishAccept(board, spec.seat, spec.chain, mods, ctx, cfg);
}

function settle(state: GameState, seat: number, choice: string, ctx: Ctx): ApplyResult {
  const b = state.board!;
  const chain = b.punish!;
  const cfg = resolveConfig(state.config);
  if (choice === SOUL_SKIP) {
    const effect = soulSkipEffect(b, seat);
    if (!effect) return reject(state, "suppressed");
    const mark = effect.mark;
    const paid = mark ? spendMarks(b, seat, mark, paramsOfEffect(effect).counts.marks ?? 0) : null;
    if (!paid) return reject(state, "cost_unpayable");
    const opened = openPunishWindow(popWindow(state), { ...paid, drawnPlayable: null }, seat, ctx);
    return { ...opened, events: [{ type: "turnSkipped", public: { seat, reason: "soulSkip" } }, ...opened.events] };
  }
  if (choice === DISSENT) {
    const effect = dissentEffect(b, seat);
    if (!effect) return reject(state, "skill_unavailable");
    const flipped: Board = {
      ...markUsedOnce(b, seat, effect.key),
      direction: (b.direction * -1) as 1 | -1,
      drawnPlayable: null,
    };
    const opened = openPunishWindow(popWindow(state), flipped, seat, ctx);
    return {
      ...opened,
      events: [
        { type: "dissentUsed", public: { seat, direction: flipped.direction } },
        { type: "turnSkipped", public: { seat, reason: "dissent" } },
        ...opened.events,
      ],
    };
  }
  if (choice === "stack") {
    if (!b.hands[seat].some((c) => canStack(c, chain))) return reject(state, "cannot_stack");
    return closeTopWindow(
      state,
      {
        ...b,
        currentSeat: seat,
        activatedThisTurn: b.activatedThisTurn.map(() => false),
        saidUno: b.saidUno.map((v, i) => v && b.hands[i].length === 1),
        unoThisTurn: b.saidUno.map(() => false),
        turn: (b.turn ?? 0) + 1,
        drawnPlayable: null,
      },
      "play",
      [{ type: "punishStackChosen", public: { seat } }],
      [],
      ctx,
    );
  }

  const sealing = applySeal(b, chain.initiator, seat);
  const dissent = payDissent(sealing.board, seat, acceptDiscardCount(choice));
  if (!dissent) return reject(state, "cost_unpayable");
  const prefixEvents: EngineEvent[] = [
    { type: "punishAccepted", public: { seat, total: chain.total, segments: chain.segments } },
    ...sealing.events,
    ...dissent.events,
  ];
  const diceCount = damnationDice(dissent.board, seat, chain);
  if (diceCount > 0) {
    // 06-Q74（2026-12-02 裁定 A）：伤逝掷骰走统一接管窗口，强袭②可重掷；
    // 窗口挂起期间保留 board.punish，骰子定案后由 `resumeDamnation` 摸牌、清链并交回合。
    const popped = popWindow(state);
    const rolled = rollDamnation(popped, dissent.board, seat, diceCount, chain, ctx);
    return { ...rolled, events: [...prefixEvents, ...rolled.events] };
  }

  const finished = finishPunishAccept(dissent.board, seat, chain, dissent.mods, ctx, cfg);
  return closeTopWindow(
    state,
    finished.board,
    "afterPlay",
    [...prefixEvents, ...finished.events],
    [{ kind: "passTurn", from: seat }, ...finished.l6Frames],
    ctx,
  );
}
