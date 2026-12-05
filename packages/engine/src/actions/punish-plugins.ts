/**
 * 惩罚窗口（`punishStack`）通用响应插件注册表（Punish Response Plugin Registry）。
 *
 * 将原本硬编码在 `actions/punish.ts` 中的多技能响应分支（影歌②跳过、远星♦J 弃牌视作叠牌、
 * 异议♥8 弹回与花异减罚、伤逝♥10 掷骰替摸）统一抽象为按显式 `SkillBehavior` 注册的插件接口：
 * - 合法动作枚举：`actions()`
 * - 独立响应结算：`matchesChoice()` + `settle()`（如 `soul-skip` / `farstar` / `dissent`）
 * - 吃下惩罚修饰：`modifyAccept()`（如 `accept:N` 花标记减罚）
 * - 吃下惩罚接管：`interceptAccept()`（如伤逝转入统一 `diceTakeover` 掷骰流程）
 *
 * 新增惩罚窗口响应技能只需在此注册一条插件，无需改动 `punish.ts` 核心流程。
 */
import { resolveConfig } from "../config.ts";
import { markUsedOnce, pickFromHand, reject } from "../legal.ts";
import { canPayEffectCost } from "../queries/cost.ts";
import { damnationDice, rollDamnation } from "../skills/damnation.ts";
import {
  acceptDiscardCount,
  DISSENT,
  dissentEffect,
  dissentMarksAvailable,
  isAccept,
  payDissent,
} from "../skills/dissent.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { spendMarks } from "../skills/primitives/marks.ts";
import { popWindow } from "../windows/helpers.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import type { EngineConfig } from "../config.ts";
import type { SkillData } from "../skills/data.ts";
import type { DrawModifier } from "../skills/primitives/draw-modifier.ts";
import type { SkillBehavior, SkillEffect } from "../skills/types.ts";
import type { Action, ApplyResult, Board, Card, Color, Ctx, EngineEvent, GameState, PunishChain } from "../types.ts";

export type PunishFace = "+2" | "+4";

export interface PunishActionContext {
  board: Board;
  seat: number;
  windowId: string;
  chain: PunishChain;
  data: SkillData;
}

export interface PunishSettleContext {
  state: GameState;
  board: Board;
  seat: number;
  choice: string;
  cardIds: string[];
  chain: PunishChain;
  ctx: Ctx;
  data: SkillData;
  extendChain: (
    chain: PunishChain | undefined,
    seat: number,
    face: PunishFace,
    color: Color | null,
    draw?: number,
    cfg?: EngineConfig,
  ) => PunishChain;
  openPunishWindow: (state: GameState, board: Board, seat: number, ctx: Ctx) => ApplyResult;
}

export interface PunishAcceptContext {
  board: Board;
  seat: number;
  choice: string;
  chain: PunishChain;
  data: SkillData;
}

export interface PunishAcceptInterceptContext {
  state: GameState;
  board: Board;
  seat: number;
  chain: PunishChain;
  prefixEvents: EngineEvent[];
  ctx: Ctx;
  data: SkillData;
}

export interface PunishResponsePlugin {
  readonly behavior: SkillBehavior;
  /** 枚举该技能在 `punishStack` 窗口下提供的合法响应动作。 */
  actions(ctx: PunishActionContext): Action[];
  /** 判断传入的 `respond.choice` 是否属于本插件（独立响应或带参 `accept:N`）。 */
  matchesChoice?(choice: string): boolean;
  /** 独立响应结算（如跳过 / 弹回 / 远星视作叠牌）。 */
  settle?(ctx: PunishSettleContext): ApplyResult;
  /** 吃下惩罚时的附加代价与摸牌修正（返回 null 表示代价付不起）。 */
  modifyAccept?(
    ctx: PunishAcceptContext,
  ): { board: Board; mods: readonly DrawModifier[]; events: EngineEvent[] } | null;
  /** 吃下惩罚时的异步替代流程（如伤逝开启统一掷骰接管窗口）；返回 null 表示走常规摸牌。 */
  interceptAccept?(ctx: PunishAcceptInterceptContext): ApplyResult | null;
}

export const SOUL_SKIP = "soul-skip";
export const FARSTAR = "farstar";

export function soulSkipEffect(b: Board, seat: number, data: SkillData): SkillEffect | undefined {
  const def = liveDef({ ...b, currentSeat: seat }, seat, data, { mode: "active" });
  if (!def) return undefined;
  return def.effects?.find(
    (e) => e.behavior === "soul_skip" && canPayEffectCost(b, seat, def, e),
  );
}

export const isFarstar = (e: SkillEffect): boolean => e.behavior === "farstar_stack";

const farstarEffect = (b: Board, seat: number, data: SkillData): SkillEffect | undefined =>
  liveDef(b, seat, data)?.effects?.find(isFarstar);

const tailFace = (chain: PunishChain): PunishFace => chain.segments[chain.segments.length - 1].face;

const isFarstarCost = (c: Card, b: Board, tail: PunishFace): boolean =>
  tail === "+2" ? (c.face === "skip" || c.face === "rev") && c.color === b.activeColor : c.face === "+2";

const soulSkipPlugin: PunishResponsePlugin = {
  behavior: "soul_skip",
  actions: ({ board, seat, windowId, data }) =>
    soulSkipEffect(board, seat, data) ? [{ type: "respond", seat, windowId, choice: SOUL_SKIP }] : [],
  matchesChoice: (choice) => choice === SOUL_SKIP,
  settle: ({ state, board, seat, ctx, data, openPunishWindow }) => {
    const effect = soulSkipEffect(board, seat, data);
    if (!effect) return reject(state, "suppressed");
    const mark = effect.mark;
    const paid = mark ? spendMarks(board, seat, mark, paramsOfEffect(effect).counts.marks ?? 0) : null;
    if (!paid) return reject(state, "cost_unpayable");
    const opened = openPunishWindow(popWindow(state), { ...paid, drawnPlayable: null }, seat, ctx);
    return {
      ...opened,
      events: [{ type: "turnSkipped", public: { seat, reason: "soulSkip" } }, ...opened.events],
    };
  },
};

const farstarPlugin: PunishResponsePlugin = {
  behavior: "farstar_stack",
  actions: ({ board, seat, windowId, chain, data }) => {
    if (!farstarEffect(board, seat, data)) return [];
    const face = tailFace(chain);
    return board.hands[seat]
      .filter((c) => isFarstarCost(c, board, face))
      .map((c): Action => ({ type: "respond", seat, windowId, choice: FARSTAR, cardIds: [c.id] }));
  },
  matchesChoice: (choice) => choice === FARSTAR,
  settle: ({ state, board, seat, cardIds, chain, ctx, data, extendChain, openPunishWindow }) => {
    const e = farstarEffect(board, seat, data);
    if (!e) return reject(state, "skill_unavailable");
    const face = tailFace(chain);
    const p = paramsOfEffect(e);
    const need = p.counts.discard ?? 0;
    const picked = pickFromHand(board, seat, cardIds, need, need);
    if (typeof picked === "string" || picked.some((c) => !isFarstarCost(c, board, face))) {
      return reject(state, "cost_unpayable");
    }
    const paid = picked;
    const ids = new Set(cardIds);
    const discarded: Board = {
      ...board,
      hands: board.hands.map((h, i) => (i === seat ? h.filter((c) => !ids.has(c.id)) : h)),
      discardPile: [...board.discardPile, ...paid],
      activeColor: paid[0].color,
    };
    const cfg = resolveConfig(state.config);
    const r = drawCards(
      discarded,
      { kind: "skill", base: p.counts.draws ?? 0, seat, initiator: seat },
      ctx.rng,
      [],
      cfg,
    );
    const nextBoard: Board = {
      ...r.board,
      hands: giveTo(r.board, seat, r.drawn),
      punish: extendChain(chain, seat, face, paid[0].color, undefined, cfg),
      drawnPlayable: null,
    };
    const opened = openPunishWindow(popWindow(state), nextBoard, seat, ctx);
    return {
      ...opened,
      events: [
        { type: "farstarUsed", public: { seat, discarded: paid, as: face, color: paid[0].color } },
        ...drawEvents(seat, r.drawn, r.reshuffledOrder),
        ...opened.events,
      ],
    };
  },
};

const dissentBouncePlugin: PunishResponsePlugin = {
  behavior: "dissent_bounce",
  actions: ({ board, seat, windowId, data }) =>
    dissentEffect(board, seat, data) ? [{ type: "respond", seat, windowId, choice: DISSENT }] : [],
  matchesChoice: (choice) => choice === DISSENT,
  settle: ({ state, board, seat, ctx, data, openPunishWindow }) => {
    const effect = dissentEffect(board, seat, data);
    if (!effect) return reject(state, "skill_unavailable");
    const flipped: Board = {
      ...markUsedOnce(board, seat, effect.key),
      direction: (board.direction * -1) as 1 | -1,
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
  },
};

const dissentSpendPlugin: PunishResponsePlugin = {
  behavior: "dissent_spend",
  actions: ({ board, seat, windowId, data }) => {
    const n = dissentMarksAvailable(board, seat, data);
    return Array.from({ length: n }, (_x, i): Action => ({
      type: "respond",
      seat,
      windowId,
      choice: `accept:${i + 1}`,
    }));
  },
  matchesChoice: (choice) => isAccept(choice) && choice !== "accept",
  modifyAccept: ({ board, seat, choice, data }) => {
    const count = acceptDiscardCount(choice);
    if (count <= 0) return { board, mods: [], events: [] };
    return payDissent(board, seat, count, data);
  },
};

const damnationRollPlugin: PunishResponsePlugin = {
  behavior: "damnation_roll",
  actions: () => [],
  interceptAccept: ({ state, board, seat, chain, prefixEvents, ctx, data }) => {
    const diceCount = damnationDice(board, seat, chain, data);
    if (diceCount <= 0) return null;
    // 06-Q74（2026-12-02 裁定 A）：伤逝掷骰走统一接管窗口，强袭②可重掷；
    // 窗口挂起期间保留 board.punish，骰子定案后由 `resumeDamnation` 摸牌、清链并交回合。
    const popped = popWindow(state);
    const rolled = rollDamnation(popped, board, seat, diceCount, chain, ctx, data);
    return { ...rolled, events: [...prefixEvents, ...rolled.events] };
  },
};

/**
 * 惩罚窗口响应插件注册表（确定性顺序：影歌跳过 → 远星视作叠牌 → 异议弹回 → 异议花标记减罚 → 伤逝掷骰替摸）。
 */
export const PUNISH_RESPONSE_PLUGINS: readonly PunishResponsePlugin[] = [
  soulSkipPlugin,
  farstarPlugin,
  dissentBouncePlugin,
  dissentSpendPlugin,
  damnationRollPlugin,
];
