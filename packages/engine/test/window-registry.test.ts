// Window Registry 统一窗口注册表与解耦守门测试（Phase 2 + Batch C Stage 1）。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAction, projectView, WINDOW_REGISTRY } from "../src/index.ts";
import type { WindowType } from "../src/windows/types.ts";
import { card, ctx, ctxAfter, table } from "./helpers.ts";

const ALL_WINDOW_TYPES: readonly WindowType[] = [
  "skillDraft",
  "punishStack",
  "diceTakeover",
  "soulHarvest",
  "swapReturn",
  "interrupt",
  "drawDiscard",
  "drawOffer",
  "alliance",
  "handOver",
  "shuffleCancel",
  "chooseColor",
];

describe("WINDOW_REGISTRY 统一窗口注册表", () => {
  it("注册表包含全部 12 种窗口类型且 key 与 handler.type 一一对应", () => {
    expect(Object.keys(WINDOW_REGISTRY).sort()).toEqual([...ALL_WINDOW_TYPES].sort());
    for (const type of ALL_WINDOW_TYPES) {
      expect(WINDOW_REGISTRY[type].type).toBe(type);
      expect(["first_wins", "collect_all", "sequential"]).toContain(WINDOW_REGISTRY[type].semantics);
      expect(typeof WINDOW_REGISTRY[type].project).toBe("function");
    }
  });

  it("shuffleCancel 窗口的 project 钩子只向本人暴露 actor 身份", () => {
    const s = table(
      [[card("R", "1")], [card(null, "shuffle")], [card(null, "shuffle")]],
      { playedPile: [card("R", "7")] },
      {
        phase: "afterPlay",
        resolutionStack: [{
          kind: "window",
          windowType: "shuffleCancel",
          actors: [1, 2],
          deadline: "2026-07-28T12:00:30.000Z",
          defaultChoice: "pass",
          resume: "turnStart",
          publicContext: { seat: 0 },
          privateContext: { choice: "shuffle" },
        }],
      },
    );
    expect(projectView(s, 0).activeWindow!.actors).toEqual([]);
    expect(projectView(s, 1).activeWindow!.actors).toEqual([1]);
    expect(projectView(s, 2).activeWindow!.actors).toEqual([2]);
  });

  it("通用窗口守卫：未过期拒收 not_yet_expired、错误 windowId 拒收 stale_window", () => {
    const p2 = card("R", "+2");
    const s = table([[p2, card("R", "1")], [card("Y", "1")], [card("B", "1")]], {
      playedPile: [card("R", "7")],
    });
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [p2.id] }, ctx()).state;
    const wid = projectView(opened, 1).activeWindow!.id;
    expect(
      applyAction(opened, { type: "claimTimeout", seat: 0, windowId: wid }, ctxAfter(1_000)).rejected?.reason,
    ).toBe("not_yet_expired");
    expect(
      applyAction(opened, { type: "respond", seat: 1, windowId: "wrong", choice: "accept" }, ctx()).rejected?.reason,
    ).toBe("stale_window");
  });

  it("解耦守门：actions/punish.ts 不再耦合其他反应窗口模块", () => {
    const src = readFileSync(new URL("../src/actions/punish.ts", import.meta.url), "utf8");
    for (const forbidden of [
      "./draft.ts",
      "./dice.ts",
      "./nightlord.ts",
      "./raid.ts",
      "./shuffle-card.ts",
      "./soul-harvest.ts",
      "../skills/alliance.ts",
    ]) {
      expect(src, `punish.ts 不应再依赖 ${forbidden}`).not.toContain(forbidden);
    }
  });
});
