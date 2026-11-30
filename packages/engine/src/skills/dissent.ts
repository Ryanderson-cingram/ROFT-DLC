/**
 * 异议♥8（04 ♥8 / 01-F3 / 02 §7 L2）。
 *
 * 两条各自独立，共用一个惩罚窗口：
 * - **①（整局一次）**：显式行为 `dissent_bounce`，反转方向并跳过自己，链原样反弹给上家。
 * - **②**：显式行为 `dissent_gain`（打出「转」获标记）与 `dissent_spend`（受罚吃下时弃 N 枚减摸）。
 *
 * 标记名统一从子效果定义的 `effect.mark` 读取，不在代码里硬编码。
 */
import { SKILL_DATA } from "./draw-passives.ts";
import { liveDef } from "./live.ts";
import { paramsOfEffect } from "./params.ts";
import { gainMarks, markCount, spendMarks } from "./primitives/marks.ts";
import type { SkillData } from "./draw-passives.ts";
import type { DrawModifier } from "./primitives/draw-modifier.ts";
import type { SkillEffect } from "./types.ts";
import type { Board, EngineEvent } from "../types.ts";

/** ① 在惩罚窗口里的那个响应选项。 */
export const DISSENT = "dissent";
/** ② 的弃异档位：`accept:2` = 吃下并弃 2 枚异。`accept` 本身 = 弃 0。 */
const ACCEPT_N = /^accept:(\d+)$/;
export const acceptDiscardCount = (choice: unknown): number =>
  typeof choice === "string" ? Number(ACCEPT_N.exec(choice)?.[1] ?? 0) : 0;
export const isAccept = (choice: unknown): boolean =>
  typeof choice === "string" && (choice === "accept" || ACCEPT_N.test(choice));

/** ①显式行为：`dissent_bounce`。 */
export const isDissentBounce = (x: SkillEffect) => x.behavior === "dissent_bounce";

/** ②前半显式行为：`dissent_gain`。 */
export const isDissentGain = (x: SkillEffect) => x.behavior === "dissent_gain";

/** ②后半（弃异）显式行为：`dissent_spend`。 */
export const isDissentDiscard = (e: SkillEffect) => e.behavior === "dissent_spend";

/**
 * ①此刻发得出来吗：查 `liveDef` 中的 `dissent_bounce`，再查 `once: once` 用掉没有。
 */
export function dissentEffect(b: Board, seat: number, data: SkillData = SKILL_DATA): SkillEffect | undefined {
  const def = liveDef(b, seat, data);
  const e = def?.effects?.find(isDissentBounce);
  // S15：一次性效果整局只发得出一次（S18c 的「重获则重置」到时候清 usedOnce 即可）
  return e && !(e.once === "once" && b.usedOnce?.[seat]?.[e.key]) ? e : undefined;
}

/** ②此刻手上有几枚对应标记可弃：没有这条效果、或一枚都没有 → 0。 */
export function dissentMarksAvailable(b: Board, seat: number, data: SkillData = SKILL_DATA): number {
  const e = discardEffect(b, seat, data);
  return e?.mark ? markCount(b, seat, e.mark) : 0;
}

/** 直接基于已定位的 `dissent_gain` 子效果结算获标记（供触发总线复用已采集的 `TriggerActor`，免重复 `liveDef`）。 */
export function gainDissentMarkFromEffect(
  b: Board,
  seat: number,
  effect: SkillEffect,
): { marks: Board["marks"]; events: EngineEvent[] } {
  if (!effect.mark) return { marks: b.marks, events: [] };
  const mark = effect.mark;
  const n = paramsOfEffect(effect).counts.marks;
  const cap = effect.mark_cap?.[mark];
  const gained = gainMarks(b, seat, mark, n, cap);
  return {
    marks: gained.marks,
    events: [{
      type: "marksGained",
      public: { seat, mark, n, total: markCount(gained, seat, mark) },
    }],
  };
}

/**
 * ②的前半：打出「转」获标记。由单张出牌路径在牌落地时调用；不是转、或这个人没有该效果 → 原样返回。
 */
export function gainDissentMark(
  b: Board,
  seat: number,
  face: string,
  data: SkillData = SKILL_DATA,
): { marks: Board["marks"]; events: EngineEvent[] } {
  const e = face === "rev"
    ? liveDef(b, seat, data)?.effects?.find(isDissentGain)
    : undefined;
  return e ? gainDissentMarkFromEffect(b, seat, e) : { marks: b.marks, events: [] };
}

/** ②的弃标记那一条：`dissent_spend`。 */
function discardEffect(b: Board, seat: number, data: SkillData) {
  return liveDef(b, seat, data)?.effects?.find(isDissentDiscard);
}

/**
 * 吃下惩罚时弃 `n` 枚标记：扣标记 + 给出那条 L2 修正（`values.L2` 是**每枚**的值）。
 */
export function payDissent(
  b: Board,
  seat: number,
  n: number,
  data: SkillData = SKILL_DATA,
): { board: Board; mods: DrawModifier[]; events: EngineEvent[] } | null {
  if (n === 0) return { board: b, mods: [], events: [] };
  const def = liveDef(b, seat, data);
  const e = def?.effects?.find(isDissentDiscard);
  if (!def || !e || !e.mark) return null;
  const mark = e.mark;
  const paid = spendMarks(b, seat, mark, n);
  if (!paid) return null;
  const per = paramsOfEffect(e).draw.L2 ?? 0;
  return {
    board: paid,
    mods: [{ layer: "L2", source: def.name, delta: per * n, seat }],
    events: [{
      type: "marksSpent",
      public: { seat, mark, n, total: markCount(paid, seat, mark) },
    }],
  };
}
