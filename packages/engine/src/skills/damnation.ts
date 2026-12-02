/**
 * 伤逝♥10（04 ♥10 / 01-P13 / 02 §7 L1）。
 *
 * 「受罚时**只按链上 +2/+4 的张数**掷骰摸牌；忽略贡献总和与吟游等一切改摸数。」
 *
 * 两个要点，都容易写错：
 *
 * 1. **张数 ≠ 贡献总和**。骰数按**每一段的牌面**数：`+2` 一颗、`+4` 两颗（2026-08-08 裁定）。
 *    `total` 是加总后的贡献（强袭×点数、远星视为的那张都已经计进 total），01-P13 明写伤逝
 *    忽略 total——所以强袭把一张 +2 掷成 4 点，骰数仍是那一段该给的颗数，与 `draw` 无关。
 * 2. **随机在组装修正之前做完**。`drawModifiersFor` 是纯函数、拿不到 rng
 *    （`draw-modifier.ts` 顶注：「掷骰之类的随机在组装修正之前由调用方用注入的 rng 做完，
 *    落到 L1 的 `value` 上」）。所以伤逝不走那条数据驱动的路，而是由**吃下**那一步
 *    先掷好、再作为 `mods` 传进 `drawCards`。
 *
 * L1 一命中就直接得最终值并跳到 L5（见 `resolveDrawCount`），所以恩惠的 −2、吟游的
 * 活泼板/战争序全都不作数——这正是 P13 要的「忽略一切改摸数」。
 *
 * 骰子是当众掷的：走 `rollWithTakeover` 发 `diceRolled`（issue #15-1），
 * 并在场上存在生效强袭♦1②时开启接管窗口（2026-12-02 06-Q74 裁定 A）。
 */
import { DEFAULT_ENGINE_CONFIG } from "../config.ts";
import { publicRoll, rollWithTakeover } from "../actions/dice.ts";
import { SKILL_DATA } from "./draw-passives.ts";
import { liveDef } from "./live.ts";
import { paramsOfEffect } from "./params.ts";
import { priorityOfEffect } from "./primitives/draw-modifier.ts";
import type { EngineConfig } from "../config.ts";
import type { SkillData } from "./draw-passives.ts";
import type { DrawModifier } from "./primitives/draw-modifier.ts";
import type { SkillEffect } from "./types.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState, PunishChain } from "../types.ts";

/** 显式行为 `damnation_roll`（伤逝♥10 的 L1 掷骰替换）。 */
export const isReplacement = (e: SkillEffect) => e.behavior === "damnation_roll";

/**
 * `seat` 吃下 `chain` 要掷几颗骰：每段 `+2` 一颗、`+4` 两颗。0 = 伤逝管不到这一次（没有 / 没亮出 / 被封印）。
 * 调用方要传**封印落地之后**的牌桌（01-P14），见 `punish.ts::eatDice`。
 */
export function damnationDice(b: Board, seat: number, chain: PunishChain, data: SkillData = SKILL_DATA): number {
  // V3 没亮出 / P9 封印 → 对局面毫无影响（`liveDef`）
  const e = liveDef(b, seat, data)?.effects?.find(isReplacement);
  if (!e) return 0;
  const { counts } = paramsOfEffect(e);
  return chain.segments.reduce(
    (n, s) => n + (s.face === "+4" ? (counts.dice_plus4 ?? 0) : (counts.dice ?? 0)),
    0,
  );
}

/** 根据已定案的骰子点数（原掷或强袭②接管重掷）构造伤逝的 L1 替换修正。 */
export function damnationModifierFromValues(
  b: Board,
  seat: number,
  values: readonly number[],
  data: SkillData = SKILL_DATA,
): DrawModifier[] {
  const def = values.length > 0 ? liveDef(b, seat, data) : undefined;
  const e = def?.effects?.find(isReplacement);
  if (!def || !e) return [];
  const priority = priorityOfEffect(e);
  return [{
    layer: "L1",
    source: def.name,
    value: values.reduce((a, n) => a + n, 0),
    scope: "self",
    seat,
    ...(priority !== undefined ? { priority } : {}),
  }];
}

/**
 * 掷 `dice` 颗三面骰（01-R1，每颗 0/1/2）并求和，给出那条 L1 修正与掷骰事件。
 * `dice` 为 0 = 伤逝不管这次（绝大多数情况），两样都是空的，调用方照样原样摊开。
 *
 * **可以掷出 0**，那就是一张都不摸，赌的就是这个（同强袭①的 0 倍）。
 */
export function damnationModifier(
  b: Board,
  seat: number,
  dice: number,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
): { mods: DrawModifier[]; events: EngineEvent[] } {
  const def = dice > 0 ? liveDef(b, seat, data) : undefined;
  const e = def?.effects?.find(isReplacement);
  if (!def || !e) return { mods: [], events: [] };
  const { values, event } = publicRoll(b, seat, "damnation", dice, ctx, undefined, cfg);
  return {
    mods: damnationModifierFromValues(b, seat, values, data),
    events: [event],
  };
}

/**
 * 伤逝吃下惩罚时的公开掷骰（06-Q74 裁定 A）：走 `rollWithTakeover`，
 * 若场上存在生效强袭♦1②则挂起 `diceTakeover` 窗口，否则同步入结算栈由 `resumeDamnation` 续跑。
 */
export function rollDamnation(
  state: GameState,
  board: Board,
  seat: number,
  diceCount: number,
  chain: PunishChain,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  return rollWithTakeover(
    state,
    board,
    seat,
    "damnation",
    diceCount,
    { kind: "damnation", seat, chain },
    ctx,
    data,
  );
}
