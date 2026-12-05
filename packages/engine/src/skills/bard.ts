/**
 * 吟游♣5 的歌声（04 ♣5 / 01-S20 / 06-Q62–Q66）。
 *
 * 2026-12-05 通用化修订：开唱/换歌条件不再按牌河顶牌是否为 +2/+4 做特判，
 * 完全遵循引擎统一的自由态与压制层规则（`suppressionOf`：非惩罚回合、未被血棘封印，
 * 且处于己方 `turnStart` 阶段、无挂起反应窗口）。
 *
 * 四支歌声（战争序 ×2 惩罚 / 樱时雨 惩罚恒为 1 / 活泼板 所有摸牌 +1 / 行进曲 变色牌不改色）
 * 在数据里是**①的四个选项**（`option_of: 1`），所以这个文件里没有一支歌声的名字：
 *
 * - **选哪支**：发动①并报那支的 key，走 `activateSkill` 那条脊梁（V7 的额度由它记，01-S20）
 * - **生效**：只有「当前选中的那一支」算数——通用的选项闸门在 `live.ts::liveDef`，不认技能 id；
 *   行进曲不改摸牌数，由 `legal.ts::colorLocked` 与五彩共用一条判定
 * - **全场生效**（06-Q62）：四支都标 `targeting: global`，采集口径因此不是「收自己的」
 * - **封印**（06-Q65）：只压制、不清值——采集器本来就跳过被封印者的定义，
 *   `Board.chosen` 那个值原样留着，解封即回到原来那一支
 * - **后唱覆盖先唱**（06-Q66）：`Board.chosen` 按**技能 id** 存一份，技能全场唯一 ⇒ 只有一支
 */
import { liveDef } from "./live.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillEffect } from "./types.ts";
import type { Board } from "../types.ts";

/** 记下选中的那一支（后选覆盖先选）。 */
export const chooseOption = (b: Board, skillId: string, key: string, seat: number): Board => ({
  ...b,
  chosen: { ...b.chosen, [skillId]: { key, seat } },
});

/** 行进曲那条的显式行为：`global_color_lock`。 */
export const locksColorGlobally = (e: SkillEffect) => e.behavior === "global_color_lock";

/**
 * 全场是否有一支**已生效**的歌声在改写「变色牌能不能改色」（行进曲）。
 * V3 没亮出不算数、被封印期间失效（06-Q65：值留着，只是读不到）、没选中不算——三条都在 `liveDef`。
 * 按定义找：`modifies` 含 `color_rule` 且 `targeting: global` 的那条选项（`locksColorGlobally`）。
 */
export const globalColorLock = (b: Board, data: SkillData): boolean =>
  b.skills.some((_id, seat) => !!liveDef(b, seat, data)?.effects?.some(locksColorGlobally));
