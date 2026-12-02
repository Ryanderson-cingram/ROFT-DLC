/**
 * 专精♥9（04 ♥9 / 06-Q67 / 06-Q68）。
 *
 * 卡面四条，**四个落点全是已有的单一判定点**，这个文件只提供「他的色是什么」与
 * 「这条链他要摸几张」两个判据：
 *
 * | 卡面 | 落点 |
 * |---|---|
 * | 亮出时底牌定色 | 亮出钩子 → `Board.chosen`（与吟游的歌声共用那个槽） |
 * | 该色 +2 打得出但你不摸 | `punishBase`（喂给 L0 的那个数）→ `punish.ts::settle` |
 * | 当前色 = 你的色 → 可打任意数字 | `legal.ts::playableFor` |
 * | 变色只能选你的色 | `legal.ts::requiredColor` |
 * | 免疫五彩 | 数据里的 `immune` → `canGrantStatus` |
 *
 * 06-Q68 的两条推论都在 `punishBase` 里：**逐段**过滤（段里已含强袭倍率）、
 * **链上贡献一张不减**（下家照吃满）——过滤只发生在**受罚侧读它的那一刻**。
 */
import { liveDef } from "./live.ts";
import { SKILL_DATA } from "./draw-passives.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillEffect } from "./types.ts";
import type { Board, Card, Color, PunishChain } from "../types.ts";

/**
 * `seat` 的专精色（没有则 undefined；V3 亮出、P9 封印由 `liveDef` 判）。
 * 按显式行为 `specialty_color` 查找，定下来的色存在 `Board.chosen[def.id]` 里。
 */
export function specialtyColor(b: Board, seat: number, data: SkillData = SKILL_DATA): Color | undefined {
  const def = liveDef(b, seat, data);
  if (!def || !(def.effects ?? []).some(definesColorAtReveal)) return undefined;
  return b.chosen?.[def.id]?.seat === seat ? (b.chosen[def.id].key as Color) : undefined;
}

/** 专精♥9 亮出定色的显式行为：`specialty_color`。 */
export const definesColorAtReveal = (e: Pick<SkillEffect, "behavior">) => e.behavior === "specialty_color";

/**
 * 亮出那一刻翻看的底牌：**摸牌堆最底下那张牌**（06-Q72 方案 A）。
 * - 若有色（`card.color !== null`），其颜色直接成为专精色；
 * - 若无色（变色 / +4 / 毒 / 洗牌，或摸牌堆已空），由亮出者经通用 `chooseColor` 窗口自选任意一色。
 */
export const bottomCard = (b: Board): Card | undefined => b.drawPile[b.drawPile.length - 1];

/** 摸牌堆最底牌的颜色；底牌为无色牌或牌堆空时返回 undefined（触发自选颜色窗口）。 */
export const colorFromBottom = (b: Board): Color | undefined => bottomCard(b)?.color ?? undefined;

/**
 * 这条惩罚链**这个受罚者**要按几张摸（06-Q67/Q68）。
 *
 * `base` = Σ 不被他的专精色免掉的段贡献（段里已含强袭倍率）；
 * `skip` = 全免（过滤掉了东西且剩 0）→ **整个摸牌事件跳过**，不是「摸 0 张」——
 * 后者会被 L4/L5 抬回来（同狂欢和4 / 06-Q27 的口径）。
 *
 * **+4 不适用**：它是无色牌，没有「该色」可谈（Q67）。
 */
export function punishBase(
  b: Board,
  seat: number,
  chain: PunishChain,
  data: SkillData = SKILL_DATA,
): { base: number; skip: boolean } {
  const color = specialtyColor(b, seat, data);
  if (!color) return { base: chain.total, skip: false };
  const kept = chain.segments.filter((s) => !(s.face === "+2" && s.color === color));
  const base = kept.reduce((n, s) => n + s.draw, 0);
  return { base, skip: kept.length < chain.segments.length && base === 0 };
}
