/**
 * 技能定义的纯数据叶节点模块（无运行时上游依赖）。
 *
 * 将 `skill-defs.json` 加载与 `SKILL_DATA` 索引从 `skills/registry.ts`（依赖 handlers / primitives）
 * 彻底解耦，消除历史上的 `registry → handlers → actions → draw-passives → registry` 循环依赖
 * 以及为此引入的 getter 惰性初始化绕路。
 */
import rawDefs from "./skill-defs.json" with { type: "json" };
import type { SkillDef, SkillDefsDoc } from "./types.ts";

/**
 * 技能定义的唯一产物（由 scripts/gen-skill-defs.ts 从 04-skills-catalog.md 生成）。
 * cast 是必需的一句：JSON 模块的字面量类型会被宽化成 `string`，接不上 `SkillEffectKind`
 * 一类的联合。逐字节的正确性由 CI 的重跑无漂移 + skill-defs.test.ts 守着，不靠这里的类型。
 */
export const skillDefs = rawDefs as SkillDefsDoc;

/** 定义（数值就在定义里）。生产用的那一份是 `SKILL_DATA`；测试与「改数据看行为」注入自己的。 */
export interface SkillData {
  byId: ReadonlyMap<string, SkillDef>;
}

/** 生产用的技能定义索引，模块加载时直接构建完成，零循环依赖。 */
export const SKILL_DATA: SkillData = {
  byId: new Map(skillDefs.skills.map((d) => [d.id, d])),
};
