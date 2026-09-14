// 形状唯一性（02 §6「引擎按完整判据元组认机制」，2026-09-13，#15-4）。
//
// 引擎不认技能 id，按子效果的形状找机制——所以两个机制一旦标成同一个形状，
// 引擎就把 A 的能力发给 B，而且只在牌桌上恰好凑出那一步时才看得出来。
// #15-4 就是这么来的：专精♥9② 与并列♥4 的围栏块逐字段相同，亮出专精白拿了多打。
// 从前的补法是逐技能加一条「X 不能多打」，下一个撞进来的技能照样漏。
//
// 这里直接拿 skill-defs.json 的**全部 60 条**（含部分标注）过每一个具名谓词，
// 断言命中的恰好是预期那几条子效果。新标注撞进别人的判据，这里当场红。
// 断言的是命中**集合**而不是「只命中一条」：有意的对称共用（合纵/连横②）照实列出。
import { describe, expect, it } from "vitest";
import { isAssaultDice, isTakeover } from "../../src/actions/dice.ts";
import { isSealGrant } from "../../src/actions/bloodthorn.ts";
import { isFinalCardRelax, isStealDice, isStealSwap } from "../../src/actions/nightlord.ts";
import { isFarstar } from "../../src/actions/punish.ts";
import { isRaid } from "../../src/actions/raid.ts";
import { offersDrawDiscard } from "../../src/skills/alliance.ts";
import { locksColorGlobally } from "../../src/skills/bard.ts";
import { isReplacement } from "../../src/skills/damnation.ts";
import { isDissentBounce, isDissentDiscard, isDissentGain } from "../../src/skills/dissent.ts";
import { waivesDrawObligation } from "../../src/skills/gift.ts";
import { grantsMultiPlay, overridesCardValue } from "../../src/skills/primitives/playability.ts";
import { skillDefs } from "../../src/skills/registry.ts";
import { definesColorAtReveal } from "../../src/skills/specialty.ts";
import { grantsOnTurnEnd } from "../../src/skills/turn-end.ts";
import type { SkillEffect } from "../../src/skills/types.ts";

const effects = skillDefs.skills.flatMap((s) => (s.effects ?? []).map((e) => [`${s.id}#${e.key}`, e] as const));
const hitsOf = (pick: (e: SkillEffect) => boolean) => effects.filter(([, e]) => pick(e)).map(([at]) => at);

describe("按形状认机制：每个判据只命中它自己的那几条子效果", () => {
  it.each([
    // #15-4 的两条：多打只认 play_count；末牌放宽挡住专精②（duration）与远星（没有 values.marks）
    ["grantsMultiPlay（并列♥4 多打）", grantsMultiPlay, ["heart-4#1"]],
    ["isFinalCardRelax（司夜♣3③ 末牌放宽）", isFinalCardRelax, ["club-3#3"]],
    ["overridesCardValue（精英♥3）", overridesCardValue, ["heart-3#1"]],
    ["definesColorAtReveal（专精♥9 亮出定色）", definesColorAtReveal, ["heart-9#on_reveal"]],
    ["locksColorGlobally（吟游♣5 行进曲）", locksColorGlobally, ["club-5#行进曲"]],
    ["isFarstar（远星♦J）", isFarstar, ["diamond-j#1"]],
    ["isRaid（劫营♦10）", isRaid, ["diamond-10#1"]],
    ["isDissentBounce（异议♥8①）", isDissentBounce, ["heart-8#1"]],
    ["isDissentGain（异议♥8② 获异）", isDissentGain, ["heart-8#2a"]],
    ["isDissentDiscard（异议♥8② 弃异）", isDissentDiscard, ["heart-8#2b"]],
    ["isTakeover（强袭♦1② 接管掷骰）", isTakeover, ["diamond-1#2"]],
    ["isAssaultDice（强袭♦1① 掷倍率）", isAssaultDice, ["diamond-1#1"]],
    ["isStealDice（司夜♣3① 获盗）", isStealDice, ["club-3#1"]],
    ["isStealSwap（司夜♣3② 盲换）", isStealSwap, ["club-3#2"]],
    ["isSealGrant（血棘♦2 封印）", isSealGrant, ["diamond-2#passive"]],
    // 有意的对称共用：合纵与连横的②是同一条机制，只差 values 里的张数（01-S14）
    ["offersDrawDiscard（合纵♠5 / 连横♠6②）", offersDrawDiscard, ["spade-5#2", "spade-6#2"]],
    ["grantsOnTurnEnd（八门♠8② 回合末五彩）", grantsOnTurnEnd, ["spade-8#2a"]],
    ["waivesDrawObligation（神授♥5）", waivesDrawObligation, ["heart-5#passive"]],
    ["isReplacement（伤逝♥10 的 L1 替换）", isReplacement, ["heart-10#passive"]],
  ] as const)("%s", (_name, pick, expected) => {
    expect(hitsOf(pick)).toEqual(expected);
  });
});
