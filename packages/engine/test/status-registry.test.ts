/**
 * Phase 4 结构化状态系统（StatusRegistry + StatusInstance + 无平行 sealedBy 账本）单测。
 */
import { describe, expect, it } from "vitest";
import {
  applyAction, applyStatusGrant, canGrantStatus, getStatus, grantStatus, hasStatus,
  isStatusId, liftStatusesOnTrigger, projectView, removeStatus, SEALED,
  STATUS_IDS, STATUS_REGISTRY, statusIdsOf, statusSourceOf, statusTargetsBy,
} from "../src/index.ts";
import { isSealed, suppressionOf } from "../src/skills/primitives/suppression.ts";
import type { StatusId } from "../src/index.ts";
import { card, ctx, table } from "./helpers.ts";

const emptyBoard = (seats = 3, turn?: number) =>
  table(
    Array.from({ length: seats }, () => [card("R", "3")]),
    { ...(turn !== undefined ? { turn } : {}) },
  ).board!;

describe("STATUS_REGISTRY 元数据完备性与规则声明", () => {
  it("包含全部 6 种 03 §4 状态，且每项 id 与键严格一致、全部不可叠层", () => {
    expect(STATUS_IDS).toEqual(["五彩", "心盲", "恋战", "领域", "同命", "封印"]);
    for (const id of STATUS_IDS) {
      const spec = STATUS_REGISTRY[id];
      expect(spec.id).toBe(id);
      expect(spec.stackable).toBe(false);
    }
    expect(isStatusId("五彩")).toBe(true);
    expect(isStatusId("封印")).toBe(true);
    expect(isStatusId("神化")).toBe(false);
    expect(isStatusId("unknown")).toBe(false);
  });

  it("互斥组 / 状态免疫 / 压制 / 同源上限 / 解除触发点均集中在注册表声明", () => {
    for (const id of ["五彩", "心盲", "恋战"] as const) {
      expect(STATUS_REGISTRY[id].exclusiveGroup).toBe("negative_trio");
    }
    for (const id of ["领域", "同命", "封印"] as const) {
      expect(STATUS_REGISTRY[id].exclusiveGroup).toBeUndefined();
    }
    expect(STATUS_REGISTRY["恋战"].blockedByStatuses).toEqual(["领域"]);
    expect(STATUS_REGISTRY["封印"].suppressesSkills).toBe(true);
    expect(STATUS_REGISTRY["封印"].maxTargetsPerSource).toBe(1);
    expect(STATUS_REGISTRY["封印"].liftTriggers).toEqual(["on_punish_initiated"]);

    for (const id of STATUS_IDS) {
      if (id !== "封印") expect(STATUS_REGISTRY[id].suppressesSkills).toBeFalsy();
    }
  });

  it("压制层 suppressionOf / isSealed 由 STATUS_REGISTRY.suppressesSkills 驱动", () => {
    const base = emptyBoard(3);
    expect(isSealed(base, 1)).toBe(false);
    expect(suppressionOf(base, 1)).toEqual([]);

    const withRainbow = grantStatus(base, 1, "五彩");
    expect(isSealed(withRainbow, 1)).toBe(false);

    const withSeal = grantStatus(withRainbow, 1, "封印", { bySeat: 0, sourceSkill: "diamond-2" });
    expect(isSealed(withSeal, 1)).toBe(true);
    expect(suppressionOf(withSeal, 1)).toEqual(["sealed"]);
  });
});

describe("StatusInstance 结构化元数据与查询原语", () => {
  it("记录 bySeat / sourceSkill / grantedAtTurn（默认取 Board.turn），可通过 getStatus / statusSourceOf 读回", () => {
    const b0 = emptyBoard(3, 5);
    const r = applyStatusGrant(b0, 1, "封印", { bySeat: 0, sourceSkill: "diamond-2" });
    expect(r.granted).toBe(true);
    expect(r.replacedSeats).toEqual([]);
    expect(getStatus(r.board, 1, "封印")).toEqual({
      id: "封印",
      bySeat: 0,
      sourceSkill: "diamond-2",
      grantedAtTurn: 5,
    });
    expect(statusSourceOf(r.board, 1, "封印")).toBe(0);
    expect(statusSourceOf(r.board, 2, "封印")).toBeNull();
    expect(statusTargetsBy(r.board, 0, "封印")).toEqual([1]);
    expect(statusIdsOf(r.board, 1)).toEqual(["封印"]);
  });

  it("不叠层、负面三者互斥、领域免疫恋战均由 STATUS_REGISTRY 自动执行", () => {
    const b0 = emptyBoard(2);
    const b1 = grantStatus(b0, 0, "五彩");
    expect(applyStatusGrant(b1, 0, "五彩")).toEqual({ board: b1, granted: false, replacedSeats: [] });
    expect(applyStatusGrant(b1, 0, "心盲")).toEqual({ board: b1, granted: false, replacedSeats: [] });
    expect(applyStatusGrant(b1, 0, "恋战")).toEqual({ board: b1, granted: false, replacedSeats: [] });

    const withDomain = grantStatus(b0, 0, "领域");
    expect(canGrantStatus(withDomain, 0, "恋战")).toBe(false);
    expect(canGrantStatus(withDomain, 0, "心盲")).toBe(true);
  });
});

describe("同源目标上限（maxTargetsPerSource: 1）原子顶替", () => {
  it("同一施加者对新目标赋予封印时，自动移除旧目标并返回 replacedSeats", () => {
    const b0 = emptyBoard(4, 2);
    const r1 = applyStatusGrant(b0, 1, "封印", { bySeat: 0, sourceSkill: "diamond-2" });
    expect(r1.granted).toBe(true);
    expect(r1.replacedSeats).toEqual([]);

    const r2 = applyStatusGrant(r1.board, 2, "封印", { bySeat: 0, sourceSkill: "diamond-2", grantedAtTurn: 4 });
    expect(r2.granted).toBe(true);
    expect(r2.replacedSeats).toEqual([1]);
    expect(hasStatus(r2.board, 1, "封印")).toBe(false);
    expect(hasStatus(r2.board, 2, "封印")).toBe(true);
    expect(statusSourceOf(r2.board, 1, "封印")).toBeNull();
    expect(statusSourceOf(r2.board, 2, "封印")).toBe(0);
    expect(statusTargetsBy(r2.board, 0, "封印")).toEqual([2]);
  });

  it("不同施加者的封印互不顶替，statusTargetsBy 按 bySeat 隔离", () => {
    const b0 = emptyBoard(4);
    const b1 = grantStatus(b0, 1, "封印", { bySeat: 0 });
    const r2 = applyStatusGrant(b1, 2, "封印", { bySeat: 3 });
    expect(r2.granted).toBe(true);
    expect(r2.replacedSeats).toEqual([]);
    expect(statusTargetsBy(r2.board, 0, "封印")).toEqual([1]);
    expect(statusTargetsBy(r2.board, 3, "封印")).toEqual([2]);
  });

  it("重复对已被封印的目标施加封印时被 stackable=false 拦截，不误删其他目标", () => {
    const b0 = emptyBoard(4);
    const b1 = grantStatus(b0, 1, "封印", { bySeat: 0 });
    const b2 = grantStatus(b1, 2, "封印", { bySeat: 3 });
    // 座位 0 试图再封已被座位 3 封住的座位 2 → 不可叠层，座位 0 原目标 1 保持不变
    const r = applyStatusGrant(b2, 2, "封印", { bySeat: 0 });
    expect(r.granted).toBe(false);
    expect(r.replacedSeats).toEqual([]);
    expect(statusTargetsBy(r.board, 0, "封印")).toEqual([1]);
    expect(statusSourceOf(r.board, 2, "封印")).toBe(3);
  });
});

describe("触发点自动解除（liftStatusesOnTrigger）", () => {
  it("on_punish_initiated 只解除声明了该触发点的封印，保留其他共存状态", () => {
    let b = emptyBoard(3);
    for (const id of ["五彩", "领域", "同命", "封印"] as StatusId[]) {
      b = grantStatus(b, 1, id, id === "封印" ? { bySeat: 0, sourceSkill: "diamond-2" } : undefined);
    }

    const r = liftStatusesOnTrigger(b, 1, "on_punish_initiated");
    expect(r.lifted).toEqual([{ id: "封印", bySeat: 0, sourceSkill: "diamond-2" }]);
    expect(statusIdsOf(r.board, 1)).toEqual(["五彩", "领域", "同命"]);
    expect(isSealed(r.board, 1)).toBe(false);
  });

  it("未命中任何触发点时原样返回 board 且 lifted 为空", () => {
    const b = grantStatus(emptyBoard(3), 1, "封印", { bySeat: 0 });
    const rTurn = liftStatusesOnTrigger(b, 1, "on_turn_end");
    expect(rTurn.board).toBe(b);
    expect(rTurn.lifted).toEqual([]);

    const rPlay = liftStatusesOnTrigger(b, 1, "on_play");
    expect(rPlay.board).toBe(b);
    expect(rPlay.lifted).toEqual([]);
  });

  it("removeStatus 移除不存在的状态时保持 board 引用不变", () => {
    const b = grantStatus(emptyBoard(2), 0, "五彩");
    expect(removeStatus(b, 0, "封印")).toBe(b);
  });
});

describe("projectView 外部契约投影（直接投影结构化 StatusInstance[]，无冗余 sealedBy）", () => {
  it("直接投影结构化 StatusInstance[]，并移除冗余的 sealedBy 字段", () => {
    const s = table(
      [[card("R", "+2"), card("R", "3")], [card("R", "+2"), card("Y", "5")], [card("Y", "2")]],
      {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 20 }, () => card("G", "9")),
        skills: ["diamond-2", null, null],
        revealed: [true, false, false],
        statuses: [
          [{ id: "五彩", sourceSkill: "spade-8", grantedAtTurn: 3 }],
          [{ id: "封印", bySeat: 0, sourceSkill: "diamond-2", grantedAtTurn: 2 }],
          [{ id: "封印" }],
        ],
      },
    );

    expect("sealedBy" in s.board!).toBe(false);

    for (const viewer of [0, 1, 2]) {
      const snap = projectView(s, viewer);
      expect(snap.players.map((p) => p.statuses)).toEqual([
        [{ id: "五彩", sourceSkill: "spade-8", grantedAtTurn: 3 }],
        [{ id: "封印", bySeat: 0, sourceSkill: "diamond-2", grantedAtTurn: 2 }],
        [{ id: "封印" }],
      ]);
      for (const p of snap.players) expect("sealedBy" in p).toBe(false);
    }
  });

  it("端到端血棘封印 → 顶替 → 链首解封全流程，投影始终与结构化状态一致", () => {
    const p2a = card("R", "+2");
    const p2b = card("R", "+2");
    const s0 = table(
      [[p2a, p2b, card("R", "3")], [card("Y", "1"), card("R", "+2")], [card("Y", "2"), card("Y", "5")]],
      {
        playedPile: [card("R", "7")],
        drawPile: Array.from({ length: 30 }, () => card("G", "9")),
        skills: ["diamond-2", null, null],
        revealed: [true, false, false],
      },
    );

    const opened1 = applyAction(s0, { type: "playCards", seat: 0, cardIds: [p2a.id] }, ctx()).state;
    const sealed1 = applyAction(
      opened1,
      { type: "respond", seat: 1, windowId: `w${opened1.version}:punishStack`, choice: "accept" },
      ctx(),
    ).state;
    expect(statusSourceOf(sealed1.board!, 1, SEALED)).toBe(0);
    expect(projectView(sealed1, 0).players.map((p) => p.statuses)).toEqual([
      [],
      [{ id: "封印", bySeat: 0, sourceSkill: "diamond-2" }],
      [],
    ]);

    const turn0 = { ...sealed1, phase: "turnStart" as const, board: { ...sealed1.board!, currentSeat: 0, direction: -1 as const } };
    const opened2 = applyAction(turn0, { type: "playCards", seat: 0, cardIds: [p2b.id] }, ctx()).state;
    const sealed2 = applyAction(
      opened2,
      { type: "respond", seat: 2, windowId: `w${opened2.version}:punishStack`, choice: "accept" },
      ctx(),
    ).state;
    expect(projectView(sealed2, 1).players.map((p) => p.statuses)).toEqual([
      [],
      [],
      [{ id: "封印", bySeat: 0, sourceSkill: "diamond-2", grantedAtTurn: 1 }],
    ]);
  });
});
