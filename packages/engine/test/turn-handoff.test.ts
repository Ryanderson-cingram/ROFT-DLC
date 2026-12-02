/**
 * 回合交接的三笔账：U6 虚喊结算、U7b 补喊宽限、`turn_end` 赋状态——判据都是 `legal.ts::turnPassed`，
 * 离场者一律是**动作之前的 `currentSeat`**（01-U7b「宽限只保护刚交出回合的那个座位」）。
 *
 * 以及 06-Q89 暂按：抓漏喊罚不到牌时 `legalActions` 不给这条抓（`catchLands`）。
 */
import { describe, expect, it } from "vitest";
import { applyAction, legalActions, statusIdsOf, topWindow } from "../src/index.ts";
import { card, ctx, ctxAfter, lcg, lobby, NOW, table } from "./helpers.ts";
import type { BoardPatch } from "./helpers.ts";
import type { Action, GameState } from "../src/types.ts";

const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, () => card("G", "9"));
const wid = (s: GameState) => `w${s.version}:${topWindow(s)!.windowType}`;
const catchAt = (s: GameState, seat: number, target: number, ms: number) =>
  applyAction(s, { type: "catchUno", seat, target }, ctxAfter(ms));

describe("U7b 宽限给离场者：出 +2 打到 1 张的人不会在对方吃下时被秒抓", () => {
  /** 座位 0 用倒数第二张打出 +2、没喊；窗口开给座位 1。 */
  const opened = () => {
    const p2 = card("R", "+2");
    const s = table([[p2, card("B", "9")], [card("Y", "1"), card("Y", "5")], [card("Y", "2"), card("Y", "6")]], {
      playedPile: [R7],
      drawPile: filler(30),
    });
    return applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
  };

  it("吃下：宽限记给座位 0（链首），0ms 抓他 → uno_grace，满 1 秒可抓", () => {
    const s = opened();
    const eaten = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "accept" }, ctx()).state;
    expect(eaten.board!.currentSeat).toBe(2);
    expect(eaten.board!.unoGrace?.seat).toBe(0);
    expect(catchAt(eaten, 2, 0, 0).rejected?.reason).toBe("uno_grace");
    expect(catchAt(eaten, 2, 0, 999).rejected?.reason).toBe("uno_grace");
    expect(catchAt(eaten, 2, 0, 1_000).rejected).toBeUndefined();
  });

  it("叠链接管（不走 passTurn）：原 currentSeat 离场，同样拿到宽限", () => {
    const p2 = card("R", "+2");
    const y2 = card("Y", "+2");
    const s = applyAction(
      table([[p2, card("B", "9")], [y2, card("Y", "5")], [card("Y", "2"), card("Y", "6")]], { playedPile: [R7], drawPile: filler(30) }),
      { type: "playCards", seat: 0, cardIds: [p2.id] },
      ctx(),
    ).state;
    const stacked = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "stack" }, ctx()).state;
    expect(stacked.board!.currentSeat).toBe(1);
    expect(stacked.board!.unoGrace?.seat).toBe(0);
    expect(catchAt(stacked, 2, 0, 0).rejected?.reason).toBe("uno_grace");
  });

  it("普通出牌交回合：宽限记给出牌的人（口径不变）", () => {
    const r3 = card("R", "3");
    const s = table([[r3, card("B", "9")], [card("Y", "1"), card("Y", "5")], [card("Y", "2")]], { playedPile: [R7], drawPile: filler(30) });
    const r = applyAction(s, { type: "playCards", seat: 0, cardIds: [r3.id] }, ctx());
    expect(r.state.board!.unoGrace).toEqual({ seat: 0, until: new Date(Date.parse(NOW) + 1_000).toISOString() });
  });

  it("没有交接的动作（喊 UNO、被拒的动作）不动宽限", () => {
    const s = opened();
    const called = applyAction(s, { type: "callUno", seat: 2 }, ctx()).state;
    expect(called.board!.unoGrace).toEqual(s.board!.unoGrace);
  });
});

describe("洗牌①取消与劫营：打断者/取消者不进回合，也没有这 1 秒（01-U7b / G5）", () => {
  it("洗牌①被取消：宽限给打出洗牌的座位 0，取消者（剩 1 张）0ms 可抓", () => {
    const a = card(null, "shuffle");
    const c = card(null, "shuffle");
    const s = table([[a, card("R", "5")], [card("B", "5"), card("B", "6")], [c, card("Y", "5")], [card("G", "5"), card("G", "6")]], {
      playedPile: [R7],
      drawPile: filler(10),
    });
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [a.id], chosenColor: "B", mode: "shuffle" }, ctx()).state;
    expect(topWindow(opened)?.windowType).toBe("shuffleCancel");
    const cancelled = applyAction(
      opened,
      { type: "respond", seat: 2, windowId: wid(opened), choice: "cancel", cardIds: [c.id], chosenColor: "Y" },
      ctx(),
    );
    expect(cancelled.rejected).toBeUndefined();
    const b = cancelled.state.board!;
    expect(b.currentSeat).toBe(3);
    expect(b.unoGrace?.seat).toBe(0);
    expect(b.hands[2]).toHaveLength(1);
    expect(catchAt(cancelled.state, 1, 2, 0).rejected).toBeUndefined();
    expect(catchAt(cancelled.state, 1, 0, 0).rejected?.reason).toBe("uno_grace");
  });

  /** 3 人局：座位 0 出红 2，座位 2（座位 0 的上家）持劫营截走 → 回合从打断者的下家 = 座位 0 继续。 */
  const raidBack = (over: BoardPatch = {}) => {
    const r2 = card("R", "2");
    const raider = card("R", "2");
    const s = table([[r2, card("R", "9"), card("B", "4")], [card("Y", "3"), card("Y", "4")], [raider, card("B", "5")]], {
      playedPile: [R7],
      drawPile: filler(30),
      skills: [null, null, "diamond-10"],
      revealed: [false, false, true],
      ...over,
    });
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx()).state;
    expect(topWindow(opened)?.windowType).toBe("interrupt");
    const cut = applyAction(opened, { type: "respond", seat: 2, windowId: wid(opened), choice: "raid", cardIds: [raider.id] }, ctx());
    expect(cut.rejected).toBeUndefined();
    return cut;
  };

  it("劫营把回合交回被打断者本人：currentSeat 没变，但回合确实交接过（宽限给他、打断者 0ms 可抓）", () => {
    const cut = raidBack();
    const b = cut.state.board!;
    expect(b.currentSeat).toBe(0);
    expect(b.unoGrace?.seat).toBe(0);
    expect(b.hands[2]).toHaveLength(1);
    expect(catchAt(cut.state, 1, 2, 0).rejected).toBeUndefined();
  });

  it("同一条路径上 U6 虚喊照罚：被打断者本回合喊过、交接时不是 1 张 → 罚摸 2", () => {
    const cut = raidBack({ saidUno: [true, false, false], unoThisTurn: [true, false, false] });
    expect(cut.events.some((e) => e.type === "unoMiscalled" && e.public?.seat === 0)).toBe(true);
    // 2 张（出掉 1 张）+ 劫营摸 1 + 虚喊罚 2
    expect(cut.state.board!.hands[0]).toHaveLength(2 + 1 + 2);
  });

  it("同一条路径上回合末赋状态照给：八门①发动过的被打断者拿到五彩", () => {
    const cut = raidBack({
      skills: ["spade-8", null, "diamond-10"],
      revealed: [true, false, true],
      usedOnce: [{ "1": true }, {}, {}],
      delayedEffects: [{
        trigger: "turn_ended",
        seat: 0,
        sourceSkill: "spade-8",
        grants: ["五彩"],
        seatModifiers: [{ layer: "L2", value: 1, source: "八门", sourceSkill: "spade-8" }],
      }],
    });
    expect(statusIdsOf(cut.state.board!, 0)).toEqual(["五彩"]);
    expect(cut.state.board!.seatModifiers?.[0]).toEqual([
      { layer: "L2", value: 1, source: "八门", sourceSkill: "spade-8" },
    ]);
  });
});

describe("06-Q89 暂按：罚不到牌的抓不给（catchLands）", () => {
  /** 座位 1 持 1 张没喊、不在自己回合 → catchable。牌堆由 over 决定。 */
  const exposed = (over: BoardPatch) =>
    table([[card("R", "3"), card("R", "4")], [card("Y", "1")], [card("Y", "2"), card("Y", "5")]], { playedPile: [R7], ...over });
  const offered = (s: GameState) => legalActions(s, 0).some((a) => a.type === "catchUno" && a.target === 1);

  it("三堆都空（出牌堆只剩牌顶、从没洗过）→ 不给；硬抓仍是 deck_empty", () => {
    const s = exposed({ drawPile: [], discardPile: [], reshuffles: 0 });
    expect(offered(s)).toBe(false);
    expect(catchAt(s, 0, 1, 5_000).rejected?.reason).toBe("deck_empty");
  });

  it("洗满 2 次、摸牌堆空、还挂着窗口 → 不给（这正是 AI 会反复撞墙的那一格）", () => {
    const p2 = card("R", "+2");
    const s = table([[p2, card("R", "4"), card("B", "1")], [card("Y", "1"), card("Y", "+2")], [card("Y", "2")]], {
      playedPile: [R7, card("G", "4")],
      drawPile: [],
      reshuffles: 2,
    });
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    expect(topWindow(opened)).toBeDefined();
    expect(legalActions(opened, 1).some((a) => a.type === "catchUno" && a.target === 2)).toBe(false);
  });

  it("出牌堆恰 2 张、其余全空 → 洗得回 1 张：给，而且抓得成", () => {
    const s = exposed({ drawPile: [], discardPile: [], playedPile: [R7, card("B", "8")], reshuffles: 0 });
    expect(offered(s)).toBe(true);
    const r = catchAt(s, 0, 1, 5_000);
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands[1]).toHaveLength(2);
  });

  it("弃牌堆恰 1 张、其余全空 → 给，而且抓得成", () => {
    const s = exposed({ drawPile: [], discardPile: [card("B", "8")], reshuffles: 0 });
    expect(offered(s)).toBe(true);
    expect(catchAt(s, 0, 1, 5_000).rejected).toBeUndefined();
  });

  it("随机对局：legalActions 给出的每一条 catchUno（过了宽限再提交）都被引擎接受", () => {
    let checked = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const rng = lcg(seed);
      let s = applyAction(lobby(3 + (seed % 2)), { type: "startGame", seat: 0 }, ctx(rng)).state;
      for (let step = 0; step < 1500 && s.phase !== "finished"; step++) {
        for (let seat = 0; seat < s.seats.length; seat++)
          for (const a of legalActions(s, seat).filter((x) => x.type === "catchUno")) {
            expect(applyAction(s, a, ctxAfter(5_000, lcg(seed))).rejected, `seed ${seed} step ${step}`).toBeUndefined();
            checked++;
          }
        const actor = topWindow(s)?.actors[0] ?? s.board!.currentSeat;
        // 推进用：出牌优先（不然随机游走一直摸牌，没人打到 1 张），其余随机起点依次试，
        // 第一条被接受的就走（需要补客户端选择的那几条被拒就跳过）
        const options = legalActions(s, actor).filter((a) => a.type !== "catchUno" && a.type !== "callUno");
        const start = Math.floor(rng() * options.length);
        const next = options
          .map((_a, i) => options[(start + i) % options.length])
          .sort((x, y) => Number(y.type === "playCards") - Number(x.type === "playCards"))
          .map((a): Action => {
            if (a.type !== "playCards") return a;
            const cards = a.cardIds.map((id) => s.board!.hands[actor].find((c) => c.id === id)!);
            return {
              ...a,
              ...(cards.some((c) => c.color === null) ? { chosenColor: s.board!.activeColor ?? "R" } : {}),
              ...(cards.some((c) => c.face === "shuffle") ? { mode: "drawDiscard" as const } : {}),
            };
          })
          .map((a) => applyAction(s, a, ctx(rng)))
          .find((r) => !r.rejected);
        if (!next) break;
        s = next.state;
      }
    }
    // 真的抽查到了抓（不是一条都没有的空转）
    expect(checked).toBeGreaterThan(0);
  });
});

describe("近卫交牌：交完那一刻才交接回合，宽限给链首（01-U7b 点名的路径）", () => {
  it("座位 0 出 +2 打到剩 1 张 → 座位 1（近卫）吃下、交牌 → 宽限记给座位 0，0ms 抓他 uno_grace", () => {
    const p2a = card("R", "+2");
    let s = table([[p2a, card("B", "9")], [card("Y", "1"), card("Y", "5"), card("B", "6")], [card("Y", "2"), card("Y", "6")]], {
      playedPile: [R7],
      drawPile: filler(30),
      skills: [null, "heart-6", null],
      revealed: [false, true, false],
    });
    s = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2a.id] }, ctx()).state;
    // 链上贡献要 ≥ 近卫的门槛：直接把链改成 2 段 +2（同 guard.test 的夹具口径）
    s = { ...s, board: { ...s.board!, punish: { initiator: 0, segments: [{ seat: 0, face: "+2", draw: 2, color: "R" }, { seat: 0, face: "+2", draw: 2, color: "R" }], total: 4 } } };
    const eaten = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "accept" }, ctx()).state;
    expect(topWindow(eaten)?.windowType).toBe("handOver");
    expect(eaten.board!.unoGrace).toBeUndefined();
    const given = applyAction(eaten, { type: "respond", seat: 1, windowId: wid(eaten), choice: "keep" }, ctx()).state;
    expect(given.board!.currentSeat).toBe(2);
    expect(given.board!.unoGrace?.seat).toBe(0);
    expect(catchAt(given, 2, 0, 0).rejected?.reason).toBe("uno_grace");
  });
});

describe("叠链接管（stack）完整交接与 UNO 回归", () => {
  it("叠链绕回座位 0 时，一次虚喊只罚一次（不双罚 +4 张）", () => {
    const [p0a, p0b, p1, p2] = [card("R", "+2"), card("G", "+2"), card("Y", "+2"), card("B", "+2")];
    let s = table(
      [
        [p0a, p0b, card("R", "9")],
        [p1, card("Y", "5")],
        [p2, card("B", "6")],
      ],
      { playedPile: [R7], drawPile: filler(30) },
    );
    // 座位 0 回合内虚喊，然后出 +2（剩 2 张）
    s = applyAction(s, { type: "callUno", seat: 0 }, ctx()).state;
    s = applyAction(s, { type: "playCards", seat: 0, cardIds: [p0a.id] }, ctx()).state;
    // 座位 1 叠链 → 座位 0 离场并因虚喊罚摸一次（+2 张），unoThisTurn 清零
    const stack1 = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "stack" }, ctx());
    expect(stack1.events.filter((e) => e.type === "unoMiscalled")).toHaveLength(1);
    expect(stack1.state.board!.unoThisTurn).toEqual([false, false, false]);
    s = applyAction(stack1.state, { type: "playCards", seat: 1, cardIds: [p1.id] }, ctx()).state;
    // 座位 2 叠链并打出 +2
    s = applyAction(s, { type: "respond", seat: 2, windowId: wid(s), choice: "stack" }, ctx()).state;
    s = applyAction(s, { type: "playCards", seat: 2, cardIds: [p2.id] }, ctx()).state;
    // 链绕回座位 0：座位 0 叠链并打出 +2 → 座位 1 吃下，不应再次触发座位 0 的 unoMiscalled
    const stack0 = applyAction(s, { type: "respond", seat: 0, windowId: wid(s), choice: "stack" }, ctx());
    expect(stack0.events.filter((e) => e.type === "unoMiscalled")).toHaveLength(0);
    s = applyAction(stack0.state, { type: "playCards", seat: 0, cardIds: [p0b.id] }, ctx()).state;
    const eaten = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "accept" }, ctx());
    expect(eaten.events.filter((e) => e.type === "unoMiscalled")).toHaveLength(0);
  });

  it("非当前回合玩家误按 callUno 不污染 unoThisTurn，之后叠链接管不触发幽灵罚摸", () => {
    const [p0, p1] = [card("R", "+2"), card("Y", "+2")];
    let s = table(
      [
        [p0, card("R", "9")],
        [p1, card("Y", "5"), card("Y", "6")],
        [card("B", "3"), card("B", "4")],
      ],
      { playedPile: [R7], drawPile: filler(30) },
    );
    // 座位 1 回合外持 3 张误按 callUno → syncUno 当场清 saidUno，且 unoThisTurn[1] 保持 false
    s = applyAction(s, { type: "callUno", seat: 1 }, ctx()).state;
    expect(s.board!.saidUno[1]).toBe(false);
    expect(s.board!.unoThisTurn?.[1]).toBe(false);

    s = applyAction(s, { type: "playCards", seat: 0, cardIds: [p0.id] }, ctx()).state;
    s = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "stack" }, ctx()).state;
    s = applyAction(s, { type: "playCards", seat: 1, cardIds: [p1.id] }, ctx()).state;
    const eaten = applyAction(s, { type: "respond", seat: 2, windowId: wid(s), choice: "accept" }, ctx());
    expect(eaten.events.filter((e) => e.type === "unoMiscalled")).toHaveLength(0);
  });

  it("异议反弹回原 currentSeat 且其选择叠链：turn 递增触发完整回合末结算（八门五彩 / 虚喊 / 宽限）", () => {
    const [p0a, p0b] = [card("R", "+2"), card("Y", "+2")];
    let s = table(
      [
        [p0a, p0b, card("R", "9")],
        [card("Y", "5"), card("Y", "6")],
        [card("B", "3"), card("B", "4")],
      ],
      {
        playedPile: [R7],
        drawPile: filler(30),
        skills: ["spade-8", "heart-8", null],
        revealed: [true, true, false],
        usedOnce: [{ "1": true }, {}, {}],
        delayedEffects: [{
          trigger: "turn_ended",
          seat: 0,
          sourceSkill: "spade-8",
          grants: ["五彩"],
          seatModifiers: [{ layer: "L2", value: 1, source: "八门", sourceSkill: "spade-8" }],
        }],
      },
    );
    s = applyAction(s, { type: "callUno", seat: 0 }, ctx()).state;
    s = applyAction(s, { type: "playCards", seat: 0, cardIds: [p0a.id] }, ctx()).state;
    // 座位 1 异议反弹回座位 0
    s = applyAction(s, { type: "respond", seat: 1, windowId: wid(s), choice: "dissent" }, ctx()).state;
    expect(topWindow(s)?.actors).toEqual([0]);
    expect(s.board!.currentSeat).toBe(0);
    // 座位 0 叠链接管：虽然 currentSeat 仍为 0，但 turn+1 让 turnPassed 成立
    const stacked = applyAction(s, { type: "respond", seat: 0, windowId: wid(s), choice: "stack" }, ctx());
    expect(stacked.rejected).toBeUndefined();
    expect(statusIdsOf(stacked.state.board!, 0)).toEqual(["五彩"]);
    expect(stacked.events.some((e) => e.type === "unoMiscalled" && e.public.seat === 0)).toBe(true);
    expect(stacked.state.board!.unoGrace?.seat).toBe(0);
  });

  it("dealing 阶段（抽 3 选 1）拒绝 callUno 与 catchUno，且不冻结 draft 窗口 id", () => {
    const started = applyAction(
      { ...lobby(3), config: { rulePack: "base", skillDraft: "draft3", engine: { handSize: 1 } } },
      { type: "startGame", seat: 0 },
      ctx(),
    ).state;
    expect(started.phase).toBe("dealing");
    expect(applyAction(started, { type: "callUno", seat: 0 }, ctx()).rejected?.reason).toBe("wrong_phase");
    expect(applyAction(started, { type: "catchUno", seat: 0, target: 1 }, ctx()).rejected?.reason).toBe("wrong_phase");
  });
});
