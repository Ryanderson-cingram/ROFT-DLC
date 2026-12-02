import { DEFAULT_ENGINE_CONFIG } from "@roft/engine";
import type { NameOf } from "./hud-copy.ts";
import { skillById } from "./skills.ts";

/** 默认骰面集合（单一事实源：直接取自 `@roft/engine::DEFAULT_ENGINE_CONFIG.dice.sides`）。 */
export const DEFAULT_DICE_SIDES: readonly number[] = DEFAULT_ENGINE_CONFIG.dice.sides;

/** 仅用于兼容未携带 `skillId` 的历史事件：按引擎 `reason` 前缀回退对应技能名。 */
const LEGACY_REASON_SKILL_NAME: Readonly<Record<string, string>> = {
  bloodthorn: "血棘",
  assault: "强袭",
  damnation: "伤逝",
  nightlord: "司夜",
};

export interface DiceMetaLike {
  reason?: string;
  skillId?: string | null;
  sides?: readonly number[];
}

/** 获取本次掷骰的有效骰面集合（优先读取事件/快照下发的 `sides`，缺省回退引擎默认配置）。 */
export function diceSidesOf(dice?: DiceMetaLike | null): readonly number[] {
  return dice?.sides && dice.sides.length > 0 ? dice.sides : DEFAULT_DICE_SIDES;
}

/**
 * 将掷骰元数据翻译为统一的中文标题（如「血棘掷骰」「强袭重掷」）。
 * 优先按 `skillId` 查技能注册表，零硬编码新技能；旧事件按 `reason` 前缀兜底。
 */
export function diceLabel(dice?: DiceMetaLike | null): string {
  if (!dice) return "掷骰";
  const isTakeover = Boolean(dice.reason?.endsWith("-takeover"));
  const verb = isTakeover ? "重掷" : "掷骰";

  if (dice.skillId) {
    const skillName = skillById(dice.skillId)?.name;
    if (skillName) return `${skillName}${verb}`;
  }

  if (dice.reason) {
    const baseKey = dice.reason.replace(/-takeover$/, "").split(/[-_:]/)[0];
    const fallbackName = LEGACY_REASON_SKILL_NAME[baseKey];
    if (fallbackName) return `${fallbackName}${verb}`;
  }

  return verb;
}

/** 构造骰子舞台说明文案（如「血棘掷骰 · 阿凛 → 小满」或「伤逝掷骰 · 小满」）。 */
export function diceCaption(
  dice: DiceMetaLike & { seat: number; target?: number },
  nameOf: NameOf,
): string {
  const base = `${diceLabel(dice)} · ${nameOf(dice.seat)}`;
  return typeof dice.target === "number" ? `${base} → ${nameOf(dice.target)}` : base;
}
