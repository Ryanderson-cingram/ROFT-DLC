/**
 * 可序列化结算栈（Resolution Stack）与嵌套 `WindowFrame` 专项测试。
 *
 * 覆盖：
 * 1. 多步挂起态下的 JSON 往返序列化（`JSON.parse(JSON.stringify(state))`）与无损续跑：
 *    劫营 interrupt / 合纵 drawOffer → drawDiscard / 洗牌 shuffleCancel / 强袭 diceTakeover；
 * 2. 终局时自动清空全部残留结算栈帧；
 * 3. 多条顺序 L6 后置程序（如 `draw_then_discard` + `hand_over`）与嵌套续跑栈帧依次执行；
 * 4. 挂起期间穿插 `callUno` 冻结 `WindowFrame.id` 且不破坏下层帧；
 * 5. **嵌套窗口测试**：在外层 `WindowFrame` 之上压入内层 `WindowFrame`，内层解决后自动露出并恢复外层窗口！
 */
import { describe, expect, it } from "vitest";
import { applyAction, projectView, pushWindow, runResolutionStack, topWindow, topWindowOf } from "../src/index.ts";
import { deferToStack } from "../src/runtime/stack.ts";
import { DRAW_THEN_DISCARD, HAND_OVER } from "../src/skills/primitives/draw-modifier.ts";
import { card, ctx, ctxAfter, roll, table } from "./helpers.ts";
import type { GameState, PunishChain } from "../src/types.ts";

const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, (_, i) => card("G", String((i % 9) + 1) as "1"));
const roundTrip = (s: GameState): GameState => JSON.parse(JSON.stringify(s));
const wid = (s: GameState) => projectView(s, topWindow(s)!.actors[0]).activeWindow!.id;

describe("结算栈 JSON 往返序列化与无损续跑", () => {
  it("单张出牌被劫营窗口挂起 → JSON 往返 → pass 后经 trigger(card_played_pre_settle → card_face_settled) → passTurn 完整结算", () => {
    const r2 = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3"), card("Y", "4")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: [null, "diamond-10", null],
        revealed: [false, true, false],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    expect(topWindow(opened.state)?.windowType).toBe("interrupt");
    expect(opened.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);

    const restored = roundTrip(opened.state);
    const resumed = applyAction(
      restored,
      { type: "respond", seat: 1, windowId: wid(restored), choice: "pass" },
      ctx(),
    );
    expect(resumed.rejected).toBeUndefined();
    expect(resumed.state.version).toBe(restored.version + 1);
    expect(topWindow(resumed.state)).toBeUndefined();
    expect(resumed.state.resolutionStack).toBeUndefined();
    expect(resumed.state.board!.currentSeat).toBe(1);
    expect(resumed.state.phase).toBe("turnStart");
  });

  it("合纵♠5② drawOffer → drawDiscard 两段窗口两次 JSON 往返，最终保留 +2 惩罚链开窗", () => {
    const p2 = card("R", "+2");
    const s = table(
      [[p2, card("R", "1"), card("B", "4")], [card("Y", "3"), card("Y", "5")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(15),
        skills: ["spade-5", null, null],
        revealed: [true, false, false],
        alliance: { allied: false },
      },
    );
    const step1 = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx());
    expect(topWindow(step1.state)?.windowType).toBe("drawOffer");
    expect(step1.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);

    const afterOfferRt = roundTrip(step1.state);
    const step2 = applyAction(
      afterOfferRt,
      { type: "respond", seat: 0, windowId: wid(afterOfferRt), choice: "take" },
      ctx(),
    );
    expect(topWindow(step2.state)?.windowType).toBe("drawDiscard");
    expect(step2.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);

    const afterDiscardRt = roundTrip(step2.state);
    const dropIds = afterDiscardRt.board!.hands[0].slice(0, 2).map((c) => c.id);
    const step3 = applyAction(
      afterDiscardRt,
      { type: "respond", seat: 0, windowId: wid(afterDiscardRt), choice: "discard", cardIds: dropIds },
      ctx(),
    );
    expect(step3.rejected).toBeUndefined();
    expect(topWindow(step3.state)?.windowType).toBe("punishStack");
    expect(step3.state.board!.punish?.total).toBe(2);
    expect(step3.state.resolutionStack).toHaveLength(1);
  });

  it("洗牌①挂起 shuffleCancel → JSON 往返 → pass 后重分并执行 trigger(card_face_settled) → passTurn", () => {
    const sh1 = card(null, "shuffle");
    const sh2 = card(null, "shuffle");
    const s = table(
      [[sh1, card("R", "1")], [sh2, card("Y", "3")], [card("B", "4"), card("G", "5")]],
      { playedPile: [R7], drawPile: filler(10), rulePack: "gods" },
    );
    const opened = applyAction(
      s,
      { type: "playCards", seat: 0, cardIds: [sh1.id], chosenColor: "B", mode: "shuffle" },
      ctx(),
    );
    expect(topWindow(opened.state)?.windowType).toBe("shuffleCancel");
    expect(opened.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);

    const restored = roundTrip(opened.state);
    const passed = applyAction(
      restored,
      { type: "respond", seat: 1, windowId: wid(restored), choice: "pass" },
      ctx(),
    );
    expect(passed.rejected).toBeUndefined();
    expect(passed.events.some((e) => e.type === "handsShuffled")).toBe(true);
    expect(topWindow(passed.state)).toBeUndefined();
    expect(passed.state.resolutionStack).toBeUndefined();
    expect(passed.state.board!.currentSeat).toBe(1);
    expect(passed.state.phase).toBe("turnStart");
  });

  it("强袭♦1 掷骰挂起 diceTakeover → JSON 往返 → takeover 重掷后执行 diceResume 并开惩罚窗", () => {
    const p2 = card("R", "+2");
    const s = table(
      [[p2, card("R", "1")], [card("Y", "3"), card("Y", "5")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: ["diamond-1", null, null],
        revealed: [true, false, false],
      },
    );
    const rolled = applyAction(
      s,
      { type: "playCards", seat: 0, cardIds: [p2.id], modifiers: ["assault_dice"] },
      ctx(roll(1)),
    );
    expect(topWindow(rolled.state)?.windowType).toBe("diceTakeover");
    expect(topWindowOf(rolled.state, "diceTakeover")?.publicContext.values).toEqual([1]);

    const restored = roundTrip(rolled.state);
    const taken = applyAction(
      restored,
      { type: "respond", seat: 0, windowId: wid(restored), choice: "takeover" },
      ctx(roll(2)),
    );
    expect(taken.rejected).toBeUndefined();
    expect(topWindow(taken.state)?.windowType).toBe("punishStack");
    expect(taken.state.board!.punish?.total).toBe(4);
    expect(taken.state.resolutionStack).toHaveLength(1);
  });

  it("窗口挂起期间穿插 callUno 不破坏 resolutionStack，后续仍可正常续跑", () => {
    const r2 = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3"), card("Y", "4")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: [null, "diamond-10", null],
        revealed: [false, true, false],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    const origWid = wid(opened.state);
    const afterUno = applyAction(opened.state, { type: "callUno", seat: 0 }, ctx());
    expect(afterUno.rejected).toBeUndefined();
    expect(wid(afterUno.state)).toBe(origWid);
    expect(afterUno.state.resolutionStack).toHaveLength(2);
    expect(afterUno.state.resolutionStack![0]).toEqual(opened.state.resolutionStack![0]);

    const passed = applyAction(
      roundTrip(afterUno.state),
      { type: "respond", seat: 1, windowId: origWid, choice: "pass" },
      ctx(),
    );
    expect(passed.rejected).toBeUndefined();
    expect(passed.state.board!.currentSeat).toBe(1);
    expect(passed.state.board!.saidUno[0]).toBe(true);
    expect(passed.state.resolutionStack).toBeUndefined();
  });

  it("窗口挂起期间穿插 catchUno 冻结 WindowFrame.id 且保留下层栈帧，随后仍可无损续跑", () => {
    const r2 = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: [null, "diamond-10", null],
        revealed: [false, true, false],
        saidUno: [false, false, false],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    expect(topWindow(opened.state)?.windowType).toBe("interrupt");
    expect(opened.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);
    const origWid = wid(opened.state);

    // 窗口挂起期间，座位 0 抓座位 2 漏喊 UNO（座位 2 剩 1 张且未喊 UNO）
    const caught = applyAction(opened.state, { type: "catchUno", seat: 0, target: 2 }, ctx());
    expect(caught.rejected).toBeUndefined();
    expect(caught.state.board!.hands[2]).toHaveLength(3); // 1 + 2 罚摸
    expect(wid(caught.state)).toBe(origWid);
    expect(caught.state.resolutionStack).toHaveLength(2);
    expect(caught.state.resolutionStack![0]).toEqual(opened.state.resolutionStack![0]);

    // 随后座位 1 用原冻结 windowId 响应 pass → 下层 trigger 帧无缝推进并交出回合
    const passed = applyAction(
      roundTrip(caught.state),
      { type: "respond", seat: 1, windowId: origWid, choice: "pass" },
      ctx(),
    );
    expect(passed.rejected).toBeUndefined();
    expect(passed.state.resolutionStack).toBeUndefined();
    expect(passed.state.phase).toBe("turnStart");
    expect(passed.state.board!.currentSeat).toBe(1);
  });

  it("窗口挂起期间 claimTimeout：未到期被拒 not_yet_expired，到期后执行默认结算并完整续跑下层栈帧", () => {
    const r2 = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [card("R", "2"), card("B", "5")], [card("Y", "3"), card("Y", "4")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: [null, "diamond-10", null],
        revealed: [false, true, false],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    expect(topWindow(opened.state)?.windowType).toBe("interrupt");
    expect(opened.state.resolutionStack?.map((f) => f.kind)).toEqual(["trigger", "window"]);
    const wId = wid(opened.state);

    // 未到 deadline 催超时 → not_yet_expired，栈保持完整
    const tooEarly = applyAction(opened.state, { type: "claimTimeout", seat: 2, windowId: wId }, ctxAfter(5_000));
    expect(tooEarly.rejected?.reason).toBe("not_yet_expired");
    expect(tooEarly.state.resolutionStack).toHaveLength(2);

    // 超过 deadline（> 30s）后 JSON 往返再催超时 → 默认 pass 并续跑下层 trigger → passTurn
    const timedOut = applyAction(
      roundTrip(opened.state),
      { type: "claimTimeout", seat: 2, windowId: wId },
      ctxAfter(60_000),
    );
    expect(timedOut.rejected).toBeUndefined();
    expect(topWindow(timedOut.state)).toBeUndefined();
    expect(timedOut.state.resolutionStack).toBeUndefined();
    expect(timedOut.state.phase).toBe("turnStart");
    expect(timedOut.state.board!.currentSeat).toBe(1);
  });
});

describe("终局自动清空残留结算栈", () => {
  it("栈顶帧触发收官获胜时，下方未执行的帧全部清零（resolutionStack === undefined）", () => {
    const last = card("R", "3");
    const s = table([[], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [last, R7],
      activeColor: "R",
      drawPile: filler(10),
    });
    const res = runResolutionStack(
      deferToStack(
        s,
        s.board!,
        "afterPlay",
        [
          { kind: "passTurn", from: 0, step: 1 },
          { kind: "trigger", event: { type: "card_played_pre_settle", seat: 0, cards: [last], isParallel: false, dice: 0 } },
        ],
        [],
      ),
      ctx(),
    );
    expect(res.state.phase).toBe("finished");
    expect(res.state.board!.winner).toBe(0);
    expect(res.state.resolutionStack).toBeUndefined();
    expect("resolutionStack" in res.state).toBe(false);
    expect(res.state.version).toBe(s.version + 1);
  });

  it("劫营打断导致打断者末牌获胜时，原出牌的 resolutionStack 彻底清空", () => {
    const r2 = card("R", "2");
    const raidCard = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [raidCard], [card("Y", "3"), card("Y", "4")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: [null, "diamond-10", null],
        revealed: [false, true, false],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    expect(opened.state.resolutionStack).toHaveLength(2);

    const raided = applyAction(
      opened.state,
      { type: "respond", seat: 1, windowId: wid(opened.state), choice: "raid", cardIds: [raidCard.id] },
      ctx(),
    );
    expect(raided.state.phase).toBe("finished");
    expect(raided.state.board!.winner).toBe(1);
    expect(raided.state.resolutionStack).toBeUndefined();
  });
});

describe("多帧顺序执行与嵌套续跑（多条 L6 后置程序依次结算）", () => {
  it("多条 L6 后置程序（先 draw_then_discard 后 hand_over）按栈顺序依次开窗，最后统一 passTurn", () => {
    const s = table(
      [[card("R", "1"), card("R", "2")], [card("Y", "3"), card("Y", "4"), card("Y", "5")], [card("B", "6")]],
      {
        playedPile: [card("R", "+4")],
        activeColor: "R",
        currentSeat: 0,
        drawPile: filler(15),
      },
    );
    const chain: PunishChain = {
      initiator: 0,
      segments: [{ seat: 0, face: "+4", draw: 4, color: "R" }],
      total: 4,
    };

    const step1 = runResolutionStack(
      deferToStack(
        s,
        s.board!,
        "afterPlay",
        [
          { kind: "passTurn", from: 1 },
          {
            kind: "punishL6Procedure",
            seat: 1,
            chain,
            procedure: { layer: "L6", source: "近卫", procedure: HAND_OVER, values: { L6: 4, give: 1 }, seat: 1 },
            count: 4,
          },
          {
            kind: "punishL6Procedure",
            seat: 1,
            chain,
            procedure: { layer: "L6", source: "忍戒", procedure: DRAW_THEN_DISCARD, values: { L6: 2 }, seat: 1 },
            count: 4,
          },
        ],
        [],
      ),
      ctx(),
    );

    expect(topWindow(step1.state)?.windowType).toBe("drawDiscard");
    expect(topWindowOf(step1.state, "drawDiscard")?.publicContext.picks).toBe(2);
    expect(step1.state.resolutionStack?.map((f) => f.kind)).toEqual(["passTurn", "punishL6Procedure", "window"]);

    const rt1 = roundTrip(step1.state);
    const discardIds = rt1.board!.hands[1].slice(0, 2).map((c) => c.id);
    const step2 = applyAction(
      rt1,
      { type: "respond", seat: 1, windowId: wid(rt1), choice: "discard", cardIds: discardIds },
      ctx(),
    );
    expect(step2.rejected).toBeUndefined();
    expect(topWindow(step2.state)?.windowType).toBe("handOver");
    expect(topWindowOf(step2.state, "handOver")?.publicContext).toEqual({ seat: 1, target: 0, max: 1 });
    expect(step2.state.resolutionStack?.map((f) => f.kind)).toEqual(["passTurn", "window"]);

    const rt2 = roundTrip(step2.state);
    const giveCard = rt2.board!.hands[1][0];
    const step3 = applyAction(
      rt2,
      { type: "respond", seat: 1, windowId: wid(rt2), choice: "give", cardIds: [giveCard.id] },
      ctx(),
    );
    expect(step3.rejected).toBeUndefined();
    expect(topWindow(step3.state)).toBeUndefined();
    expect(step3.state.resolutionStack).toBeUndefined();
    expect(step3.state.phase).toBe("turnStart");
    expect(step3.state.board!.currentSeat).toBe(2);
    expect(step3.state.board!.hands[0].some((c) => c.id === giveCard.id)).toBe(true);
  });

  it("嵌套续跑：diceResume(bloodthorn) 同步完成后继续弹出下层 passTurn，版本号严格 +1", () => {
    const s = table(
      [[card("R", "1")], [card("Y", "3")], [card("B", "6")]],
      {
        playedPile: [R7],
        currentSeat: 0,
        drawPile: filler(10),
      },
    );
    const res = runResolutionStack(
      deferToStack(
        s,
        s.board!,
        "turnStart",
        [
          { kind: "passTurn", from: 0 },
          { kind: "diceResume", resume: { kind: "bloodthorn", seat: 0, target: 1 }, values: [2] },
        ],
        [],
      ),
      ctx(),
    );
    expect(res.rejected).toBeUndefined();
    expect(res.state.version).toBe(s.version + 1);
    expect(res.state.board!.hands[1]).toHaveLength(3);
    expect(res.state.board!.currentSeat).toBe(1);
    expect(res.state.resolutionStack).toBeUndefined();
  });
});

describe("嵌套窗口（Nested WindowFrames）支持", () => {
  it("外层 punishStack 窗口上方压入内层 diceTakeover 窗口：内层结算（含 diceResume）后自动露出并恢复外层窗口", () => {
    const p2 = card("R", "+2");
    const s = table(
      [[p2, card("R", "1")], [card("Y", "3"), card("Y", "4")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(15),
        skills: ["diamond-2", null, "diamond-1"],
        revealed: [true, false, true],
      },
    );
    // 1. 先打开外层 punishStack 窗口（座位 1 面临 +2 惩罚）
    const outer = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    expect(topWindow(outer)?.windowType).toBe("punishStack");
    expect(outer.resolutionStack).toHaveLength(1);

    // 2. 在外层 punishStack 之上压入一个内层 diceTakeover 窗口（模拟嵌套触发：血棘放血掷骰被强袭接管）
    const nested = pushWindow(
      outer,
      outer.board!,
      {
        windowType: "diceTakeover",
        actors: [2],
        defaultChoice: "pass",
        resume: outer.phase,
        publicContext: { seat: 0, reason: "bloodthorn-drain", values: [1], target: 1 },
        privateContext: { resume: { kind: "bloodthorn", seat: 0, target: 1 } },
      },
      ctx(),
      "afterPlay",
    );
    expect(nested.resolutionStack).toHaveLength(2);
    expect(topWindow(nested)?.windowType).toBe("diceTakeover");
    // 投影只展示栈顶活动窗口（diceTakeover）
    expect(projectView(nested, 2).activeWindow?.type).toBe("diceTakeover");

    // 3. JSON 往返后，座位 2 响应内层 diceTakeover（takeover 重掷出 2 → 座位 1 摸 2 张）
    const rtNested = roundTrip(nested);
    const innerDone = applyAction(
      rtNested,
      { type: "respond", seat: 2, windowId: wid(rtNested), choice: "takeover" },
      ctx(roll(2)),
    );
    expect(innerDone.rejected).toBeUndefined();
    expect(innerDone.state.version).toBe(rtNested.version + 1);
    // 内层 diceResume 执行完毕（座位 1 手牌 2 → 4），且外层 punishStack 自动重新浮到栈顶！
    expect(innerDone.state.board!.hands[1]).toHaveLength(4);
    expect(innerDone.state.resolutionStack).toHaveLength(1);
    expect(topWindow(innerDone.state)?.windowType).toBe("punishStack");
    expect(projectView(innerDone.state, 1).activeWindow?.type).toBe("punishStack");

    // 4. 继续响应恢复出来的外层 punishStack 窗口（座位 1 吃下 +2 → 摸 2 张并交出回合）
    const rtOuter = roundTrip(innerDone.state);
    const outerDone = applyAction(
      rtOuter,
      { type: "respond", seat: 1, windowId: wid(rtOuter), choice: "accept" },
      ctx(),
    );
    expect(outerDone.rejected).toBeUndefined();
    expect(outerDone.state.board!.hands[1]).toHaveLength(6); // 4 + 2
    expect(topWindow(outerDone.state)).toBeUndefined();
    expect(outerDone.state.resolutionStack).toBeUndefined();
    expect(outerDone.state.phase).toBe("turnStart");
    expect(outerDone.state.board!.currentSeat).toBe(2);
  });

  it("外层 swapReturn 窗口上方压入内层 alliance 窗口：内层直接关窗后无缝回到外层 swapReturn", () => {
    const stolen = card("Y", "3");
    const s = table(
      [[stolen, card("R", "1")], [card("Y", "4"), card("Y", "5")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: ["spade-5", null, "spade-6"],
        revealed: [true, false, false],
      },
    );
    const outer = pushWindow(
      s,
      s.board!,
      {
        windowType: "swapReturn",
        actors: [0],
        defaultChoice: "stolen",
        resume: "turnStart",
        publicContext: { seat: 0, target: 1 },
        privateContext: { cardId: stolen.id },
      },
      ctx(),
      "turnStart",
    );
    const nested = pushWindow(
      outer,
      outer.board!,
      {
        windowType: "alliance",
        actors: [2],
        defaultChoice: "refuse",
        resume: "turnStart",
        publicContext: { by: 0 },
        privateContext: { target: 2 },
      },
      ctx(),
      "turnStart",
    );
    expect(nested.resolutionStack).toHaveLength(2);
    expect(topWindow(nested)?.windowType).toBe("alliance");

    const afterInner = applyAction(
      nested,
      { type: "respond", seat: 2, windowId: wid(nested), choice: "refuse" },
      ctx(),
    );
    expect(afterInner.rejected).toBeUndefined();
    expect(afterInner.state.version).toBe(nested.version + 1);
    expect(afterInner.state.board!.alliance).toEqual({ allied: false });
    expect(topWindow(afterInner.state)?.windowType).toBe("swapReturn");

    const afterOuter = applyAction(
      afterInner.state,
      { type: "respond", seat: 0, windowId: wid(afterInner.state), choice: stolen.id },
      ctx(),
    );
    expect(afterOuter.rejected).toBeUndefined();
    expect(topWindow(afterOuter.state)).toBeUndefined();
    expect(afterOuter.state.resolutionStack).toBeUndefined();
    expect(afterOuter.state.board!.hands[1].some((c) => c.id === stolen.id)).toBe(true);
  });

  it("嵌套恢复（closeTopWindow 直接路径）：剥离外层陈旧冻结 id、按 ctx.now 刷新 deadline，并保留外层 activePhase", () => {
    const p2 = card("R", "+2");
    const s = table(
      [[p2, card("R", "1")], [card("Y", "3"), card("Y", "4")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(10),
        skills: ["spade-5", null, "spade-6"],
        revealed: [false, false, false],
      },
    );
    // 1. T=0 打开外层 punishStack（phase = "afterPlay"，deadline = T0 + 30s）
    const outer = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    expect(outer.phase).toBe("afterPlay");
    expect(topWindow(outer)?.windowType).toBe("punishStack");

    // 2. callUno 冻结外层窗口 id
    const frozenOuter = applyAction(outer, { type: "callUno", seat: 0 }, ctx()).state;
    const staleOuterWid = wid(frozenOuter);
    expect(topWindow(frozenOuter)?.id).toBe(staleOuterWid);

    // 3. 在其上压入一个 resume: "turnStart" 的内层 alliance 窗口
    const nested = pushWindow(
      frozenOuter,
      frozenOuter.board!,
      {
        windowType: "alliance",
        actors: [2],
        defaultChoice: "refuse",
        resume: "turnStart",
        publicContext: { by: 0 },
        privateContext: { target: 2 },
      },
      ctxAfter(10_000),
      "turnStart",
    );

    // 4. 在 T0 + 45s（已超过外层原 30s deadline）关闭内层窗口 → 外层露出
    const resumed = applyAction(
      nested,
      { type: "respond", seat: 2, windowId: wid(nested), choice: "refuse" },
      ctxAfter(45_000),
    );
    expect(resumed.rejected).toBeUndefined();
    expect(topWindow(resumed.state)?.windowType).toBe("punishStack");
    // (1) 外层 phase 恢复为 afterPlay，而不是内层的 resume ("turnStart")
    expect(resumed.state.phase).toBe("afterPlay");
    // (2) 陈旧的冻结 id 已被剥离，旧 id 提交被拒 stale_window，新 id 正常生效
    expect(topWindow(resumed.state)?.id).toBeUndefined();
    expect(wid(resumed.state)).not.toBe(staleOuterWid);
    expect(
      applyAction(resumed.state, { type: "respond", seat: 1, windowId: staleOuterWid, choice: "accept" }, ctxAfter(46_000))
        .rejected?.reason,
    ).toBe("stale_window");
    // (3) deadline 已按 T0 + 45s 刷新至 T0 + 75s，T0 + 46s 催超时被拒 not_yet_expired
    expect(
      applyAction(resumed.state, { type: "claimTimeout", seat: 0, windowId: wid(resumed.state) }, ctxAfter(46_000))
        .rejected?.reason,
    ).toBe("not_yet_expired");
    expect(
      applyAction(resumed.state, { type: "respond", seat: 1, windowId: wid(resumed.state), choice: "accept" }, ctxAfter(46_000))
        .rejected,
    ).toBeUndefined();
  });

  it("嵌套恢复（runResolutionStack 续跑路径）：内层 diceTakeover + diceResume 结完露出外层窗口时同样刷新 deadline、剥离冻结 id 并保留 activePhase", () => {
    const p2 = card("R", "+2");
    const s = table(
      [[p2, card("R", "1")], [card("Y", "3"), card("Y", "4")], [card("B", "6"), card("G", "8")]],
      {
        playedPile: [R7],
        drawPile: filler(15),
        skills: ["diamond-2", null, "diamond-1"],
        revealed: [true, false, true],
      },
    );
    const outer = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    const frozenOuter = applyAction(outer, { type: "callUno", seat: 0 }, ctx()).state;
    const staleOuterWid = wid(frozenOuter);
    const nested = pushWindow(
      frozenOuter,
      frozenOuter.board!,
      {
        windowType: "diceTakeover",
        actors: [2],
        defaultChoice: "pass",
        resume: "turnStart",
        publicContext: { seat: 0, reason: "bloodthorn-drain", values: [1], target: 1 },
        privateContext: { resume: { kind: "bloodthorn", seat: 0, target: 1 } },
      },
      ctxAfter(10_000),
      "turnStart",
    );

    // T0 + 50s（已过外层原 30s deadline）结算内层 diceTakeover → 经 diceResume 回到外层 punishStack
    const resumed = applyAction(
      nested,
      { type: "respond", seat: 2, windowId: wid(nested), choice: "pass" },
      ctxAfter(50_000),
    );
    expect(resumed.rejected).toBeUndefined();
    expect(topWindow(resumed.state)?.windowType).toBe("punishStack");
    expect(resumed.state.phase).toBe("afterPlay");
    expect(topWindow(resumed.state)?.id).toBeUndefined();
    expect(wid(resumed.state)).not.toBe(staleOuterWid);
    expect(
      applyAction(resumed.state, { type: "claimTimeout", seat: 0, windowId: wid(resumed.state) }, ctxAfter(51_000))
        .rejected?.reason,
    ).toBe("not_yet_expired");
  });
});
