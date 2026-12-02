// 亮出与发动。规则：01 §4 V1–V8、T1、T3/P1、06-Q57。
// 这里只管「能不能亮 / 能不能发动」与次数账，亮出后置触发统一经 `skill_revealed` 触发总线派发，
// 具体技能干什么由 `HANDLERS[behavior]` 负责。
import { markUsedOnce, reject } from "../legal.ts";
import { deferToStack, topWindow } from "../runtime/stack.ts";
import { runResolutionStack } from "../runtime/stepper.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { handlerFor } from "../skills/handlers.ts";
import { isSkillSealed, suppressesEffect } from "../skills/primitives/suppression.ts";
import { revealAllowedOutOfTurn, revealConditionsMet } from "../skills/reveal.ts";
import { scheduleDelayedEffectsForUse } from "../skills/turn-end.ts";
import type { ResolutionFrame } from "../runtime/types.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect, SkillWindow } from "../skills/types.ts";
import type { ApplyResult, Board, Color, Ctx, Face, GameState, Phase } from "../types.ts";

export { markUsedOnce } from "../legal.ts";

/**
 * 可经 `activateSkill` 发动的子效果：
 * - 常规主动技能（`kind === "active"`）
 * - 显式注册在 `HANDLERS` 且 `stacks_with_turn_limit === false` 的阶段能力（如司夜♣3② `steal_swap`，06-Q57）
 */
export const isActivatableEffect = (effect: SkillEffect): boolean =>
  effect.kind === "active" || (effect.stacks_with_turn_limit === false && !!handlerFor(effect));

/**
 * V1：默认只能在己方回合亮出；V2 的白名单例外由**定义**放行（`reveal_window` + `reveal_when`，
 * 判据在 `skills/reveal.ts`，引擎不认技能 id）。
 * V2b：**反应窗口挂着时一律禁亮**——例外只放宽「必须是自己的回合」，不放宽这一条。
 */
export function revealSkill(state: GameState, seat: number, ctx: Ctx, data: SkillData = SKILL_DATA): ApplyResult {
  const b = state.board;
  if (!b) return reject(state, "not_started");
  if (state.phase === "finished" || state.phase === "dealing" || state.phase === "lobby")
    return reject(state, "wrong_phase");
  if (topWindow(state)) return reject(state, "pending_window");
  const skillId = b.skills[seat];
  if (!skillId) return reject(state, "no_skill");
  if (b.revealed[seat]) return reject(state, "already_revealed");
  const def = data.byId.get(skillId);
  // 01-P14：血棘封印含「未亮出也不能亮出」（受技能级 sealable 约束）。**只查封印**：01 §3「可亮出技能；可发动主动技能
  // （非惩罚回合）」——括号只修饰「发动」，惩罚回合照样亮得出（V6 亮出也不占额度）。
  if (isSkillSealed(b, seat, def)) return reject(state, "suppressed");
  // V2b（2026-08-08）：`reveal_when` 是主动亮出的门槛——条件不满足时连己方回合也不可亮
  if (!revealConditionsMet(b, seat, def)) return reject(state, "reveal_condition_unmet");
  // V1 / V2：轮不到你时，只有定义写明例外的技能亮得出（判据按定义，不认技能 id）
  if (seat !== b.currentSeat && !revealAllowedOutOfTurn(b, seat, def))
    return reject(state, "not_your_turn");

  // V6：亮出不占「每回合一条主动」的额度；亮出后置效果（专精定色 / 合纵连横结盟）统一走 `skill_revealed` 触发总线
  const shown: Board = { ...b, revealed: setAt(b.revealed, seat, true) };
  const events = [{ type: "skillRevealed", public: { seat, skillId } }];
  const frame: ResolutionFrame = { kind: "trigger", event: { type: "skill_revealed", seat, skillId } };
  return runResolutionStack(
    deferToStack(state, shown, state.phase, [...(state.resolutionStack ?? []), frame], events),
    ctx,
    data,
  );
}

/**
 * 02 §3 的时机窗口 → 引擎阶段。目前只有 `turn_start`（T1 的默认），
 * 其余窗口（响应、出牌时…）跟着各自的技能在后续 Task 到来。
 */
const WINDOW_PHASE: Partial<Record<SkillWindow, Phase>> = { turn_start: "turnStart" };

/**
 * 统一能力发动入口（V7 + 06-Q57）：
 * - 常规主动（`kind: "active"`）占 V7 额度并发出 `skillActivated`；
 * - 显式不占额度的阶段能力（`stacks_with_turn_limit: false`，如司夜♣3② `steal_swap`）不占 V7、
 *   可同回合多次使用、且不发 `skillActivated`（06-Q57），但仍共享统一的亮出/压制/阶段/目标校验。
 */
export function activateSkill(
  state: GameState,
  action: {
    seat: number;
    effectKey: string;
    target?: number;
    cardIds?: string[];
    declared?: { color: Color; face: Face };
  },
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const { seat, effectKey } = action;
  const b = state.board;
  if (!b) return reject(state, "not_started");
  if (topWindow(state)) return reject(state, "pending_window");
  if (seat !== b.currentSeat) return reject(state, "not_your_turn");
  const id = b.skills[seat];
  if (!id) return reject(state, "no_skill");
  // V3/V4：亮出才生效，但亮出的当回合即可发动
  if (!b.revealed[seat]) return reject(state, "not_revealed");

  const def = data.byId.get(id);
  const picked = def?.effects?.find((e) => e.key === effectKey);
  if (!picked) {
    return reject(state, b.activatedThisTurn[seat] ? "already_activated" : "unknown_effect");
  }
  // 02 §6 的选项分支（吟游♣5 的四支歌声）：报的是选项的 key，发动的是它的**父主动**——
  // 次数账、窗口、V7 的额度全记在父主动头上，选项本身不是另一条主动。
  const effect = picked.option_of ? def!.effects!.find((e) => e.key === picked.option_of) : picked;
  if (!effect) return reject(state, "unknown_effect");
  // V7：仅当效果占用回合主动额度（`stacks_with_turn_limit !== false`）时才受 `activatedThisTurn` 限制
  if (effect.stacks_with_turn_limit !== false && b.activatedThisTurn[seat]) {
    return reject(state, "already_activated");
  }
  // 声明了 option_of 子选项的父主动不能直接以父 key 发动，必须提交具体选项 key
  if (!picked.option_of && def!.effects!.some((o) => o.option_of === effect.key))
    return reject(state, "bad_choice");
  // V8：纯被动是「条件满足即触发」，没有「发动」这个动作
  if (!isActivatableEffect(effect)) return reject(state, "not_active");
  // T3/P1：惩罚回合与封印都走压制层。例外是**逐条效果**的（06-Q39），
  // 所以这一步必须排在取到 effect 之后——影歌②声明了豁免惩罚回合，恒心没有。
  if (suppressesEffect(b, seat, effect, { ignoreSealed: def!.sealable === false })) return reject(state, "suppressed");
  // S15：一次性效果整局只发得出一次（S18c 的「重获则重置」到时候清 usedOnce 即可）
  if (effect.once === "once" && b.usedOnce?.[seat]?.[effect.key]) return reject(state, "already_used");
  const phase = WINDOW_PHASE[effect.window ?? "turn_start"];
  if (!phase) return reject(state, "unsupported_window");
  if (state.phase !== phase) return reject(state, "not_turn_start");
  const handler = handlerFor(effect);
  // 定义说它可发动、引擎却没有行为 = 亮出后什么都不发生，正是计划 §1 要防的静默失效
  if (!handler) return reject(state, "not_implemented");

  // V7/V8：占不占额度从定义读，不由 handler 自己决定
  const marked: Board = effect.stacks_with_turn_limit
    ? { ...b, activatedThisTurn: setAt(b.activatedThisTurn, seat, true) }
    : b;
  // 次数账与延迟回合末效果同理走定义。handler 被拒时这块牌桌整个丢掉，所以「付不起代价」不消耗次数也不登记延迟效果（06-Q54 / Q73）。
  const notedBase: Board = effect.once === "once" ? markUsedOnce(marked, seat, effect.key) : marked;
  const noted: Board = scheduleDelayedEffectsForUse(notedBase, seat, def!, effect.key);
  // handler 拿到的是**玩家报的那个 key**（选项就是选项）以及当前生效的 def + effect，不再按技能 ID 查表
  const raw = handler(
    state,
    noted,
    seat,
    {
      key: effectKey,
      def: def!,
      effect,
      target: action.target,
      cardIds: action.cardIds ?? [],
      declared: action.declared,
    },
    ctx,
    data,
  );
  if (raw.rejected) return raw;
  const r = runResolutionStack(raw, ctx, data);
  // 06-Q57：非主动且不占 V7 额度的能力（如司夜♣3②）不发 `skillActivated`
  if (effect.kind !== "active" && effect.stacks_with_turn_limit === false) {
    return r;
  }
  return { ...r, events: [{ type: "skillActivated", public: { seat, skillId: id, effectKey } }, ...r.events] };
}

const setAt = <T>(arr: T[], i: number, v: T): T[] => arr.map((x, j) => (j === i ? v : x));
