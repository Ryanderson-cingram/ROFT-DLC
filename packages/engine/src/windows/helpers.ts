/**
 * 反应窗口的共用栈操作工具：统一计算 deadline 并以 `WindowFrame` 压入 / 替换 / 关闭
 * `GameState.resolutionStack`（单一真相源），支持嵌套窗口而不破坏下层帧。
 */
import { resolveConfig } from "../config.ts";
import { commit } from "../legal.ts";
import { deferToStack, freezeTopWindowId, popWindow, pushFrames, topWindow, topWindowOf, withStack } from "../runtime/stack.ts";
import type { EngineConfig } from "../config.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState, Phase } from "../types.ts";
import type { WindowFrame } from "./types.ts";

export { freezeTopWindowId, popWindow, topWindow, topWindowOf };

/** 按基准时刻 `now` 顺延 `ms` 毫秒，返回 ISO 时间戳。 */
export const deadlineAt = (now: string, ms: number): string =>
  new Date(Date.parse(now) + ms).toISOString();

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** `pushWindow` 入参：省略自动生成的 `kind`/`deadline`/`id`/`activePhase`，支持可选 `durationMs`。 */
export type WindowFrameSpec = DistributiveOmit<WindowFrame, "kind" | "deadline" | "id" | "activePhase" | "durationMs"> & {
  /** 可选覆盖时限（如开局抽选 60s）；缺省取 `EngineConfig.timers.defaultWindowMs`。 */
  durationMs?: number;
};

/** 提交牌桌变更并将新的强类型 `WindowFrame` 压入 `resolutionStack` 栈顶（version + 1）。 */
export function pushWindow(
  state: GameState,
  board: Board,
  frameSpec: WindowFrameSpec,
  ctx: Ctx,
  phase: Phase = state.phase,
  cfg: EngineConfig = resolveConfig(state.config),
): GameState {
  const { durationMs, ...spec } = frameSpec;
  const deadline = deadlineAt(ctx.now, durationMs ?? cfg.timers.defaultWindowMs);
  const frame = {
    kind: "window",
    ...spec,
    deadline,
    activePhase: phase,
    ...(durationMs !== undefined ? { durationMs } : {}),
  } as WindowFrame;
  const committed = commit(state, board, phase);
  return pushFrames(committed, frame);
}

/**
 * 原地替换栈顶 `WindowFrame` 并提交牌桌变更（version + 1）：
 * 用于 `collect_all`（`skillDraft` 减少 actor）与 `sequential`（`soulHarvest` 轮转下一位）等窗口延续场景。
 * 自动剥离冻结 `id`，并完整保留栈下方的一切无关帧。
 */
export function replaceTopWindow(
  state: GameState,
  board: Board,
  nextFrame: WindowFrame,
  phase: Phase = state.phase,
): GameState {
  const { id: _unfrozen, ...unfrozen } = nextFrame;
  const popped = popWindow(state);
  const committed = commit(popped, board, phase);
  return pushFrames(committed, { ...unfrozen, activePhase: phase } as WindowFrame);
}

/**
 * 恢复下方露出的外层 `WindowFrame` 并提交（version + 1）：
 * 1. 剥离内层窗口运行前可能由 `callUno`/`catchUno` 写入的陈旧冻结 `id`；
 * 2. 若提供 `ctx`，按 `ctx.now` 与该窗口原时限（`durationMs ?? cfg.timers.defaultWindowMs`）刷新 `deadline`；
 * 3. 保留外层窗口打开时的 `activePhase`（缺席时回退 `fallbackPhase`），不被内层 `w.resume` 覆写。
 */
export function commitExposedWindow(
  state: GameState,
  board: Board,
  fallbackPhase: Phase,
  stack: readonly ResolutionFrame[],
  ctx?: Ctx,
  cfg: EngineConfig = resolveConfig(state.config),
): GameState {
  const top = stack[stack.length - 1];
  if (!top || top.kind !== "window") {
    return withStack(commit(state, board, fallbackPhase), stack);
  }
  const { id: _unfrozen, ...unfrozen } = top;
  const refreshed = (ctx
    ? { ...unfrozen, deadline: deadlineAt(ctx.now, top.durationMs ?? cfg.timers.defaultWindowMs) }
    : unfrozen) as WindowFrame;
  const nextStack = [...stack.slice(0, -1), refreshed];
  const nextPhase = top.activePhase ?? fallbackPhase;
  return withStack(commit(state, board, nextPhase), nextStack);
}

/**
 * 弹出栈顶 `WindowFrame` 并按栈下方剩余内容统一收尾：
 * - 若有待执行的非窗口续跑帧 → `deferToStack` 交由 `runResolutionStack` 同步推进并统一 `commit`（version + 1）；
 * - 若下方露出的直接是一个外层 `WindowFrame` → 经 `commitExposedWindow` 剥离旧冻结 id、刷新 deadline 并恢复其 `activePhase`；
 * - 若栈已空 → 立即 `commit`（version + 1）。
 */
export function closeTopWindow(
  state: GameState,
  board: Board,
  phase: Phase,
  events: EngineEvent[],
  extraFrames: readonly ResolutionFrame[] = [],
  ctx?: Ctx,
): ApplyResult {
  const popped = popWindow(state);
  const stack = extraFrames.length > 0
    ? [...(popped.resolutionStack ?? []), ...extraFrames]
    : (popped.resolutionStack ?? []);
  const top = stack[stack.length - 1];
  if (top && top.kind !== "window") {
    return deferToStack(popped, board, phase, stack, events);
  }
  if (top && top.kind === "window") {
    return {
      state: commitExposedWindow(popped, board, phase, stack, ctx),
      events,
    };
  }
  return {
    state: withStack(commit(popped, board, phase), stack),
    events,
  };
}
