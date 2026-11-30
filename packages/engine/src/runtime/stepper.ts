/**
 * 可序列化结算栈推进引擎（Trampoline / Stepper Loop）。
 *
 * `runResolutionStack` 从 `GameState.resolutionStack` 栈顶（数组末尾，LIFO）循环弹出帧并执行，直至：
 * 1. 栈空 → 统一 `commit(baseState, curBoard, curPhase)`（版本号严格 +1）并清空 `resolutionStack`；
 * 2. 栈顶遇到 `WindowFrame`：
 *    - 若为本次新压入的窗口 → 提交牌桌变更并保留含窗口的 `resolutionStack` 立即返回；
 *    - 若为内层流程结完露出的外层窗口 → 经 `commitExposedWindow` 剥离旧冻结 id、刷新 deadline 并恢复其 `activePhase`；
 * 3. 进入终局（`phase === "finished"`）→ 清空全部 `resolutionStack` 立即返回。
 *
 * 所有领域事件触发委托给 `runtime/triggers.ts`（`TRIGGER_REGISTRY`），
 * 掷骰续跑与 L6 惩罚程序委托给 `runtime/continuations.ts`（`DICE_RESUME_HANDLERS` / `L6_PROCEDURE_HANDLERS`），
 * 本模块保持零硬编码技能/动作导入与严格单向 DAG。
 */
import { commit, passTurn, turnPassed } from "../legal.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { commitExposedWindow } from "../windows/helpers.ts";
import { executeDiceResume, executePunishL6Procedure } from "./continuations.ts";
import { clearStack, deferToStack, topWindow, withStack } from "./stack.ts";
import { executeTriggerFrame, TRIGGER_REGISTRY } from "./triggers.ts";
import type { SkillData } from "../skills/data.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState, Phase } from "../types.ts";
import type { StepOutcome } from "./continuations.ts";
import type { TriggerBinding } from "./triggers.ts";
import type { ResolutionFrame } from "./types.ts";

/**
 * 推进结算栈直至栈空、栈顶为 `WindowFrame` 或终局。
 *
 * 版本号契约：一次被接受的动作无论同步穿越多少个结算帧，版本号始终严格 +1；
 * 任一帧调用 `pushWindow(baseState, ...)` 时生成的 `windowId` 也与最终版本号完全一致。
 */
export function runResolutionStack(
  initial: ApplyResult,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
  registry: readonly TriggerBinding[] = TRIGGER_REGISTRY,
): ApplyResult {
  if (initial.rejected) return initial;
  const start = initial.state;
  const events: EngineEvent[] = [...initial.events];

  if (start.phase === "finished") {
    return { state: clearStack(start), events };
  }
  if (topWindow(start) || !start.resolutionStack?.length) {
    return { state: start.resolutionStack?.length ? start : clearStack(start), events };
  }

  const baseState = clearStack(start);
  const preExistingWindows = new Set<ResolutionFrame>(
    start.resolutionStack.filter((f) => f.kind === "window"),
  );
  let curBoard = start.board!;
  let curPhase: Phase = start.phase;
  let stack: readonly ResolutionFrame[] = [...start.resolutionStack];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    // 栈顶遇到 `WindowFrame` 时立即暂停并提交（version + 1）：
    // 若为内层流程结完露出的既有外层窗口，刷新 deadline、剥离陈旧冻结 id 并恢复外层 activePhase
    if (frame.kind === "window") {
      return {
        state: preExistingWindows.has(frame)
          ? commitExposedWindow(baseState, curBoard, curPhase, stack, ctx)
          : withStack(commit(baseState, curBoard, curPhase), stack),
        events,
      };
    }
    const rest = stack.slice(0, -1);
    const step = executeFrame(baseState, curBoard, curPhase, frame, rest, ctx, data, registry);
    events.push(...step.events);

    if (step.done) {
      const finalState = step.state.phase === "finished"
        ? clearStack(step.state)
        : withStack(step.state, step.stack);
      return { state: finalState, events };
    }

    curBoard = step.board;
    curPhase = step.phase;
    stack = step.stack;
  }

  return {
    state: clearStack(commit(baseState, curBoard, curPhase)),
    events,
  };
}

/**
 * 回合交接出口的 `turn_ended` 触发器派发（供 `index.ts::applyAction` 在 `turnPassed` 成立时调用）。
 *
 * 将 `{ kind: "trigger", event: { type: "turn_ended", seat: b0.currentSeat } }` 经 `runResolutionStack`
 * 完整推进（支持压入窗口/链式触发、保留后续低优先级绑定、终局清空栈），并把基准版本对齐到
 * `r.state.version - 1`，确保无论 `turn_ended` 是否终局或开窗，本次动作版本号都严格保持不变（无 +2 跳跃）。
 */
export function dispatchTurnEndTriggers(
  before: GameState,
  r: ApplyResult,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
  registry: readonly TriggerBinding[] = TRIGGER_REGISTRY,
): ApplyResult {
  const b0 = before.board;
  const b1 = r.state.board;
  if (r.rejected || !b0 || !b1 || r.state.phase === "finished" || !turnPassed(b0, b1)) return r;

  const preCommit: GameState = { ...r.state, version: r.state.version - 1 };
  const existing = r.state.resolutionStack ?? [];
  const stack: readonly ResolutionFrame[] = [
    ...existing,
    { kind: "trigger", event: { type: "turn_ended", seat: b0.currentSeat } },
  ];
  return runResolutionStack(
    deferToStack(preCommit, b1, r.state.phase, stack, r.events),
    ctx,
    data,
    registry,
  );
}

function executeFrame(
  baseState: GameState,
  board: Board,
  phase: Phase,
  frame: Exclude<ResolutionFrame, { kind: "window" }>,
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData,
  registry: readonly TriggerBinding[],
): StepOutcome {
  switch (frame.kind) {
    case "trigger":
      return executeTriggerFrame(baseState, board, phase, frame, rest, ctx, data, registry);

    case "diceResume":
      return executeDiceResume(baseState, board, phase, frame, rest, ctx, data);

    case "drawDiscardResume": {
      const { seat, resume } = frame;
      switch (resume.kind) {
        case "afterFace":
          return {
            done: false,
            board,
            phase,
            stack: [
              ...rest,
              { kind: "trigger", event: { type: "card_face_settled", seat, card: board.playedPile[0], dice: 0 } },
            ],
            events: [],
          };
        case "afterPunish":
          return {
            done: false,
            board,
            phase,
            stack: [...rest, { kind: "passTurn", from: seat }],
            events: [],
          };
        case "afterSkill":
          return { done: false, board, phase: "turnStart", stack: rest, events: [] };
      }
    }

    case "punishL6Procedure":
      return executePunishL6Procedure(baseState, board, phase, frame, rest, ctx, data);

    case "passTurn":
      return {
        done: false,
        board: { ...board, ...passTurn(board, frame.from, frame.step ?? 1) },
        phase: "turnStart",
        stack: rest,
        events: [],
      };
  }
}
