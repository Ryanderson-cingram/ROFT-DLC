/**
 * 统一技能代价与前置条件校验管线（06-Q54：付不起代价或前置条件不满足就不可发动）。
 *
 * 取代 `index.ts` 中原先靠字段指纹猜测的 `costPayable`：
 * 1. 标记代价：`effect.mark` + `values.marks` → 经 `spendMarks` 校验余额（不硬编码标记名）；
 * 2. 弃牌代价：`values.discard` → 校验当前手牌数是否足够；
 * 3. 行为专属前置条件：按显式 `effect.behavior` 查 `BEHAVIOR_PRECONDITIONS`。
 */
import { sealedTargetOf } from "../actions/bloodthorn.ts";
import { allyOf } from "../skills/alliance.ts";
import { canChooseOption } from "../skills/bard.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { spendMarks } from "../skills/primitives/marks.ts";
import type { SkillBehavior, SkillDef, SkillEffect } from "../skills/types.ts";
import type { Board } from "../types.ts";

export type BehaviorPrecondition = (b: Board, seat: number, def: SkillDef, effect: SkillEffect) => boolean;

/**
 * 显式行为前置条件表（按 `SkillBehavior` 分派）。
 * 新增需要特定牌桌前置条件的主动技能只需在此登记一条，不再靠字段组合猜测。
 */
export const BEHAVIOR_PRECONDITIONS: Partial<Record<SkillBehavior, BehaviorPrecondition>> = {
  /** 血棘♦2①：场上必须存在当前被你封印的目标 */
  bloodthorn_drain: (b, seat) => sealedTargetOf(b, seat) !== undefined,
  /** 合纵♠5 / 连横♠6①b：必须存在未被封印压制的有效盟友 */
  alliance_swap: (b, seat) => allyOf(b, seat) !== undefined,
  /** 吟游♣5①：上家刚打出的不是 +2 / +4 才可开唱/换歌 */
  bard_sing: (b) => canChooseOption(b),
  /** 司夜♣3②：场上必须存在至少一名还有手牌的对手 */
  steal_swap: (b, seat) => b.hands.some((h, i) => i !== seat && h.length > 0),
};

/**
 * 判断 `seat` 此刻是否付得起 `effect` 的全部代价并满足其行为前置条件。
 */
export function canPayEffectCost(b: Board, seat: number, def: SkillDef, effect: SkillEffect): boolean {
  const { counts } = paramsOfEffect(effect);
  if (counts.marks !== undefined) {
    const mark = effect.mark;
    if (!mark || spendMarks(b, seat, mark, counts.marks) === null) return false;
  }
  if (counts.discard !== undefined && b.hands[seat].length < counts.discard) {
    return false;
  }
  if (effect.behavior) {
    const check = BEHAVIOR_PRECONDITIONS[effect.behavior];
    if (check && !check(b, seat, def, effect)) return false;
  }
  return true;
}
