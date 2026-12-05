import { DEFAULT_ENGINE_CONFIG, resolveConfig } from "../config.ts";
import { canStackOnChain, nextSeat, reject, windowIdOf } from "../legal.ts";
import { damnationDice, damnationModifierFromValues } from "../skills/damnation.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { punishBase } from "../skills/specialty.ts";
import { closeTopWindow, pushWindow, topWindow } from "../windows/helpers.ts";
import { applySeal } from "./bloodthorn.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import {
  FARSTAR,
  isFarstar,
  PUNISH_RESPONSE_PLUGINS,
  SOUL_SKIP,
  soulSkipEffect,
} from "./punish-plugins.ts";
import type { EngineConfig } from "../config.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { DrawModifier } from "../skills/primitives/draw-modifier.ts";
import type { Action, ApplyResult, Board, Card, Color, Ctx, EngineEvent, GameState, PunishChain } from "../types.ts";

export { isFarstar, PUNISH_RESPONSE_PLUGINS, SOUL_SKIP, soulSkipEffect };
export type { PunishFace, PunishResponsePlugin } from "./punish-plugins.ts";

/** P1：惩罚 = 仅因 +2 / +4 的摸牌（默认基数来自 `DEFAULT_ENGINE_CONFIG.cards.punishDraw`）。 */
export const PUNISH_DRAW = DEFAULT_ENGINE_CONFIG.cards.punishDraw;
export const punishFace = (c: Card): "+2" | "+4" | null =>
  c.face === "+2" || c.face === "+4" ? c.face : null;

/** P4：顶为 +2 可接 +2 或 +4；P5：顶为 +4 只能接 +4。 */
export function canStack(card: Card, chain: PunishChain): boolean {
  return canStackOnChain(card, chain);
}

/** P6/P11：逐段累加惩罚链。 */
export function extendChain(
  chain: PunishChain | undefined,
  seat: number,
  face: "+2" | "+4",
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
        windowId: windowIdOf(withWindow),
        actors: [victim],
        total,
        deadline: topWindow(withWindow)!.deadline,
      },
    }],
  };
}

/** 强袭①的续跑（`ResumeSpec.kind === "assault"`）：骰子定了再延链开惩罚窗口。 */
export function resumeAssault(
  state: GameState,
  board: Board,
  spec: { seat: number; face: "+2" | "+4" },
  values: number[],
  ctx: Ctx,
): ApplyResult {
  const cfg = resolveConfig(state.config);
  const chain = extendChain(
    board.punish,
    spec.seat,
    spec.face,
    board.activeColor,
    cfg.cards.punishDraw[spec.face] * values[0],
    cfg,
  );
  return openPunishWindow(state, { ...board, punish: chain }, spec.seat, ctx);
}

/** 兼容入口：直接调用远星插件结算弃牌视作叠牌。 */
export function settleFarstar(
  state: GameState,
  seat: number,
  cardIds: string[],
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const board = state.board!;
  const chain = board.punish;
  if (!chain) return reject(state, "no_punish");
  const plugin = PUNISH_RESPONSE_PLUGINS.find((p) => p.behavior === "farstar_stack");
  if (!plugin?.settle) return reject(state, "not_implemented");
  return plugin.settle({
    state,
    board,
    seat,
    choice: FARSTAR,
    cardIds,
    chain,
    ctx,
    data,
    extendChain,
    openPunishWindow,
  });
}

/** 枚举 `punishStack` 窗口合法动作：基础（叠/吃）+ 全部已注册惩罚响应插件。 */
export function punishStackActions(
  b: Board,
  seat: number,
  windowId: string,
  data: SkillData = SKILL_DATA,
): Action[] {
  const baseChoices = ["stack", "accept"].filter(
    (c) => c !== "stack" || (b.punish != null && b.hands[seat].some((card) => canStack(card, b.punish!))),
  );
  const base: Action[] = baseChoices.map((choice) => ({ type: "respond", seat, windowId, choice }));
  if (!b.punish) return base;

  const pluginActions: Action[] = [];
  for (const plugin of PUNISH_RESPONSE_PLUGINS) {
    pluginActions.push(...plugin.actions({ board: b, seat, windowId, chain: b.punish, data }));
  }
  return [...base, ...pluginActions];
}

export function settlePunishStack(
  state: GameState,
  action: { seat: number; choice: string; cardIds?: string[] },
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const board = state.board!;
  const chain = board.punish!;
  const { seat, choice, cardIds = [] } = action;

  if (choice === "stack") {
    if (!board.hands[seat].some((c) => canStack(c, chain))) return reject(state, "cannot_stack");
    return closeTopWindow(
      state,
      {
        ...board,
        currentSeat: seat,
        activatedThisTurn: board.activatedThisTurn.map(() => false),
        saidUno: board.saidUno.map((v, i) => v && board.hands[i].length === 1),
        unoThisTurn: board.saidUno.map(() => false),
        turn: (board.turn ?? 0) + 1,
        drawnPlayable: null,
      },
      "play",
      [{ type: "punishStackChosen", public: { seat } }],
      [],
      ctx,
    );
  }

  // 1. 独立响应插件（影歌跳过 / 远星视作叠牌 / 异议弹回 等）
  const standalonePlugin = PUNISH_RESPONSE_PLUGINS.find((p) => p.settle && p.matchesChoice?.(choice));
  if (standalonePlugin?.settle) {
    return standalonePlugin.settle({
      state,
      board,
      seat,
      choice,
      cardIds,
      chain,
      ctx,
      data,
      extendChain,
      openPunishWindow,
    });
  }

  // 2. 吃下惩罚（含带参 accept 修饰插件，如 `accept:N`）
  const isAcceptChoice =
    choice === "accept" ||
    PUNISH_RESPONSE_PLUGINS.some((p) => p.modifyAccept && p.matchesChoice?.(choice));
  if (!isAcceptChoice) return reject(state, "bad_choice");

  return settleAccept(state, seat, choice, ctx, data);
}

export function settlePunishTimeout(state: GameState, ctx: Ctx): ApplyResult {
  const w = topWindow(state)!;
  return settlePunishStack(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx);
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

function settleAccept(
  state: GameState,
  seat: number,
  choice: string,
  ctx: Ctx,
  data: SkillData,
): ApplyResult {
  const b = state.board!;
  const chain = b.punish!;
  const cfg = resolveConfig(state.config);

  const sealing = applySeal(b, chain.initiator, seat);
  let curBoard = sealing.board;
  const mods: DrawModifier[] = [];
  const prefixEvents: EngineEvent[] = [
    { type: "punishAccepted", public: { seat, total: chain.total, segments: chain.segments } },
    ...sealing.events,
  ];

  for (const plugin of PUNISH_RESPONSE_PLUGINS) {
    if (!plugin.modifyAccept) continue;
    const applied = plugin.modifyAccept({ board: curBoard, seat, choice, chain, data });
    if (!applied) return reject(state, "cost_unpayable");
    curBoard = applied.board;
    if (applied.mods.length) mods.push(...applied.mods);
    if (applied.events.length) prefixEvents.push(...applied.events);
  }

  for (const plugin of PUNISH_RESPONSE_PLUGINS) {
    if (!plugin.interceptAccept) continue;
    const intercepted = plugin.interceptAccept({
      state,
      board: curBoard,
      seat,
      chain,
      prefixEvents,
      ctx,
      data,
    });
    if (intercepted) return intercepted;
  }

  const finished = finishPunishAccept(curBoard, seat, chain, mods, ctx, cfg);
  return closeTopWindow(
    state,
    finished.board,
    "afterPlay",
    [...prefixEvents, ...finished.events],
    [{ kind: "passTurn", from: seat }, ...finished.l6Frames],
    ctx,
  );
}
