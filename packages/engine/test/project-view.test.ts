import { describe, expect, it } from "vitest";
import { applyAction, legalActions, projectView } from "../src/index.ts";
import { windowIdOf } from "../src/legal.ts";
import { spendMarks } from "../src/skills/primitives/marks.ts";
import { RAINBOW } from "../src/skills/primitives/statuses.ts";
import { card, ctx, lobby, table } from "./helpers.ts";
import type { BoardPatch } from "./helpers.ts";

const R7 = card("R", "7");
const DEADLINE = "2026-07-28T12:00:30.000Z";

describe("projectView privacy (spec §1: client never sees other hands)", () => {
  const dealt = applyAction(lobby(4), { type: "startGame", seat: 0 }, ctx()).state;

  it("no other player's card appears anywhere in the serialised snapshot", () => {
    for (let seat = 0; seat < 4; seat++) {
      const wire = JSON.stringify(projectView(dealt, seat));
      const others = dealt.board!.hands.flatMap((h, i) => (i === seat ? [] : h));
      expect(others).toHaveLength(21);
      for (const c of others) expect(wire).not.toContain(c.id);
    }
  });

  it("the same string search does find your own seven cards (the search works)", () => {
    const wire = JSON.stringify(projectView(dealt, 2));
    for (const c of dealt.board!.hands[2]) expect(wire).toContain(c.id);
  });

  it("other players are reduced to public counters", () => {
    const snap = projectView(dealt, 0);
    expect(snap.youSeat).toBe(0);
    expect(snap.yourHand).toEqual(dealt.board!.hands[0]);
    expect(snap.players).toHaveLength(4);
    expect(snap.players[1]).toEqual({
      seat: 1,
      userId: "u1",
      handCount: 7,
      saidUno: false,
      skillId: null,
      revealed: false,
      marks: {},
      marksSpent: {},
      statuses: [],
      activatedThisTurn: false,
      ascensions: 0,
    });
    expect(snap.drawPileCount).toBe(164 - 28 - 1);
    expect(snap.playedTop).toEqual(dealt.board!.playedPile[0]);
  });

  it("projects a lobby with no board", () => {
    const snap = projectView(lobby(3), 1);
    expect(snap.phase).toBe("lobby");
    expect(snap.yourHand).toEqual([]);
    expect(snap.currentSeat).toBeNull();
    expect(snap.legalActions).toEqual([]);
  });
});

describe("legalActions", () => {
  const mine = [card("R", "3"), card("B", "7"), card("G", "2")];
  const s = table([mine, [card("Y", "1")], [card("Y", "2")]], { playedPile: [R7] });

  it("U3: offers exactly the playable cards plus a draw on your turn", () => {
    expect(legalActions(s, 0)).toEqual([
      { type: "playCards", seat: 0, cardIds: [mine[0].id] },
      { type: "playCards", seat: 0, cardIds: [mine[1].id] },
      { type: "drawCard", seat: 0 },
      { type: "callUno", seat: 0 },
      { type: "catchUno", seat: 0, target: 1 },
      { type: "catchUno", seat: 0, target: 2 },
    ]);
  });

  it("never offers another player's cards", () => {
    const wire = JSON.stringify(legalActions(s, 0));
    expect(wire).not.toContain(s.board!.hands[1][0].id);
    expect(legalActions(s, 1)).toEqual([
      { type: "callUno", seat: 1 },
      { type: "catchUno", seat: 1, target: 2 },
    ]);
  });

  it("P1: inside a punish window the actor may only respond", () => {
    const p2 = card("R", "+2");
    const opened = applyAction(
      table([[p2, card("R", "1")], [card("Y", "+2"), card("Y", "3")], [card("Y", "2")]], { playedPile: [R7] }),
      { type: "playCards", seat: 0, cardIds: [p2.id] },
      ctx(),
    ).state;
    const w = windowIdOf(opened)!;
    expect(legalActions(opened, 1)).toEqual([
      { type: "respond", seat: 1, windowId: w, choice: "stack" },
      { type: "respond", seat: 1, windowId: w, choice: "accept" },
      { type: "callUno", seat: 1 },
      { type: "catchUno", seat: 1, target: 2 },
    ]);
    expect(legalActions(opened, 0)).toEqual([
      { type: "callUno", seat: 0 },
      { type: "catchUno", seat: 0, target: 2 },
    ]);
    expect(projectView(opened, 1).activeWindow!.id).toBe(w);
  });

  it("P5: an actor who cannot legally stack is only offered accept", () => {
    const p4 = card(null, "+4");
    const opened = applyAction(
      table([[p4, card("R", "1")], [card("Y", "+2"), card("Y", "3")], [card("Y", "2")]], { playedPile: [R7] }),
      { type: "playCards", seat: 0, cardIds: [p4.id], chosenColor: "Y" },
      ctx(),
    ).state;
    expect(legalActions(opened, 1)).toEqual([
      { type: "respond", seat: 1, windowId: windowIdOf(opened)!, choice: "accept" },
      { type: "callUno", seat: 1 },
      { type: "catchUno", seat: 1, target: 2 },
    ]);
  });

  it("U1: after drawing a playable card the options are that card or ending the turn", () => {
    const drawn = card("R", "5");
    const after = applyAction(
      table([[card("B", "3")], [card("Y", "1")], [card("Y", "2")]], { playedPile: [R7], drawPile: [drawn, card("G", "9"), card("G", "9")] }),
      { type: "drawCard", seat: 0 },
      ctx(),
    ).state;
    expect(legalActions(after, 0)).toEqual([
      { type: "playCards", seat: 0, cardIds: [drawn.id] },
      { type: "endTurn", seat: 0 },
      { type: "callUno", seat: 0 },
      { type: "catchUno", seat: 0, target: 1 },
      { type: "catchUno", seat: 0, target: 2 },
    ]);
  });

  it("02 §5: the discard pile is fully public in the snapshot", () => {
    const dumped = card("B", "9");
    const s2 = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], { playedPile: [R7], discardPile: [dumped] });
    expect(projectView(s2, 0).discardPile).toEqual([dumped]);
    expect(projectView(s2, 1).discardPile).toEqual([dumped]);
  });

  it("offers nothing once the game is finished", () => {
    const last = card("R", "3");
    const done = applyAction(
      table([[last], [card("Y", "1")], [card("Y", "2")]], { playedPile: [R7] }),
      { type: "playCards", seat: 0, cardIds: [last.id] },
      ctx(),
    ).state;
    expect(done.phase).toBe("finished");
    expect(legalActions(done, 0)).toEqual([]);
    expect(projectView(done, 0).winner).toBe(0);
  });
});

describe("出牌堆的投影（02 §5 / 06-Q55：牌河分堆）", () => {
  const older = [card("R", "4"), card("B", "4"), card("B", "9")];

  it("`[0]` 是牌顶：刚打出的那张排在最前，与 discardPile 的旧→新方向相反", () => {
    const mine = card("R", "3");
    const s = table([[mine, card("G", "8")], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [R7, ...older],
      discardPile: [card("G", "2"), card("Y", "9")],
    });
    const after = applyAction(s, { type: "playCards", seat: 0, cardIds: [mine.id] }, ctx()).state;
    const snap = projectView(after, 0);
    expect(snap.playedPile).toEqual([mine, R7, ...older]);
    expect(snap.playedPile[0]).toEqual(snap.playedTop);
    expect(snap.discardPile[0]).toEqual({ ...snap.discardPile[0], face: "2" });
  });

  it("摸牌堆见底洗回之后被截到只剩牌顶那一张（所以它是「上次重洗以来」，不是整局历史）", () => {
    const s = table([[card("G", "8")], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [R7, ...older],
      drawPile: [],
    });
    expect(projectView(s, 0).playedPile).toHaveLength(4);
    const after = applyAction(s, { type: "drawCard", seat: 0 }, ctx()).state;
    expect(after.board!.reshuffles).toBe(1);
    expect(projectView(after, 0).playedPile).toEqual([R7]);
  });
});

describe("暗信息不进快照（司夜的 cardId / 摸 N 弃 N 的 drawnIds / 掷骰的 resume / 影歌的 queue）", () => {
  const stolen = card("B", "5");
  const drawn = card("G", "7");

  it("司夜②：只投「谁跟谁换」，盲抽那张的 id 不出现在旁观者的快照里", () => {
    const s = table([[stolen, card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {}, {
      resolutionStack: [{
        kind: "window",
        windowType: "swapReturn",
        actors: [0],
        deadline: DEADLINE,
        defaultChoice: "stolen",
        resume: "turnStart",
        publicContext: { seat: 0, target: 1 },
        privateContext: { cardId: stolen.id },
      }],
    });
    for (const viewer of [0, 1, 2]) {
      const snap = projectView(s, viewer);
      expect(snap.activeWindow?.type).toBe("swapReturn");
      expect(snap.activeWindow?.context).toEqual({ seat: 0, target: 1 });
      expect(Object.keys(snap.activeWindow!.context)).toEqual(["seat", "target"]);
    }
    expect(JSON.stringify(projectView(s, 2))).not.toContain(stolen.id);
    expect(JSON.stringify(projectView(s, 1))).not.toContain(stolen.id);
  });

  it("摸 N 弃 N：只投「谁在弃、弃几张」，刚摸那几张的 id 不投", () => {
    const s = table([[drawn, card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {}, {
      resolutionStack: [{
        kind: "window",
        windowType: "drawDiscard",
        actors: [0],
        deadline: DEADLINE,
        defaultChoice: "drawn",
        resume: "turnStart",
        publicContext: { seat: 0, picks: 1 },
        privateContext: { drawnIds: [drawn.id], resume: { kind: "afterFace" } },
      }],
    });
    for (const viewer of [1, 2]) {
      const snap = projectView(s, viewer);
      expect(snap.activeWindow?.type).toBe("drawDiscard");
      expect(snap.activeWindow?.context).toEqual({ seat: 0, picks: 1 });
      expect(JSON.stringify(snap)).not.toContain("drawnIds");
      expect(JSON.stringify(snap)).not.toContain(drawn.id);
    }
    expect(JSON.stringify(projectView(s, 0))).not.toContain("drawnIds");
  });

  it("掷骰：点数与受害者公开，续跑指令 resume 整个不进快照", () => {
    const s = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {}, {
      resolutionStack: [{
        kind: "window",
        windowType: "diceTakeover",
        actors: [1],
        deadline: DEADLINE,
        defaultChoice: "pass",
        resume: "turnStart",
        publicContext: { seat: 0, reason: "bloodthorn", values: [2], target: 2 },
        privateContext: { resume: { kind: "bloodthorn", seat: 0, target: 2 } },
      }],
    });
    const snap = projectView(s, 1);
    expect(snap.dice).toEqual({ seat: 0, reason: "bloodthorn", values: [2], target: 2 });
    expect(snap.activeWindow?.context).toEqual({ seat: 0, reason: "bloodthorn", values: [2], target: 2 });
    expect(JSON.stringify(snap)).not.toContain("bloodthorn\",\"seat");
  });

  it("影歌①：宣言与已摸张数公开，队列与 effectKey 是内部记账不投", () => {
    const h = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {}, {
      resolutionStack: [{
        kind: "window",
        windowType: "soulHarvest",
        actors: [1],
        deadline: DEADLINE,
        defaultChoice: "draw3",
        resume: "turnStart",
        publicContext: { seat: 0, declared: { color: "R", face: "5" }, drawn: 3 },
        privateContext: { queue: [1, 2], effectKey: "1" },
      }],
    });
    expect(projectView(h, 2).activeWindow?.context).toEqual({ seat: 0, declared: { color: "R", face: "5" }, drawn: 3 });
  });
});

describe("标记的已花计数（03 §5）", () => {
  const s = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {
    marks: [{ 魂: 5 }, {}, {}],
  });

  it("spendMarks 之后 marksSpent 累加，余额同步减少", () => {
    const once = spendMarks(s.board!, 0, "魂", 2)!;
    const twice = spendMarks(once, 0, "魂", 1)!;
    const p = projectView({ ...s, board: twice }, 0).players[0];
    expect(p.marks).toEqual({ 魂: 2 });
    expect(p.marksSpent).toEqual({ 魂: 3 });
    expect(projectView({ ...s, board: twice }, 0).players[1].marksSpent).toEqual({});
  });

  it("用替代标记顶替时按**实际扣掉的那个标记名**记账", () => {
    const marks: Record<string, number>[] = [{ 魂: 1, 颠: 4 }, {}, {}];
    const b = { ...s.board!, marks };
    const paid = spendMarks(b, 0, "魂", 3, ["颠"])!;
    expect(projectView({ ...s, board: paid }, 0).players[0].marksSpent).toEqual({ 魂: 1, 颠: 2 });
  });
});

describe("标记上限 marksCap（绑定来自 04 围栏块的 mark_cap）", () => {
  it("影歌的魂上限 6 从定义读得出来", () => {
    const s = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {
      skills: ["diamond-3", null, null],
      revealed: [true, false, false],
    });
    expect(projectView(s, 0).marksCap.魂).toBe(6);
  });

  it("没有上限的标记不出现在表里——盗攒着也不给 key，更不是 0", () => {
    const s = table([[card("R", "3")], [card("Y", "1")], [card("Y", "2")]], {
      skills: ["club-3", null, null],
      revealed: [true, false, false],
      marks: [{ 盗: 4 }, {}, {}],
    });
    const snap = projectView(s, 0);
    expect(snap.players[0].marks.盗).toBe(4);
    expect("盗" in snap.marksCap).toBe(false);
    expect(snap.marksCap.盗).toBeUndefined();
  });
});

describe("wildColorLock（无色牌定色锁）", () => {
  const R7 = card("R", "7");
  const hands = () => [[card("R", "3")], [card("Y", "1")], [card("Y", "2")]];
  const at = (over: BoardPatch) =>
    projectView(table(hands(), { playedPile: [R7], drawPile: [card("G", "9")], ...over }), 0).wildColorLock;

  it("谁都没锁 → null（四色随便选）", () => {
    expect(at({})).toBeNull();
  });

  it("五彩 → 当前跟色", () => {
    expect(at({ statuses: [[RAINBOW], [], []] })).toBe("R");
  });

  it("吟游唱行进曲 → 当前跟色（全场生效，不必是自己唱的）", () => {
    expect(at({
      skills: [null, "club-5", null],
      revealed: [false, true, false],
      chosen: { "club-5": { key: "行进曲", seat: 1 } },
    })).toBe("R");
  });

  it("专精♥9 → 他的专属色，**与跟色无关**", () => {
    expect(at({
      skills: ["heart-9", null, null],
      revealed: [true, false, false],
      chosen: { "heart-9": { key: "G", seat: 0 } },
    })).toBe("G");
  });

  it("专精 + 行进曲同时在场 → 专精色（它比「维持跟色」更具体）", () => {
    expect(at({
      skills: ["heart-9", "club-5", null],
      revealed: [true, true, false],
      chosen: { "heart-9": { key: "G", seat: 0 }, "club-5": { key: "行进曲", seat: 1 } },
    })).toBe("G");
  });

  it("别人的专精色不锁你", () => {
    expect(at({
      skills: [null, "heart-9", null],
      revealed: [false, true, false],
      chosen: { "heart-9": { key: "G", seat: 1 } },
    })).toBeNull();
  });

  it("技能没亮出 → 不锁", () => {
    expect(at({
      skills: ["heart-9", "club-5", null],
      revealed: [false, false, false],
      chosen: { "heart-9": { key: "G", seat: 0 }, "club-5": { key: "行进曲", seat: 1 } },
    })).toBeNull();
  });

  it("被封印 → 专精不锁", () => {
    expect(at({
      skills: ["heart-9", null, null],
      revealed: [true, false, false],
      chosen: { "heart-9": { key: "G", seat: 0 } },
      statuses: [["封印"], [], []],
    })).toBeNull();
  });

  it("唱歌的人被封印 → 行进曲不锁全场", () => {
    expect(at({
      skills: [null, "club-5", null],
      revealed: [false, true, false],
      chosen: { "club-5": { key: "行进曲", seat: 1 } },
      statuses: [[], ["封印"], []],
    })).toBeNull();
  });

  it("唱的是别支歌 → 不锁", () => {
    expect(at({
      skills: [null, "club-5", null],
      revealed: [false, true, false],
      chosen: { "club-5": { key: "活泼板", seat: 1 } },
    })).toBeNull();
  });

  it("跟色未定 + 五彩 → null（没有色可守，不能锁成 undefined）", () => {
    const s = table(hands(), {
      playedPile: [card(null, "wild")],
      drawPile: [card("G", "9")],
      statuses: [[RAINBOW], [], []],
    });
    expect(projectView({ ...s, board: { ...s.board!, activeColor: null } }, 0).wildColorLock).toBeNull();
  });

  it("大厅态（还没有牌桌）→ null，不炸", () => {
    expect(projectView(lobby(3), 0).wildColorLock).toBeNull();
  });
});

describe("disabledReasons", () => {
  it("never advertises an action the engine does not implement", () => {
    const s = table([[card("R", "3"), card("R", "4"), card("R", "5")], [card("Y", "1")], [card("Y", "2")]]);
    const reasons = projectView(s, 0).disabledReasons;
    expect(reasons.callUno).toBeUndefined();
    expect(Object.keys(reasons)).toEqual([]);
  });
});
