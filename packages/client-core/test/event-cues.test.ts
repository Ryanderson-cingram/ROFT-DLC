import { describe, expect, it } from "vitest";
import type { ClientEvent } from "@roft/protocol";
import { planEventCues } from "../src/index.ts";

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
});
