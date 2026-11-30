/**
 * AI 玩家的决策口径：谁欠动作、反射层喊不喊/抓不抓、兜底挑哪条、给模型多少时间、牌桌写什么。
 *
 * 属性测试**用 `nextBotSeat` 选人**（全员 AI）跑完整局，每一步断言：
 * 1. 清单里的每一条都被引擎**接受**——`buildOptions` 要替 `legalActions` 补齐
 *    「提交前的客户端选择」（无色牌定色、洗牌卡面、弃 N 张、交 N 张、影歌的宣言、恒心的代价牌），
 *    补错了引擎就会拒；
 * 2. 选中的座位要么欠动作（清单非空、兜底给得出且被接受），要么是一次补喊/抓漏喊；
 * 3. 整局没有 AI 被判虚喊（U6：只在回合外补喊）。
 *
 * 隐私不在这里测：入参类型是 `ClientSnapshot`，它的隐私由 `engine/test/edge/snapshot-privacy.test.ts` 守着。
 */
import { describe, expect, it } from "vitest";
import { applyAction, projectView, topWindow } from "../../engine/src/index.ts";
import type { Action, ClientSnapshot, GameState, RulePack } from "../../engine/src/index.ts";
import { NOW, card, ctx, lcg, lobby, table } from "../../engine/test/helpers.ts";
import {
  STEP_CAP_MS, buildOptions, fallback, nextBotSeat, owesAction, reflex, renderTable, thinkBudgetMs,
} from "../src/index.ts";

const MAX_STEPS = 4_000;
const nameOf = (seat: number) => `座位${seat + 1}`;
const at = (ms: number) => new Date(Date.parse(NOW) + ms).toISOString();
const views = (s: GameState, seats: number[]) => seats.map((seat) => ({ seat, view: projectView(s, seat) }));
const respondOf = (v: ClientSnapshot, choice: string) =>
  v.legalActions.find((a): a is Extract<Action, { type: "respond" }> => a.type === "respond" && a.choice === choice)!;

/** 座位 1 打 +2 给座位 2：窗口挂着，`currentSeat` 仍是出牌人。 */
function plus2Window() {
  const plus2 = card("R", "+2");
  const s0 = table(
    [[card("G", "1"), card("G", "2")], [plus2, card("R", "5"), card("R", "6")], [card("B", "+2"), card("G", "3"), card("Y", "4")]],
    { playedPile: [card("R", "7")], currentSeat: 1 },
  );
  const s = applyAction(s0, { type: "playCards", seat: 1, cardIds: [plus2.id] }, ctx()).state;
  expect(topWindow(s)).toMatchObject({ windowType: "punishStack", actors: [2] });
  expect(s.board!.currentSeat).toBe(1);
  return s;
}

/** 抽 3 选 1 期间，0 号座位已经选完（`currentSeat` 仍是 0）。 */
function draftAfterSeat0() {
  const c = ctx(lcg(7));
  const s0 = applyAction(lobby(3, "gods"), { type: "startGame", seat: 0 }, c).state;
  expect(topWindow(s0)?.windowType).toBe("skillDraft");
  const s = applyAction(s0, projectView(s0, 0).legalActions[0], c).state;
  expect(topWindow(s)?.actors).toEqual([1, 2]);
  expect(s.board!.currentSeat).toBe(0);
  return s;
}

describe("owesAction：有窗口时只有窗口里的 actor 欠", () => {
  it("打出 +2 的人被窗口挂起，不欠；受害人欠", () => {
    const s = plus2Window();
    expect(owesAction(projectView(s, 1))).toBe(false);
    expect(owesAction(projectView(s, 2))).toBe(true);
  });

  it("抽 3 选 1：已选完的 0 号座位不欠，还没选的欠（AI 必须自己参与抽选）", () => {
    const s = draftAfterSeat0();
    expect(owesAction(projectView(s, 0))).toBe(false);
    expect(owesAction(projectView(s, 1))).toBe(true);
  });
});

describe("nextBotSeat", () => {
  it("+2 窗口：选受害人，而不是座位号更小、被窗口挂起的出牌人", () => {
    expect(nextBotSeat(views(plus2Window(), [1, 2]), NOW)?.seat).toBe(2);
  });

  it("抽 3 选 1：0 号 AI 选完后轮到下一个 AI", () => {
    expect(nextBotSeat(views(draftAfterSeat0(), [0, 1, 2]), NOW)?.seat).toBe(1);
  });

  it("回合外能亮的技能（极运）不算欠：真人的回合里不叫醒 AI", () => {
    const s = table(
      [[card("R", "1"), card("R", "2")], [card("B", "9"), card("B", "8")], [card("G", "5"), card("R", "6")]],
      { rulePack: "gods", skills: [null, "heart-7", null], currentSeat: 0 },
    );
    expect(buildOptions(projectView(s, 1)).map((o) => o.action.type)).toEqual(["revealSkill"]);
    expect(nextBotSeat(views(s, [1, 2]), NOW)).toBeNull();
  });
});

describe("reflex：U6 只在回合外补喊", () => {
  /** 座位 0 用 +2 打倒数第二张：窗口挂着，回合没交出去，手上 1 张。 */
  function lastButOne() {
    const p2 = card("R", "+2");
    const s0 = table(
      [[p2, card("R", "1")], [card("Y", "+2"), card("Y", "3"), card("Y", "4")], [card("Y", "2"), card("B", "5")]],
      { playedPile: [card("R", "7")], drawPile: Array.from({ length: 20 }, () => card("G", "9")) },
    );
    return applyAction(s0, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
  }

  it("自己回合内持 1 张不喊（抓不到，喊了反而要担交回合时的虚喊罚摸）", () => {
    const s = lastButOne();
    expect(s.board!.currentSeat).toBe(0);
    expect(s.board!.hands[0]).toHaveLength(1);
    expect(reflex(projectView(s, 0), NOW)).toBeNull();
  });

  it("回合交出去之后喊", () => {
    const s = lastButOne();
    const eaten = applyAction(s, respondOf(projectView(s, 1), "accept"), ctx()).state;
    expect(eaten.board!.currentSeat).toBe(2);
    expect(reflex(projectView(eaten, 0), NOW)).toEqual({ type: "callUno", seat: 0 });
  });

  it("U7b 宽限内不抓，过了宽限才抓", () => {
    const s = table(
      [[card("R", "1"), card("R", "2")], [card("R", "5")], [card("Y", "3"), card("Y", "4")]],
      { currentSeat: 2, unoGrace: { seat: 1, until: at(1_000) } },
    );
    expect(reflex(projectView(s, 0), NOW)).toBeNull();
    expect(reflex(projectView(s, 0), at(1_500))).toEqual({ type: "catchUno", seat: 0, target: 1 });
  });
});

describe("fallback 顺序", () => {
  it("可以不摸直接结束（神授、无牌可出）时结束回合，不摸", () => {
    const s = table(
      [[card("B", "9"), card("G", "5")], [card("Y", "3")], [card("Y", "4")]],
      { rulePack: "gods", playedPile: [card("R", "7")], skills: ["heart-5", null, null], revealed: [true, false, false] },
    );
    const v = projectView(s, 0);
    expect(v.legalActions.map((a) => a.type)).toEqual(expect.arrayContaining(["drawCard", "endTurn"]));
    expect(fallback(v)).toEqual({ type: "endTurn", seat: 0 });
  });

  it("摸到能打的牌之后照样先出牌", () => {
    const s0 = table(
      [[card("B", "9"), card("G", "5")], [card("Y", "3")], [card("Y", "4")]],
      { playedPile: [card("R", "7")], drawPile: [card("R", "3"), card("R", "4")] },
    );
    const s = applyAction(s0, { type: "drawCard", seat: 0 }, ctx()).state;
    expect(fallback(projectView(s, 0))?.type).toBe("playCards");
  });
});

describe("thinkBudgetMs", () => {
  const s = plus2Window();
  const v = projectView(s, 2);
  const deadline = Date.parse(v.activeWindow!.deadline);
  it.each([
    ["窗口还剩 30 秒", 30_000, STEP_CAP_MS],
    ["窗口还剩 5 秒：减去落库余量", 5_000, 3_000],
    ["窗口还剩 3.5 秒：刚够 1.5 秒门槛", 3_500, 1_500],
    ["窗口还剩 3.4 秒：差 0.1 秒，不问模型", 3_400, 0],
    ["窗口还剩 3 秒：不够想，不问模型", 3_000, 0],
    ["窗口已经过期", -1_000, 0],
  ])("%s", (_name, left, want) => {
    expect(thinkBudgetMs(v, deadline - left)).toBe(want);
  });
  it("没有窗口：单步上限", () => {
    const free = projectView(table([[card("R", "1")], [card("R", "2")], [card("R", "3")]]), 0);
    expect(thinkBudgetMs(free, Date.parse(NOW))).toBe(STEP_CAP_MS);
  });
});

describe("牌桌文本", () => {
  const base = () => {
    const c = ctx(lcg(7));
    const state = applyAction(lobby(3), { type: "startGame", seat: 0 }, c).state;
    return projectView(state, 0);
  };

  it("把清单逐条编号", () => {
    const view = base();
    const text = renderTable(view, nameOf, buildOptions(view));
    expect(text).toContain("你是座位 1");
    expect(text).toContain("  1. ");
    expect(text).not.toContain("掷出");
  });

  it("挂着骰子时写出谁、为什么、掷了几、对谁", () => {
    const view = base();
    const withTarget = renderTable({ ...view, dice: { seat: 1, reason: "bloodthorn-drain", values: [2, 0], target: 2 } }, nameOf, []);
    expect(withTarget).toContain("座位 2（座位2）因 bloodthorn-drain 掷出 2、0（目标 座位 3（座位3））");
    const noTarget = renderTable({ ...view, dice: { seat: 0, reason: "assault-multiplier", values: [1] } }, nameOf, []);
    expect(noTarget).toContain("座位 1（座位1）因 assault-multiplier 掷出 1");
    expect(noTarget).not.toContain("目标");
  });

  it("骰子行写的是掷骰者亮着的技能名，不是看牌人自己的", () => {
    // 真引擎造骰子：座位 1 亮着强袭，改掷骰打 +2 → 骰子挂在接管窗口上；看牌人座位 0 亮着神授
    const p2 = card("R", "+2");
    const s0 = table(
      [[card("G", "1"), card("G", "2")], [p2, card("R", "5")], [card("Y", "3"), card("Y", "4")]],
      { rulePack: "gods", playedPile: [card("R", "7")], currentSeat: 1, skills: ["heart-5", "diamond-1", null], revealed: [true, true, false] },
    );
    const s = applyAction(s0, { type: "playCards", seat: 1, cardIds: [p2.id], modifiers: ["assault_dice"] }, ctx(lcg(3))).state;
    const view = projectView(s, 0);
    expect(view.dice).toMatchObject({ seat: 1, values: [expect.any(Number)] });
    const line = renderTable(view, nameOf, []).split("\n").find((l) => l.includes("掷出"));
    expect(line).toContain(`座位 2（座位2）因 强袭·${view.dice!.reason} 掷出 ${view.dice!.values[0]}`);
    expect(line).not.toContain("神授");
  });

  it("异议♥8②的 accept:N 选项渲染成中文人话，不泄露原始 token", () => {
    const p2 = card("R", "+2");
    const s0 = table(
      [[p2, card("R", "5")], [card("G", "1"), card("G", "2")], [card("Y", "3"), card("Y", "4")]],
      {
        playedPile: [card("R", "7")],
        skills: [null, "heart-8", null],
        revealed: [false, true, false],
        marks: [{}, { 异: 2 }, {}],
      },
    );
    const s = applyAction(s0, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    const labels = buildOptions(projectView(s, 1)).map((o) => o.label);
    expect(labels).toContain("吃下（弃 1 个异，少摸 1 张）");
    expect(labels).toContain("吃下（弃 2 个异，少摸 2 张）");
    expect(labels.some((l) => l.includes("accept:"))).toBe(false);
  });
});

function playout(seed: number, seats: number, rulePack: RulePack) {
  const rng = lcg(seed);
  let clock = 0;
  let state = applyAction(lobby(seats, rulePack), { type: "startGame", seat: 0 }, ctx(rng)).state;
  const all = state.seats.map((_s, seat) => seat);

  for (let step = 0; step < MAX_STEPS; step++) {
    if (state.phase === "finished") return;
    // 每步推 1.5 秒：跨过 U7b 宽限，抓漏喊才走得到
    const now = at((clock += 1_500));
    const c = ctx(rng, now);
    const turn = nextBotSeat(views(state, all), now);
    expect(turn, `seed ${seed} 步 ${step}：全员 AI 却没人该动`).not.toBeNull();
    const { seat, view } = turn!;
    const options = buildOptions(view);

    for (const o of options) {
      const probe = applyAction(state, o.action, c);
      expect(probe.rejected, `seed ${seed} 步 ${step}「${o.label}」被拒`).toBeUndefined();
    }
    const auto = reflex(view, now);
    if (owesAction(view)) {
      expect(options.length, `seed ${seed} 步 ${step}：清单空了`).toBeGreaterThan(0);
      const safe = fallback(view);
      expect(safe, `seed ${seed} 步 ${step}：兜底没给出动作`).not.toBeNull();
      expect(applyAction(state, safe!, c).rejected, `seed ${seed} 步 ${step}：兜底被拒`).toBeUndefined();
    } else {
      expect(["callUno", "catchUno"], `seed ${seed} 步 ${step}：座位 ${seat} 不欠动作却被选中`).toContain(auto?.type);
    }

    const chosen: Action = auto ?? options[Math.floor(rng() * options.length)].action;
    const r = applyAction(state, chosen, c);
    expect(r.rejected, `seed ${seed} 步 ${step}：选中的动作被拒`).toBeUndefined();
    expect(r.events.map((e) => e.type), `seed ${seed} 步 ${step}：AI 被判虚喊`).not.toContain("unoMiscalled");
    state = r.state;
  }
  throw new Error(`seed ${seed}: ${MAX_STEPS} 步还没打完`);
}

describe("AI 玩家：nextBotSeat 选人打完整局，清单永远可执行、兜底永远给得出", () => {
  for (const rulePack of ["base", "gods"] as RulePack[])
    for (const seats of [3, 4])
      it(`${rulePack} / ${seats} 人：跑 6 局`, () => {
        for (let seed = 1; seed <= 6; seed++) playout(seed * 31 + seats, seats, rulePack);
      });
});
