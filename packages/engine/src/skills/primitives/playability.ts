/**
 * 原语 `playability`：改写「这张牌现在能不能打」（`behavior: card_value_boost`）
 * 与「一轮里一次能打几张」（`behavior: multi_play`）。
 *
 * 生效门禁统一经由 `liveDef(..., { mode: "active" })`：V3 亮出、完整标注、封印、惩罚回合压制、
 * `option_of` / `after_used` 全部一处收敛。
 */
import { isNumberCard } from "../../deck.ts";
import { liveDef } from "../live.ts";
import { paramsOfEffect } from "../params.ts";
import type { SkillData } from "../draw-passives.ts";
import type { SkillEffect } from "../types.ts";
import type { Board, Card } from "../../types.ts";

export interface ValueOverride {
  /** 这张牌此刻可以当作几点打出 */
  value: number;
  /** 哪条子效果给的——占不占 V7 额度由它的 `stacks_with_turn_limit` 决定 */
  effect: SkillEffect;
}

/** 精英♥3：显式行为 `card_value_boost`。 */
export const overridesCardValue = (e: SkillEffect) => e.behavior === "card_value_boost";

/** 并列♥4：显式行为 `multi_play`。 */
export const grantsMultiPlay = (e: SkillEffect) => e.behavior === "multi_play";

/**
 * `seat` 此刻能不能把 `c` 当作别的点数打出。null = 没有这个能力，或这次用不上。
 *
 * 「仅剩 1 张手牌时失效」是精英自带边界（04 ♥3）；上限从定义的 `values.max` 读。
 */
export function valueOverrideFor(b: Board, seat: number, c: Card, data: SkillData): ValueOverride | null {
  const def = liveDef(b, seat, data, { mode: "active" });
  if (!def) return null;
  if (b.hands[seat].length <= 1) return null;
  // 功能牌没有点数可加（03：精英只对数字牌有效，原 Q28）
  if (!isNumberCard(c)) return null;

  for (const e of def.effects ?? []) {
    if (!overridesCardValue(e)) continue;
    const { counts } = paramsOfEffect(e);
    const value = Number(c.face) + (counts.card_value ?? 0);
    // 上限之外不是「按上限打出」而是根本用不了：9 不能当 10（04 ♥3「最大 9」）
    if (counts.max !== undefined && value > counts.max) return null;
    return { value, effect: e };
  }
  return null;
}

/**
 * `seat` 此刻能不能一次打出多张（并列♥4）。
 * **哪些形状合法是出牌规则，不在这里判**——这里只回答「这个人此刻有没有多打这项权利」。
 */
export function multiPlayAllowed(b: Board, seat: number, data: SkillData): boolean {
  const def = liveDef(b, seat, data, { mode: "active" });
  return !!def?.effects?.some(grantsMultiPlay);
}
