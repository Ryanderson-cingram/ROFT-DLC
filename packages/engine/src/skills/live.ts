/**
 * 「`seat` 的技能此刻有哪些子效果在生效」的共同出口（01-V3 / 01-P9 / 02 §6）。
 *
 * 被动类的消费者（回合末赋状态、摸牌修正、全场锁色、免疫、专精定色、伤逝、异议、合纵连横②）
 * 从前各抄一遍「亮出了没 / 完整标注了没 / 封印了没」，逐条的闸门（`option_of`）也要各自记得问——
 * 加一道闸就得逐个去补，漏一个就是 #15-3（八门只亮出、没发动就拿到了五彩）。
 * 现在它们都从这里拿定义：交出去的 `effects` 已经过了每一道闸，消费者只管按形状挑。
 *
 * 判的全是定义与牌桌上的公开事实，不认技能 id。
 */
import { suppressionOf } from "./primitives/suppression.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillDef } from "./types.ts";
import type { Board } from "../types.ts";

/**
 * `seat` 此刻在生效的定义；undefined = 这个人的技能对局面毫无影响。技能级三道：
 * - V3：没亮出不算
 * - 部分标注的条目（只搬了 §7 layer 的那些）声称不了自己机器可执行，不算
 * - P9：被封印时整张关掉（`sealable` 缺席 = 默认可封，02 §1）。**只看封印一个源**：
 *   `punishTurn` 按 P1/T3 关的是**主动**，被动照常结算（V8）——拿它压被动会让恩惠在每一次惩罚里都失效
 *
 * 子效果级两道，都是「本条依赖同技能的另一条」（02 §6），过不了的从 `effects` 里拿掉：
 * - `option_of`：被选中的那一支才算数（吟游♣5 的四支歌声；按技能存一份，后选覆盖先选，06-Q66）
 * - `after_used`：同技能那条 `once: once` 发动过才算数（八门♠8 的五彩与 +1，06-Q69 修订 / Q73）
 *
 * ponytail: `actions/` 下的 raid / nightlord / punish(远星) / bloodthorn / dice 与 `gift.ts`、`playability.ts`
 * 还各自判亮出与封印、没走这里（有的还连惩罚回合一起压）。今天那几条定义上没有子效果级闸门，行为一致；
 * 哪天给它们标 `option_of` / `after_used`，先把那一处换成 `liveDef`。
 */
export function liveDef(b: Board, seat: number, data: SkillData): SkillDef | undefined {
  const id = b.skills[seat];
  if (!id || !b.revealed[seat]) return undefined;
  const def = data.byId.get(id);
  if (!def || def.structured !== true) return undefined;
  if (def.sealable !== false && suppressionOf(b, seat).includes("sealed")) return undefined;
  const effects = (def.effects ?? []).filter(
    (e) =>
      (!e.option_of || b.chosen?.[def.id]?.key === e.key) &&
      // 读的是整局一次那本账：S18c「重获则重置」将来清的也是它，清了就要重新发动才算（06-Q73 待确认）
      (!e.after_used || !!b.usedOnce?.[seat]?.[e.after_used]),
  );
  return { ...def, effects };
}
