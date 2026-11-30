// EngineConfig 统一配置与按房间局部覆写测试（Phase 1）。
import { describe, expect, it } from "vitest";
import {
  applyAction, buildDeck, DEFAULT_ENGINE_CONFIG, resolveConfig, topWindow, topWindowOf,
} from "../src/index.ts";
import { card, ctx, ctxAfter, lobby, NOW, table } from "./helpers.ts";
import type { DeepPartial, EngineConfig } from "../src/config.ts";
import type { GameState } from "../src/types.ts";

const withEngine = (s: GameState, engine: DeepPartial<EngineConfig>): GameState => ({
  ...s,
  config: { rulePack: s.config?.rulePack ?? "base", skillDraft: "draft3", engine },
});

describe("EngineConfig 统一配置与覆写", () => {
  it("无覆写时直接返回 DEFAULT_ENGINE_CONFIG 引用（零分配）", () => {
    expect(resolveConfig(undefined)).toBe(DEFAULT_ENGINE_CONFIG);
    expect(resolveConfig({ rulePack: "base", skillDraft: "draft3" })).toBe(DEFAULT_ENGINE_CONFIG);
  });

  it("支持局部深合并，未指定的字段回落默认值", () => {
    const cfg = resolveConfig({
      rulePack: "gods",
      skillDraft: "draft3",
      engine: {
        handSize: 5,
        timers: { defaultWindowMs: 12_000 },
        cards: { poisonDraw: 4 },
      },
    });
    expect(cfg.handSize).toBe(5);
    expect(cfg.timers.defaultWindowMs).toBe(12_000);
    expect(cfg.timers.unoGraceMs).toBe(DEFAULT_ENGINE_CONFIG.timers.unoGraceMs);
    expect(cfg.cards.poisonDraw).toBe(4);
    expect(cfg.cards.punishDraw).toEqual(DEFAULT_ENGINE_CONFIG.cards.punishDraw);
  });

  it("按房间覆写座位数、起始手牌数与抽选窗口参数", () => {
    const s = withEngine(lobby(2), {
      seats: { min: 2, max: 6 },
      handSize: 5,
      draft: { optionsPerSeat: 2, windowMs: 15_000 },
    });
    const r = applyAction(s, { type: "startGame", seat: 0 }, ctx());
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands.map((h) => h.length)).toEqual([5, 5]);
    expect(topWindowOf(r.state, "skillDraft")!.privateContext.options.map((o) => o.length)).toEqual([2, 2]);
    expect(Date.parse(topWindow(r.state)!.deadline) - Date.parse(NOW)).toBe(15_000);
  });

  it("按房间覆写牌组张数配比", () => {
    const cfg = resolveConfig({
      rulePack: "gods",
      skillDraft: "draft3",
      engine: { deck: { wilds: { wild: 2, "+4": 4, shuffle: 1, poison: 2 } } },
    });
    const deck = buildDeck("gods", cfg);
    expect(deck.filter((c) => c.face === "wild")).toHaveLength(2);
    expect(deck.filter((c) => c.face === "+4")).toHaveLength(4);
    expect(deck.filter((c) => c.face === "shuffle")).toHaveLength(1);
    expect(deck.filter((c) => c.face === "poison")).toHaveLength(2);
  });

  it("按房间覆写反应窗口时限与惩罚基数", () => {
    const p2 = card("R", "+2");
    const s = withEngine(
      table([[p2, card("R", "1")], [card("Y", "1")], [card("B", "1")]], {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 10 }, () => card("G", "3")),
      }),
      {
        timers: { defaultWindowMs: 10_000 },
        cards: { punishDraw: { "+2": 3, "+4": 6 } },
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx());
    expect(opened.state.board!.punish!.total).toBe(3);
    expect(Date.parse(topWindow(opened.state)!.deadline) - Date.parse(NOW)).toBe(10_000);
  });

  it("按房间覆写毒牌摸牌数与最大洗牌次数", () => {
    const poison = card(null, "poison");
    const s = withEngine(
      table([[poison, card("R", "1")], [card("Y", "1")], [card("B", "1")]], {
        rulePack: "gods",
        playedPile: [card("R", "7")],
        drawPile: [card("G", "1"), card("G", "2"), card("G", "3"), card("G", "4"), card("G", "5")],
      }),
      {
        cards: { poisonDraw: 5 },
        deck: { maxReshuffles: 0 },
      },
    );
    const r = applyAction(s, { type: "playCards", seat: 0, cardIds: [poison.id], chosenColor: "R" }, ctx());
    expect(r.rejected).toBeUndefined();
    expect(r.state.board!.hands[0]).toHaveLength(6); // 剩 1 张 + 摸 5 张
    // maxReshuffles = 0 且摸牌堆抽空 → 回合交接时直接平局终局
    expect(r.state.phase).toBe("finished");
    expect(r.state.board!.winner).toBeUndefined();
  });

  it("按房间覆写 UNO 补喊宽限、虚喊罚摸与抓漏喊罚摸", () => {
    const r3 = card("R", "3");
    const s = withEngine(
      table([[r3, card("R", "4"), card("R", "5")], [card("Y", "1")], [card("B", "1")]], {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 10 }, () => card("G", "2")),
      }),
      {
        timers: { unoGraceMs: 5_000 },
        cards: { unoMiscallDraw: 3, unoCatchDraw: 4 },
      },
    );
    // 座位 0 虚喊 UNO 后出牌交回合（手牌剩 2 张 ≠ 1）→ 按配置罚摸 3 张，并获 5s 宽限
    const called = applyAction(s, { type: "callUno", seat: 0 }, ctx()).state;
    const played = applyAction(called, { type: "playCards", seat: 0, cardIds: [r3.id] }, ctx()).state;
    expect(played.board!.hands[0]).toHaveLength(5); // 2 + 3
    expect(Date.parse(played.board!.unoGrace!.until) - Date.parse(NOW)).toBe(5_000);

    // 座位 2 持 1 张未喊且不在自己回合（当前轮到座位 1）→ 被抓按配置罚摸 4 张
    const caught = applyAction(played, { type: "catchUno", seat: 0, target: 2 }, ctxAfter(5_001));
    expect(caught.rejected).toBeUndefined();
    expect(caught.state.board!.hands[2]).toHaveLength(5); // 1 + 4

    // 额外验证 unoGraceMs = 5s 生效：座位 0 剩 1 张未喊交回合后，4999ms 时被拦、5001ms 时被抓
    const r4 = card("R", "4");
    const s2 = withEngine(
      table([[r4, card("R", "5")], [card("Y", "1"), card("Y", "2")], [card("B", "1"), card("B", "2")]], {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 10 }, () => card("G", "2")),
      }),
      { timers: { unoGraceMs: 5_000 }, cards: { unoCatchDraw: 4 } },
    );
    const left1 = applyAction(s2, { type: "playCards", seat: 0, cardIds: [r4.id] }, ctx()).state;
    expect(applyAction(left1, { type: "catchUno", seat: 2, target: 0 }, ctxAfter(4_999)).rejected?.reason).toBe("uno_grace");
    const caughtGrace = applyAction(left1, { type: "catchUno", seat: 2, target: 0 }, ctxAfter(5_001));
    expect(caughtGrace.rejected).toBeUndefined();
    expect(caughtGrace.state.board!.hands[0]).toHaveLength(5); // 1 + 4
  });

  it("按房间覆写骰子面数（例如固定骰面 [2]）", () => {
    const s = withEngine(
      table([[card("R", "1")], [card("Y", "1")], [card("B", "1")]], {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 10 }, () => card("G", "2")),
        skills: ["diamond-2", null, null],
        revealed: [true, false, false],
        statuses: [[], ["封印"], []],
        sealedBy: [null, 0, null],
      }),
      { dice: { sides: [4] } },
    );
    const r = applyAction(s, { type: "activateSkill", seat: 0, effectKey: "1" }, ctx());
    expect(r.rejected).toBeUndefined();
    expect(r.state.lastDice?.values).toEqual([4]);
    expect(r.state.board!.hands[1]).toHaveLength(5); // 原 1 张 + 摸 4 张
  });
});
