/**
 * 主动与阶段能力效果的执行器注册表：按显式 `SkillBehavior` 分派，零硬编码技能 ID、零硬编码标记名。
 *
 * 分工：`actions/skill.ts` 脊梁管「能不能发动」（V1–V8、T1、压制、次数账），
 * 并将当前生效的 `def` + `effect` 直接传给 handler；handler 只管「干什么」，
 * 数值与标记名全部从 `effect` 读取。
 */
import { resolveConfig } from "../config.ts";
import { drainRoll } from "../actions/bloodthorn.ts";
import { drawCards, drawEvents, giveTo } from "../actions/draw.ts";
import { openDrawDiscard } from "../actions/draw-discard.ts";
import { openStealSwap } from "../actions/nightlord.ts";
import { openHarvest } from "../actions/soul-harvest.ts";
import { commit, passTurn, pickFromHand, reject } from "../legal.ts";
import { swapWithAlly } from "./alliance.ts";
import { canChooseOption, chooseOption } from "./bard.ts";
import { paramsOfEffect } from "./params.ts";
import { priorityOfEffect } from "./primitives/draw-modifier.ts";
import { spendMarks } from "./primitives/marks.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillBehavior, SkillDef, SkillEffect } from "./types.ts";
import type { ApplyResult, Board, Color, Ctx, Face, GameState } from "../types.ts";

export interface SkillHandlerInput {
  /** 玩家提交的 key（对有选项的主动如吟游，为所选选项的 key）。 */
  key: string;
  /** 当前发动技能的完整定义。 */
  def: SkillDef;
  /** 当前发动的子效果定义（含 `values` / `mark` / `behavior` / `priority`）。 */
  effect: SkillEffect;
  /** 可选目标座位（如司夜♣3② `steal_swap`）。 */
  target?: number;
  cardIds: string[];
  declared?: { color: Color; face: Face };
}

export type SkillHandler = (
  state: GameState,
  board: Board,
  seat: number,
  input: SkillHandlerInput,
  ctx: Ctx,
  data: SkillData,
) => ApplyResult;

/** `steadfast_cycle`（恒心♠1）：弃 `discard` 张手牌，摸 `draws` 张。 */
const steadfast: SkillHandler = (state, b, seat, input, ctx) => {
  const p = paramsOfEffect(input.effect);
  const need = p.counts.discard ?? 0;
  const picked = pickFromHand(b, seat, input.cardIds, need, need);
  if (typeof picked === "string") {
    return reject(state, picked === "bad_shape" ? "cost_unpayable" : picked);
  }
  const dropped = picked;

  // 弃 ≠ 出牌（06-Q55）：弃的牌进弃牌堆，不碰出牌堆顶与跟色；洗回时照常回摸牌堆。
  const ids = new Set(input.cardIds);
  const paidBoard: Board = {
    ...b,
    hands: b.hands.map((h, i) => (i === seat ? h.filter((c) => !ids.has(c.id)) : h)),
    discardPile: [...b.discardPile, ...dropped],
  };

  const cfg = resolveConfig(state.config);
  const { board, drawn, reshuffledOrder } = drawCards(
    paidBoard,
    { kind: "skill", base: p.counts.draws ?? 0, seat },
    ctx.rng,
    [],
    cfg,
  );
  return {
    state: commit(state, { ...board, hands: giveTo(board, seat, drawn) }),
    events: [
      { type: "cardsDiscarded", public: { seat, cards: dropped } },
      ...drawEvents(seat, drawn, reshuffledOrder),
    ],
  };
};

/** `eight_gates_draw`（八门♠8①）：一次性摸 L1 定值再弃等量，不受其他技能影响。 */
const eightGates: SkillHandler = (state, b, seat, input, ctx, data) => {
  const n = paramsOfEffect(input.effect).draw.L1;
  if (n === undefined) throw new Error(`${input.def.name}：定义声明了 L1，但 values 里没有它的数值`);
  const priority = priorityOfEffect(input.effect);
  return openDrawDiscard(
    state, b, seat, { kind: "skill", base: n, seat }, { kind: "afterSkill" }, ctx, [], data,
    [{ layer: "L1", source: input.def.name, value: n, scope: "self", seat, ...(priority !== undefined ? { priority } : {}) }],
  );
};

/** `soul_harvest`（影歌♦3①）：指定「色+数」开启依次响应的攒标记窗口。 */
const soulHarvest: SkillHandler = (state, b, seat, input, ctx) =>
  openHarvest(state, b, seat, input.key, input.declared, ctx);

/** `soul_skip`（影歌♦3②）：花 `values.marks` 个 `effect.mark` 跳过本回合（普通回合入口）。 */
const soulSkip: SkillHandler = (state, b, seat, input) => {
  const mark = input.effect.mark;
  const need = paramsOfEffect(input.effect).counts.marks ?? 0;
  const paid = mark ? spendMarks(b, seat, mark, need) : null;
  if (!paid) return reject(state, "cost_unpayable");
  return {
    state: commit(state, { ...paid, drawnPlayable: null, ...passTurn(paid, seat) }, "turnStart"),
    events: [{ type: "turnSkipped", public: { seat, reason: "soulSkip" } }],
  };
};

/** `bloodthorn_drain`（血棘♦2①）：掷 `values.dice` 颗骰，令当前被自己封印的目标摸等量。 */
const bloodthorn: SkillHandler = (state, b, seat, input, ctx, data) =>
  drainRoll(state, b, seat, paramsOfEffect(input.effect).counts.dice ?? 0, ctx, data);

/** `alliance_swap`（合纵♠5 / 连横♠6①b）：与盟友整副手牌互换。 */
const allianceSwap: SkillHandler = (state, b, seat, _input, ctx) => swapWithAlly(state, b, seat, ctx);

/** `bard_sing`（吟游♣5①）：选择一支歌声选项，写入 `Board.chosen`。 */
const bard: SkillHandler = (state, b, seat, input) => {
  if (!canChooseOption(b)) return reject(state, "skill_unavailable");
  const id = input.def.id;
  return {
    state: commit(state, chooseOption(b, id, input.key, seat)),
    events: [{ type: "optionChosen", public: { seat, skillId: id, key: input.key } }],
  };
};

/** `steal_swap`（司夜♣3②）：花标记从指定目标盲抽 1 张并开启还牌窗口（06-Q57 不占 V7）。 */
const stealSwap: SkillHandler = (state, b, seat, input, ctx) =>
  openStealSwap(state, b, seat, input.effect, input.target, ctx);

/** 按显式 `SkillBehavior` 注册能力执行器（不再按技能 ID 硬编码）。 */
export const HANDLERS: Partial<Record<SkillBehavior, SkillHandler>> = {
  bard_sing: bard,
  steadfast_cycle: steadfast,
  alliance_swap: allianceSwap,
  eight_gates_draw: eightGates,
  bloodthorn_drain: bloodthorn,
  soul_harvest: soulHarvest,
  soul_skip: soulSkip,
  steal_swap: stealSwap,
};

/** 按子效果查找对应的能力执行器。 */
export const handlerFor = (effect: Pick<SkillEffect, "behavior">): SkillHandler | undefined =>
  effect.behavior ? HANDLERS[effect.behavior] : undefined;
