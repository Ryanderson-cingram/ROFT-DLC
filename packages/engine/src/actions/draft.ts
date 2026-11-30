/**
 * S1 开局抽 3 选 1。整个流程是一个 `skillDraft` `WindowFrame`：
 * 全员是 actors，各自 `respond(windowId, choice = 技能 id)`，选一个少一个 actor，
 * 清零进 `turnStart`。超时走 claimTimeout，剩下没选的按 defaultChoice（第一个候选）代选。
 *
 * 每人候选列表存放在 `WindowFrame.privateContext.options`，不污染 `Board`。
 */
import { resolveConfig } from "../config.ts";
import { commit, reject, windowIdOf } from "../legal.ts";
import { shuffle } from "../deck.ts";
import { skills } from "../skills/registry.ts";
import { closeTopWindow, pushWindow, replaceTopWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { EngineConfig } from "../config.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState } from "../types.ts";

/**
 * 开局发候选。轮流发（seat 0,1,2,… 循环），每人至多 `cfg.draft.optionsPerSeat` 个，池子不够就少发。
 * 池子为空则整个 draft 跳过，直接 `turnStart`。
 */
export function openDraft(
  state: GameState,
  board: Board,
  ctx: Ctx,
  cfg: EngineConfig = resolveConfig(state.config),
): ApplyResult {
  const n = board.hands.length;
  const pool = shuffle(skills.pool.map((d) => d.id), ctx.rng);
  const options: string[][] = board.hands.map(() => []);
  for (let i = 0; i < pool.length && i < n * cfg.draft.optionsPerSeat; i++) options[i % n].push(pool[i]);

  const actors = options.flatMap((o, seat) => (o.length > 0 ? [seat] : []));
  if (actors.length === 0) return { state: commit(state, board, "turnStart"), events: [] };

  const withWindow = pushWindow(
    state,
    board,
    {
      windowType: "skillDraft",
      actors,
      defaultChoice: "first",
      resume: "turnStart",
      durationMs: cfg.draft.windowMs,
      publicContext: {},
      privateContext: { options },
    },
    ctx,
    "dealing",
    cfg,
  );
  return {
    state: withWindow,
    events: [
      {
        type: "draftStarted",
        public: { windowId: windowIdOf(withWindow), actors, deadline: topWindow(withWindow)!.deadline },
        // 洗过的池序是随机结果，重放读它不重洗（调研 §4）；绝不进 public
        audit: { pool },
      },
      ...options.flatMap((opts, seat): EngineEvent[] =>
        opts.length === 0 ? [] : [{
          type: "draftOptionsDealt",
          public: { seat, count: opts.length },
          private: { seat, payload: { options: opts } },
        }]),
    ],
  };
}

/** 一个座位交卷。由 `windows/registry.ts` 在通用校验之后转来。 */
export function settleDraftPick(state: GameState, seat: number, choice: string, ctx?: Ctx): ApplyResult {
  const w = topWindowOf(state, "skillDraft");
  if (!w) return reject(state, "no_window");
  if (!(w.privateContext.options[seat] ?? []).includes(choice)) return reject(state, "bad_choice");
  return assign(state, new Map([[seat, choice]]), false, ctx);
}

/** 超时：剩下没选的全部按默认（第一个候选）代选，一次结清。 */
export function settleDraftTimeout(state: GameState, ctx?: Ctx): ApplyResult {
  const w = topWindowOf(state, "skillDraft")!;
  const picks = new Map(w.actors.map((seat) => [seat, w.privateContext.options[seat][0]]));
  return assign(state, picks, true, ctx);
}

function assign(state: GameState, picks: Map<number, string>, byTimeout = false, ctx?: Ctx): ApplyResult {
  const w = topWindowOf(state, "skillDraft")!;
  const b = state.board!;
  const board: Board = {
    ...b,
    skills: b.skills.map((s, i) => picks.get(i) ?? s),
  };
  const nextOptions = w.privateContext.options.map((o, i) => (picks.has(i) ? [] : o));
  const actors = w.actors.filter((a) => !picks.has(a));
  // 选了什么是暗信息（持有 ≠ 亮出，01-V3）：public 只说这个座位选完了
  const events: EngineEvent[] = [...picks.entries()].map(([seat, skillId]) => ({
    type: "skillChosen",
    public: { seat, byTimeout },
    private: { seat, payload: { skillId } },
  }));

  if (actors.length === 0) {
    return closeTopWindow(state, board, w.resume, [...events, { type: "draftFinished", public: {} }], [], ctx);
  }
  return {
    state: replaceTopWindow(
      state,
      board,
      { ...w, actors, privateContext: { options: nextOptions } },
      "dealing",
    ),
    events,
  };
}
