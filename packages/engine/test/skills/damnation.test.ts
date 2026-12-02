/**
 * 伤逝♥10（04 ♥10 / 01-P13 / 02 §7 L1）。
 * spec：`docs/superpowers/specs/2026-08-02-skills-batch-2.md` 第 1 步。
 *
 * 三条要害，逐条钉：
 * 1. 数的是**链上牌面**（+2 一颗 / +4 两颗，2026-08-08 裁定），不是**贡献总和**（`chain.total`）
 * 2. L1 命中即得最终值，**跳过 L2/L3/L4**——恩惠的 −2、吟游的活泼板都不作数（P13）
 * 3. 可以掷出 0 → 一张都不摸
 */
import { describe, expect, it } from "vitest";
import { applyAction, projectView, topWindow } from "../../src/index.ts";
import { damnationDice } from "../../src/skills/damnation.ts";
import { SKILL_DATA } from "../../src/skills/data.ts";
import { card, ctx, ctxAfter, roll, table } from "../helpers.ts";
import type { BoardPatch } from "../helpers.ts";
import type { Board, GameState } from "../../src/types.ts";

const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, () => card("G", "9"));

/**
 * 链上 **2 张**（+2 与 +4）→ 骰数 **3**（1 + 2），贡献总和 **6**——三个数故意两两不等，
 * 才测得出伤逝数的到底是骰数、`segments.length` 还是 `total`。
 */
const CHAIN = {
  initiator: 0,
  segments: [
    { seat: 0, face: "+2" as const, draw: 2 },
    { seat: 0, face: "+4" as const, draw: 4 },
  ],
  total: 6,
};

const seated = (skills: (string | null)[], over: BoardPatch = {}): GameState =>
  table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {
    playedPile: [R7],
    drawPile: filler(30),
    currentSeat: 1,
    skills,
    revealed: skills.map((s) => s !== null),
    punish: CHAIN,
    ...over,
  });

/** 座位 1 吃下这条链。`dice` 指定每颗骰的点数（`roll` 是循环的确定性 rng）。 */
const eat = (s: GameState, ...dice: number[]) =>
  applyAction(
    s,
    { type: "respond", seat: 1, windowId: `w${s.version}:punishStack`, choice: "accept" },
    ctx(dice.length ? roll(...dice) : undefined),
  );

/** 这一批里伤逝那条掷骰的公开面；没掷 = undefined。 */
const rolledOf = (r: { events: { type: string; public: Record<string, unknown> }[] }) =>
  r.events.find((e) => e.type === "diceRolled")?.public as { values: number[] } | undefined;

const openWindow = (s: GameState): GameState => ({
  ...s,
  phase: "play",
  resolutionStack: [{
    kind: "window",
    windowType: "punishStack",
    actors: [1],
    deadline: "2026-07-28T12:00:30.000Z",
    defaultChoice: "accept",
    resume: "play",
    publicContext: { total: s.board!.punish!.total },
    privateContext: {},
  }],
});

describe("伤逝♥10：按链上牌面掷骰，不看贡献总和", () => {
  it("链上 +2 与 +4（总和 6）→ 掷 1+2 = 3 颗骰求和；掷 2/1/1 → 摸 4 而不是 6", () => {
    const r = eat(openWindow(seated([null, "heart-10", null])), 2, 1, 1);
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands[1]).toHaveLength(1 + 4);
  });

  it("同一条链掷 1/0/0 → 摸 1（骰数固定 3 颗，点数才是结果）", () => {
    const r = eat(openWindow(seated([null, "heart-10", null])), 1, 0, 0);
    expect(r.state.board!.hands[1]).toHaveLength(1 + 1);
  });

  it("掷出全 0 → 一张都不摸（同强袭①的 0 倍，赌的就是这个）", () => {
    const r = eat(openWindow(seated([null, "heart-10", null])), 0, 0);
    expect(r.state.board!.hands[1]).toHaveLength(1);
    expect(r.state.board!.punish).toBeUndefined();
    // 掷 0 也是一次掷骰：事件照发，记录里才解释得了「摸了 0 张」
    expect(rolledOf(r)?.values).toEqual([0, 0, 0]);
    expect(r.events.find((e) => e.type === "cardsDrawn")!.public).toMatchObject({ count: 0, replacedBy: "伤逝" });
  });

  it("没有伤逝的人照旧吃贡献总和 6 张（对照组，证明上面测的是伤逝不是别的）", () => {
    const r = eat(openWindow(seated([null, null, null])));
    expect(r.state.board!.hands[1]).toHaveLength(1 + 6);
  });
});

describe("伤逝：L1 命中即得最终值，跳过后面所有改摸数（01-P13）", () => {
  // S2b 技能全场唯一，所以伤逝与恩惠不可能在同一个人身上；这里测的是
  // 「伤逝在场时，**别人的**改摸数修正也影响不到他」——恩惠是 targeting: self，
  // 本来就只改自己那次摸牌，所以用它做对照最干净：装在座位 1 上会减，换成伤逝就不减。
  it("恩惠装在同一个座位上会把 6 减成 4；换成伤逝则按掷骰结果，与 −2 无关", () => {
    const withMercy = eat(openWindow(seated([null, "heart-1", null])));
    expect(withMercy.state.board!.hands[1]).toHaveLength(1 + 4); // 6 − 2

    const withDamnation = eat(openWindow(seated([null, "heart-10", null])), 2, 1, 1);
    expect(withDamnation.state.board!.hands[1]).toHaveLength(1 + 4); // 掷 2+1+1，**不是** 6−2
    // 数值撞巧一样，所以再换一组骰点确认它跟着骰子走、不跟着 −2 走
    const other = eat(openWindow(seated([null, "heart-10", null])), 0, 1, 0);
    expect(other.state.board!.hands[1]).toHaveLength(1 + 1);
  });

  it("未亮出 → 不生效（V3）：照旧吃 6 张", () => {
    const s = openWindow(seated([null, "heart-10", null], { revealed: [false, false, false] }));
    const r = eat(s);
    expect(r.state.board!.hands[1]).toHaveLength(1 + 6);
    // V2b 惩罚窗口里亮不出来，所以这一次一颗骰都不掷——不是「骰子没显示」
    expect(rolledOf(r)).toBeUndefined();
  });

  it("被封印 → 不生效（P9 封印含被动）：照旧吃 6 张", () => {
    const s = openWindow(seated([null, "heart-10", null], { statuses: [[], ["封印"], []] }));
    const r = eat(s);
    expect(r.state.board!.hands[1]).toHaveLength(1 + 6);
    expect(rolledOf(r)).toBeUndefined();
  });
});

describe("伤逝：骰数 = 每张 +2 一颗 + 每张 +4 两颗（2026-08-08）", () => {
  /** `roll(...)` 是循环的：给一颗骰的点数，掷几颗都是那个数，所以「摸了几张」直接读出骰数。 */
  const chainOf = (faces: ("+2" | "+4")[]) => ({
    initiator: 0,
    segments: faces.map((face) => ({ seat: 0, face, draw: face === "+2" ? 2 : 4 })),
    total: faces.reduce((n, f) => n + (f === "+2" ? 2 : 4), 0),
  });

  it.each([
    [["+2"], 1],
    [["+2", "+2"], 2],
    [["+4"], 2],
    [["+4", "+4"], 4],
    [["+2", "+4", "+2"], 4],
  ] as const)("%s 的链 → 掷 %i 颗骰（每颗定为 1，故摸到的张数 = 骰数）", (faces, dice) => {
    const s = openWindow(seated([null, "heart-10", null], { punish: chainOf([...faces]) }));
    const r = eat(s, 1);
    expect(r.state.board!.hands[1]).toHaveLength(1 + dice);
    expect(rolledOf(r)?.values).toHaveLength(dice);
  });

  it("一段的贡献被强袭掷成 4，牌面仍是 +2 → 掷 1 颗骰（P13 忽略贡献总和的最狠一例）", () => {
    // 单段：牌面 +2，但强袭把它掷成了 ×2，`draw` 是 4、`total` 也是 4。
    // 若实现误用 total 就会掷 4 颗（这里每颗 2 点 → 8 张），按牌面才是 1 颗 → 2 张。
    const boosted = { initiator: 0, segments: [{ seat: 0, face: "+2" as const, draw: 4 }], total: 4 };
    const s = openWindow(seated([null, "heart-10", null], { punish: boosted }));
    expect(eat(s, 2).state.board!.hands[1]).toHaveLength(1 + 2);
  });

  it("骰数从定义的 values.dice / values.dice_plus4 读取，支持 SkillData 注入（零硬编码）", () => {
    const baseDef = SKILL_DATA.byId.get("heart-10")!;
    const customDef = {
      ...baseDef,
      effects: baseDef.effects!.map((e) => ({ ...e, values: { dice: 3, dice_plus4: 5 } })),
    };
    const customData = { byId: new Map([[customDef.id, customDef]]) };
    const b = seated([null, "heart-10", null]).board!;
    // CHAIN 有 1 张 +2 和 1 张 +4 → 3 + 5 = 8
    expect(damnationDice(b, 1, CHAIN, customData)).toBe(8);
  });
});

describe("伤逝：只改惩罚摸牌，不碰别的摸牌事件（applies_to: [punish]）", () => {
  it("U1 无牌可出摸牌：照旧 1 张，不掷骰", () => {
    // 手上只有红 3，出牌堆是红 7 —— 打得出，所以换成打不出的黄 1 才走摸牌路径
    const s = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [R7],
      drawPile: filler(30),
      currentSeat: 1,
      skills: [null, "heart-10", null],
      revealed: [true, true, true],
    });
    const r = applyAction(s, { type: "drawCard", seat: 1 }, ctx(roll(2)));
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands[1]).toHaveLength(1 + 1);
  });
});

describe("伤逝：replacedBy 进事件（前端要说得出「为什么只摸了这么点」）", () => {
  const drawn = (r: { events: { type: string; public?: Record<string, unknown> }[] }) =>
    r.events.find((e) => e.type === "cardsDrawn")!.public!;

  it("命中 → cardsDrawn.public 带上技能名与真实张数", () => {
    expect(drawn(eat(openWindow(seated([null, "heart-10", null])), 1, 0, 0)))
      .toEqual({ seat: 1, count: 1, replacedBy: "伤逝" });
  });

  it("没命中 → 字段整个不出现（不是 undefined，快照/投影里不留空键）", () => {
    expect(drawn(eat(openWindow(seated([null, null, null]))))).toEqual({ seat: 1, count: 6 });
  });
});

describe("伤逝的骰子当众掷：发 diceRolled，牌桌与记录看得见（issue #15-1）", () => {
  const types = (r: { events: { type: string }[] }) => r.events.map((e) => e.type);

  it("吃下 → [punishAccepted, diceRolled, cardsDrawn]；点数、起因技能都在公开面上，按点数摸完交回合", () => {
    const r = eat(openWindow(seated([null, "heart-10", null])), 2, 1, 1);
    expect(types(r)).toEqual(["punishAccepted", "diceRolled", "cardsDrawn"]);
    // 掷骰者就是摸牌者，所以不带 target（牌桌上不写「小满掷出… · 小满按点数摸牌」）
    expect(r.events[1].public).toEqual({ seat: 1, reason: "damnation", values: [2, 1, 1], skillId: "heart-10" });
    expect(r.events[2].public).toEqual({ seat: 1, count: 4, replacedBy: "伤逝" });
    expect(r.state.board!.currentSeat).toBe(2);
    // 牌桌上的骰子：结算完了照样看得见（从前只投挂起的接管态，这一掷一点痕迹都不留）
    expect(projectView(r.state, 0).dice).toMatchObject({ seat: 1, reason: "damnation", values: [2, 1, 1] });
  });

  it("超时代吃（claimTimeout）走同一条路，同样发 diceRolled", () => {
    const s = openWindow(seated([null, "heart-10", null]));
    const r = applyAction(s, { type: "claimTimeout", seat: 2, windowId: `w${s.version}:punishStack` }, ctxAfter(31_000, roll(0)));
    expect(r.rejected).toBeUndefined();
    expect(types(r)).toEqual(["punishAccepted", "diceRolled", "cardsDrawn"]);
  });

  it("06-Q74 裁定 A：同桌亮着强袭♦1② → 开启 diceTakeover 接管窗口，接管重掷采用新点数、放弃采用原点数", () => {
    // 1) 强袭选择接管重掷：原掷 [0, 0, 1]（合 1），重掷 [2, 2, 2]（合 6）→ 伤逝者摸 6 张并交回合
    const opened = eat(openWindow(seated([null, "heart-10", "diamond-1"])), 0, 0, 1);
    expect(opened.rejected).toBeUndefined();
    expect(types(opened)).toEqual(["punishAccepted", "diceRolled", "diceTakeoverOpened"]);
    expect(topWindow(opened.state)?.windowType).toBe("diceTakeover");
    expect(topWindow(opened.state)?.actors).toEqual([2]);
    expect(opened.state.board!.punish).toBeDefined();
    expect(opened.state.board!.hands[1]).toHaveLength(1); // 骰子未定案前不摸牌

    const taken = applyAction(
      opened.state,
      { type: "respond", seat: 2, windowId: `w${opened.state.version}:diceTakeover`, choice: "takeover" },
      ctx(roll(2)),
    );
    expect(taken.rejected).toBeUndefined();
    expect(topWindow(taken.state)).toBeUndefined();
    expect(types(taken)).toEqual(["diceRolled", "cardsDrawn"]);
    expect(taken.events[0].public).toMatchObject({
      seat: 2,
      reason: "damnation-takeover",
      values: [2, 2, 2],
      skillId: "diamond-1",
    });
    expect(taken.events[1].public).toEqual({ seat: 1, count: 6, replacedBy: "伤逝" });
    expect(taken.state.board!.hands[1]).toHaveLength(1 + 6);
    expect(taken.state.board!.punish).toBeUndefined();
    expect(taken.state.board!.currentSeat).toBe(2);

    // 2) 强袭选择放弃（pass）：采用原点数 [0, 0, 1] → 伤逝者摸 1 张
    const passed = applyAction(
      opened.state,
      { type: "respond", seat: 2, windowId: `w${opened.state.version}:diceTakeover`, choice: "pass" },
      ctx(),
    );
    expect(passed.rejected).toBeUndefined();
    expect(topWindow(passed.state)).toBeUndefined();
    expect(passed.events.map((e) => e.type)).toEqual(["cardsDrawn"]);
    expect(passed.state.board!.hands[1]).toHaveLength(1 + 1);
    expect(passed.state.board!.punish).toBeUndefined();
    expect(passed.state.board!.currentSeat).toBe(2);
  });

  it("01-P14：血棘链首打伤逝受罚者 → 先封印、不掷骰、照贡献总和摸；同桌有强袭也不开窗口", () => {
    const r = eat(openWindow(seated(["diamond-2", "heart-10", "diamond-1"])), 2);
    expect(types(r)).toEqual(["punishAccepted", "sealed", "cardsDrawn"]);
    expect(r.state.board!.hands[1]).toHaveLength(1 + 6);
    expect(topWindow(r.state)).toBeUndefined();
  });

  it("牌堆见底：先掷骰再洗牌（rng 消耗顺序），事件是 掷骰 → 洗回 → 摸牌", () => {
    // 前 3 次 rng 给 2，之后全给 0：掷骰若排在洗牌之后，洗牌会先吃掉这 3 个 2，骰子就成了 0、0、0
    let i = 0;
    const rng = () => (i++ < 3 ? 2.5 : 0.5) / 3;
    const s = openWindow(seated([null, "heart-10", null], { drawPile: [], discardPile: filler(10) }));
    const r = applyAction(s, { type: "respond", seat: 1, windowId: `w${s.version}:punishStack`, choice: "accept" }, ctx(rng));
    expect(types(r)).toEqual(["punishAccepted", "diceRolled", "deckReshuffled", "cardsDrawn"]);
    expect(rolledOf(r)?.values).toEqual([2, 2, 2]);
    expect(r.state.board!.hands[1]).toHaveLength(1 + 6);
  });
});

describe("吃下之前就告诉受罚者：要掷几颗骰（activeWindow.context.eatDice，与结算同一个函数）", () => {
  it("受罚者自己看得见 3 颗（+2 一颗、+4 两颗），吃下时真掷的也是 3 颗；别人的快照里没有", () => {
    const s = openWindow(seated([null, "heart-10", null]));
    expect(projectView(s, 1).activeWindow?.context.eatDice).toBe(3);
    expect(projectView(s, 0).activeWindow?.context.eatDice).toBeUndefined();
    expect(projectView(s, 2).activeWindow?.context.eatDice).toBeUndefined();
    expect(rolledOf(eat(s, 1))?.values).toHaveLength(3);
  });

  it("没有伤逝 / 没亮出 / P14 链首血棘先封掉 → 没有 eatDice（照张数吃）", () => {
    expect(projectView(openWindow(seated([null, null, null])), 1).activeWindow?.context.eatDice).toBeUndefined();
    const hidden = openWindow(seated([null, "heart-10", null], { revealed: [false, false, false] }));
    expect(projectView(hidden, 1).activeWindow?.context.eatDice).toBeUndefined();
    expect(projectView(openWindow(seated(["diamond-2", "heart-10", null])), 1).activeWindow?.context.eatDice).toBeUndefined();
  });

  it("伤逝持有者不是这条链的受罚者 → 他的快照里也没有 eatDice（只投响应者本人）", () => {
    const s = openWindow(seated([null, null, "heart-10"]));
    expect(projectView(s, 2).activeWindow?.context.eatDice).toBeUndefined();
    expect(projectView(s, 1).activeWindow?.context.eatDice).toBeUndefined();
  });

  it("没有惩罚窗口挂着就不给（选了叠之后不能再吃）", () => {
    expect(projectView(seated([null, "heart-10", null]), 1).activeWindow).toBeUndefined();
  });
});
