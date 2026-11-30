/**
 * 牌桌上的骰子 = 上一个动作批次的最后一次掷骰（issue #15-1，`index.ts::recordDice`）。
 *
 * 从前快照的 `dice` 只投 `pendingDice`——强袭②的接管窗口挂着时才有。场上没有亮着的强袭时
 * （绝大多数牌桌）血棘①、司夜①的骰子都在同一个 apply 里结算完，快照里一点痕迹都不留；
 * 接管重掷之后的点数同样看不见。
 */
import { describe, expect, it } from "vitest";
import { applyAction, projectView, topWindow } from "../src/index.ts";
import { card, ctx, roll, table } from "./helpers.ts";
import type { BoardPatch } from "./helpers.ts";
import type { GameState } from "../src/types.ts";

const deck = () => Array.from({ length: 30 }, () => card("G", "9"));
const wid = (s: GameState) => `w${s.version}:${topWindow(s)!.windowType}`;

/** 座位 0 持血棘、已把座位 1 封住；座位 0 手里有一张红 +2（下一个动作用得上）。 */
const sealedTable = (over: BoardPatch = {}) =>
  table([[card("R", "+2"), card("R", "3")], [card("Y", "1"), card("Y", "5")], [card("Y", "2")]], {
    skills: ["diamond-2", null, null],
    revealed: [true, false, false],
    statuses: [[], ["封印"], []],
    sealedBy: [null, 0, null],
    playedPile: [card("R", "7")],
    drawPile: deck(),
    ...over,
  });
const drain = (s: GameState, rng = roll(2)) => applyAction(s, { type: "activateSkill", seat: 0, effectKey: "1" }, ctx(rng));

describe("当场结算的掷骰也上牌桌", () => {
  it("血棘①（场上没有强袭）：结算完，每个座位的快照里都有这一掷与被放血的人", () => {
    const r = drain(sealedTable());
    expect(topWindow(r.state)).toBeUndefined();
    for (const seat of [0, 1, 2])
      expect(projectView(r.state, seat).dice).toMatchObject({ seat: 0, reason: "bloodthorn-drain", values: [2], target: 1 });
  });

  it("下一个动作没掷骰 → 骰子撤掉", () => {
    const drained = drain(sealedTable()).state;
    const next = applyAction(drained, { type: "playCards", seat: 0, cardIds: [drained.board!.hands[0][0].id] }, ctx());
    expect(next.rejected).toBeUndefined();
    expect(projectView(next.state, 1).dice).toBeUndefined();
  });

  it("补喊 / 抓漏喊不算新的动作批次：骰子留着，而且还是同一掷（rolledAt 不变，UI 不重播）", () => {
    // 座位 0 放完血手里剩 2 张；给座位 2 一张让他持 1 张未喊，好让座位 1 去抓
    const drained = drain(sealedTable()).state;
    const before = projectView(drained, 1).dice!;
    expect(before.rolledAt).toBe(drained.version);

    const called = applyAction(drained, { type: "callUno", seat: 1 }, ctx());
    expect(called.rejected).toBeUndefined();
    expect(called.state.version).toBe(drained.version + 1);
    expect(projectView(called.state, 1).dice).toEqual(before);

    const exposed: GameState = { ...drained, board: { ...drained.board!, currentSeat: 0 } };
    const caught = applyAction(exposed, { type: "catchUno", seat: 1, target: 2 }, ctx(roll(0), "2026-07-28T12:05:00.000Z"));
    expect(caught.rejected).toBeUndefined();
    expect(projectView(caught.state, 1).dice).toEqual(before);
  });

  it("被拒的动作不动它", () => {
    const drained = drain(sealedTable()).state;
    const bad = applyAction(drained, { type: "drawCard", seat: 2 }, ctx());
    expect(bad.rejected).toBeDefined();
    expect(projectView(bad.state, 1).dice).toMatchObject({ seat: 0, reason: "bloodthorn-drain", values: [2], target: 1 });
  });

  it("接管重掷之后画的是重掷的点数（掷者是强袭者，目标照旧）", () => {
    const withAssault = sealedTable({ skills: ["diamond-2", null, "diamond-1"], revealed: [true, false, true] });
    const rolled = drain(withAssault).state;
    // 窗口挂着时投的是挂起的原掷
    expect(projectView(rolled, 1).dice).toMatchObject({ seat: 0, reason: "bloodthorn-drain", values: [2], target: 1 });
    const taken = applyAction(rolled, { type: "respond", seat: 2, windowId: wid(rolled), choice: "takeover" }, ctx(roll(0)));
    expect(taken.rejected).toBeUndefined();
    expect(projectView(taken.state, 1).dice).toMatchObject({ seat: 2, reason: "bloodthorn-drain-takeover", values: [0], target: 1 });
  });

  it("接管窗口里选放弃：这一批没有新掷骰，骰子随之撤掉（hud spec：最近一个批次的最后一掷）", () => {
    const withAssault = sealedTable({ skills: ["diamond-2", null, "diamond-1"], revealed: [true, false, true] });
    const rolled = drain(withAssault).state;
    const passed = applyAction(rolled, { type: "respond", seat: 2, windowId: wid(rolled), choice: "pass" }, ctx());
    expect(passed.rejected).toBeUndefined();
    expect(projectView(passed.state, 1).dice).toBeUndefined();
  });

  it("GameState 要存库：JSON 往返之后投影一致，接着跑下一个动作也一致", () => {
    const drained = drain(sealedTable()).state;
    const wire: GameState = JSON.parse(JSON.stringify(drained));
    expect(projectView(wire, 1).dice).toMatchObject({ seat: 0, reason: "bloodthorn-drain", values: [2], target: 1 });
    const id = drained.board!.hands[0][0].id;
    const a = applyAction(drained, { type: "playCards", seat: 0, cardIds: [id] }, ctx());
    const b = applyAction(wire, { type: "playCards", seat: 0, cardIds: [id] }, ctx());
    expect(JSON.parse(JSON.stringify(b.state))).toEqual(JSON.parse(JSON.stringify(a.state)));
  });
});
