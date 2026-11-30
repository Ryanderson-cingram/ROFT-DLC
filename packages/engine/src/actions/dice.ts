/**
 * 掷骰（01-R1）与「掷骰接管」两段式窗口（强袭♦1②；04 ♦1 / 06-Q34 / 06-Q40）。
 *
 * 挂起的骰子连同「骰子定了之后要干什么」一起存进 `resolutionStack` 栈顶的 `diceTakeover`
 * `WindowFrame`（`publicContext` 放公开点数/原因/目标，`privateContext` 放可序列化的 `ResumeSpec`）。
 */
import { DEFAULT_ENGINE_CONFIG, resolveConfig } from "../config.ts";
import { reject, windowIdOf } from "../legal.ts";
import { deferToStack } from "../runtime/stack.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { closeTopWindow, pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { EngineConfig } from "../config.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect } from "../skills/types.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState, ResumeSpec } from "../types.ts";

function isDefaultDiceSides(sides: readonly number[]): boolean {
  const def = DEFAULT_ENGINE_CONFIG.dice.sides;
  return sides.length === def.length && sides.every((v, i) => v === def[i]);
}

/**
 * 公开掷骰：01-R1 骰子（默认三面骰 0/1/2，由 `cfg.dice.sides` 定义），随机只来自注入的 `rng`。
 */
export function publicRoll(
  board: Board,
  seat: number,
  reason: string,
  n: number,
  ctx: Ctx,
  target?: number,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
): { values: number[]; event: EngineEvent } {
  const { sides } = cfg.dice;
  const values = Array.from({ length: n }, () => sides[Math.floor(ctx.rng() * sides.length)]);
  const skillId = board.revealed[seat] ? board.skills[seat] : null;
  const customSides = isDefaultDiceSides(sides) ? undefined : [...sides];
  return {
    values,
    event: {
      type: "diceRolled",
      public: {
        seat,
        reason,
        values,
        ...(customSides ? { sides: customSides } : {}),
        ...(skillId && { skillId }),
        ...(target === undefined ? {} : { target }),
      },
    },
  };
}

/** 续跑指令里带 `target` 的，那个座位就是按点数摸牌的人。按形状取，不认 `kind`。 */
export const diceTarget = (resume: ResumeSpec): number | undefined =>
  "target" in resume ? resume.target : undefined;

/** 强袭♦1② 显式行为：`dice_takeover`。 */
export const isTakeover = (e: SkillEffect) => e.behavior === "dice_takeover";

/** 此刻能接管一次掷骰的座位（04 ♦1②：不限回合、不限是谁掷的，含掷骰者自己）。 */
function takeoverActors(b: Board, data: SkillData = SKILL_DATA): number[] {
  return b.skills.flatMap((_id, seat) =>
    liveDef(b, seat, data)?.effects?.some(isTakeover) ? [seat] : [],
  );
}

/** 强袭♦1① 显式行为：`assault_dice`。 */
export const isAssaultDice = (x: SkillEffect) => x.behavior === "assault_dice";

/** `seat` 打出 +2/+4 时可以掷几颗骰子来定这一张的倍率（强袭①）。0 = 没有这项能力。 */
export function punishDiceFor(b: Board, seat: number, data: SkillData = SKILL_DATA): number {
  const e = liveDef(b, seat, data)?.effects?.find(isAssaultDice);
  return e ? (paramsOfEffect(e).counts.dice ?? 0) : 0;
}

/**
 * 掷 `n` 颗骰子：场上有人能接管就压入 `diceTakeover` `WindowFrame`；
 * 没有就把 `diceResume` 帧压入结算栈交由 `runtime/stepper.ts` 立即续跑（版本只 +1）。
 */
export function rollWithTakeover(
  state: GameState,
  board: Board,
  seat: number,
  reason: string,
  n: number,
  resume: ResumeSpec,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const cfg = resolveConfig(state.config);
  const target = diceTarget(resume);
  const { values, event: rolled } = publicRoll(board, seat, reason, n, ctx, target, cfg);

  const actors = takeoverActors(board, data);
  if (actors.length === 0) {
    const existing = state.resolutionStack ?? [];
    return deferToStack(
      state,
      board,
      state.phase,
      [...existing, { kind: "diceResume", resume, values }],
      [rolled],
    );
  }

  const next = pushWindow(
    state,
    board,
    {
      windowType: "diceTakeover",
      actors,
      defaultChoice: "pass",
      resume: state.phase,
      publicContext: { seat, reason, values, ...(target !== undefined ? { target } : {}) },
      privateContext: { resume },
    },
    ctx,
    state.phase,
    cfg,
  );
  return {
    state: next,
    events: [
      rolled,
      {
        type: "diceTakeoverOpened",
        public: {
          windowId: windowIdOf(next), actors, seat, reason, values, deadline: topWindow(next)!.deadline,
        },
      },
    ],
  };
}

/** 接管窗口的两个选择（legalActions 直接照它出动作）。 */
export const TAKEOVER_CHOICES = ["takeover", "pass"];

/**
 * 接管窗口结算。由 `windows/registry.ts` 在通用校验之后转来。
 *
 * `takeover` = 重掷同数量、采用新结果；`pass`（含超时）= 按原结果。两者都弹出 `diceTakeover` 窗口、
 * 将 `diceResume` 帧压入结算栈并交由 `runtime/stepper.ts` 续跑。
 */
export function settleTakeover(
  state: GameState,
  seat: number,
  choice: string,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const w = topWindowOf(state, "diceTakeover");
  if (!w) return reject(state, "no_window");
  if (!TAKEOVER_CHOICES.includes(choice)) return reject(state, "bad_choice");
  const b = state.board!;
  const { reason, values: origValues } = w.publicContext;
  const { resume } = w.privateContext;

  if (choice === "pass") {
    return closeTopWindow(
      state,
      b,
      state.phase,
      [],
      [{ kind: "diceResume", resume, values: origValues }],
      ctx,
    );
  }

  if (!takeoverActors(b, data).includes(seat)) return reject(state, "suppressed");
  const cfg = resolveConfig(state.config);
  const { values, event } = publicRoll(b, seat, `${reason}-takeover`, origValues.length, ctx, diceTarget(resume), cfg);
  return closeTopWindow(
    state,
    b,
    state.phase,
    [event],
    [{ kind: "diceResume", resume, values }],
    ctx,
  );
}
