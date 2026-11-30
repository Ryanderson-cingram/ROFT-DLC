/**
 * 统一出牌合法性与定色限制查询管线。
 *
 * - `queryColorLock(b, seat, data)`：显式按优先级归约无色牌定色限制：
 *   `self_fixed`（专精♥9③） > `self_lock`（五彩状态） > `global_lock`（吟游♣5 行进曲）
 * - `queryCardPlayability(b, seat, c, data)`：统一归口基础合法性、状态限制（五彩）与专精色放宽
 * - `queryPlayability(b, seat, c, data)`：同时返回常规可打性与点数改写技能（精英♥3）信息
 */
import { isNumberCard, isWild } from "../deck.ts";
import { globalColorLock } from "../skills/bard.ts";
import { SKILL_DATA } from "../skills/draw-passives.ts";
import { liveDef } from "../skills/live.ts";
import { paramsOfEffect } from "../skills/params.ts";
import { overridesCardValue, valueOverrideFor } from "../skills/primitives/playability.ts";
import { hasStatus, RAINBOW } from "../skills/primitives/statuses.ts";
import { specialtyColor } from "../skills/specialty.ts";
import type { SkillData } from "../skills/draw-passives.ts";
import type { ValueOverride } from "../skills/primitives/playability.ts";
import type { Board, Card, Color, Face } from "../types.ts";

/** 无色牌定色限制的来源层级（优先级：`self_fixed` > `self_lock` > `global_lock`）。 */
export type ColorLockKind = "self_fixed" | "self_lock" | "global_lock";

export interface ColorLock {
  kind: ColorLockKind;
  color: Color;
}

export interface PlayabilityQuery {
  /** 常规单张出牌是否合法（含专精色放宽与五彩限制） */
  playable: boolean;
  /** 常规不可打时，通过点数改写（精英♥3）可跟上当前牌面的改写信息 */
  valueOverride: ValueOverride | null;
}

/**
 * U1/U3 单张出牌基础合法性：同色 / 同牌面 / 无色牌任意时候可打。
 * 跟色比的是 `activeColor` 而不是 `top.color`——打过变色牌后两者不同。
 * 牌面同理：并列♥4 打完后跟的是 `activeFace`，缺席才回落到堆顶那张的牌面。
 */
export function isPlayable(c: Card, top: Card, activeColor: Color | null, activeFace?: Face | null): boolean {
  return isWild(c) || c.color === activeColor || c.face === (activeFace ?? top.face);
}

/**
 * 显式按优先级归约无色牌定色限制：`self_fixed`（专精） > `self_lock`（五彩） > `global_lock`（行进曲）。
 * 返回 `null` 表示当前无定色限制（或开局翻出无色牌尚无跟色可守）。
 */
export function queryColorLock(b: Board, seat: number, data: SkillData = SKILL_DATA): ColorLock | null {
  // 1. self_fixed：专精♥9③，变色牌只能选你的专精色（比「维持当前跟色」更具体）
  const specialty = specialtyColor(b, seat, data);
  if (specialty) return { kind: "self_fixed", color: specialty };
  // 2. self_lock / 3. global_lock：维持当前跟色（开局无跟色时无色可守）
  if (b.activeColor !== null) {
    if (hasStatus(b, seat, RAINBOW)) return { kind: "self_lock", color: b.activeColor };
    if (globalColorLock(b, data)) return { kind: "global_lock", color: b.activeColor };
  }
  return null;
}

/**
 * **这个座位**此刻能不能常规打出这张牌 = 专精色放宽 + U1/U3 基础合法性 + 五彩状态限制。
 */
export function queryCardPlayability(b: Board, seat: number, c: Card, data: SkillData = SKILL_DATA): boolean {
  // 专精♥9②：当前跟色正好是**你的色**时，任意数字牌都打得出（04 ♥9）
  const specialty = specialtyColor(b, seat, data);
  if (isNumberCard(c) && specialty !== null && specialty === b.activeColor) return true;
  const top = b.playedPile[0];
  if (!isPlayable(c, top, b.activeColor, b.activeFace)) return false;
  // 五彩（03 §4）：不能打出「只是颜色相同」的牌；同牌面与无色牌照打
  if (hasStatus(b, seat, RAINBOW) && !isWild(c) && c.face !== (b.activeFace ?? top.face)) return false;
  return true;
}

/**
 * 完整单张出牌查询：同时回答常规可打性与点数改写可打性（精英♥3）。
 */
export function queryPlayability(b: Board, seat: number, c: Card, data: SkillData = SKILL_DATA): PlayabilityQuery {
  if (queryCardPlayability(b, seat, c, data)) {
    return { playable: true, valueOverride: null };
  }
  const topFace = b.activeFace ?? b.playedPile[0].face;
  const ov = valueOverrideFor(b, seat, c, data);
  return {
    playable: false,
    valueOverride: ov && String(ov.value) === topFace ? ov : null,
  };
}

/**
 * 整手单趟分区（`legalActions` 热路径）：把座位级不变量（专精色、五彩状态、精英点数改写）
 * 提到手牌循环之外，单次遍历 `b.hands[seat]` 同时产出常规可打与技能改点可打牌，
 * 避免每张牌重复执行 `liveDef` / `suppressionOf` / `hasStatus`。
 */
export function queryHandPlayability(
  b: Board,
  seat: number,
  data: SkillData = SKILL_DATA,
): { playable: Card[]; skillPlayable: Card[] } {
  const hand = b.hands[seat];
  const specialty = specialtyColor(b, seat, data);
  const specialtyMatchesActive = specialty !== null && specialty === b.activeColor;
  const rainbow = hasStatus(b, seat, RAINBOW);
  const top = b.playedPile[0];
  const topFace = b.activeFace ?? top.face;

  const boostEffect = hand.length > 1
    ? liveDef(b, seat, data, { mode: "active" })?.effects?.find(overridesCardValue)
    : undefined;
  const boostCounts = boostEffect ? paramsOfEffect(boostEffect).counts : null;

  const playable: Card[] = [];
  const skillPlayable: Card[] = [];
  for (const c of hand) {
    const canPlay =
      (specialtyMatchesActive && isNumberCard(c)) ||
      (isPlayable(c, top, b.activeColor, b.activeFace) &&
        (!rainbow || isWild(c) || c.face === topFace));
    if (canPlay) {
      playable.push(c);
    } else if (boostCounts && isNumberCard(c)) {
      const value = Number(c.face) + (boostCounts.card_value ?? 0);
      if ((boostCounts.max === undefined || value <= boostCounts.max) && String(value) === topFace) {
        skillPlayable.push(c);
      }
    }
  }
  return { playable, skillPlayable };
}
