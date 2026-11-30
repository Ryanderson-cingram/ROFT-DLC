import { describe, expect, it } from "vitest";
import { projectView, type Board, type Card, type Color, type Face, type GameState } from "@roft/engine";
import {
  confirmPickMany,
  createPickManyPending,
  prepareActionIntent,
  preparePlayCards,
  resolvePendingColor,
  resolvePendingDeclare,
  resolvePendingShuffleMode,
  togglePendingCard,
} from "../src/index.ts";

let uid = 0;
const c = (color: Color | null, face: Face): Card => ({ id: `${color ?? "W"}${face}#${uid++}`, color, face });

function snapWith(hand: Card[], board: Partial<Board> = {}, extra: Partial<GameState> = {}) {
  const s: GameState = {
    version: 5,
    phase: "turnStart",
    seats: [{ userId: "u0" }, { userId: "u1" }, { userId: "u2" }],
    board: {
      rulePack: "gods",
      drawPile: [c("B", "7"), c("G", "3")],
      playedPile: [c("R", "7")],
      discardPile: [],
      hands: [hand, [c("B", "1")], [c("Y", "2")]],
      activeColor: "R",
      currentSeat: 0,
      direction: 1,
      saidUno: [false, false, false],
      skills: [null, null, null],
      revealed: [false, false, false],
      activatedThisTurn: [false, false, false],
      marks: [{}, {}, {}],
      statuses: [[], [], []],
      ...board,
    },
    ...extra,
  };
  return projectView(s, 0);
}

describe("PendingInput 状态机（多步提交编排）", () => {
  it("无色牌先进入 color，选色后产出带 chosenColor 与 modifiers 的完整 playCards", () => {
    const plus4 = c(null, "+4");
    const snap = snapWith([plus4, c("R", "1")]);
    const step1 = preparePlayCards(snap, [plus4], { modifiers: ["assault_dice"] });
    expect(step1).toEqual({
      kind: "pending",
      next: { kind: "color", cards: [plus4], modifiers: ["assault_dice"] },
    });

    if (step1.kind !== "pending" || step1.next.kind !== "color") throw new Error("unreachable");
    const step2 = resolvePendingColor(snap, step1.next, "B");
    expect(step2).toEqual({
      kind: "submit",
      action: {
        type: "playCards",
        seat: 0,
        cardIds: [plus4.id],
        chosenColor: "B",
        modifiers: ["assault_dice"],
      },
    });
  });

  it("洗牌牌走 shuffleMode → color → submit（使用新版 mode 字段）", () => {
    const sh = c(null, "shuffle");
    const snap = snapWith([sh, c("R", "2")]);
    const r1 = preparePlayCards(snap, [sh]);
    expect(r1.kind).toBe("pending");
    if (r1.kind !== "pending" || r1.next.kind !== "shuffleMode") throw new Error("unreachable");

    const r2 = resolvePendingShuffleMode(snap, r1.next, "drawDiscard");
    expect(r2.kind).toBe("pending");
    if (r2.kind !== "pending" || r2.next.kind !== "color") throw new Error("unreachable");
    expect(r2.next.mode).toBe("drawDiscard");

    const r3 = resolvePendingColor(snap, r2.next, "G");
    expect(r3).toEqual({
      kind: "submit",
      action: {
        type: "playCards",
        seat: 0,
        cardIds: [sh.id],
        chosenColor: "G",
        mode: "drawDiscard",
      },
    });
  });

  it("恒心♠1 弃 1 代价：点 1 张手牌自动组装并提交 activateSkill", () => {
    const r1 = c("R", "1");
    const snap = snapWith([r1, c("B", "2")], {
      skills: ["spade-1", null, null],
      revealed: [true, false, false],
    });
    const res1 = prepareActionIntent(snap, { type: "activateSkill", seat: 0, effectKey: "1" });
    expect(res1).toEqual({
      kind: "pending",
      next: { kind: "pickDiscardCost", effectKey: "1", required: 1, picked: [] },
    });
    if (res1.kind !== "pending" || res1.next.kind !== "pickDiscardCost") throw new Error("unreachable");

    const res2 = togglePendingCard(snap, res1.next, r1.id);
    expect(res2).toEqual({
      kind: "submit",
      action: { type: "activateSkill", seat: 0, effectKey: "1", cardIds: [r1.id] },
    });
  });

  it("影歌♦3① 自动通过 behavior=soul_harvest 识别需宣言并组装 declared", () => {
    const snap = snapWith([c("R", "3")], {
      skills: ["diamond-3", null, null],
      revealed: [true, false, false],
    });
    const res1 = prepareActionIntent(snap, { type: "activateSkill", seat: 0, effectKey: "1" });
    expect(res1).toEqual({ kind: "pending", next: { kind: "declare", effectKey: "1" } });
    if (res1.kind !== "pending" || res1.next.kind !== "declare") throw new Error("unreachable");

    const res2 = resolvePendingDeclare(snap, res1.next, "Y", "5");
    expect(res2).toEqual({
      kind: "submit",
      action: { type: "activateSkill", seat: 0, effectKey: "1", declared: { color: "Y", face: "5" } },
    });
  });

  it("并列♥4 选满 4 张同数确认后自动转入 color 定色态", () => {
    const cards = [c("R", "5"), c("B", "5"), c("Y", "5"), c("G", "5")];
    const snap = snapWith(cards, { skills: ["heart-4", null, null], revealed: [true, false, false] });
    let pending = createPickManyPending(snap);
    expect(pending).toMatchObject({ kind: "pickMany", purpose: "parallel", min: 2, max: 6 });

    for (const card of cards) {
      if (!pending || pending.kind !== "pickMany") throw new Error("unreachable");
      const next = togglePendingCard(snap, pending, card.id);
      if (next.kind !== "pending") throw new Error("unreachable");
      pending = next.next;
    }
    if (!pending || pending.kind !== "pickMany") throw new Error("unreachable");
    const confirmed = confirmPickMany(snap, pending);
    expect(confirmed).toEqual({
      kind: "pending",
      next: { kind: "color", cards },
    });
  });
});
