// 显式 Behavior 与 Mark 完整性校验（Phase 3）。
//
// 取代原先依赖字段组合/否定猜测机制的脆弱指纹匹配：
// 1. 每个具名机制谓词都基于显式 `e.behavior === "..."`，且在全部 60 条技能中精确命中预期子效果；
// 2. `SkillBehavior` 联合中的每一项都有真实落点且无漂移；
// 3. 所有涉及标记计价/上限的子效果均显式标注 `mark`（且与 `mark_cap` 一致）；
// 4. 所有已完整标注的 `kind: active` 子效果均声明了已注册在 `HANDLERS` 中的 `behavior`。
import { describe, expect, it } from "vitest";
import { isSealGrant } from "../../src/actions/bloodthorn.ts";
import { isAssaultDice, isTakeover } from "../../src/actions/dice.ts";
import { isFinalCardRelax, isStealDice, isStealSwap } from "../../src/actions/nightlord.ts";
import { isFarstar } from "../../src/actions/punish.ts";
import { isRaid } from "../../src/actions/raid.ts";
import { offersDrawDiscard } from "../../src/skills/alliance.ts";
import { locksColorGlobally } from "../../src/skills/bard.ts";
import { isReplacement } from "../../src/skills/damnation.ts";
import { isDissentBounce, isDissentDiscard, isDissentGain } from "../../src/skills/dissent.ts";
import { waivesDrawObligation } from "../../src/skills/gift.ts";
import { HANDLERS } from "../../src/skills/handlers.ts";
import { grantsMultiPlay, overridesCardValue } from "../../src/skills/primitives/playability.ts";
import { skillDefs } from "../../src/skills/registry.ts";
import { definesColorAtReveal } from "../../src/skills/specialty.ts";
import { grantsOnTurnEnd } from "../../src/skills/turn-end.ts";
import type { SkillBehavior, SkillEffect } from "../../src/skills/types.ts";

const effects = skillDefs.skills.flatMap((s) => (s.effects ?? []).map((e) => [`${s.id}#${e.key}`, e, s] as const));
const hitsOf = (pick: (e: SkillEffect) => boolean) => effects.filter(([, e]) => pick(e)).map(([at]) => at);

describe("显式 behavior 谓词：每个判据只命中它自己的那几条子效果", () => {
  it.each([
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

describe("全 60 条技能的 behavior 与 mark 完整性守门", () => {
  const EXPECTED_BEHAVIORS: Record<SkillBehavior, string[]> = {
    card_value_boost: ["heart-3#1"],
    multi_play: ["heart-4#1"],
    waive_draw_obligation: ["heart-5#passive"],
    dissent_bounce: ["heart-8#1"],
    dissent_gain: ["heart-8#2a"],
    dissent_spend: ["heart-8#2b"],
    specialty_color: ["heart-9#on_reveal"],
    damnation_roll: ["heart-10#passive"],
    assault_dice: ["diamond-1#1"],
    dice_takeover: ["diamond-1#2"],
    seal_on_punish: ["diamond-2#passive"],
    bloodthorn_drain: ["diamond-2#1"],
    soul_harvest: ["diamond-3#1"],
    soul_skip: ["diamond-3#2"],
    raid_interrupt: ["diamond-10#1"],
    farstar_stack: ["diamond-j#1"],
    steadfast_cycle: ["spade-1#1"],
    alliance_pair: ["spade-5#1a", "spade-6#1a"],
    alliance_swap: ["spade-5#1b", "spade-6#1b"],
    alliance_draw_offer: ["spade-5#2", "spade-6#2"],
    eight_gates_draw: ["spade-8#1"],
    turn_end_status_grant: ["spade-8#2a"],
    steal_dice: ["club-3#1"],
    steal_swap: ["club-3#2"],
    final_card_relax: ["club-3#3"],
    bard_sing: ["club-5#1"],
    global_color_lock: ["club-5#行进曲"],
  };

  it("SkillBehavior 的每一项都精确映射到预期子效果集合", () => {
    for (const [behavior, expected] of Object.entries(EXPECTED_BEHAVIORS)) {
      expect(hitsOf((e) => e.behavior === behavior), `behavior=${behavior}`).toEqual(expected);
    }
  });

  it("所有涉及 values.marks 或 mark_cap 的子效果都显式标注了 mark", () => {
    const marked: [string, string][] = [];
    for (const [at, e] of effects) {
      if (e.values?.marks !== undefined || (e.mark_cap && Object.keys(e.mark_cap).length > 0)) {
        expect(e.mark, `${at} 涉及标记却缺少 mark 字段`).toBeTruthy();
        if (e.mark_cap) {
          expect(Object.keys(e.mark_cap), `${at} 的 mark_cap 应包含 mark「${e.mark}」`).toContain(e.mark);
        }
      }
      if (e.mark) marked.push([at, e.mark]);
    }
    expect(marked).toEqual([
      ["heart-8#2a", "异"],
      ["heart-8#2b", "异"],
      ["diamond-3#1", "魂"],
      ["diamond-3#2", "魂"],
      ["club-3#1", "盗"],
      ["club-3#2", "盗"],
      ["club-3#3", "盗"],
    ]);
  });

  it("所有已完整标注的 active 子效果都带有已注册于 HANDLERS 的显式 behavior", () => {
    for (const [at, e, s] of effects) {
      if (!s.structured || e.kind !== "active") continue;
      expect(e.behavior, `${at} 是 active 但缺少显式 behavior`).toBeTruthy();
      expect(HANDLERS[e.behavior!], `${at} 的 behavior「${e.behavior}」未在 HANDLERS 注册`).toBeTypeOf("function");
    }
  });
});
