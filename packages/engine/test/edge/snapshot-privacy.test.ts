/**
 * 快照隐私的**穷举轴**（spec §1：客户端永远看不见别人的手牌）。
 */
import { describe, expect, it } from "vitest";
import { applyAction, projectView, topWindow, topWindowOf } from "../../src/index.ts";
import { card, ctx, lobby, table } from "../helpers.ts";
import type { Card, GameState } from "../../src/types.ts";

const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, () => card("G", "9"));
const quoted = (id: string) => `"${id}"`;
const wire = (s: GameState, seat: number) => JSON.stringify(projectView(s, seat));

const three = () => [[card("R", "3"), card("R", "8")], [card("Y", "1"), card("Y", "5")], [card("Y", "2"), card("B", "6")]];
const DEADLINE = "2026-07-28T12:00:30.000Z";

function parallelInterrupted(): GameState {
  const pair = [card("R", "2"), card("R", "2")];
  const s = table([[...pair, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3"), card("Y", "4")]], {
    playedPile: [R7],
    drawPile: filler(30),
    skills: ["heart-4", "diamond-10", null],
    revealed: [true, true, false],
  });
  return applyAction(s, { type: "playCards", seat: 0, cardIds: pair.map((c) => c.id) }, ctx()).state;
}

function singleInterrupted(): GameState {
  const r2 = card("R", "2");
  const s = table([[r2, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3"), card("Y", "4")]], {
    playedPile: [R7],
    drawPile: filler(30),
    skills: [null, "diamond-10", null],
    revealed: [false, true, false],
  });
  return applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx()).state;
}

function punishOpened(): GameState {
  const p2 = card("R", "+2");
  const s = table([[p2, card("R", "1")], [card("Y", "+2"), card("Y", "3")], [card("Y", "2"), card("B", "4")]], {
    playedPile: [R7],
    drawPile: filler(30),
  });
  return applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
}

function drained(): GameState {
  const s = table(three(), {
    playedPile: [R7],
    drawPile: filler(30),
    skills: ["diamond-2", null, null],
    revealed: [true, false, false],
    statuses: [[], ["封印"], []],
    sealedBy: [null, 0, null],
  });
  return applyAction(s, { type: "activateSkill", seat: 0, effectKey: "1" }, ctx()).state;
}

function won(): GameState {
  const last = card("R", "3");
  const s = table([[last], [card("Y", "1")], [card("Y", "2")]], { playedPile: [R7] });
  return applyAction(s, { type: "playCards", seat: 0, cardIds: [last.id] }, ctx()).state;
}

function drawnPlayableState(): GameState {
  const drawn = card("R", "5");
  const s = table([[card("B", "3"), card("B", "8")], [card("Y", "1"), card("Y", "5")], [card("Y", "2"), card("B", "6")]], {
    playedPile: [R7],
    drawPile: [drawn, ...filler(20)],
  });
  return applyAction(s, { type: "drawCard", seat: 0 }, ctx()).state;
}

function allianceOpened(): { state: GameState; events: ReturnType<typeof applyAction>["events"] } {
  const s = table(three(), {
    playedPile: [R7],
    drawPile: filler(20),
    skills: ["spade-5", null, "spade-6"],
    revealed: [false, false, false],
  });
  return applyAction(s, { type: "revealSkill", seat: 0 }, ctx());
}

const stolen = card("B", "5");
const drawnSecret = card("G", "7");
const drawnSecret2 = card("B", "9");

const SCENARIOS: { name: string; state: GameState }[] = [
  { name: "开局抽 3 选 1（skillDraft 窗口挂着）", state: applyAction(lobby(4), { type: "startGame", seat: 0 }, ctx()).state },
  { name: "惩罚窗口挂着", state: punishOpened() },
  {
    name: "司夜②换牌窗口（cardId 是暗信息）",
    state: table(
      [[stolen, card("R", "3")], [card("Y", "1"), card("Y", "7")], [card("Y", "2"), card("B", "8")]],
      { drawPile: filler(20) },
      {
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
      },
    ),
  },
  {
    name: "摸 N 弃 N 的弃牌窗口（drawnIds 是暗信息）",
    state: table(
      [[drawnSecret, drawnSecret2, card("R", "3")], [card("Y", "1"), card("Y", "7")], [card("Y", "2"), card("B", "8")]],
      { drawPile: filler(20) },
      {
        resolutionStack: [{
          kind: "window",
          windowType: "drawDiscard",
          actors: [0],
          deadline: DEADLINE,
          defaultChoice: "drawn",
          resume: "turnStart",
          publicContext: { seat: 0, picks: 2 },
          privateContext: { drawnIds: [drawnSecret.id, drawnSecret2.id], resume: { kind: "afterFace" } },
        }],
      },
    ),
  },
  {
    name: "影歌①攒魂窗口（queue/effectKey 是内部记账）",
    state: table(three(), { drawPile: filler(20) }, {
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
    }),
  },
  {
    name: "掷骰接管窗口（resume 是引擎的续跑指令）",
    state: table(three(), { drawPile: filler(20) }, {
      resolutionStack: [{
        kind: "window",
        windowType: "diceTakeover",
        actors: [1],
        deadline: DEADLINE,
        defaultChoice: "pass",
        resume: "turnStart",
        publicContext: { seat: 0, reason: "bloodthorn-drain", values: [2], target: 2 },
        privateContext: { resume: { kind: "bloodthorn", seat: 0, target: 2 } },
      }],
    }),
  },
  { name: "最近一次掷骰（当场结算，只剩 lastDice）", state: drained() },
  { name: "并列整组落地后挂着劫营窗口", state: parallelInterrupted() },
  { name: "单张落地待结算（interrupt 窗口）", state: singleInterrupted() },
  { name: "摸到可打牌（drawnPlayable 仅限 currentSeat）", state: drawnPlayableState() },
  { name: "合纵/连横结盟窗口（未亮出的另一半为暗信息）", state: allianceOpened().state },
  { name: "终局（有赢家）", state: won() },
  { name: "2 座位的牌桌（投影与人数无关）", state: table([[card("R", "3"), card("R", "8")], [card("Y", "1"), card("Y", "5")]], { drawPile: filler(20) }) },
];

const seatsOf = (s: GameState) => s.board!.hands.map((_h, i) => i);

describe("反向白名单：别人的手牌一个字节都不进快照", () => {
  it("场景表确实到达了各自的挂起态", () => {
    const at = (prefix: string) => SCENARIOS.find((x) => x.name.startsWith(prefix))!.state;
    expect(topWindowOf(at("开局"), "skillDraft")?.privateContext.options).toBeDefined();
    expect(topWindow(at("惩罚"))?.windowType).toBe("punishStack");
    expect(topWindowOf(at("司夜"), "swapReturn")?.privateContext.cardId).toBe(stolen.id);
    expect(topWindowOf(at("摸 N"), "drawDiscard")?.privateContext.drawnIds).toEqual([drawnSecret.id, drawnSecret2.id]);
    expect(topWindowOf(at("影歌"), "soulHarvest")?.privateContext.queue).toEqual([1, 2]);
    expect(topWindowOf(at("掷骰"), "diceTakeover")?.privateContext.resume).toBeDefined();
    expect(at("最近").lastDice).toBeDefined();
    expect(topWindowOf(at("并列"), "interrupt")?.publicContext.cards).toHaveLength(2);
    expect(topWindowOf(at("单张"), "interrupt")?.publicContext.isParallel).toBe(false);
    expect(at("单张").resolutionStack).toHaveLength(2);
    expect(at("摸到可打牌").board!.drawnPlayable).not.toBeNull();
    expect(topWindow(at("合纵/连横"))?.windowType).toBe("alliance");
    expect(at("终局").phase).toBe("finished");
    expect(at("2 座位").board!.hands).toHaveLength(2);
  });

  it.each(SCENARIOS)("$name", ({ state }) => {
    const b = state.board!;
    for (const seat of seatsOf(state)) {
      const w = wire(state, seat);
      for (const [i, h] of b.hands.entries()) {
        if (i === seat) continue;
        for (const c of h) expect(w, `座位 ${seat} 的快照里出现了座位 ${i} 的 ${c.id}`).not.toContain(quoted(c.id));
      }
      for (const c of b.hands[seat]) expect(w, `座位 ${seat} 看不见自己的 ${c.id}`).toContain(quoted(c.id));
    }
  });

  it.each(SCENARIOS)("$name：摸牌堆的内容一律不给，只给张数", ({ state }) => {
    const b = state.board!;
    expect(b.drawPile.length, "场景的摸牌堆是空的，这条断言等于没跑").toBeGreaterThan(0);
    for (const seat of seatsOf(state)) {
      const w = wire(state, seat);
      for (const c of b.drawPile) expect(w, `摸牌堆的 ${c.id} 泄露给了座位 ${seat}`).not.toContain(quoted(c.id));
      expect(projectView(state, seat).drawPileCount).toBe(b.drawPile.length);
    }
  });
});

describe("WindowFrame 只投公开上下文（privateContext 绝不进入 activeWindow）", () => {
  it.each([
    {
      name: "swapReturn",
      state: SCENARIOS.find((x) => x.name.startsWith("司夜"))!.state,
      keys: ["seat", "target"],
      hidden: ["cardId"],
    },
    {
      name: "drawDiscard",
      state: SCENARIOS.find((x) => x.name.startsWith("摸 N"))!.state,
      keys: ["seat", "picks"],
      hidden: ["drawnIds", "resume"],
    },
    {
      name: "soulHarvest",
      state: SCENARIOS.find((x) => x.name.startsWith("影歌"))!.state,
      keys: ["seat", "declared", "drawn"],
      hidden: ["queue", "effectKey"],
    },
    {
      name: "diceTakeover",
      state: SCENARIOS.find((x) => x.name.startsWith("掷骰"))!.state,
      keys: ["seat", "reason", "values", "target"],
      hidden: ["resume"],
    },
    {
      name: "alliance",
      state: allianceOpened().state,
      keys: ["by"],
      hidden: ["target"],
    },
  ])("$name 的 activeWindow.context 只有 $keys，$hidden 一律不投", ({ state, keys, hidden }) => {
    for (const seat of [0, 1, 2]) {
      const snap = projectView(state, seat);
      expect(Object.keys(snap.activeWindow!.context), `座位 ${seat}`).toEqual(keys);
      for (const h of hidden) expect(JSON.stringify(snap.activeWindow!.context)).not.toContain(h);
    }
  });

  it("结算栈 resolutionStack 绝不投影进任何座位的 ClientSnapshot", () => {
    const secretFrameCard = card("G", "6");
    const withStack = table(three(), { drawPile: filler(20) }, {
      resolutionStack: [
        { kind: "passTurn", from: 0, step: 1 },
        { kind: "trigger", event: { type: "card_face_settled", seat: 0, card: secretFrameCard, dice: 0 } },
      ],
    });
    for (const seat of [0, 1, 2]) {
      const snap = projectView(withStack, seat);
      expect("resolutionStack" in snap).toBe(false);
      const serialized = JSON.stringify(snap);
      expect(serialized).not.toContain("resolutionStack");
      expect(serialized).not.toContain("card_face_settled");
      expect(serialized).not.toContain(quoted(secretFrameCard.id));
    }
  });
});

describe("未亮出的技能对别人是暗牌（V3）", () => {
  const s = table(three(), {
    skills: ["heart-1", "diamond-2", "club-3"],
    revealed: [true, false, false],
  });

  it.each([0, 1, 2])("座位 $0 的视角：自己的技能自己看得见，别人的要亮出才给", (viewer) => {
    const snap = projectView(s, viewer);
    expect(snap.players.map((p) => p.skillId)).toEqual([
      "heart-1",
      viewer === 1 ? "diamond-2" : null,
      viewer === 2 ? "club-3" : null,
    ]);
    for (const [i, id] of ["heart-1", "diamond-2", "club-3"].entries())
      if (i !== 0 && i !== viewer) expect(JSON.stringify(snap)).not.toContain(id);
  });
});

describe("skillDraft 候选只给自己（别人抽到什么是暗信息）", () => {
  const dealt = applyAction(lobby(4), { type: "startGame", seat: 0 }, ctx()).state;

  it.each([0, 1, 2, 3])("座位 $0 只拿得到自己的候选", (viewer) => {
    const all = topWindowOf(dealt, "skillDraft")!.privateContext.options;
    const snap = projectView(dealt, viewer);
    expect(snap.activeWindow?.type).toBe("skillDraft");
    expect(snap.activeWindow?.context.options).toEqual(all[viewer]);
    const others = all.flatMap((o, i) => (i === viewer ? [] : o));
    expect(others.length).toBeGreaterThan(0);
    for (const id of others) expect(JSON.stringify(snap)).not.toContain(quoted(id));
  });
});

describe("没有牌桌的大厅照样投得出来", () => {
  it("lobby：手牌为空、没有当前座位、没有可做的事", () => {
    const snap = projectView(lobby(3), 1);
    expect(snap.yourHand).toEqual([]);
    expect(snap.currentSeat).toBeNull();
    expect(snap.drawPileCount).toBe(0);
    expect(snap.legalActions).toEqual([]);
    expect(snap.players.map((p) => p.handCount)).toEqual([0, 0, 0]);
  });
});

describe("事件的 public 面不带牌，牌走 private", () => {
  it("摸牌事件：public 只有张数，牌只发给摸的人", () => {
    const secret: Card[] = [card("G", "1"), card("G", "2")];
    const s = table(three(), { playedPile: [R7], drawPile: [...secret, ...filler(10)] });
    const p2 = card("R", "+2");
    const withChain = {
      ...s,
      board: { ...s.board!, hands: s.board!.hands.map((h, i) => (i === 0 ? [p2, ...h] : h)) },
    };
    const opened = applyAction(withChain, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    const r = applyAction(
      opened,
      { type: "respond", seat: 1, windowId: `w${opened.version}:punishStack`, choice: "accept" },
      ctx(),
    );
    const drew = r.events.find((e) => e.type === "cardsDrawn")!;
    expect(drew.public).toEqual({ seat: 1, count: 2 });
    expect(drew.private!.seat).toBe(1);
    for (const c of drew.private!.payload.cards as Card[]) expect(JSON.stringify(drew.public)).not.toContain(c.id);
  });

  it("drawnPlayable 只投给 currentSeat，对手快照里恒为 null", () => {
    const s = drawnPlayableState();
    const drawn = s.board!.drawnPlayable!;
    expect(projectView(s, 0).drawnPlayable).toEqual(drawn);
    expect(projectView(s, 1).drawnPlayable).toBeNull();
    expect(projectView(s, 2).drawnPlayable).toBeNull();
    expect(wire(s, 1)).not.toContain(quoted(drawn.id));
    expect(wire(s, 2)).not.toContain(quoted(drawn.id));
  });

  it("合纵/连横未亮出另一半（V3）：alliance 窗口 actors 脱敏且公开事件不点名未亮出座位", () => {
    const opened = allianceOpened();
    const s = opened.state;
    expect(projectView(s, 0).activeWindow!.actors).toEqual([]);
    expect(projectView(s, 1).activeWindow!.actors).toEqual([]);
    expect(projectView(s, 2).activeWindow!.actors).toEqual([2]);

    const openEv = opened.events.find((e) => e.type === "allianceWindowOpened")!;
    expect(openEv.public).not.toHaveProperty("seat");
    expect(openEv.audit).toEqual({ seat: 2 });

    const refused = applyAction(
      s,
      { type: "respond", seat: 2, windowId: `w${s.version}:alliance`, choice: "refuse" },
      ctx(),
    );
    expect(refused.rejected).toBeUndefined();
    const refuseEv = refused.events.find((e) => e.type === "allianceRefused")!;
    expect(refuseEv.public).toEqual({});
    expect(refuseEv.audit).toEqual({ seat: 2 });
    expect(refused.state.board!.allianceRefusedBy).toBe(2);
    for (const seat of [0, 1, 2]) expect(wire(refused.state, seat)).not.toContain("allianceRefusedBy");
  });
});
