/**
 * 结算栈续跑处理器注册表（Data-Driven Continuation Registries）。
 *
 * 将 `diceResume` 与 `punishL6Procedure` 的具体分派从 `runtime/stepper.ts` 抽离为显式数据驱动注册表，
 * 使 `stepper.ts` 保持零技能/动作特定导入，且新增掷骰续跑类型时享有 TypeScript 编译期穷尽检查。
 */
import { resolveConfig } from "../config.ts";
import { resumeBloodthorn } from "../actions/bloodthorn.ts";
import { openDrawDiscard } from "../actions/draw-discard.ts";
import { resumeNightlord } from "../actions/nightlord.ts";
import { resumeAssault, resumeDamnation } from "../actions/punish.ts";
import { handOverPlan, openHandOver } from "../skills/guard.ts";
import { DRAW_THEN_DISCARD, HAND_OVER } from "../skills/primitives/draw-modifier.ts";
import { topWindow, withStack } from "./stack.ts";
import type { SkillData } from "../skills/data.ts";
import type { DrawProcedure } from "../skills/primitives/draw-modifier.ts";
import type { Board, Ctx, EngineEvent, GameState, Phase, PunishChain, ResumeSpec } from "../types.ts";
import type { ResolutionFrame } from "./types.ts";

export type StepOutcome =
  | { done: true; state: GameState; stack: readonly ResolutionFrame[]; events: EngineEvent[] }
  | { done: false; board: Board; phase: Phase; stack: readonly ResolutionFrame[]; events: EngineEvent[] };

export type DiceResumeHandler<K extends ResumeSpec["kind"] = ResumeSpec["kind"]> = (
  baseState: GameState,
  board: Board,
  phase: Phase,
  resume: Extract<ResumeSpec, { kind: K }>,
  values: number[],
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData,
) => StepOutcome;

export const DICE_RESUME_HANDLERS: Readonly<{ [K in ResumeSpec["kind"]]: DiceResumeHandler<K> }> = {
  assault: (baseState, board, _phase, resume, values, rest, ctx) => {
    const opened = resumeAssault(withStack(baseState, rest), board, resume, values, ctx);
    return {
      done: true,
      state: opened.state,
      stack: opened.state.resolutionStack ?? rest,
      events: opened.events,
    };
  },

  nightlord: (baseState, board, _phase, resume, values, rest, ctx, data) => {
    const res = resumeNightlord(withStack(baseState, rest), board, resume, values, ctx, data);
    if (topWindow(res.state) || res.state.phase === "finished") {
      return {
        done: true,
        state: res.state,
        stack: res.state.resolutionStack ?? [],
        events: res.events,
      };
    }
    return {
      done: false,
      board: res.state.board!,
      phase: res.state.phase,
      stack: res.state.resolutionStack ?? [],
      events: res.events,
    };
  },

  bloodthorn: (baseState, board, phase, resume, values, rest, ctx) => {
    const res = resumeBloodthorn(board, resume, values, ctx, resolveConfig(baseState.config));
    return { done: false, board: res.board, phase, stack: rest, events: res.events };
  },

  damnation: (baseState, board, _phase, resume, values, rest, ctx, data) => {
    const res = resumeDamnation(board, resume, values, ctx, resolveConfig(baseState.config), data);
    return {
      done: false,
      board: res.board,
      phase: "afterPlay",
      stack: [...rest, { kind: "passTurn", from: resume.seat }, ...res.l6Frames],
      events: res.events,
    };
  },
};

export function executeDiceResume(
  baseState: GameState,
  board: Board,
  phase: Phase,
  frame: { kind: "diceResume"; resume: ResumeSpec; values: number[] },
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData,
): StepOutcome {
  const handler = DICE_RESUME_HANDLERS[frame.resume.kind] as DiceResumeHandler;
  return handler(baseState, board, phase, frame.resume, frame.values, rest, ctx, data);
}

export type PunishL6ProcedureHandler = (
  baseState: GameState,
  board: Board,
  phase: Phase,
  frame: { seat: number; chain: PunishChain; procedure: DrawProcedure; count: number },
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData,
) => StepOutcome;

export const L6_PROCEDURE_HANDLERS: Readonly<Record<string, PunishL6ProcedureHandler>> = {
  [DRAW_THEN_DISCARD]: (baseState, board, phase, { seat, procedure, count }, rest, ctx, data) => {
    const extra = Math.min(count, procedure.values.L6 ?? 0);
    if (extra <= 0) return { done: false, board, phase, stack: rest, events: [] };
    const opened = openDrawDiscard(
      withStack(baseState, rest),
      board,
      seat,
      { kind: "skill", base: extra, seat },
      { kind: "afterPunish" },
      ctx,
      [],
      data,
    );
    if (topWindow(opened.state)) {
      return {
        done: true,
        state: opened.state,
        stack: opened.state.resolutionStack ?? [],
        events: opened.events,
      };
    }
    return {
      done: false,
      board: opened.state.board!,
      phase: opened.state.phase,
      stack: opened.state.resolutionStack ?? [],
      events: opened.events,
    };
  },

  [HAND_OVER]: (baseState, board, phase, { seat, chain, procedure }, rest, ctx) => {
    const plan = handOverPlan([procedure], chain, board, seat);
    if (!plan) return { done: false, board, phase, stack: rest, events: [] };
    const opened = openHandOver(withStack(baseState, rest), board, seat, plan, ctx, []);
    return {
      done: true,
      state: opened.state,
      stack: opened.state.resolutionStack ?? rest,
      events: opened.events,
    };
  },
};

export function executePunishL6Procedure(
  baseState: GameState,
  board: Board,
  phase: Phase,
  frame: { kind: "punishL6Procedure"; seat: number; chain: PunishChain; procedure: DrawProcedure; count: number },
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData,
): StepOutcome {
  const handler = L6_PROCEDURE_HANDLERS[frame.procedure.procedure];
  if (!handler) return { done: false, board, phase, stack: rest, events: [] };
  return handler(baseState, board, phase, frame, rest, ctx, data);
}
