/**
 * 结算栈纯操作工具（Layer 0 叶模块，零运行时依赖）。
 *
 * 供各动作模块在不引入 `runtime/stepper.ts` 的前提下操作 `GameState.resolutionStack`
 * 与栈顶 `WindowFrame`，保证整个 `packages/engine/src` 保持严格单向 DAG。
 */
import type { ApplyResult, Board, EngineEvent, GameState, Phase } from "../types.ts";
import type { WindowFrame, WindowFrameOf, WindowType } from "../windows/types.ts";
import type { ResolutionFrame } from "./types.ts";

/** 移除状态上的 `resolutionStack` 字段（栈空或终局时保持干净快照）。 */
export function clearStack(state: GameState): GameState {
  if (state.resolutionStack === undefined) return state;
  const { resolutionStack: _cleared, ...rest } = state;
  return rest;
}

/** 返回带有指定 `stack` 的新状态；当 `stack` 为空时自动清除字段。 */
export function withStack(state: GameState, stack: readonly ResolutionFrame[]): GameState {
  if (stack.length === 0) return clearStack(state);
  return { ...state, resolutionStack: [...stack] };
}

/** 将若干帧压入状态现有栈顶（最后一个元素在最顶，最先执行）。 */
export function pushFrames(state: GameState, ...frames: ResolutionFrame[]): GameState {
  if (frames.length === 0) return state;
  const current = state.resolutionStack ?? [];
  return { ...state, resolutionStack: [...current, ...frames] };
}

/** 类型守卫：判断一个结算栈帧是否为 `WindowFrame`。 */
export function isWindowFrame(frame: ResolutionFrame | undefined): frame is WindowFrame {
  return frame !== undefined && frame.kind === "window";
}

/** 读取栈顶活动窗口帧（`resolutionStack` 的最后一个元素若为 `WindowFrame`）。 */
export function topWindow(state: GameState): WindowFrame | undefined {
  const stack = state.resolutionStack;
  if (!stack || stack.length === 0) return undefined;
  const top = stack[stack.length - 1];
  return top.kind === "window" ? top : undefined;
}

/** 读取栈顶指定类型的活动窗口帧，并收窄其 `publicContext` / `privateContext` 类型。 */
export function topWindowOf<T extends WindowType>(
  state: GameState,
  type: T,
): WindowFrameOf<T> | undefined {
  const w = topWindow(state);
  return w && w.windowType === type ? (w as WindowFrameOf<T>) : undefined;
}

/** 仅弹出栈顶的 `WindowFrame`，完整保留下方所有未结算帧与外层窗口。 */
export function popWindow(state: GameState): GameState {
  const stack = state.resolutionStack;
  if (!stack || stack.length === 0 || stack[stack.length - 1].kind !== "window") return state;
  return withStack(state, stack.slice(0, -1));
}

/**
 * U6/U7（`uno.ts::bump`）：在涨版本号之前把当前栈顶窗口的 `id` 冻结到该 `WindowFrame` 上，
 * 避免喊 UNO / 抓漏喊把正在响应的其他人打成 `stale_window`。
 */
export function freezeTopWindowId(state: GameState): GameState {
  const stack = state.resolutionStack;
  if (!stack || stack.length === 0) return state;
  const top = stack[stack.length - 1];
  if (top.kind !== "window") return state;
  const id = top.id ?? `w${state.version}:${top.windowType}`;
  if (top.id === id) return state;
  return {
    ...state,
    resolutionStack: [...stack.slice(0, -1), { ...top, id }],
  };
}

/**
 * 交接给 `runtime/stepper.ts::runResolutionStack` 继续推进：
 * 不提前涨 `version`（由 stepper 在最终提交或开窗口时统一 +1），只挂上待执行的栈帧与事件。
 */
export function deferToStack(
  baseState: GameState,
  board: Board,
  phase: Phase,
  stack: readonly ResolutionFrame[],
  events: EngineEvent[],
): ApplyResult {
  return {
    state: withStack({ ...baseState, board, phase }, stack),
    events,
  };
}
