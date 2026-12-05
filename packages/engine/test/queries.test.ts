// Phase 3 统一查询管线、liveDef 全模式门禁与同层冲突优先级仲裁单测。
import { describe, expect, it } from "vitest";
import { canPayEffectCost, PRIORITY_TIERS, priorityOfEffect, queryColorLock, queryPlayability } from "../src/index.ts";
import { activateSkill, revealSkill } from "../src/actions/skill.ts";
import { allyOf } from "../src/skills/alliance.ts";
import { drawModifiersFor, SKILL_DATA } from "../src/skills/draw-passives.ts";
import { liveDef, liveEffects } from "../src/skills/live.ts";
import { resolveDrawCount } from "../src/skills/primitives/draw-modifier.ts";
import type { SkillData } from "../src/skills/draw-passives.ts";
import type { DrawModifier } from "../src/skills/primitives/draw-modifier.ts";
import type { SkillDef, SkillEffect } from "../src/skills/types.ts";
import type { Board } from "../src/types.ts";
import { card, ctx, table } from "./helpers.ts";
import type { BoardPatch } from "./helpers.ts";

const makeDef = (over: Partial<SkillDef> & { id: string }): SkillDef => ({
  name: over.id,
  suit_rank: "♠0",
  status: "✅",
  summary: "test",
  caveats: null,
  structured: true,
  ...over,
});

const boardOf = (over: BoardPatch = {}, hands = [[card("R", "3")], [card("Y", "1")], [card("B", "2")]]) =>
  table(hands, over).board!;

// ------------------------------------------------------------ canPayEffectCost

describe("canPayEffectCost 统一代价与行为前置校验", () => {
  it("按 effect.mark + values.marks 校验任意标记名（不硬编码魂）", () => {
    const def = SKILL_DATA.byId.get("diamond-3")!;
    const soulSkip = def.effects!.find((e) => e.behavior === "soul_skip")!;
    expect(canPayEffectCost(boardOf({ marks: [{ 魂: 1 }, {}, {}] }), 0, def, soulSkip)).toBe(false);
    expect(canPayEffectCost(boardOf({ marks: [{ 魂: 2 }, {}, {}] }), 0, def, soulSkip)).toBe(true);

    // 自定义标记名（如 盗 / 异 / 陨），只要 mark 与 values.marks 对得上即自动校验
    const customEffect: SkillEffect = { key: "1", kind: "active", mark: "盗", values: { marks: 3 } };
    expect(canPayEffectCost(boardOf({ marks: [{ 盗: 2, 魂: 6 }, {}, {}] }), 0, def, customEffect)).toBe(false);
    expect(canPayEffectCost(boardOf({ marks: [{ 盗: 3 }, {}, {}] }), 0, def, customEffect)).toBe(true);

    // 声明了 values.marks 但缺少 mark 字段 → 视为不可支付（绝不静默退回扣魂）
    const missingMark: SkillEffect = { key: "1", kind: "active", values: { marks: 1 } };
    expect(canPayEffectCost(boardOf({ marks: [{ 魂: 6 }, {}, {}] }), 0, def, missingMark)).toBe(false);
  });

  it("按 values.discard 校验当前手牌数", () => {
    const def = SKILL_DATA.byId.get("spade-1")!;
    const effect = def.effects![0];
    expect(canPayEffectCost(boardOf({}, [[], [card("Y", "1")], [card("B", "2")]]), 0, def, effect)).toBe(false);
    expect(canPayEffectCost(boardOf({}, [[card("R", "3")], [card("Y", "1")], [card("B", "2")]]), 0, def, effect)).toBe(true);

    const discardTwo: SkillEffect = { ...effect, values: { discard: 2, draws: 2 } };
    expect(canPayEffectCost(boardOf({}, [[card("R", "3")], [], []]), 0, def, discardTwo)).toBe(false);
    expect(canPayEffectCost(boardOf({}, [[card("R", "3"), card("R", "4")], [], []]), 0, def, discardTwo)).toBe(true);
  });

  it("按 BEHAVIOR_PRECONDITIONS 分派血棘 / 合纵连横的专属前置条件（吟游无牌面特判，交由通用压制层）", () => {
    const btDef = SKILL_DATA.byId.get("diamond-2")!;
    const btActive = btDef.effects!.find((e) => e.behavior === "bloodthorn_drain")!;
    expect(canPayEffectCost(boardOf(), 0, btDef, btActive)).toBe(false);
    expect(canPayEffectCost(boardOf({ statuses: [[], [{ id: "封印", bySeat: 0 }], []] }), 0, btDef, btActive)).toBe(true);
    expect(canPayEffectCost(boardOf({ statuses: [[], [{ id: "封印", bySeat: 2 }], []] }), 0, btDef, btActive)).toBe(false);

    const allyDef = SKILL_DATA.byId.get("spade-5")!;
    const allySwap = allyDef.effects!.find((e) => e.behavior === "alliance_swap")!;
    expect(canPayEffectCost(boardOf(), 0, allyDef, allySwap)).toBe(false);
    expect(canPayEffectCost(boardOf({ alliance: { allied: true, seats: [0, 1] } }), 0, allyDef, allySwap)).toBe(true);
    // 盟友被封印时双失，前置不满足
    expect(
      canPayEffectCost(
        boardOf({ alliance: { allied: true, seats: [0, 1] }, statuses: [[], ["封印"], []] }),
        0,
        allyDef,
        allySwap,
      ),
    ).toBe(false);

    // 吟游♣5 不再按牌河顶牌做特判：即使顶牌是 +2/+4，只要处于自由态（非惩罚回合/未封印）即可开唱
    const bardDef = SKILL_DATA.byId.get("club-5")!;
    const bardSing = bardDef.effects!.find((e) => e.behavior === "bard_sing")!;
    expect(canPayEffectCost(boardOf({ playedPile: [card("R", "7")] }), 0, bardDef, bardSing)).toBe(true);
    expect(canPayEffectCost(boardOf({ playedPile: [card("R", "+2")] }), 0, bardDef, bardSing)).toBe(true);
    expect(canPayEffectCost(boardOf({ playedPile: [card(null, "+4")] }), 0, bardDef, bardSing)).toBe(true);
  });
});

// ------------------------------------------------------------ liveDef 全模式门禁

describe("liveDef / liveEffects 统一门禁", () => {
  it("未亮出 / 非完整标注 / 被封印（sealable 默认 true）全部拦截", () => {
    const unrevealed = boardOf({ skills: ["heart-1", null, null], revealed: [false, false, false] });
    expect(liveDef(unrevealed, 0, SKILL_DATA)).toBeUndefined();
    expect(liveEffects(unrevealed, 0, SKILL_DATA)).toEqual([]);

    const unstructured = boardOf({ skills: ["star-carnival", null, null], revealed: [true, false, false] });
    expect(liveDef(unstructured, 0, SKILL_DATA)).toBeUndefined();

    const sealed = boardOf({
      skills: ["heart-1", null, null],
      revealed: [true, false, false],
      statuses: [["封印"], [], []],
    });
    expect(liveDef(sealed, 0, SKILL_DATA, { mode: "passive" })).toBeUndefined();
    expect(liveDef(sealed, 0, SKILL_DATA, { mode: "active" })).toBeUndefined();
  });

  it("sealable: false 的技能在被封印时仍通过 passive / active 门禁及 revealSkill / activateSkill / allyOf", () => {
    const unsealable = makeDef({
      id: "test-unsealable",
      sealable: false,
      effects: [
        { key: "passive", kind: "passive" },
        {
          key: "1",
          kind: "active",
          behavior: "steadfast_cycle",
          window: "turn_start",
          stacks_with_turn_limit: true,
          values: { discard: 1, draws: 1 },
        },
      ],
    });
    const data: SkillData = { byId: new Map([[unsealable.id, unsealable]]) };
    const b = boardOf({
      skills: [unsealable.id, unsealable.id, null],
      revealed: [true, true, false],
      statuses: [["封印"], [], []],
      alliance: { allied: true, seats: [0, 1] },
    });
    expect(liveDef(b, 0, data, { mode: "passive" })?.effects).toHaveLength(2);
    expect(liveDef(b, 0, data, { mode: "active" })?.effects).toHaveLength(2);
    // 惩罚回合仍压制主动效果（只有 sealed 被忽略）
    const inPunish: Board = {
      ...b,
      punish: { initiator: 1, segments: [{ seat: 1, face: "+2", draw: 2 }], total: 2 },
    };
    expect(liveDef(inPunish, 0, data, { mode: "active" })?.effects).toHaveLength(0);

    // revealSkill 与 activateSkill 同样尊重 sealable: false
    const hiddenState = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], {
      skills: [unsealable.id, null, null],
      revealed: [false, false, false],
      statuses: [["封印"], [], []],
    });
    const revealed = revealSkill(hiddenState, 0, ctx(), data);
    expect(revealed.rejected).toBeUndefined();
    const activated = activateSkill(
      revealed.state,
      { seat: 0, effectKey: "1", cardIds: [revealed.state.board!.hands[0][0].id] },
      ctx(),
      data,
    );
    expect(activated.rejected).toBeUndefined();

    // allyOf 尊重 sealable: false
    expect(allyOf(b, 0, data)).toBe(1);
    expect(allyOf(b, 1, data)).toBe(0);
  });

  it("mode: passive 忽略惩罚回合压制；mode: active 查全部压制并逐条尊重 suppression_exempt", () => {
    const punish = { initiator: 1, segments: [{ seat: 1, face: "+2" as const, draw: 2 }], total: 2 };
    const b = boardOf({
      skills: ["diamond-3", null, null],
      revealed: [true, false, false],
      currentSeat: 0,
      punish,
    });
    // passive 模式：影歌两条子效果都不受惩罚回合压制
    expect(liveEffects(b, 0, SKILL_DATA, { mode: "passive" }).map((e) => e.key)).toEqual(["1", "2"]);
    // active 模式：①被惩罚回合压制，②因 suppression_exempt: ["punish_turn"] 放行
    expect(liveEffects(b, 0, SKILL_DATA, { mode: "active" }).map((e) => e.key)).toEqual(["2"]);
    // 同时被封印时：封印不可例外，两条全关
    const sealedToo: Board = { ...b, statuses: [[{ id: "封印" }], [], []] };
    expect(liveEffects(sealedToo, 0, SKILL_DATA, { mode: "active" })).toEqual([]);
  });

  it("option_of 与 after_used 闸门在两种模式下均生效", () => {
    // 吟游：未选歌时只留父主动 `1`，选歌后只留 `1` 与所选歌声
    const bard0 = boardOf({ skills: ["club-5", null, null], revealed: [true, false, false] });
    expect(liveEffects(bard0, 0, SKILL_DATA).map((e) => e.key)).toEqual(["1"]);
    const bard1 = { ...bard0, chosen: { "club-5": { key: "战争序", seat: 0 } } };
    expect(liveEffects(bard1, 0, SKILL_DATA).map((e) => e.key)).toEqual(["1", "战争序"]);

    // 八门：未发动①时 `2a`/`2b` 不生效；发动后生效
    const gates0 = boardOf({ skills: ["spade-8", null, null], revealed: [true, false, false] });
    expect(liveEffects(gates0, 0, SKILL_DATA).map((e) => e.key)).toEqual(["1"]);
    const gates1: Board = { ...gates0, usedOnce: [{ "1": true }, {}, {}] };
    expect(liveEffects(gates1, 0, SKILL_DATA).map((e) => e.key)).toEqual(["1", "2a", "2b"]);
  });
});

// ------------------------------------------------------------ queryColorLock & queryPlayability

describe("queryColorLock 与 queryPlayability 查询管线", () => {
  it("queryColorLock 严格按 self_fixed > self_lock > global_lock 归约", () => {
    const base = boardOf({
      skills: ["heart-9", "club-5", null],
      revealed: [true, true, false],
      activeColor: "R",
      chosen: {
        "heart-9": { key: "G", seat: 0 },
        "club-5": { key: "行进曲", seat: 1 },
      },
      statuses: [["五彩"], ["五彩"], []],
    });
    // 座位 0 同时拥有专精(G) + 五彩(R) + 全场行进曲(R) → self_fixed 胜出
    expect(queryColorLock(base, 0, SKILL_DATA)).toEqual({ kind: "self_fixed", color: "G" });
    // 座位 1 拥有五彩(R) + 全场行进曲(R) → self_lock 胜出
    expect(queryColorLock(base, 1, SKILL_DATA)).toEqual({ kind: "self_lock", color: "R" });
    // 座位 2 仅受全场行进曲影响 → global_lock
    expect(queryColorLock(base, 2, SKILL_DATA)).toEqual({ kind: "global_lock", color: "R" });

    // 无跟色（开局翻出无色牌）时：self_lock / global_lock 无色可守返回 null，self_fixed 仍锁定专精色
    const noActive = { ...base, activeColor: null };
    expect(queryColorLock(noActive, 0, SKILL_DATA)).toEqual({ kind: "self_fixed", color: "G" });
    expect(queryColorLock(noActive, 1, SKILL_DATA)).toBeNull();
    expect(queryColorLock(noActive, 2, SKILL_DATA)).toBeNull();
  });

  it("queryPlayability 统一归口常规可打性与精英点数改写", () => {
    const b = boardOf(
      {
        skills: ["heart-3", null, null],
        revealed: [true, false, false],
        playedPile: [card("R", "4")],
        activeColor: "R",
      },
      [[card("B", "3"), card("R", "9"), card("B", "7")], [card("Y", "1")], [card("G", "2")]],
    );
    // 红 9 同色常规可打，不触发 valueOverride
    expect(queryPlayability(b, 0, b.hands[0][1], SKILL_DATA)).toEqual({ playable: true, valueOverride: null });
    // 蓝 3 常规不可打，但精英 +1 = 4 匹配牌顶 4
    const boost = queryPlayability(b, 0, b.hands[0][0], SKILL_DATA);
    expect(boost.playable).toBe(false);
    expect(boost.valueOverride?.value).toBe(4);
    // 蓝 7 常规不可打，加点为 8 仍不匹配牌顶 4
    expect(queryPlayability(b, 0, b.hands[0][2], SKILL_DATA)).toEqual({ playable: false, valueOverride: null });
  });
});

// ------------------------------------------------------------ L1 / L4 优先级与 APNAP 仲裁

describe("resolveDrawCount 冲突优先级仲裁（priority DESC → scope → APNAP）", () => {
  const req = { kind: "punish" as const, base: 6, seat: 0 };

  it("L1 冲突：priority DESC 优先于 scope 与 APNAP，与输入数组顺序无关", () => {
    const low: DrawModifier = { layer: "L1", source: "A", value: 2, scope: "self", seat: 0, priority: 0 };
    const high: DrawModifier = { layer: "L1", source: "B", value: 5, scope: "global", seat: 2, priority: 1 };
    expect(resolveDrawCount(req, [low, high], { currentSeat: 0, direction: 1, seatCount: 3 })).toMatchObject({
      count: 5,
      replacedBy: "B",
    });
    expect(resolveDrawCount(req, [high, low], { currentSeat: 0, direction: 1, seatCount: 3 })).toMatchObject({
      count: 5,
      replacedBy: "B",
    });
  });

  it("L1 冲突：同优先级时 self 胜过 global；同 scope 时按 APNAP 行动顺位距离决胜（顺/逆时针）", () => {
    const g: DrawModifier = { layer: "L1", source: "Global", value: 4, scope: "global", seat: 0 };
    const s: DrawModifier = { layer: "L1", source: "Self", value: 1, scope: "self", seat: 2 };
    expect(resolveDrawCount(req, [g, s], { currentSeat: 0, direction: 1, seatCount: 4 }).replacedBy).toBe("Self");
    expect(resolveDrawCount(req, [s, g], { currentSeat: 0, direction: 1, seatCount: 4 }).replacedBy).toBe("Self");

    // 4 人局 currentSeat=2：顺时针顺位 2→3→0→1（seat 3 胜过 seat 1）；逆时针顺位 2→1→0→3（seat 1 胜过 seat 3）
    const s1: DrawModifier = { layer: "L1", source: "Seat1", value: 1, scope: "global", seat: 1 };
    const s3: DrawModifier = { layer: "L1", source: "Seat3", value: 3, scope: "global", seat: 3 };
    expect(resolveDrawCount(req, [s1, s3], { currentSeat: 2, direction: 1, seatCount: 4 })).toMatchObject({
      count: 3,
      replacedBy: "Seat3",
    });
    expect(resolveDrawCount(req, [s3, s1], { currentSeat: 2, direction: 1, seatCount: 4 })).toMatchObject({
      count: 3,
      replacedBy: "Seat3",
    });
    expect(resolveDrawCount(req, [s1, s3], { currentSeat: 2, direction: -1, seatCount: 4 })).toMatchObject({
      count: 1,
      replacedBy: "Seat1",
    });
    expect(resolveDrawCount(req, [s3, s1], { currentSeat: 2, direction: -1, seatCount: 4 })).toMatchObject({
      count: 1,
      replacedBy: "Seat1",
    });
  });

  it("L4 冲突：priority DESC → scope (self > global) → APNAP 行动顺位", () => {
    const selfLow: DrawModifier = { layer: "L4", source: "SelfLow", scope: "self", value: 2, seat: 0, priority: 0 };
    const globalHigh: DrawModifier = { layer: "L4", source: "GlobalHigh", scope: "global", value: 1, seat: 2, priority: 2 };
    expect(resolveDrawCount(req, [selfLow, globalHigh], { currentSeat: 0, direction: 1, seatCount: 4 }).count).toBe(1);
    expect(resolveDrawCount(req, [globalHigh, selfLow], { currentSeat: 0, direction: 1, seatCount: 4 }).count).toBe(1);

    // 同优先级 + 同 scope (global) → APNAP 决胜（4 人局 currentSeat=1 顺时针：1→2→3→0，seat 2 胜过 seat 0）
    const g0: DrawModifier = { layer: "L4", source: "G0", scope: "global", value: 0, seat: 0 };
    const g2: DrawModifier = { layer: "L4", source: "G2", scope: "global", value: 4, seat: 2 };
    expect(resolveDrawCount(req, [g0, g2], { currentSeat: 1, direction: 1, seatCount: 4 }).count).toBe(4);
    expect(resolveDrawCount(req, [g2, g0], { currentSeat: 1, direction: 1, seatCount: 4 }).count).toBe(4);
    // 逆时针：1→0→3→2，seat 0 胜过 seat 2
    expect(resolveDrawCount(req, [g0, g2], { currentSeat: 1, direction: -1, seatCount: 4 }).count).toBe(0);
    expect(resolveDrawCount(req, [g2, g0], { currentSeat: 1, direction: -1, seatCount: 4 }).count).toBe(0);
  });

  it("drawModifiersFor 消费 SkillEffect.priority 并携带来源 seat", () => {
    const hiDef = makeDef({
      id: "l4-hi",
      name: "高优覆盖",
      effects: [{
        key: "p",
        kind: "passive",
        window: "on_draw",
        targeting: "global",
        priority: true,
        modifies: ["draw_count"],
        layer: ["L4"],
        values: { L4: 3 },
      }],
    });
    const loDef = makeDef({
      id: "l4-lo",
      name: "普通覆盖",
      effects: [{
        key: "p",
        kind: "passive",
        window: "on_draw",
        targeting: "self",
        modifies: ["draw_count"],
        layer: ["L4"],
        values: { L4: 1 },
      }],
    });
    const data: SkillData = { byId: new Map([[hiDef.id, hiDef], [loDef.id, loDef]]) };
    const b = boardOf({
      skills: ["l4-lo", "l4-hi", null],
      revealed: [true, true, false],
      currentSeat: 0,
    });
    const mods = drawModifiersFor(b, req, data);
    expect(mods).toEqual([
      { layer: "L4", source: "普通覆盖", scope: "self", value: 1, seat: 0 },
      { layer: "L4", source: "高优覆盖", scope: "global", value: 3, seat: 1, priority: 1 },
    ]);
    // 即使 普通覆盖 是 scope: self 且在 seat 0，高优覆盖因 priority: true (1 > 0) 胜出
    expect(resolveDrawCount(req, mods, { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(3);
  });

  it("多级 PRIORITY_TIERS 严格满足 absolute(100) > override(50) > high(10) > elevated/true(1) > normal/default(0) > low(-10)", () => {
    expect(priorityOfEffect({ priority: PRIORITY_TIERS.absolute })).toBe(100);
    expect(priorityOfEffect({ priority: PRIORITY_TIERS.override })).toBe(50);
    expect(priorityOfEffect({ priority: PRIORITY_TIERS.high })).toBe(10);
    expect(priorityOfEffect({ priority: true })).toBe(PRIORITY_TIERS.elevated);
    expect(priorityOfEffect({ priority: PRIORITY_TIERS.normal })).toBe(0);
    expect(priorityOfEffect({ priority: false })).toBeUndefined();
    expect(priorityOfEffect({ priority: PRIORITY_TIERS.low })).toBe(-10);

    const tiered: DrawModifier[] = [
      { layer: "L4", source: "low", scope: "self", value: 9, seat: 0, priority: PRIORITY_TIERS.low },
      { layer: "L4", source: "normal", scope: "self", value: 8, seat: 0 },
      { layer: "L4", source: "elevated", scope: "global", value: 7, seat: 1, priority: PRIORITY_TIERS.elevated },
      { layer: "L4", source: "high", scope: "global", value: 6, seat: 2, priority: PRIORITY_TIERS.high },
      { layer: "L4", source: "override", scope: "global", value: 5, seat: 2, priority: PRIORITY_TIERS.override },
      { layer: "L4", source: "absolute", scope: "global", value: 4, seat: 2, priority: PRIORITY_TIERS.absolute },
    ];
    expect(resolveDrawCount(req, tiered, { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(4);
    expect(resolveDrawCount(req, tiered.slice(0, 5), { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(5);
    expect(resolveDrawCount(req, tiered.slice(0, 4), { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(6);
    expect(resolveDrawCount(req, tiered.slice(0, 3), { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(7);
    expect(resolveDrawCount(req, tiered.slice(0, 2), { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(8);
    expect(resolveDrawCount(req, tiered.slice(0, 1), { currentSeat: 0, direction: 1, seatCount: 3 }).count).toBe(9);
  });
});
