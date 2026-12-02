/**
 * 回合结束触发与延迟触发效果原语（02 §3 `window: turn_end` / 06-Q73）。
 *
 * 1. `grantsOnTurnEnd`：显式行为谓词 `turn_end_status_grant`（供形状守门与非一次性回合末被动使用）；
 * 2. `scheduleDelayedEffectsForUse`：纯数据驱动——任意技能发动 `usedKey` 时，扫描同技能下所有
 *    `after_used === usedKey && window === "turn_end" && duration === "permanent"` 的子效果，
 *    合成一条可序列化 `DelayedEffect` 挂入 `Board.delayedEffects`；
 * 3. `consumeDelayedTurnEndEffects`：`turn_ended` 触发总线一次性消费该座位的延迟效果，
 *    授予状态（走 `applyStatusGrant`）并写入座位级永久属性 `Board.seatModifiers`（独立于技能与封印）。
 */
import { SKILL_DATA } from "./data.ts";
import { paramsOfEffect } from "./params.ts";
import { isStatusId, type StatusId } from "./primitives/status-registry.ts";
import { applyStatusGrant } from "./primitives/statuses.ts";
import type { SkillData } from "./data.ts";
import type { SkillDef, SkillEffect } from "./types.ts";
import type { Board, DelayedEffect, EngineEvent, SeatDrawModifier } from "../types.ts";

/** 回合末赋状态那条的显式行为：`turn_end_status_grant`。 */
export const grantsOnTurnEnd = (e: SkillEffect) => e.behavior === "turn_end_status_grant";

/** 是否为「绑定到某次发动、在回合末一次性授予的永久效果」（走延迟触发队列而非常驻技能被动）。 */
export const isDelayedPermanentTurnEndEffect = (e: SkillEffect): boolean =>
  !!e.after_used && e.window === "turn_end" && e.duration === "permanent";

const SEAT_MODIFIER_LAYERS = new Set<SeatDrawModifier["layer"]>(["L2", "L3", "L4", "L5"]);

/**
 * 发动 `usedKey` 时，按定义数据自动登记全部 `after_used === usedKey` 的回合末永久延迟效果。
 * 零技能 ID 硬编码：八门♠8①发动时自动将 `2a`（五彩）与 `2b`（L2 +1）排入 `board.delayedEffects`。
 */
export function scheduleDelayedEffectsForUse(
  b: Board,
  seat: number,
  def: SkillDef,
  usedKey: string,
): Board {
  const grants: StatusId[] = [];
  const seatModifiers: SeatDrawModifier[] = [];

  for (const e of def.effects ?? []) {
    if (e.after_used !== usedKey || !isDelayedPermanentTurnEndEffect(e)) continue;
    for (const st of (e.grants ?? []).filter(isStatusId)) {
      if (!grants.includes(st)) grants.push(st);
    }
    if (e.modifies?.includes("draw_count") && e.layer) {
      const p = paramsOfEffect(e);
      for (const layer of e.layer) {
        if (!SEAT_MODIFIER_LAYERS.has(layer as SeatDrawModifier["layer"])) continue;
        const val = p.draw[layer];
        if (val === undefined) continue;
        seatModifiers.push({
          layer: layer as SeatDrawModifier["layer"],
          value: val,
          source: def.name,
          sourceSkill: def.id,
          ...(p.appliesTo ? { appliesTo: p.appliesTo } : {}),
        });
      }
    }
  }

  if (grants.length === 0 && seatModifiers.length === 0) return b;

  const entry: DelayedEffect = {
    trigger: "turn_ended",
    seat,
    sourceSkill: def.id,
    ...(grants.length > 0 ? { grants } : {}),
    ...(seatModifiers.length > 0 ? { seatModifiers } : {}),
  };
  return {
    ...b,
    delayedEffects: [...(b.delayedEffects ?? []), entry],
  };
}

/**
 * 在 `turn_ended` 时一次性消费属于 `seat` 的全部延迟回合末效果：
 * - 状态经 `applyStatusGrant` 赋予（尊重互斥组与免疫）；
 * - 永久摸牌修正写入 `board.seatModifiers[seat]`（不经 `liveDef`，不受封印与换技能影响）。
 */
export function consumeDelayedTurnEndEffects(
  board: Board,
  seat: number,
  data: SkillData = SKILL_DATA,
): { board: Board; events: EngineEvent[] } | null {
  const queue = board.delayedEffects;
  if (!queue || queue.length === 0) return null;

  const due: DelayedEffect[] = [];
  const remaining: DelayedEffect[] = [];
  for (const d of queue) {
    if (d.trigger === "turn_ended" && d.seat === seat) due.push(d);
    else remaining.push(d);
  }
  if (due.length === 0) return null;

  let curBoard: Board = {
    ...board,
    ...(remaining.length > 0 ? { delayedEffects: remaining } : { delayedEffects: undefined }),
  };
  const events: EngineEvent[] = [];

  for (const d of due) {
    for (const status of d.grants ?? []) {
      const res = applyStatusGrant(curBoard, seat, status, {
        bySeat: seat,
        sourceSkill: d.sourceSkill,
        data,
      });
      if (!res.granted) continue;
      curBoard = res.board;
      events.push({
        type: "statusGranted",
        public: { seat, status, ...(d.sourceSkill ? { skillId: d.sourceSkill } : {}) },
      });
    }

    if (d.seatModifiers && d.seatModifiers.length > 0) {
      const existing = curBoard.seatModifiers ?? curBoard.hands.map(() => []);
      const nextSeatMods = existing.map((list, i) =>
        i === seat ? [...list, ...d.seatModifiers!] : list,
      );
      curBoard = { ...curBoard, seatModifiers: nextSeatMods };
      events.push({
        type: "seatModifierGranted",
        public: {
          seat,
          modifiers: d.seatModifiers,
          ...(d.sourceSkill ? { skillId: d.sourceSkill } : {}),
        },
      });
    }
  }

  return { board: curBoard, events };
}
