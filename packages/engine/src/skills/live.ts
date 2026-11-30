/**
 * 「`seat` 的技能此刻有哪些子效果在生效」的唯一共同出口（01-V3 / 01-P9 / 02 §6 / 06-Q39）。
 *
 * 所有技能消费者（passive / response / active / playability / draw-passives / actions）统一走这里：
 * - 技能级三道：V3 亮出、完整标注（`structured: true`）、P9 封印（`sealable !== false`）
 * - 子效果级两道：`option_of`（选中分支）、`after_used`（同技能一次性已发动）
 * - 压制模式（`opts.mode`）：
 *   - `"passive"`（默认）：只查封印；被动与非主动响应在惩罚回合照常生效（V8 / P1）
 *   - `"active"`：查全部压制源（含惩罚回合），并逐条尊重 `suppression_exempt`（06-Q39）
 */
import { isSkillSealed, suppressesEffect } from "./primitives/suppression.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillDef, SkillEffect } from "./types.ts";
import type { Board } from "../types.ts";

export type SuppressionMode = "passive" | "active";

export interface LiveOptions {
  /** 压制检查模式：`"passive"`（默认，只查封印）或 `"active"`（查全部压制源并尊重 `suppression_exempt`）。 */
  mode?: SuppressionMode;
}

/**
 * `seat` 此刻在生效的技能定义；`undefined` 表示该座位的技能此刻对局面无影响。
 */
export function liveDef(
  b: Board,
  seat: number,
  data: SkillData,
  opts: LiveOptions = {},
): SkillDef | undefined {
  const id = b.skills[seat];
  if (!id || !b.revealed[seat]) return undefined;
  const def = data.byId.get(id);
  if (!def || def.structured !== true) return undefined;
  if (isSkillSealed(b, seat, def)) return undefined;
  const mode = opts.mode ?? "passive";
  const ignoreSealed = def.sealable === false;
  const effects = (def.effects ?? []).filter(
    (e) =>
      (!e.option_of || b.chosen?.[def.id]?.key === e.key) &&
      // 读的是整局一次那本账：S18c「重获则重置」将来清的也是它
      (!e.after_used || !!b.usedOnce?.[seat]?.[e.after_used]) &&
      (mode !== "active" || !suppressesEffect(b, seat, e, { ignoreSealed })),
  );
  return { ...def, effects };
}

/** `seat` 此刻在生效的子效果列表（`liveDef` 的便捷包装）。 */
export function liveEffects(
  b: Board,
  seat: number,
  data: SkillData,
  opts: LiveOptions = {},
): SkillEffect[] {
  return liveDef(b, seat, data, opts)?.effects ?? [];
}
