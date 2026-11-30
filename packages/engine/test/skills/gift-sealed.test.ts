/**
 * issue #15 第 2 条「神授某一段时间无效了（当时有伤势和八门）」——回归钉。
 *
 * 结论是**引擎符合规则**：那段时间 = 被血棘封印的那段（01-P8/P9/P14，封印连被动一起关）。
 * 这里钉的是玩家最容易误会的几条边界，引擎一行没改：
 * - 伤逝♥10 / 八门♠8 当链首，神授吃下**不**被封（真正针对「怪到伤逝/八门头上」的对照组）
 * - 链绕回血棘本人（P8）不产生新封，也就不会顺手替神授解封
 * - 两条自救：链首打出 +4、摸到 +2 当场打出（drawnPlayable 路径同样是「链首」）
 * - 封印期间没亮出的神授，手牌 ≥10 也亮不出来
 */
import { describe, expect, it } from "vitest";
import { applyAction, legalActions, popWindow, statusIdsOf, statusSourceOf, topWindow } from "../../src/index.ts";
import { card, ctx, table } from "../helpers.ts";
import type { BoardPatch } from "../helpers.ts";
import type { Action, Card, GameState } from "../../src/types.ts";

const R7 = card("R", "7");
const deck = () => Array.from({ length: 40 }, () => card("G", "9"));
const wid = (s: GameState) => `w${s.version}:${topWindow(s)!.windowType}`;
const play = (s: GameState, seat: number, id: string, extra: Record<string, unknown> = {}) =>
  applyAction(s, { type: "playCards", seat, cardIds: [id], ...extra } as Action, ctx());
const respond = (s: GameState, seat: number, choice: string) =>
  applyAction(s, { type: "respond", seat, windowId: wid(s), choice }, ctx());
const has = (s: GameState, seat: number, type: Action["type"]) => legalActions(s, seat).some((a) => a.type === type);
/** 接不上红 7 的三张。 */
const STUCK = () => [card("B", "3"), card("Y", "9"), card("G", "4")];

/** 轮到 `seat`、牌顶红 7、手上一张都接不上。链、窗口、摸到可打一概清掉。 */
const stuckTurn = (s: GameState, seat: number): GameState => ({
  ...popWindow(s),
  phase: "turnStart",
  board: {
    ...s.board!,
    currentSeat: seat,
    punish: undefined,
    drawnPlayable: null,
    playedPile: [R7],
    activeColor: "R",
    activeFace: null,
    hands: s.board!.hands.map((h, i) => (i === seat ? STUCK() : h)),
  },
});

describe("谁当链首才封印：伤逝 / 八门 不会让神授失灵（01-P8）", () => {
  /** 4 人局，猜测中的那一桌：0 血棘 / 1 伤逝 / 2 八门 / 3 神授，全亮出。 */
  const start = (currentSeat: number): GameState =>
    table(
      [
        [card("R", "+2"), card("B", "1")],
        [card("R", "+2"), card("B", "2")],
        [card("R", "+2"), card("B", "3")],
        [card("G", "5"), card("Y", "6")],
      ],
      {
        skills: ["diamond-2", "heart-10", "spade-8", "heart-5"],
        revealed: [true, true, true, true],
        playedPile: [R7],
        drawPile: deck(),
        currentSeat,
      },
    );

  /** 从 `from` 起一路 +2 叠到座位 2，再由神授（座位 3）吃下。 */
  const chainIntoGift = (from: number) => {
    let s = start(from);
    s = play(s, from, s.board!.hands[from][0].id).state;
    for (let seat = from + 1; seat <= 2; seat++) {
      s = respond(s, seat, "stack").state;
      s = play(s, seat, s.board!.hands[seat][0].id).state;
    }
    return respond(s, 3, "accept");
  };

  it.each([
    { from: 0, who: "血棘链首（伤逝、八门叠进来）", sealed: true },
    { from: 1, who: "伤逝链首（八门叠进来）", sealed: false },
    { from: 2, who: "八门链首", sealed: false },
  ])("$who → 神授吃下，封印 = $sealed；之后无牌可出给不给结束回合与之相反", ({ from, sealed }) => {
    const r = chainIntoGift(from);
    expect(r.rejected).toBeUndefined();
    expect(statusIdsOf(r.state.board!, 3)).toEqual(sealed ? ["封印"] : []);
    const stuck = stuckTurn(r.state, 3);
    expect(has(stuck, 3, "endTurn")).toBe(!sealed);
    expect(applyAction(stuck, { type: "endTurn", seat: 3 }, ctx()).rejected?.reason).toBe(
      sealed ? "must_draw_first" : undefined,
    );
  });
});

describe("封印期间：神授关着，直到两条解除条件之一（01-P14）", () => {
  /** 3 人局：0 血棘 / 1 神授（已被 0 封着）/ 2 无技能。 */
  const sealed = (hands: Card[][], over: BoardPatch = {}): GameState =>
    table(hands, {
      skills: ["diamond-2", "heart-5", null],
      revealed: [true, true, false],
      statuses: [[], ["封印"], []],
      sealedBy: [null, 0, null],
      playedPile: [R7],
      drawPile: deck(),
      ...over,
    });

  it("链绕回血棘本人（P8 不封自己）：没有新封，神授也就没被「替」解封，仍不给结束回合", () => {
    const two = (): Card[] => [card("R", "+2"), card("R", "5")];
    let s = sealed([two(), two(), two()]);
    s = play(s, 0, s.board!.hands[0][0].id).state; // 血棘链首
    s = respond(s, 1, "stack").state;
    s = play(s, 1, s.board!.hands[1][0].id).state; // 神授叠（非链首，不解封）
    s = respond(s, 2, "stack").state;
    s = play(s, 2, s.board!.hands[2][0].id).state; // 绕回血棘
    const eaten = respond(s, 0, "accept");

    expect(eaten.rejected).toBeUndefined();
    expect(eaten.events.map((e) => e.type)).not.toContain("sealLifted");
    expect(statusIdsOf(eaten.state.board!, 1)).toEqual(["封印"]);
    expect(statusSourceOf(eaten.state.board!, 1, "封印")).toBe(0);
    expect(has(stuckTurn(eaten.state, 1), 1, "endTurn")).toBe(false);
  });

  it("自救①：神授链首打出 +4 → 打出即解封，之后无牌可出又能不摸结束", () => {
    const p4 = card(null, "+4");
    const s = sealed([[card("B", "1")], [p4, ...STUCK()], [card("B", "2")]], { currentSeat: 1 });
    expect(has(stuckTurn(s, 1), 1, "endTurn")).toBe(false);

    const r = play(s, 1, p4.id, { chosenColor: "R" });
    expect(r.rejected).toBeUndefined();
    expect(r.events[0]).toMatchObject({ type: "sealLifted", public: { seat: 1, reason: "initiated" } });
    expect(statusIdsOf(r.state.board!, 1)).toEqual([]);
    expect(has(stuckTurn(r.state, 1), 1, "endTurn")).toBe(true);
  });

  it("自救②：被封时只能摸，摸到 +2 当场打出（drawnPlayable 也是开新链）→ 解封", () => {
    const s = sealed([[card("B", "1")], STUCK(), [card("B", "2")]], {
      currentSeat: 1,
      drawPile: [card("R", "+2"), ...deck()],
    });
    expect(has(s, 1, "drawCard")).toBe(true);
    expect(has(s, 1, "endTurn")).toBe(false);

    const drew = applyAction(s, { type: "drawCard", seat: 1 }, ctx());
    const drawn = drew.state.board!.drawnPlayable;
    expect(drawn?.face).toBe("+2");

    const r = play(drew.state, 1, drawn!.id);
    expect(r.rejected).toBeUndefined();
    expect(r.events[0]).toMatchObject({ type: "sealLifted", public: { seat: 1, reason: "initiated" } });
    expect(statusIdsOf(r.state.board!, 1)).toEqual([]);
    expect(statusSourceOf(r.state.board!, 1, "封印")).toBeNull();
  });

  it("没亮出又被封：手牌 ≥10 也拿不到「亮出技能」；没被封的同一手牌就有（对照）", () => {
    const ten = () => Array.from({ length: 10 }, () => card("B", "3"));
    const s = sealed([[card("B", "1")], ten(), [card("B", "2")]], { currentSeat: 1, revealed: [true, false, false] });
    expect(has(s, 1, "revealSkill")).toBe(false);

    const free: GameState = { ...s, board: { ...s.board!, statuses: [[], [], []] } };
    expect(has(free, 1, "revealSkill")).toBe(true);
  });
});
