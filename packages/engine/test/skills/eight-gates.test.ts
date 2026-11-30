/**
 * 八门♠8（04 ♠8 / 03 §2 / 03 §4 / 02 §7）。
 * spec：`docs/superpowers/specs/2026-08-02-skills-batch-2.md` 第 5 步。
 *
 * ① 一次性摸 8 弃 8：走 `drawDiscard` 那**一个**窗口（03 §2），
 *   「不受其他技能影响」按 L1 替换落地——连自己②的「所有摸牌 +1」都不加（06-Q69）。
 * ② 回合结束获五彩（03 §4 的互斥照旧兜底）+ 所有摸牌 L2 +1——**发动过①才有**（`after_used: 1`）。
 *   2026-09-13 修订裁定（issue #15 第 3 条「八门只亮出了技能没有发动就获得了五彩」，04 ♠8 / 06-Q69 / Q73）：
 *   只亮出不发动什么都不给；时点暂按「+1 发动即生效、五彩在之后每个自己回合结束幂等补上」。
 *
 * 五彩本身**能干什么**（不能打只靠颜色接上的牌、变色牌不能改色）钉在 `statuses.test.ts`。
 */
import { describe, expect, it } from "vitest";
import { applyAction, legalActions, statusIdsOf, topWindow, topWindowOf } from "../../src/index.ts";
import { card, ctx, lcg, NOW, table } from "../helpers.ts";
import type { BoardPatch } from "../helpers.ts";
import type { GameState, PunishChain } from "../../src/types.ts";

const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, () => card("G", "9"));
/** 起手 3 张，够挑「刚摸的 + 原本就有的」混着弃。 */
const HAND = () => [card("R", "3"), card("R", "4"), card("B", "5")];

/** 座位 0 亮着八门、轮到他，牌堆 40 张。**没发动过①**（②的测试用 `used` 预置那本账）。 */
const seated = (over: BoardPatch = {}, skills: (string | null)[] = ["spade-8", null, null]): GameState =>
  table([HAND(), [card("Y", "1")], [card("Y", "2")]], {
    playedPile: [R7],
    drawPile: filler(40),
    skills,
    revealed: skills.map((s) => s !== null),
    ...over,
  });

/** ①已经发动过（整局一次的账记上了）——②的前提。 */
const used = (over: BoardPatch = {}, skills?: (string | null)[]) =>
  seated({ usedOnce: [{ "1": true }, {}, {}], ...over }, skills);

const activate = (s: GameState, seat = 0) =>
  applyAction(s, { type: "activateSkill", seat, effectKey: "1" }, ctx());
const discard = (s: GameState, cardIds: string[], seat = 0) =>
  applyAction(s, { type: "respond", seat, windowId: `w${s.version}:drawDiscard`, choice: "discard", cardIds }, ctx());
const drewCounts = (r: { events: { type: string; public?: Record<string, unknown> }[] }) =>
  r.events.filter((e) => e.type === "cardsDrawn").map((e) => e.public!.count);

describe("八门①：一次摸 8，再从整副手牌里挑 8 张弃掉（03 §2 一个窗口）", () => {
  it("发动 → 一次摸满 8 张并开出弃牌窗口，回合还在自己手上", () => {
    const r = activate(seated());
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands[0]).toHaveLength(3 + 8);
    expect(drewCounts(r)).toEqual([8]); // 一次摸满，不是 8 次「摸 1 弃 1」
    expect(topWindow(r.state)?.windowType).toBe("drawDiscard");
    expect(topWindowOf(r.state, "drawDiscard")?.publicContext).toEqual({ seat: 0, picks: 8 });
    expect(r.state.board!.currentSeat).toBe(0);
  });

  it("弃完 8 张 → 手牌回到起手数，回合**不交**（阶段 1 的主动，打牌还没打）", () => {
    const r = activate(seated());
    const hand = r.state.board!.hands[0];
    // 混着弃：2 张原本就有的（留下红 3 待会儿还能打）+ 6 张刚摸的
    const ids = [hand[1].id, hand[2].id, ...hand.slice(3, 9).map((c) => c.id)];
    const done = discard(r.state, ids);

    expect(done.rejected).toBeUndefined();
    expect(done.state.board!.hands[0]).toHaveLength(3);
    expect(done.state.board!.discardPile.map((c) => c.id)).toEqual(ids);
    // 06-Q55：弃牌不改牌顶也不改跟色
    expect(done.state.board!.playedPile[0]).toEqual(R7);
    expect(done.state.board!.activeColor).toBe("R");
    expect(done.state.board!.currentSeat).toBe(0);
    expect(done.state.phase).toBe("turnStart");
    expect(topWindow(done.state)).toBeUndefined();
    // 还能接着出牌 / 摸牌，只是主动额度用掉了（V7）
    expect(done.state.board!.activatedThisTurn[0]).toBe(true);
    expect(legalActions(done.state, 0).some((a) => a.type === "playCards")).toBe(true);
  });

  it("一次性（V5/S15）：整局只发得出一次，下一个回合也发不了", () => {
    const r = activate(seated());
    const done = discard(r.state, r.state.board!.hands[0].slice(0, 8).map((c) => c.id));
    expect(done.state.board!.usedOnce?.[0]).toEqual({ "1": true });
    expect(legalActions(done.state, 0).some((a) => a.type === "activateSkill")).toBe(false);
    // 本回合再点是 V7 的额度先拦下（每回合一条主动）
    expect(activate(done.state).rejected?.reason).toBe("already_activated");
    // 额度到下回合会清零，一次性这本账不会——所以那时拦它的才是 already_used
    const nextTurn: GameState = {
      ...done.state,
      board: { ...done.state.board!, activatedThisTurn: [false, false, false] },
    };
    expect(legalActions(nextTurn, 0).some((a) => a.type === "activateSkill")).toBe(false);
    expect(activate(nextTurn).rejected?.reason).toBe("already_used");
  });

  it("「不受其他技能影响」= L1：自己②的「所有摸牌 +1」也加不上去（摸 8 不是 9）", () => {
    // ②的 L2 +1 在①记账之后才在场；①这 8 张走 L1，先于②——所以即便账已记上也还是 8
    const r = activate(seated());
    expect(drewCounts(r)).toEqual([8]);
    expect(topWindowOf(r.state, "drawDiscard")!.publicContext.picks).toBe(8);
  });

  it("对照组：①发动过之后，②对**普通**摸牌 +1（证明上面测的是 L1，不是②没生效）", () => {
    const r = applyAction(used(), { type: "drawCard", seat: 0 }, ctx());
    expect(drewCounts(r)).toEqual([2]); // U1 的 1 张 + ②的 L2 +1
  });

  it("牌堆见底：只摸到 5 张 → 只弃 5 张（03 §2「摸到手里的不能少于弃的」）", () => {
    const r = activate(seated({ drawPile: filler(5) }));
    expect(drewCounts(r)).toEqual([5]);
    expect(topWindowOf(r.state, "drawDiscard")!.publicContext.picks).toBe(5);
    const hand = r.state.board!.hands[0];
    expect(discard(r.state, hand.slice(0, 8).map((c) => c.id)).rejected?.reason).toBe("bad_shape");
    expect(discard(r.state, hand.slice(0, 5).map((c) => c.id)).state.board!.hands[0]).toHaveLength(3);
  });

  it("超时 → 弃掉**刚摸的**那 8 张，原手牌一张不动", () => {
    const r = activate(seated());
    const drawn = topWindowOf(r.state, "drawDiscard")!.privateContext.drawnIds;
    const late = ctx(lcg(1), new Date(Date.parse(NOW) + 60_000).toISOString());
    const done = applyAction(r.state, { type: "claimTimeout", seat: 1, windowId: `w${r.state.version}:drawDiscard` }, late);

    expect(done.state.board!.hands[0].map((c) => c.id)).toEqual(HAND().map((_c, i) => r.state.board!.hands[0][i].id));
    expect(done.state.board!.discardPile.map((c) => c.id)).toEqual(drawn);
    expect(done.state.board!.currentSeat).toBe(0);
  });

  it("未亮出 → 发不动（V3）", () => {
    expect(activate(seated({ revealed: [false, false, false] })).rejected?.reason).toBe("not_revealed");
  });
});

describe("八门②a：回合结束获五彩（03 §4）", () => {
  /** 座位 0 打出一张能接上的牌 → 回合交给座位 1。 */
  const playAndPass = (s: GameState) =>
    applyAction(s, { type: "playCards", seat: 0, cardIds: [s.board!.hands[0][0].id] }, ctx());

  it("①发动过：自己的回合一结束就获得五彩，并发公开事件", () => {
    const s = used();
    expect(statusIdsOf(s.board!, 0)).toEqual([]);
    const r = playAndPass(s);
    expect(r.state.board!.currentSeat).toBe(1);
    expect(statusIdsOf(r.state.board!, 0)).toEqual(["五彩"]);
    expect(r.events.find((e) => e.type === "statusGranted")!.public)
      .toEqual({ seat: 0, status: "五彩", skillId: "spade-8" });
  });

  it("幂等：已经有了就不再发事件（§4 不叠层）", () => {
    const r = playAndPass(used({ statuses: [["五彩"], [], []] }));
    expect(statusIdsOf(r.state.board!, 0)).toEqual(["五彩"]);
    expect(r.events.some((e) => e.type === "statusGranted")).toBe(false);
  });

  it("负面三者互斥：已有恋战 → 拿不到五彩，也不发事件（§4 兜底，八门自己不判）", () => {
    const r = playAndPass(used({ statuses: [["恋战"], [], []] }));
    expect(statusIdsOf(r.state.board!, 0)).toEqual(["恋战"]);
    expect(r.events.some((e) => e.type === "statusGranted")).toBe(false);
  });

  it("未亮出 → 不给（V3）", () => {
    const r = playAndPass(used({ revealed: [false, false, false] }));
    expect(statusIdsOf(r.state.board!, 0)).toEqual([]);
  });

  it("被封印 → 不给（P9 封印含被动）", () => {
    const r = playAndPass(used({ statuses: [["封印"], [], []] }));
    expect(statusIdsOf(r.state.board!, 0)).toEqual(["封印"]);
  });

  it("只结算**离场的那个人**：别人回合结束不会给八门持有者挂状态", () => {
    const s = used({ currentSeat: 1 });
    const r = applyAction(s, { type: "drawCard", seat: 1 }, ctx());
    expect(r.state.board!.currentSeat).not.toBe(1);
    expect(statusIdsOf(r.state.board!, 0)).toEqual([]);
  });
});

describe("八门②b：所有摸牌 +1（02 §7 的 L2）", () => {
  it("U1 的规则摸牌：1 → 2 张", () => {
    expect(drewCounts(applyAction(used(), { type: "drawCard", seat: 0 }, ctx()))).toEqual([2]);
  });

  it("惩罚摸牌：4 → 5 张（applies_to 缺席 = 一切摸牌）", () => {
    const chain: PunishChain = {
      initiator: 1,
      segments: [{ seat: 1, face: "+2", draw: 2, color: "Y" }, { seat: 1, face: "+2", draw: 2, color: "Y" }],
      total: 4,
    };
    const s = used({ currentSeat: 1, punish: chain });
    const opened: GameState = {
      ...s,
      phase: "play",
      resolutionStack: [{
        kind: "window",
        windowType: "punishStack",
        actors: [0],
        deadline: "2026-07-28T12:00:30.000Z",
        defaultChoice: "accept",
        resume: "play",
        publicContext: { total: chain.total },
        privateContext: {},
      }],
    };
    const r = applyAction(opened, { type: "respond", seat: 0, windowId: `w${opened.version}:punishStack`, choice: "accept" }, ctx());
    expect(drewCounts(r)).toEqual([5]);
  });

  it("只加自己的（targeting: self）：别人摸牌照旧", () => {
    const s = used({ currentSeat: 1 });
    expect(drewCounts(applyAction(s, { type: "drawCard", seat: 1 }, ctx()))).toEqual([1]);
  });

  it("未亮出 → 不加（V3）", () => {
    const s = used({ revealed: [false, false, false] });
    expect(drewCounts(applyAction(s, { type: "drawCard", seat: 0 }, ctx()))).toEqual([1]);
  });
});

describe("八门②是发动①的后果：只亮出不给（#15-3，2026-09-13 修订裁定）", () => {
  const LATE = (ms: number) => ctx(lcg(1), new Date(Date.parse(NOW) + ms).toISOString());
  const statusesOf = (s: GameState) => statusIdsOf(s.board!, 0);
  const granted = (r: { events: { type: string }[] }) => r.events.filter((e) => e.type === "statusGranted").length;

  it("亮着没发动：出牌交回合 → 没有五彩、不发 statusGranted", () => {
    const s = seated();
    const r = applyAction(s, { type: "playCards", seat: 0, cardIds: [s.board!.hands[0][0].id] }, ctx());
    expect(r.state.board!.currentSeat).toBe(1);
    expect(statusesOf(r.state)).toEqual([]);
    expect(granted(r)).toBe(0);
  });

  it("亮着没发动：普通摸牌仍是 1 张，惩罚摸牌仍是总和", () => {
    expect(drewCounts(applyAction(seated(), { type: "drawCard", seat: 0 }, ctx()))).toEqual([1]);
    const chain: PunishChain = { initiator: 1, segments: [{ seat: 1, face: "+2", draw: 2, color: "Y" }], total: 2 };
    const s = seated({ currentSeat: 1, punish: chain });
    const opened: GameState = {
      ...s,
      phase: "play",
      resolutionStack: [{
        kind: "window",
        windowType: "punishStack",
        actors: [0],
        deadline: "2026-07-28T12:00:30.000Z",
        defaultChoice: "accept",
        resume: "play",
        publicContext: { total: chain.total },
        privateContext: {},
      }],
    };
    const r = applyAction(opened, { type: "respond", seat: 0, windowId: `w${opened.version}:punishStack`, choice: "accept" }, ctx());
    expect(drewCounts(r)).toEqual([2]);
    // 吃罚也是交回合的一条路：同样没有五彩
    expect(statusesOf(r.state)).toEqual([]);
  });

  it("亮着没发动：摸到打不出 → 回合自动交出（U1），也没有五彩", () => {
    const s = seated({ drawPile: [card("G", "9"), ...filler(10)], playedPile: [card("B", "7")], activeColor: "B" });
    const drew = applyAction(s, { type: "drawCard", seat: 0 }, ctx());
    expect(drew.rejected).toBeUndefined();
    expect(drew.state.board!.currentSeat).not.toBe(0);
    expect(statusesOf(drew.state)).toEqual([]);
    expect(granted(drew)).toBe(0);
  });

  it("真实流程：从未亮出 → revealSkill → 发动① → 弃 8 → 出牌交回合：五彩只给一次，之后摸牌 +1", () => {
    let s = seated({ revealed: [false, false, false] });
    const shown = applyAction(s, { type: "revealSkill", seat: 0 }, ctx());
    expect(shown.rejected).toBeUndefined();
    expect(statusesOf(shown.state)).toEqual([]);
    // 亮出那一刻②还不在：普通摸牌仍是 1（对照「发动之后」）
    expect(drewCounts(applyAction(shown.state, { type: "drawCard", seat: 0 }, ctx()))).toEqual([1]);

    const opened = activate(shown.state);
    expect(drewCounts(opened)).toEqual([8]); // ①自己那 8 张照 L1 不加
    const hand = opened.state.board!.hands[0];
    s = discard(opened.state, hand.slice(3, 11).map((c) => c.id)).state;
    expect(statusesOf(s)).toEqual([]); // 五彩在回合**结束**时才给

    const passed = applyAction(s, { type: "playCards", seat: 0, cardIds: [s.board!.hands[0][0].id] }, ctx());
    expect(passed.rejected).toBeUndefined();
    expect(statusesOf(passed.state)).toEqual(["五彩"]);
    expect(granted(passed)).toBe(1);

    // 回到座位 0 的下一个回合：摸牌 +1
    const back: GameState = { ...passed.state, board: { ...passed.state.board!, currentSeat: 0, activatedThisTurn: [false, false, false] } };
    expect(drewCounts(applyAction(back, { type: "drawCard", seat: 0 }, ctx()))).toEqual([2]);
  });

  it("发动那回合里、交回合之前再摸牌：+1 已经生效（暂按 06-Q73：发动即生效）", () => {
    const opened = activate(seated({ playedPile: [card("B", "7")], activeColor: "B" }));
    const hand = opened.state.board!.hands[0];
    const done = discard(opened.state, hand.slice(3, 11).map((c) => c.id));
    expect(drewCounts(applyAction(done.state, { type: "drawCard", seat: 0 }, ctx()))).toEqual([2]);
  });

  it("第 1 回合亮出不发动、之后的回合才发动：五彩给在**发动的那个**回合结束，第 1 回合结束不给", () => {
    const first = applyAction(seated({ revealed: [false, false, false] }), { type: "revealSkill", seat: 0 }, ctx());
    const pass1 = applyAction(first.state, { type: "playCards", seat: 0, cardIds: [first.state.board!.hands[0][0].id] }, ctx());
    expect(statusesOf(pass1.state)).toEqual([]);

    const turn3: GameState = {
      ...pass1.state,
      phase: "turnStart",
      board: { ...pass1.state.board!, currentSeat: 0, activatedThisTurn: [false, false, false], hands: [HAND(), ...pass1.state.board!.hands.slice(1)] },
    };
    const opened = activate(turn3);
    expect(opened.rejected).toBeUndefined();
    const s = discard(opened.state, opened.state.board!.hands[0].slice(3, 11).map((c) => c.id)).state;
    const pass3 = applyAction(s, { type: "playCards", seat: 0, cardIds: [s.board!.hands[0][0].id] }, ctx());
    expect(statusesOf(pass3.state)).toEqual(["五彩"]);
  });

  it("过了回合开始阶段才亮出（①发不出来）→ 这一回合结束也没有五彩", () => {
    // 先摸一张能打的牌进入出牌阶段，再亮出
    const s = seated({ revealed: [false, false, false], drawPile: [card("R", "8"), ...filler(10)] });
    const drew = applyAction(s, { type: "drawCard", seat: 0 }, ctx());
    expect(drew.state.board!.drawnPlayable).not.toBeNull();
    const shown = applyAction(drew.state, { type: "revealSkill", seat: 0 }, ctx());
    expect(shown.rejected).toBeUndefined();
    expect(legalActions(shown.state, 0).some((a) => a.type === "activateSkill")).toBe(false);
    const passed = applyAction(shown.state, { type: "endTurn", seat: 0 }, ctx());
    expect(passed.rejected).toBeUndefined();
    expect(statusesOf(passed.state)).toEqual([]);
  });

  it("①发动过但已有恋战：拿不到五彩（03 §4 互斥），+1 照样生效", () => {
    const s = used({ statuses: [["恋战"], [], []] });
    expect(drewCounts(applyAction(s, { type: "drawCard", seat: 0 }, ctx()))).toEqual([2]);
  });

  it("①发动过但被封印：+1 也关（P9），解封后恢复（发动过的记录不清）", () => {
    const sealed = used({ statuses: [["封印"], [], []] });
    expect(drewCounts(applyAction(sealed, { type: "drawCard", seat: 0 }, ctx()))).toEqual([1]);
    const lifted = used({ statuses: [[], [], []] });
    expect(drewCounts(applyAction(lifted, { type: "drawCard", seat: 0 }, ctx()))).toEqual([2]);
  });

  it("①发动后弃牌窗口超时（claimTimeout）同样算发动过：交回合时给五彩", () => {
    const opened = activate(seated());
    const late = LATE(60_000);
    const done = applyAction(opened.state, { type: "claimTimeout", seat: 1, windowId: `w${opened.state.version}:drawDiscard` }, late);
    expect(done.state.board!.usedOnce?.[0]).toEqual({ "1": true });
    const passed = applyAction(done.state, { type: "playCards", seat: 0, cardIds: [done.state.board!.hands[0][0].id] }, late);
    expect(statusesOf(passed.state)).toEqual(["五彩"]);
  });
});

describe("八门②发动过之后被封印：回合末不给五彩，解封后的下一个回合末补上（P9 封印含被动）", () => {
  const passTurnOf = (s: GameState) => applyAction(s, { type: "playCards", seat: 0, cardIds: [s.board!.hands[0][0].id] }, ctx());

  it("封印期间交回合 → 没有五彩；解封后再交一次回合 → 补上，发一次 statusGranted", () => {
    const sealed = passTurnOf(used({ statuses: [["封印"], [], []], sealedBy: [1, null, null] }));
    expect(statusIdsOf(sealed.state.board!, 0)).toEqual(["封印"]);
    expect(sealed.events.some((e) => e.type === "statusGranted")).toBe(false);

    // 解封（血棘改封别人或链首打出 +2/+4，这里直接清状态），轮回到座位 0 再交一次回合
    const back: GameState = {
      ...sealed.state,
      phase: "turnStart",
      board: {
        ...sealed.state.board!,
        currentSeat: 0,
        statuses: [[], [], []],
        activatedThisTurn: [false, false, false],
        hands: [HAND(), ...sealed.state.board!.hands.slice(1)],
      },
    };
    const lifted = passTurnOf(back);
    expect(statusIdsOf(lifted.state.board!, 0)).toEqual(["五彩"]);
    expect(lifted.events.filter((e) => e.type === "statusGranted")).toHaveLength(1);
  });
});
