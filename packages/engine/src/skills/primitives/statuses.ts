/**
 * 状态原语（03-glossary.md §4）。
 *
 * 所有静态规则（不叠层、互斥组、状态间免疫、同源目标上限、触发点自动解除）全部由
 * `STATUS_REGISTRY` 驱动，本文件不再硬编码状态名数组或状态间特判。
 */
import { SKILL_DATA } from "../data.ts";
import { liveDef } from "../live.ts";
import { STATUS_REGISTRY } from "./status-registry.ts";
import type { SkillData } from "../data.ts";
import type { Board } from "../../types.ts";
import type { StatusId, StatusInstance, StatusLiftTrigger } from "./status-registry.ts";

/** 常用状态 ID 常量（值仍归 `StatusId` 与 `STATUS_REGISTRY` 统一约束）。 */
export const RAINBOW: StatusId = "五彩";
export const SEALED: StatusId = "封印";

export interface GrantStatusOptions {
  bySeat?: number;
  sourceSkill?: string;
  grantedAtTurn?: number;
  data?: SkillData;
}

export interface GrantStatusResult {
  board: Board;
  granted: boolean;
  /** 因 `maxTargetsPerSource` 上限被原子顶替解除的旧目标座位号列表 */
  replacedSeats: number[];
}

export interface LiftStatusesResult {
  board: Board;
  /** 本次被触发点自动解除的状态实例列表 */
  lifted: StatusInstance[];
}

export const hasStatus = (b: Board, seat: number, id: StatusId): boolean =>
  b.statuses[seat]?.some((s) => s.id === id) ?? false;

export const getStatus = (b: Board, seat: number, id: StatusId): StatusInstance | undefined =>
  b.statuses[seat]?.find((s) => s.id === id);

/** 投影/查询便捷函数：列出某座位当前持有的全部状态 ID。 */
export const statusIdsOf = (b: Board, seat: number): StatusId[] =>
  (b.statuses[seat] ?? []).map((s) => s.id);

/** 查询某座位上指定状态的施加者座位号（无此状态或未记录施加者时返回 null）。 */
export const statusSourceOf = (b: Board, seat: number, id: StatusId): number | null =>
  getStatus(b, seat, id)?.bySeat ?? null;

/** 查询场上所有当前持有由 `bySeat` 施加的 `id` 状态的座位号列表。 */
export function statusTargetsBy(b: Board, bySeat: number, id: StatusId): number[] {
  const targets: number[] = [];
  b.statuses.forEach((entries, seat) => {
    if (entries.some((e) => e.id === id && e.bySeat === bySeat)) {
      targets.push(seat);
    }
  });
  return targets;
}

/** 他在生效的技能有没有声明免疫这个状态（V3 没亮出不算数；封印期间连免疫一起关，01-P9——都在 `liveDef`）。 */
const statusImmune = (b: Board, seat: number, id: StatusId, data: SkillData): boolean =>
  !!liveDef(b, seat, data)?.effects?.some((e) => e.immune?.includes(id));

/**
 * 能不能获得。技能免疫 + `STATUS_REGISTRY` 声明的全部规则（不叠层、互斥组、状态间免疫）
 * 统一在这里判定一次。
 */
export function canGrantStatus(b: Board, seat: number, id: StatusId, data: SkillData = SKILL_DATA): boolean {
  // 02 §6 的 `immune`：技能声明免疫某个状态（专精♥9 免疫五彩）。判定放在这里，
  // 所以**谁来赋都挡得住**——八门②、寄生、狂欢…赋状态的每条路径自动生效
  if (statusImmune(b, seat, id, data)) return false;

  const spec = STATUS_REGISTRY[id];
  const held = b.statuses[seat] ?? [];

  if (!spec.stackable && held.some((s) => s.id === id)) return false;
  if (spec.exclusiveGroup && held.some((s) => STATUS_REGISTRY[s.id].exclusiveGroup === spec.exclusiveGroup)) {
    return false;
  }
  if (spec.blockedByStatuses?.some((blocker) => held.some((s) => s.id === blocker))) {
    return false;
  }
  return true;
}

/**
 * 赋予状态（返回完整结果：新牌桌、是否成功赋予、因同源上限顶替掉的旧目标座位）。
 * 若 `STATUS_REGISTRY[id].maxTargetsPerSource` 生效且指定了 `bySeat`，原子移除超额的旧目标。
 * 被 `canGrantStatus` 挡住时静默无效，返回原 Board、`granted: false`、`replacedSeats: []`。
 */
export function applyStatusGrant(
  b: Board,
  seat: number,
  id: StatusId,
  opts: GrantStatusOptions = {},
): GrantStatusResult {
  const data = opts.data ?? SKILL_DATA;
  if (!canGrantStatus(b, seat, id, data)) {
    return { board: b, granted: false, replacedSeats: [] };
  }

  const spec = STATUS_REGISTRY[id];
  const replacedSeats: number[] = [];
  let board = b;

  if (spec.maxTargetsPerSource !== undefined && opts.bySeat !== undefined) {
    const existing = statusTargetsBy(board, opts.bySeat, id).filter((s) => s !== seat);
    const overflow = existing.length + 1 - spec.maxTargetsPerSource;
    if (overflow > 0) {
      for (const oldSeat of existing.slice(0, overflow)) {
        board = removeStatus(board, oldSeat, id);
        replacedSeats.push(oldSeat);
      }
    }
  }

  const grantedAtTurn = opts.grantedAtTurn ?? board.turn;
  const instance: StatusInstance = {
    id,
    ...(opts.bySeat !== undefined ? { bySeat: opts.bySeat } : {}),
    ...(opts.sourceSkill !== undefined ? { sourceSkill: opts.sourceSkill } : {}),
    ...(grantedAtTurn !== undefined ? { grantedAtTurn } : {}),
  };

  return {
    board: withStatuses(board, seat, [...(board.statuses[seat] ?? []), instance]),
    granted: true,
    replacedSeats,
  };
}

/**
 * 赋予状态的便捷包装（只返回新 `Board`）。需要得知是否成功或顶替了谁时调用 `applyStatusGrant`。
 */
export const grantStatus = (b: Board, seat: number, id: StatusId, opts?: GrantStatusOptions): Board =>
  applyStatusGrant(b, seat, id, opts).board;

/** 移除指定状态；本来就没有则局面照旧。 */
export function removeStatus(b: Board, seat: number, id: StatusId): Board {
  const held = b.statuses[seat] ?? [];
  if (!held.some((s) => s.id === id)) return b;
  return withStatuses(b, seat, held.filter((s) => s.id !== id));
}

/**
 * 按 `STATUS_REGISTRY[entry.id].liftTriggers` 自动解除某座位上命中触发点的全部状态。
 */
export function liftStatusesOnTrigger(
  b: Board,
  seat: number,
  trigger: StatusLiftTrigger,
): LiftStatusesResult {
  const held = b.statuses[seat] ?? [];
  const lifted: StatusInstance[] = [];
  const remaining: StatusInstance[] = [];

  for (const entry of held) {
    if (STATUS_REGISTRY[entry.id].liftTriggers?.includes(trigger)) {
      lifted.push(entry);
    } else {
      remaining.push(entry);
    }
  }

  if (lifted.length === 0) return { board: b, lifted: [] };
  return { board: withStatuses(b, seat, remaining), lifted };
}

const withStatuses = (b: Board, seat: number, statuses: StatusInstance[]): Board => ({
  ...b,
  statuses: b.statuses.map((s, i) => (i === seat ? statuses : s)),
});
