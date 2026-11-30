import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyAction, projectView, type Board, type Card, type Color, type Face, type GameState } from "@roft/engine";
import {
  buildLogLines,
  buttonLabel,
  diffHand,
  dockSlots,
  draftOptionsOf,
  eatDiceOf,
  eatLabel,
  handHint,
  hasPlayerStatus,
  humanReason,
  playableIds,
  sayFor,
  sealedBySeat,
  sortHand,
  wildColorLockFor,
} from "../src/index.ts";

const ENGINE_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../engine/src");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listTsFiles(full));
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function collectEngineRejectReasons(): string[] {
  const reasons = new Set<string>();
  for (const f of listTsFiles(ENGINE_SRC)) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/reject\([^,]+,\s*"([a-z0-9_]+)"/g)) reasons.add(m[1]);
    for (const m of src.matchAll(/rejected:\s*\{\s*reason:\s*"([a-z0-9_]+)"/g)) reasons.add(m[1]);
    if (f.endsWith("index.ts")) {
      const malformedBlock = src.slice(src.indexOf("function malformed"), src.indexOf("function settleEnd"));
      for (const m of malformedBlock.matchAll(/return\s+"([a-z0-9_]+)"/g)) reasons.add(m[1]);
      for (const m of malformedBlock.matchAll(/\?\s*null\s*:\s*"([a-z0-9_]+)"/g)) reasons.add(m[1]);
    }
  }
  return [...reasons].sort();
}

let uid = 0;
const c = (color: Color | null, face: Face): Card => ({ id: `${color ?? "W"}${face}#${uid++}`, color, face });
const NOW = "2026-11-29T00:00:00.000Z";
const nameOf = (seat: number) => `玩家${seat + 1}`;

function makeTable(hands: Card[][], board: Partial<Board> = {}): GameState {
  const n = hands.length;
  return {
    version: 10,
    phase: "turnStart",
    seats: Array.from({ length: n }, (_, i) => ({ userId: `u${i}` })),
    board: {
      rulePack: "gods",
      drawPile: Array.from({ length: 20 }, () => c("B", "7")),
      playedPile: [c("R", "7")],
      discardPile: [],
      hands,
      activeColor: "R",
      currentSeat: 0,
      direction: 1,
      saidUno: Array(n).fill(false),
      skills: Array(n).fill(null),
      revealed: Array(n).fill(false),
      activatedThisTurn: Array(n).fill(false),
      marks: Array.from({ length: n }, () => ({})),
      statuses: Array.from({ length: n }, () => []),
      ...board,
    },
  };
}

describe("humanReason 覆盖率守门", () => {
  it("引擎全部 reject 与 malformed 拒因都有中文人话，绝不回落英文原词", () => {
    const reasons = collectEngineRejectReasons();
    expect(reasons.length).toBeGreaterThan(30);
    const missing = reasons.filter((r) => humanReason(r).includes(r));
    expect(missing).toEqual([]);
  });
});

describe("view-model · 新引擎契约集成测试", () => {
  it("开局 skillDraft：通过 activeWindow 读取本座位候选，三槽安全置灰", () => {
    const lobby: GameState = {
      version: 0,
      phase: "lobby",
      seats: [{ userId: "u0" }, { userId: "u1" }, { userId: "u2" }],
      config: { rulePack: "gods", skillDraft: "draft3" },
    };
    const started = applyAction(lobby, { type: "startGame", seat: 0 }, { rng: () => 0.3, now: NOW }).state;
    const snap = projectView(started, 0);

    expect(draftOptionsOf(snap)).toHaveLength(3);
    expect(sayFor(snap, nameOf)).toBe("开局：每人挑一个技能带上桌");
    const slots = dockSlots(snap, nameOf);
    expect(slots.skill.disabled).toBe(true);
    expect(slots.main.disabled).toBe(true);
    expect(slots.yield.disabled).toBe(true);
  });

  it("伤逝♥10 + 惩罚窗口：从 activeWindow.context.eatDice 读取骰数，按钮与文案对齐", () => {
    const p2 = c("R", "+2");
    const s0 = makeTable([[p2, c("R", "3")], [c("B", "1"), c("G", "2")], [c("Y", "5")]], {
      skills: [null, "heart-10", null],
      revealed: [false, true, false],
    });
    const s1 = applyAction(s0, { type: "playCards", seat: 0, cardIds: [p2.id] }, { rng: () => 0.5, now: NOW }).state;
    const snap1 = projectView(s1, 1);

    expect(eatDiceOf(snap1)).toBe(1);
    expect(eatLabel(snap1)).toBe("吃下（掷 1 颗骰按点数摸）");
    const slots = dockSlots(snap1, nameOf);
    expect(slots.yield.disabled).toBe(false);
    expect(slots.yield.label).toBe("吃下（掷 1 颗骰按点数摸）");
  });

  it("司夜♣3②（合并进 activateSkill）与强袭♦1①（modifiers）正确落槽与生成文案", () => {
    const p2 = c("R", "+2");
    const sNight = makeTable([[c("R", "1")], [c("B", "2")], [c("G", "3")]], {
      skills: ["club-3", null, null],
      revealed: [true, false, false],
      marks: [{ 盗: 2 }, {}, {}],
    });
    const snapNight = projectView(sNight, 0);
    const nightSlots = dockSlots(snapNight, nameOf);
    expect(nightSlots.skill.disabled).toBe(false);
    expect(nightSlots.skill.label).toBe("花 1 盗换牌");
    expect(nightSlots.skill.itemLabels).toEqual(["花 1 盗与玩家2换 1 张", "花 1 盗与玩家3换 1 张"]);

    const sAssault = makeTable([[p2, c("R", "4")], [c("B", "2")], [c("G", "3")]], {
      skills: ["diamond-1", null, null],
      revealed: [true, false, false],
    });
    const snapAssault = projectView(sAssault, 0);
    const assaultSlots = dockSlots(snapAssault, nameOf);
    expect(assaultSlots.main.disabled).toBe(false);
    expect(assaultSlots.main.label).toContain("掷骰打");
    expect(buttonLabel(assaultSlots.main.actions[0], snapAssault, nameOf)).toContain("掷骰打");
  });

  it("结构化 StatusInstance 封印：sealedBySeat、hasPlayerStatus 与神授三种局面全部可区分", () => {
    const stuck = [c("B", "9"), c("G", "5")];
    const open = projectView(
      makeTable([stuck, [c("Y", "3")], [c("Y", "4")]], {
        skills: ["heart-5", null, null],
        revealed: [true, false, false],
      }),
      0,
    );
    const sealed = projectView(
      makeTable([stuck, [c("Y", "3")], [c("Y", "4")]], {
        skills: ["heart-5", null, null],
        revealed: [true, false, false],
        statuses: [[{ id: "封印", bySeat: 2, sourceSkill: "diamond-2" }], [], []],
      }),
      0,
    );
    const withPlay = projectView(
      makeTable([[...stuck, c("R", "3")], [c("Y", "3")], [c("Y", "4")]], {
        skills: ["heart-5", null, null],
        revealed: [true, false, false],
        statuses: [[{ id: "封印", bySeat: 2, sourceSkill: "diamond-2" }], [], []],
      }),
      0,
    );

    expect(hasPlayerStatus(sealed.players[0], "封印")).toBe(true);
    expect(sealedBySeat(sealed.players[0])).toBe(2);
    expect(dockSlots(open, nameOf).yield.label).toBe("摸牌 / 结束回合");
    expect(sayFor(open, nameOf)).toContain("直接结束回合");
    expect(dockSlots(sealed, nameOf).yield.label).toBe("摸牌");
    expect(sayFor(sealed, nameOf)).toContain("技能封印中");
    expect(sayFor(withPlay, nameOf)).toContain("挑一张能打的牌");
    expect(sayFor(withPlay, nameOf)).toContain("封印");
    expect(playableIds(withPlay).size).toBe(1);
    expect(wildColorLockFor(open, c(null, "wild"))).toBeNull();
    expect(handHint(open, false)).toBe("这一轮没有能打的牌");
  });

  it("sortHand 与 diffHand 按稳定规则排序并计算增删增量", () => {
    const a = c(null, "+4");
    const b = c("G", "2");
    const d = c("R", "9");
    const e = c("R", "1");
    const f = c("R", "+2");
    const sorted = sortHand([a, b, d, e, f]);
    expect(sorted.map((x) => `${x.color ?? "W"}${x.face}`)).toEqual(["R1", "R9", "R+2", "G2", "W+4"]);

    const delta = diffHand([e, d], [d, b, a]);
    expect(delta.addedIds).toEqual([b.id, a.id]);
    expect(delta.removedIds).toEqual([e.id]);
  });

  it("buildLogLines 过滤噪音并按最新在前返回可读日志", () => {
    const lines = buildLogLines(
      [
        { seq: 1, roomVersion: 1, type: "handDealt", public: { seat: 0 } },
        { seq: 2, roomVersion: 1, type: "gameStarted", public: { handSize: 7 } },
        { seq: 3, roomVersion: 2, type: "unoCalled", public: { seat: 1 } },
      ],
      nameOf,
    );
    expect(lines).toEqual([
      { seq: 3, who: "玩家2", what: "喊了 UNO！", kind: "uno" },
      { seq: 2, who: "牌桌", what: "开局：每人 7 张", kind: "system" },
    ]);
  });
});
