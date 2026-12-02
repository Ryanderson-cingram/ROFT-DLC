/**
 * 通用领域事件触发总线（Generalized Trigger Bus）与统一 Action 协议专项测试。
 *
 * 覆盖：
 * 1. `TRIGGER_REGISTRY` 的显式优先级排序（win-check > on-play mark gain > raid > draw-offer > face > empty-hand > steal-dice > assault/punish > turn pass）；
 * 2. `collectBehaviorActors` 的 `effect.priority DESC -> APNAP 行动顺位`（顺时针/逆时针）确定性排序；
 * 3. `executeTriggerFrame` 的跨反应窗口续跑与 `stopPropagation` / 终局清空栈语义；
 * 4. 架构守门：`runtime/stepper.ts` 与 `actions/play-cards.ts` 零硬编码技能特定调用；
 * 5. 统一 `Action` 协议：`playCards` 的 `modifiers` / `mode` 与 `activateSkill`（含 `target` 的 `steal_swap` 06-Q57 语义）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyAction,
  bindingsFor,
  collectBehaviorActors,
  DICE_RESUME_HANDLERS,
  dispatchTurnEndTriggers,
  executeTriggerFrame,
  L6_PROCEDURE_HANDLERS,
  legalActions,
  PRIORITY_TIERS,
  pushWindow,
  runResolutionStack,
  statusIdsOf,
  topWindow,
  TRIGGER_REGISTRY,
} from "../src/index.ts";
import { deferToStack } from "../src/runtime/stack.ts";
import { SKILL_DATA } from "../src/skills/data.ts";
import { DRAW_THEN_DISCARD, HAND_OVER } from "../src/skills/primitives/draw-modifier.ts";
import { card, ctx, roll, table } from "./helpers.ts";
import type { TriggerBinding } from "../src/index.ts";
import type { SkillData } from "../src/skills/data.ts";
import type { GameState } from "../src/types.ts";

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const R7 = card("R", "7");
const filler = (n: number) => Array.from({ length: n }, () => card("G", "9"));

describe("TRIGGER_REGISTRY 显式优先级与注册完整性", () => {
  it("card_played_pre_settle 按严格确定性优先级排序：win_check > func_play_note > dissent_gain > raid_interrupt > alliance_draw_offer > card_face_effect > play_proceed", () => {
    const ids = bindingsFor("card_played_pre_settle").map((b) => b.id);
    expect(ids).toEqual([
      "win_check",
      "func_play_note",
      "dissent_gain",
      "raid_interrupt",
      "alliance_draw_offer",
      "card_face_effect",
      "play_proceed",
    ]);
    const priorities = bindingsFor("card_played_pre_settle").map((b) => b.priority);
    for (let i = 1; i < priorities.length; i++) {
      expect(priorities[i - 1]).toBeGreaterThan(priorities[i]);
    }
  });

  it("card_face_settled 按严格确定性优先级排序：empty_hand_refill > steal_dice > assault_or_punish > card_turn_pass", () => {
    const ids = bindingsFor("card_face_settled").map((b) => b.id);
    expect(ids).toEqual([
      "empty_hand_refill",
      "steal_dice",
      "assault_or_punish",
      "card_turn_pass",
    ]);
  });

  it("skill_revealed 与 turn_ended 均按显式优先级注册且每个绑定 id 全局唯一", () => {
    expect(bindingsFor("skill_revealed").map((b) => b.id)).toEqual([
      "specialty_color_on_reveal",
      "alliance_pair_on_reveal",
    ]);
    expect(bindingsFor("turn_ended").map((b) => b.id)).toEqual([
      "func_play_rotate",
      "delayed_turn_end_effects",
      "turn_end_status_grant",
    ]);
    const allIds = TRIGGER_REGISTRY.map((b) => b.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });
});

describe("collectBehaviorActors：effect.priority DESC -> APNAP 行动顺位排序", () => {
  it("同优先级下按 APNAP 顺位（从 currentSeat 沿 direction）排列，支持顺时针与逆时针", () => {
    const s = table(
      [[card("R", "2")], [card("R", "2")], [card("R", "2")], [card("R", "2")]],
      {
        playedPile: [R7],
        currentSeat: 2,
        direction: 1,
        skills: ["diamond-10", "diamond-10", "diamond-10", "diamond-10"],
        revealed: [true, true, true, true],
      },
    );
    // 顺时针自 seat 2 起：2 -> 3 -> 0 -> 1
    expect(collectBehaviorActors(s.board!, "raid_interrupt").map((a) => a.seat)).toEqual([2, 3, 0, 1]);
    // 逆时针自 seat 2 起：2 -> 1 -> 0 -> 3
    expect(
      collectBehaviorActors({ ...s.board!, direction: -1 }, "raid_interrupt").map((a) => a.seat),
    ).toEqual([2, 1, 0, 3]);
  });

  it("effect.priority DESC 优先于 APNAP 行动顺位", () => {
    const baseDef = SKILL_DATA.byId.get("diamond-10")!;
    const highPriorityDef = {
      ...baseDef,
      id: "custom-high-raid",
      effects: [{ ...baseDef.effects![0], priority: 5 }],
    };
    const customData: SkillData = {
      byId: new Map(SKILL_DATA.byId).set(highPriorityDef.id, highPriorityDef),
    };
    const s = table(
      [[card("R", "2")], [card("R", "2")], [card("R", "2")], [card("R", "2")]],
      {
        playedPile: [R7],
        currentSeat: 0,
        direction: 1,
        skills: ["diamond-10", "diamond-10", "custom-high-raid", "diamond-10"],
        revealed: [true, true, true, true],
      },
    );
    // seat 2 拥有更高 effect.priority (5 > 0)，即使 APNAP 更远也排在最前；其余按 0 -> 1 -> 3
    expect(collectBehaviorActors(s.board!, "raid_interrupt", customData).map((a) => a.seat)).toEqual([2, 0, 1, 3]);
  });

  it("collectBehaviorActors 支持 6 级 PRIORITY_TIERS 全档排序（absolute > override > high > elevated > default > low）", () => {
    const baseDef = SKILL_DATA.byId.get("diamond-10")!;
    const mk = (id: string, priority: boolean | number | undefined) => ({
      ...baseDef,
      id,
      effects: [{ ...baseDef.effects![0], ...(priority === undefined ? {} : { priority }) }],
    });
    const byId = new Map(SKILL_DATA.byId);
    byId.set("raid-low", mk("raid-low", PRIORITY_TIERS.low));
    byId.set("raid-normal", mk("raid-normal", undefined));
    byId.set("raid-elevated", mk("raid-elevated", true));
    byId.set("raid-high", mk("raid-high", PRIORITY_TIERS.high));
    byId.set("raid-override", mk("raid-override", PRIORITY_TIERS.override));
    byId.set("raid-absolute", mk("raid-absolute", PRIORITY_TIERS.absolute));

    const s = table(
      Array.from({ length: 6 }, () => [card("R", "2")]),
      {
        playedPile: [R7],
        currentSeat: 0,
        direction: 1,
        skills: ["raid-low", "raid-normal", "raid-elevated", "raid-high", "raid-override", "raid-absolute"],
        revealed: [true, true, true, true, true, true],
      },
    );
    expect(collectBehaviorActors(s.board!, "raid_interrupt", { byId }).map((a) => a.seat)).toEqual([5, 4, 3, 2, 1, 0]);
  });

  it("劫营多人可打断时，打开的 interrupt 窗口 actors 遵循 APNAP 顺位", () => {
    const r2 = card("R", "2");
    const s = table(
      [[r2, card("R", "9")], [card("R", "2")], [card("R", "2")], [card("R", "2")]],
      {
        playedPile: [R7],
        currentSeat: 0,
        direction: -1,
        skills: [null, "diamond-10", "diamond-10", "diamond-10"],
        revealed: [false, true, true, true],
      },
    );
    const opened = applyAction(s, { type: "playCards", seat: 0, cardIds: [r2.id] }, ctx());
    // 逆时针自 seat 0 离手：依次为 3 -> 2 -> 1
    expect(topWindow(opened.state)?.windowType).toBe("interrupt");
    expect(topWindow(opened.state)?.actors).toEqual([3, 2, 1]);
  });
});

describe("executeTriggerFrame 通用调度与跨窗口续跑", () => {
  it("高优先级绑定压入帧时自动把剩余绑定以 nextIndex 留在下方，按优先级无遗漏续跑", () => {
    const log: string[] = [];
    const customRegistry: TriggerBinding[] = [
      {
        id: "low",
        event: "turn_ended",
        priority: 100,
        collect: () => {
          log.push("low");
          return { events: [{ type: "lowFired", public: {} }] };
        },
      },
      {
        id: "high",
        event: "turn_ended",
        priority: 500,
        collect: () => {
          log.push("high");
          return {
            events: [{ type: "highFired", public: {} }],
            frames: [{ kind: "passTurn", from: 0, step: 1 }],
          };
        },
      },
    ];
    const s = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], { playedPile: [R7] });
    const step1 = executeTriggerFrame(
      s,
      s.board!,
      s.phase,
      { kind: "trigger", event: { type: "turn_ended", seat: 0 } },
      [],
      ctx(),
      SKILL_DATA,
      customRegistry,
    );
    expect(step1.done).toBe(false);
    expect(log).toEqual(["high"]);
    // 栈底留着 nextIndex: 1（待跑 low），栈顶是 high 压入的 passTurn
    expect(step1.stack).toEqual([
      { kind: "trigger", event: { type: "turn_ended", seat: 0 }, nextIndex: 1 },
      { kind: "passTurn", from: 0, step: 1 },
    ]);

    const step2 = executeTriggerFrame(
      s,
      s.board!,
      s.phase,
      step1.stack[0] as { kind: "trigger"; event: { type: "turn_ended"; seat: 0 }; nextIndex?: number },
      [],
      ctx(),
      SKILL_DATA,
      customRegistry,
    );
    expect(log).toEqual(["high", "low"]);
    expect(step2.events.map((e) => e.type)).toEqual(["lowFired"]);
  });

  it("直接压入 { kind: 'trigger', event: { type: 'turn_ended', seat } } 经 runResolutionStack 派发回合末延迟副作用（五彩 + 摸牌 +1）", () => {
    const s = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], {
      playedPile: [R7],
      skills: ["spade-8", null, null],
      revealed: [true, false, false],
      usedOnce: [{ "1": true }, {}, {}],
      delayedEffects: [{
        trigger: "turn_ended",
        seat: 0,
        sourceSkill: "spade-8",
        grants: ["五彩"],
        seatModifiers: [{ layer: "L2", value: 1, source: "八门", sourceSkill: "spade-8" }],
      }],
    });
    const res = runResolutionStack(
      deferToStack(
        s,
        s.board!,
        s.phase,
        [{ kind: "trigger", event: { type: "turn_ended", seat: 0 } }],
        [],
      ),
      ctx(),
    );
    expect(statusIdsOf(res.state.board!, 0)).toEqual(["五彩"]);
    expect(res.events.some((e) => e.type === "statusGranted")).toBe(true);
  });

  it("dispatchTurnEndTriggers：压入 WindowFrame 后保留后续低优先级绑定，且关闭窗口后继续执行", () => {
    const log: string[] = [];
    const customRegistry: TriggerBinding[] = [
      {
        id: "open_window",
        event: "turn_ended",
        priority: 900,
        collect: ({ baseState, board, ctx: c }) => {
          log.push("open_window");
          const opened = pushWindow(
            baseState,
            board,
            {
              windowType: "alliance",
              actors: [2],
              defaultChoice: "refuse",
              resume: "turnStart",
              publicContext: { by: 0 },
              privateContext: { target: 2 },
            },
            c,
            "turnStart",
          );
          const win = topWindow(opened)!;
          return {
            board: opened.board!,
            phase: opened.phase,
            events: [{ type: "turnEndWindowOpened", public: { windowId: `w${opened.version}:alliance` } }],
            frames: [win],
          };
        },
      },
      {
        id: "after_window",
        event: "turn_ended",
        priority: 100,
        collect: () => {
          log.push("after_window");
          return { events: [{ type: "afterWindowFired", public: {} }] };
        },
      },
    ];
    const before = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], {
      playedPile: [R7],
      skills: ["spade-5", null, "spade-6"],
      revealed: [true, false, false],
      currentSeat: 0,
      turn: 0,
    });
    const afterDispatch = {
      state: {
        ...before,
        version: before.version + 1,
        phase: "turnStart" as const,
        board: { ...before.board!, currentSeat: 1, turn: 1 },
      },
      events: [{ type: "turnEnded", public: { seat: 0 } }],
    };

    const stepped = dispatchTurnEndTriggers(before, afterDispatch, ctx(), SKILL_DATA, customRegistry);
    expect(stepped.rejected).toBeUndefined();
    expect(stepped.state.version).toBe(before.version + 1);
    expect(topWindow(stepped.state)?.windowType).toBe("alliance");
    // 窗口下方仍保留 nextIndex: 1 的剩余 turn_ended 帧
    expect(stepped.state.resolutionStack).toHaveLength(2);
    expect(stepped.state.resolutionStack![0]).toMatchObject({
      kind: "trigger",
      event: { type: "turn_ended", seat: 0 },
      nextIndex: 1,
    });
    expect(log).toEqual(["open_window"]);

    // 响应关窗后推进剩余低优先级 turn_ended 绑定
    const resumed = runResolutionStack(
      deferToStack(
        stepped.state,
        stepped.state.board!,
        "turnStart",
        [stepped.state.resolutionStack![0]],
        [],
      ),
      ctx(),
      SKILL_DATA,
      customRegistry,
    );
    expect(log).toEqual(["open_window", "after_window"]);
    expect(resumed.events.map((e) => e.type)).toContain("afterWindowFired");
  });

  it("dispatchTurnEndTriggers：turn_ended 触发终局时不产生 +2 版本号跳跃", () => {
    const customRegistry: TriggerBinding[] = [
      {
        id: "turn_end_finish",
        event: "turn_ended",
        priority: 900,
        collect: ({ event }) => ({ finished: { winner: event.seat } }),
      },
    ];
    const before = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], {
      playedPile: [R7],
      currentSeat: 0,
      turn: 0,
    });
    const afterDispatch = {
      state: {
        ...before,
        version: before.version + 1,
        phase: "turnStart" as const,
        board: { ...before.board!, currentSeat: 1, turn: 1 },
      },
      events: [],
    };
    const res = dispatchTurnEndTriggers(before, afterDispatch, ctx(), SKILL_DATA, customRegistry);
    expect(res.state.phase).toBe("finished");
    expect(res.state.board!.winner).toBe(0);
    expect(res.state.version).toBe(before.version + 1);
    expect(res.state.resolutionStack).toBeUndefined();
  });

  it("dispatchTurnEndTriggers：turn_ended 的 APNAP 顺位以离场座位（b0.currentSeat）而非新回合座位为起点", () => {
    const seenClockwise: number[] = [];
    const seenCounter: number[] = [];
    const mkRegistry = (sink: number[]): TriggerBinding[] => [
      {
        id: "turn_end_apnap",
        event: "turn_ended",
        priority: 500,
        behavior: "raid_interrupt",
        collect: ({ actors }) => {
          sink.push(...actors.map((a) => a.seat));
          return null;
        },
      },
    ];

    const base = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")], [card("G", "4")]], {
      playedPile: [R7],
      currentSeat: 2,
      direction: 1,
      turn: 0,
      skills: ["diamond-10", "diamond-10", "diamond-10", "diamond-10"],
      revealed: [true, true, true, true],
    });
    // 回合已交接给 seat 3，但离场座位是 seat 2 → 顺时针 APNAP 应为 2, 3, 0, 1（而非 3, 0, 1, 2）
    dispatchTurnEndTriggers(
      base,
      {
        state: { ...base, version: base.version + 1, board: { ...base.board!, currentSeat: 3, turn: 1 } },
        events: [],
      },
      ctx(),
      SKILL_DATA,
      mkRegistry(seenClockwise),
    );
    expect(seenClockwise).toEqual([2, 3, 0, 1]);

    // 逆时针自离场座位 2 起：2, 1, 0, 3（即使 currentSeat 已轮转至 1）
    const counterBase = { ...base, board: { ...base.board!, direction: -1 as const } };
    dispatchTurnEndTriggers(
      counterBase,
      {
        state: { ...counterBase, version: counterBase.version + 1, board: { ...counterBase.board!, currentSeat: 1, turn: 1 } },
        events: [],
      },
      ctx(),
      SKILL_DATA,
      mkRegistry(seenCounter),
    );
    expect(seenCounter).toEqual([2, 1, 0, 3]);
  });

  it("热路径优化：默认 TRIGGER_REGISTRY 的 bindingsFor 返回预索引缓存引用，且 when / behaviorScope='event_seat' 生效", () => {
    expect(bindingsFor("card_played_pre_settle")).toBe(bindingsFor("card_played_pre_settle"));
    expect(bindingsFor("card_face_settled")).toBe(bindingsFor("card_face_settled"));
    expect(bindingsFor("skill_revealed")).toBe(bindingsFor("skill_revealed"));
    expect(bindingsFor("turn_ended")).toBe(bindingsFor("turn_ended"));

    let collectCalls = 0;
    let seenSeats: number[] = [];
    const scopedRegistry: TriggerBinding[] = [
      {
        id: "blocked_by_when",
        event: "turn_ended",
        priority: 900,
        when: () => false,
        behavior: "raid_interrupt",
        collect: () => {
          collectCalls++;
          return null;
        },
      },
      {
        id: "event_seat_only",
        event: "turn_ended",
        priority: 500,
        behavior: "raid_interrupt",
        behaviorScope: "event_seat",
        collect: ({ actors }) => {
          seenSeats = actors.map((a) => a.seat);
          return null;
        },
      },
    ];
    const s = table([[card("R", "3")], [card("Y", "1")], [card("B", "2")]], {
      playedPile: [R7],
      skills: ["diamond-10", "diamond-10", "diamond-10"],
      revealed: [true, true, true],
    });
    executeTriggerFrame(
      s,
      s.board!,
      s.phase,
      { kind: "trigger", event: { type: "turn_ended", seat: 1 } },
      [],
      ctx(),
      SKILL_DATA,
      scopedRegistry,
    );
    expect(collectCalls).toBe(0);
    expect(seenSeats).toEqual([1]);
  });
});

describe("架构守门：stepper.ts 与 play-cards.ts 零硬编码技能特定调用", () => {
  it("runtime/stepper.ts 不导入任何技能/动作特定模块，续跑注册表完整登记", () => {
    const src = fs.readFileSync(path.join(SRC_ROOT, "runtime/stepper.ts"), "utf8");
    for (const forbidden of [
      "offerPicksFor",
      "stealDiceFor",
      "gainDissentMark",
      "openAllianceWindow",
      "settleOnReveal",
      "raidActors",
      "grantsAtTurnEnd",
      "playShuffleCard",
      "settleWin",
      "settleEmptyHand",
      "resumeBloodthorn",
      "resumeNightlord",
      "resumeAssault",
      "handOverPlan",
      "openHandOver",
      "DRAW_THEN_DISCARD",
      "HAND_OVER",
      "../actions/",
    ]) {
      expect(src, `stepper.ts 不应再硬编码引用 ${forbidden}`).not.toContain(forbidden);
    }
    expect(Object.keys(DICE_RESUME_HANDLERS).sort()).toEqual(["assault", "bloodthorn", "damnation", "nightlord"]);
    expect(Object.keys(L6_PROCEDURE_HANDLERS).sort()).toEqual([DRAW_THEN_DISCARD, HAND_OVER].sort());
  });

  it("actions/play-cards.ts 与 actions/skill.ts 不再硬编码触发器调用", () => {
    const playSrc = fs.readFileSync(path.join(SRC_ROOT, "actions/play-cards.ts"), "utf8");
    for (const forbidden of ["gainDissentMark", "notePlayedFunction", "raidActors", "openRaidWindow"]) {
      expect(playSrc, `play-cards.ts 不应再硬编码引用 ${forbidden}`).not.toContain(forbidden);
    }
    const skillSrc = fs.readFileSync(path.join(SRC_ROOT, "actions/skill.ts"), "utf8");
    for (const forbidden of ["openAllianceWindow", "settleOnReveal"]) {
      expect(skillSrc, `actions/skill.ts 不应再硬编码引用 ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe("统一 Action 协议：playCards(modifiers/mode) 与 activateSkill(steal_swap)", () => {
  it("playCards 使用 modifiers: ['card_value_boost'] 与 modifiers: ['assault_dice']，且拒绝无技能时的修饰", () => {
    // 精英改点
    const eliteState = table([[card("B", "3"), card("Y", "8")], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [card("R", "4")],
      skills: ["heart-3", null, null],
      revealed: [true, false, false],
    });
    const boosted = applyAction(
      eliteState,
      { type: "playCards", seat: 0, cardIds: [eliteState.board!.hands[0][0].id], modifiers: ["card_value_boost"] },
      ctx(),
    );
    expect(boosted.rejected).toBeUndefined();
    expect(boosted.events[0]).toMatchObject({ type: "skillActivated", public: { skillId: "heart-3", effectKey: "1" } });

    // 无精英时对常规可打牌强行携带 card_value_boost → modifier_unavailable
    const plain = table([[card("R", "3"), card("Y", "8")], [card("Y", "1")], [card("Y", "2")]], {
      playedPile: [card("R", "4")],
    });
    expect(
      applyAction(
        plain,
        { type: "playCards", seat: 0, cardIds: [plain.board!.hands[0][0].id], modifiers: ["card_value_boost"] },
        ctx(),
      ).rejected?.reason,
    ).toBe("modifier_unavailable");

    // 强袭倍率修饰
    const assaultState = table([[card("R", "+2"), card("R", "1")], [card("Y", "3")], [card("Y", "4")]], {
      playedPile: [R7],
      skills: ["diamond-1", null, null],
      revealed: [true, false, false],
    });
    const rolled = applyAction(
      assaultState,
      { type: "playCards", seat: 0, cardIds: [assaultState.board!.hands[0][0].id], modifiers: ["assault_dice"] },
      ctx(roll(2)),
    );
    expect(rolled.rejected).toBeUndefined();
    expect(topWindow(rolled.state)?.windowType).toBe("diceTakeover");
  });

  it("playCards 使用 mode 驱动洗牌牌三选一（shuffle / drawDiscard）", () => {
    const sh = card(null, "shuffle");
    const s = table([[sh, card("R", "1")], [card("Y", "3")], [card("B", "4")]], {
      playedPile: [R7],
      drawPile: filler(10),
      rulePack: "gods",
    });
    const r = applyAction(
      s,
      { type: "playCards", seat: 0, cardIds: [sh.id], chosenColor: "G", mode: "drawDiscard" },
      ctx(),
    );
    expect(r.rejected).toBeUndefined();
    expect(topWindow(r.state)?.windowType).toBe("drawDiscard");
  });

  it("activateSkill 统一执行司夜② steal_swap（target 参数、不占 V7 额度、不发 skillActivated、06-Q57）", () => {
    const s: GameState = table(
      [[card("R", "1"), card("R", "2")], [card("Y", "5"), card("B", "6")], [card("G", "7")]],
      {
        playedPile: [R7],
        skills: ["club-3", null, null],
        revealed: [true, false, false],
        marks: [{ 盗: 2 }, {}, {}],
        // 即使本回合已经消耗过 V7 额度，stacks_with_turn_limit: false 仍应放行
        activatedThisTurn: [true, false, false],
      },
    );
    // legalActions 通过 activateSkill 暴露，不再出现独立 stealSwap 类型
    const acts = legalActions(s, 0).filter((a) => a.type === "activateSkill");
    expect(acts).toEqual([
      { type: "activateSkill", seat: 0, effectKey: "2", target: 1 },
      { type: "activateSkill", seat: 0, effectKey: "2", target: 2 },
    ]);

    const r = applyAction(s, { type: "activateSkill", seat: 0, effectKey: "2", target: 1 }, ctx(() => 0));
    expect(r.rejected).toBeUndefined();
    expect(topWindow(r.state)?.windowType).toBe("swapReturn");
    // 06-Q57：不发 skillActivated，第一条公开事件仍是 stealSwapDrawn
    expect(r.events.some((e) => e.type === "skillActivated")).toBe(false);
    expect(r.events[0].type).toBe("stealSwapDrawn");

    // 缺少 target → bad_target
    expect(applyAction(s, { type: "activateSkill", seat: 0, effectKey: "2" }, ctx()).rejected?.reason)
      .toBe("bad_target");
  });
});
