/**
 * 血棘♦2（04 ♦2 / 01-P8/P9/P14/P15 / 06-Q36/Q38/Q41 / 06-Q56）。
 *
 * 被动：你**链首发起**的惩罚被吃下时，吃下者被封印（技能连被动一起关，01-P9/P14）。
 *   触发点在 `punish.ts::settle` 的 accept 分支，且必须排在 `drawCards` **之前**——
 *   06-Q36 裁定「血棘者打 +2，受罚者亮着恩惠 → 摸 2」，恩惠这一次就已经被封掉了。
 * ① 主动：掷 1 骰，当前被你封印的那个人摸等量（0/1/2）。骰子走 `rollWithTakeover`
 *   （强袭②可接管），所以「摸牌」是一条可序列化的 `ResumeSpec`，不是闭包。
 *
 * 封印的赋予、同源顶替（`maxTargetsPerSource: 1`）、触发点自动解除（`liftTriggers: ["on_punish_initiated"]`）
 * 以及施加者/目标查询已全部下沉到结构化状态原语（`status-registry.ts` + `statuses.ts`），
 * 不再维护平行的 `Board.sealedBy` 账本。
 */
import { DEFAULT_ENGINE_CONFIG } from "../config.ts";
import { rollWithTakeover } from "./dice.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { reject } from "../legal.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { liveDef } from "../skills/live.ts";
import {
  applyStatusGrant, liftStatusesOnTrigger, SEALED, statusTargetsBy,
} from "../skills/primitives/statuses.ts";
import type { EngineConfig } from "../config.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillEffect } from "../skills/types.ts";
import type { ApplyResult, Board, Ctx, EngineEvent, GameState } from "../types.ts";

/**
 * `seat` 此刻有没有「惩罚被吃下就封印对方」这条被动（经 `liveDef` 统一门禁）。
 */
const sealEffect = (b: Board, seat: number, data: SkillData): SkillEffect | undefined =>
  liveDef(b, seat, data)?.effects?.find(isSealGrant);

/** 血棘♦2 被动显式行为：`seal_on_punish`。 */
export const isSealGrant = (e: SkillEffect) => e.behavior === "seal_on_punish";

/**
 * 惩罚被吃下：若**链首**（01-P8，中间叠牌者有血棘无效）亮着血棘，封印受罚者。
 * 01-P14 的解除条件之一（同一血棘至多罩一人，旧目标当场解封）由
 * `STATUS_REGISTRY["封印"].maxTargetsPerSource = 1` 在 `applyStatusGrant` 内原子完成。
 * 没有血棘则原样返回，调用方不必先问。
 */
export function applySeal(
  b: Board,
  initiator: number,
  victim: number,
  data: SkillData = SKILL_DATA,
): { board: Board; events: EngineEvent[] } {
  // 2026-07-31 裁定：04 原文「你发起的惩罚使**目标**封印技能」，目标指别人——
  // 3 人局叠两次链就退回链首本人，此时封印不成立（血棘不封自己）。
  if (initiator === victim) return { board: b, events: [] };
  if (!sealEffect(b, initiator, data)) return { board: b, events: [] };

  const { board, granted, replacedSeats } = applyStatusGrant(b, victim, SEALED, {
    bySeat: initiator,
    sourceSkill: b.skills[initiator] ?? undefined,
    data,
  });
  const events: EngineEvent[] = replacedSeats.map((s) => ({
    type: "sealLifted",
    public: { seat: s, reason: "replaced" },
  }));
  if (granted) events.push({ type: "sealed", public: { seat: victim, by: initiator } });
  return { board, events };
}

/**
 * 01-P14 的另一条解除条件：被封者**链首**打出 +2/+4 → 打出即解除。
 * 委托 `liftStatusesOnTrigger(b, seat, "on_punish_initiated")` 驱动。
 * 叠链（非链首）不解除——链首与否由调用方按 `b.punish` 判断。没被封则返回 null。
 */
export function liftSeal(b: Board, seat: number): { board: Board; events: EngineEvent[] } | null {
  const { board, lifted } = liftStatusesOnTrigger(b, seat, "on_punish_initiated");
  if (lifted.length === 0) return null;
  const events: EngineEvent[] = lifted
    .filter((s) => s.id === SEALED)
    .map(() => ({ type: "sealLifted", public: { seat, reason: "initiated" } }));
  return { board, events };
}

/** 此刻被 `seat` 封印着的那个人（04 ♦2①的目标）。没有 = undefined。 */
export const sealedTargetOf = (b: Board, seat: number): number | undefined =>
  statusTargetsBy(b, seat, SEALED)[0];

/**
 * ①：掷骰放血。目标是「当前被你封印的那个人」——没有就发动不了（04 ♦2 补齐：无目标不可发动）。
 * 骰子颗数从定义的 `values.dice` 读。
 */
export function drainRoll(
  state: GameState,
  b: Board,
  seat: number,
  dice: number,
  ctx: Ctx,
  data: SkillData,
): ApplyResult {
  const target = sealedTargetOf(b, seat);
  if (target === undefined) return reject(state, "no_target");
  return rollWithTakeover(state, b, seat, "bloodthorn-drain", dice, { kind: "bloodthorn", seat, target }, ctx, data);
}

/**
 * ①的续跑：骰子定了（可能已被强袭②接管重掷）才知道摸几张。掷 0 = 摸 0，
 * 发动与 V7 额度照常消耗（额度在脊梁里已经记过了）。
 * 这次摸牌的发起者是血棘者本人，所以对被封者而言是「他人技能造成的摸牌」（06-Q56）——
 * 但他的恩惠此刻正被封着（06-Q36），实践中减不掉。
 */
export function resumeBloodthorn(
  board: Board,
  spec: { seat: number; target: number },
  values: number[],
  ctx: Ctx,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
): { board: Board; events: EngineEvent[] } {
  // 点数之和：定义给的是 1 颗，写成求和是为了颗数改了这里也不用动
  const base = values.reduce((a, v) => a + v, 0);
  const { board: b, drawn, reshuffledOrder } = drawCards(
    board,
    { kind: "skill", base, seat: spec.target, initiator: spec.seat },
    ctx.rng,
    [],
    cfg,
  );
  return {
    board: { ...b, hands: giveTo(b, spec.target, drawn) },
    events: drawEvents(spec.target, drawn, reshuffledOrder),
  };
}
