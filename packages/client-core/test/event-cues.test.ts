import { describe, expect, it } from "vitest";
import type { ClientSnapshot } from "@roft/engine";
import type { ClientEvent } from "@roft/protocol";
import {
  diceCaption,
  diceLabel,
  diceSidesOf,
  inFlightPlayCardIds,
  planCueAudio,
  planEventCues,
  planExtraEventAudio,
  requiresManualDismiss,
  selectPresentationFrame,
} from "../src/index.ts";

describe("planEventCues（事件驱动动效规划器）", () => {
  it("按事件流产出有序动效 Cue，并只在本人摸牌时附带私有牌面明细", () => {
    const events: ClientEvent[] = [
      {
        seq: 10,
        roomVersion: 4,
        type: "cardPlayed",
        public: { seat: 1, cards: [{ id: "R+2#1", color: "R", face: "+2" }] },
      },
      {
        seq: 11,
        roomVersion: 4,
        type: "diceRolled",
        public: { seat: 1, reason: "assault-multiplier", values: [2] },
      },
      {
        seq: 12,
        roomVersion: 4,
        type: "punishWindowOpened",
        public: { actors: [0], total: 4 },
      },
      {
        seq: 13,
        roomVersion: 4,
        type: "cardsDrawn",
        public: { seat: 0, count: 1 },
        private: { cards: [{ id: "B5#9", color: "B", face: "5" }] },
      },
      {
        seq: 14,
        roomVersion: 4,
        type: "cardsDrawn",
        public: { seat: 2, count: 2 },
      },
      {
        seq: 15,
        roomVersion: 4,
        type: "sealed",
        public: { seat: 0, by: 1 },
      },
      {
        seq: 16,
        roomVersion: 4,
        type: "unoCalled",
        public: { seat: 1 },
      },
    ];

    const cues = planEventCues(events, 0);
    expect(cues.map((c) => c.kind)).toEqual([
      "card_play",
      "dice_roll",
      "punish_pulse",
      "card_draw",
      "card_draw",
      "status_change",
      "uno_alert",
    ]);

    const myDraw = cues[3];
    const otherDraw = cues[4];
    expect(myDraw.kind === "card_draw" && myDraw.cards).toEqual([{ id: "B5#9", color: "B", face: "5" }]);
    expect(otherDraw.kind === "card_draw" && otherDraw.cards).toBeUndefined();

    const dice = cues[1];
    expect(dice.kind === "dice_roll" && dice.blocking).toBe(true);
    expect(dice.kind === "dice_roll" && dice.isTakeover).toBe(false);
  });

  it("selectPresentationFrame 严格串行调度阻断演出且自动抑制本人 diceTakeover 重复掷骰", () => {
    const events: ClientEvent[] = [
      {
        seq: 20,
        roomVersion: 8,
        type: "diceRolled",
        public: { seat: 0, reason: "assault-multiplier", values: [2, 1], sides: [0, 1, 2], skillId: "diamond-1" },
      },
      {
        seq: 21,
        roomVersion: 9,
        type: "diceRolled",
        public: { seat: 0, reason: "assault-multiplier-takeover", values: [0, 2], sides: [0, 1, 2], skillId: "diamond-1" },
      },
      {
        seq: 22,
        roomVersion: 9,
        type: "skillRevealed",
        public: { seat: 2, skillId: "heart-1" },
      },
    ];
    const cues = planEventCues(events, 0);

    // 1. 本人正处于 v8 的 diceTakeover 交互窗口：v8 起手掷骰被标记 superseded，不与交互舞台重叠
    const takeoverSnap = {
      youSeat: 0,
      version: 8,
      activeWindow: {
        id: "w8:diceTakeover",
        type: "diceTakeover",
        actors: [0],
        deadline: "2026-11-30T00:00:30.000Z",
        defaultChoice: "pass",
        resume: "play",
        context: {},
      },
      dice: { seat: 0, reason: "assault-multiplier", values: [2, 1], sides: [0, 1, 2], rolledAt: 8 },
    } as unknown as ClientSnapshot;

    const frameDuringTakeover = selectPresentationFrame([cues[0]], takeoverSnap);
    expect(frameDuringTakeover.supersededIds).toEqual([cues[0].id]);
    expect(frameDuringTakeover.spotlight).toBeNull();

    // 2. 非接管态连续 2 条阻断演出：严格 FIFO 仅推出队头，消费后才进入下一条
    const frame1 = selectPresentationFrame([cues[1], cues[2]], null);
    expect(frame1.spotlight?.id).toBe(cues[1].id);
    const frame2 = selectPresentationFrame([cues[2]], null);
    expect(frame2.spotlight?.id).toBe(cues[2].id);

    // 3. 统一骰子文案与骰面推导
    expect(diceLabel({ skillId: "diamond-1", reason: "assault-multiplier-takeover" })).toContain("重掷");
    expect(diceCaption({ seat: 1, reason: "bloodthorn" }, (s) => `玩家${s}`)).toBe("血棘掷骰 · 玩家1");
    expect(diceSidesOf({ sides: [1, 2, 3, 4] })).toEqual([1, 2, 3, 4]);
    expect(inFlightPlayCardIds({ type: "playCards", seat: 0, cardIds: ["R5#1"] }).has("R5#1")).toBe(true);
    expect(inFlightPlayCardIds(null).size).toBe(0);
  });

  it("cardsDiscarded 统一规划为 card_discard 环境 Cue 且音效互斥；dice_roll 标记手动确认关闭", () => {
    const events: ClientEvent[] = [
      {
        seq: 30,
        roomVersion: 10,
        type: "cardsDiscarded",
        public: { seat: 0, cards: [{ id: "R4#1", color: "R", face: "4" }] },
      },
      {
        seq: 31,
        roomVersion: 10,
        type: "diceRolled",
        public: { seat: 1, reason: "bloodthorn-drain", values: [2], target: 0 },
      },
      {
        seq: 32,
        roomVersion: 10,
        type: "skillRevealed",
        public: { seat: 1, skillId: "diamond-2" },
      },
    ];
    const cues = planEventCues(events, 0);
    expect(cues.map((c) => c.kind)).toEqual(["card_discard", "dice_roll", "skill_reveal"]);

    const frame = selectPresentationFrame(cues, null);
    expect(frame.ambient.map((c) => c.kind)).toEqual(["card_discard"]);
    expect(frame.spotlight?.kind).toBe("dice_roll");
    expect(requiresManualDismiss(frame.spotlight)).toBe(true);
    expect(requiresManualDismiss(cues[2].kind === "skill_reveal" ? cues[2] : null)).toBe(false);

    // 弃牌音效由 card_discard Cue 单一归属，planExtraEventAudio 不重复发声
    expect(planCueAudio(cues[0], 0).map((c) => c.id)).toEqual(["card_discard"]);
    expect(planExtraEventAudio([events[0]], 0)).toEqual([]);
  });
});
