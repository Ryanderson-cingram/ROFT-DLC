/**
 * 司夜♣3（04 ♣3 / 01-T2 / 01-S16 / 06-Q11 / 06-Q34 / 06-Q57）。
 *
 * ① 显式行为 `steal_dice`：打出无色牌后掷骰获标记（标记名从 `effect.mark` 读）。
 * ② 显式行为 `steal_swap`：经 `activateSkill` 阶段 1 发动，花标记与一名玩家盲换 1 张；
 *    还牌上下文存于 `swapReturn` `WindowFrame`。
 * ③ 显式行为 `final_card_relax`：持够标记时末牌放宽为功能牌 / 无色牌，自动扣标记。
 */
import { openPunishWindow } from "./punish.ts";
import { isWild, reject, windowIdOf } from "../legal.ts";
import { deferToStack } from "../runtime/stack.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { gainMarks, markCount, spendMarks } from "../skills/primitives/marks.ts";
import { closeTopWindow, pushWindow, topWindowOf } from "../windows/helpers.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect } from "../skills/types.ts";
import type { ApplyResult, Board, Card, Ctx, EngineEvent, GameState } from "../types.ts";

/** 超时默认还**刚抽到的那张**（哨兵，绝不向公开窗口暴露牌 id）。 */
const RETURN_STOLEN = "stolen";

/** 经 `liveDef` 查找 `seat` 此刻在生效的指定司夜子效果（passive 模式：只查封印）。 */
const effectOf = (b: Board, seat: number, data: SkillData, pick: (e: SkillEffect) => boolean) =>
  liveDef(b, seat, data)?.effects?.find(pick);

/** ①显式行为：`steal_dice`。 */
export const isStealDice = (x: SkillEffect) => x.behavior === "steal_dice";

/** 直接基于已定位的 `steal_dice` 子效果读取掷骰颗数（免重复 `liveDef`）。 */
export const stealDiceFromEffect = (effect: SkillEffect): number =>
  paramsOfEffect(effect).counts.dice ?? 0;

/** 司夜①此刻打出无色牌能掷几颗骰（0 = 没有这项能力）。颗数从 `values.dice` 读。 */
export function stealDiceFor(b: Board, seat: number, data: SkillData = SKILL_DATA): number {
  const e = effectOf(b, seat, data, isStealDice);
  return e ? stealDiceFromEffect(e) : 0;
}

/**
 * ①的续跑：骰子定了才知道获几个标记。
 * 若栈顶下方已有 `card_face_settled` 等触发续跑帧，交由后续触发绑定继续结算惩罚窗/交回合；
 * 否则兼容独立调用路径，按 `spec.face` 开惩罚窗或压入 `passTurn`。
 */
export function resumeNightlord(
  state: GameState,
  board: Board,
  spec: { seat: number; face: "+4" | null },
  values: number[],
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const e =
    effectOf(board, spec.seat, data, isStealDice) ??
    data.byId.get(board.skills[spec.seat] ?? "")?.effects?.find(isStealDice);
  const mark = e?.mark;
  const n = values.reduce((a, v) => a + v, 0);
  const cap = mark ? e?.mark_cap?.[mark] : undefined;
  const b = mark ? gainMarks(board, spec.seat, mark, n, cap) : board;
  const events: EngineEvent[] = mark
    ? [{ type: "marksGained", public: { seat: spec.seat, mark, n, total: markCount(b, spec.seat, mark) } }]
    : [];
  const existing = state.resolutionStack ?? [];
  const hasCont = existing.length > 0 && existing[existing.length - 1].kind !== "window";
  if (hasCont) {
    return deferToStack(state, b, state.phase, existing, events);
  }
  if (spec.face) {
    const opened = openPunishWindow(state, b, spec.seat, ctx);
    return { ...opened, events: [...events, ...opened.events] };
  }
  return deferToStack(state, b, state.phase, [...existing, { kind: "passTurn", from: spec.seat }], events);
}

/** ②显式行为：`steal_swap`。 */
export const isStealSwap = (e: SkillEffect) => e.behavior === "steal_swap";

/** 只发给一个座位的私牌事件（`EngineEvent.private` 只支持单座位，所以双方各发一条）。 */
const peek = (to: number, payload: Record<string, unknown>): EngineEvent => ({
  type: "stealSwapPeek",
  public: {},
  private: { seat: to, payload },
});

/** ②第一步（经 `activateSkill` + `HANDLERS.steal_swap` 调用）：花标记从 `target` 盲抽 1 张并压入 `swapReturn` 窗口。 */
export function openStealSwap(
  state: GameState,
  b: Board,
  seat: number,
  effect: SkillEffect,
  target: number | undefined,
  ctx: Ctx,
): ApplyResult {
  const mark = effect.mark;
  if (!mark) return reject(state, "skill_unavailable");
  if (target === undefined || target === seat || !b.hands[target]?.length) return reject(state, "bad_target");
  const paid = spendMarks(b, seat, mark, paramsOfEffect(effect).counts.marks ?? 0);
  if (!paid) return reject(state, "cost_unpayable");

  const index = Math.floor(ctx.rng() * b.hands[target].length);
  const stolen = b.hands[target][index];
  const hands = paid.hands.map((h, i) =>
    i === target ? h.filter((c) => c.id !== stolen.id) : i === seat ? [...h, stolen] : h,
  );
  const next = pushWindow(
    state,
    { ...paid, hands },
    {
      windowType: "swapReturn",
      actors: [seat],
      defaultChoice: RETURN_STOLEN,
      resume: state.phase,
      publicContext: { seat, target },
      privateContext: { cardId: stolen.id },
    },
    ctx,
  );
  const both = { seat, target };
  return {
    state: next,
    events: [
      { type: "stealSwapDrawn", public: { ...both, windowId: windowIdOf(next) }, audit: { index } },
      peek(seat, { card: stolen, from: target }),
      peek(target, { card: stolen, to: seat }),
    ],
  };
}

/** ②第二步：从自己现在的手牌（含刚抽那张）选 1 张还给对方。 */
export function settleSwapReturn(state: GameState, action: { choice: string }, ctx?: Ctx): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "swapReturn");
  if (!w) return reject(state, "no_window");
  const { seat, target } = w.publicContext;
  const cardId = action.choice === RETURN_STOLEN ? w.privateContext.cardId : action.choice;
  const given = b.hands[seat].find((c) => c.id === cardId);
  if (!given) return reject(state, "not_in_hand");

  const hands = b.hands.map((h, i) =>
    i === seat ? h.filter((c) => c.id !== given.id) : i === target ? [...h, given] : h,
  );
  const both = { seat, target };
  return closeTopWindow(
    state,
    { ...b, hands },
    w.resume,
    [
      { type: "stealSwapReturned", public: both },
      peek(seat, { card: given, to: target }),
      peek(target, { card: given, from: seat }),
    ],
    [],
    ctx,
  );
}

/** ③显式行为：`final_card_relax`。 */
export const isFinalCardRelax = (x: SkillEffect) => x.behavior === "final_card_relax";

/** ③：这张末牌能不能靠标记放宽出去，以及要扣哪个标记、扣几个。null = 用不了，走原 01-U5。 */
export function finalCardCost(
  b: Board,
  seat: number,
  card: Card,
  data: SkillData = SKILL_DATA,
): { cost: number; mark: string } | null {
  const e = effectOf(b, seat, data, isFinalCardRelax);
  const mark = e?.mark;
  if (!e || !mark) return null;
  const { counts } = paramsOfEffect(e);
  const cost = isWild(card) ? counts.marks_wild : counts.marks;
  if (cost === undefined || markCount(b, seat, mark) < cost) return null;
  return { cost, mark };
}

/** ③的扣标记（自动发生，不需要玩家声明——06-Q57）。付不起在 `finalCardCost` 就挡掉了。 */
export function payFinalCard(
  b: Board,
  seat: number,
  payment: { cost: number; mark: string },
): { board: Board; event: EngineEvent } {
  const { cost, mark } = payment;
  const board = spendMarks(b, seat, mark, cost)!;
  return {
    board,
    event: { type: "marksSpent", public: { seat, mark, n: cost, total: markCount(board, seat, mark) } },
  };
}
