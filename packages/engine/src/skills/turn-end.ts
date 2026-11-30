/**
 * 回合结束触发的被动（02 §3 的 `window: turn_end`）的显式行为谓词。
 *
 * 实际结算已注册在 `runtime/triggers.ts` 的 `TRIGGER_REGISTRY`（`turn_ended` 触发事件），
 * 本模块仅保留形状谓词 `grantsOnTurnEnd` 供形状守门测试与定义检视使用。
 */
import type { SkillEffect } from "./types.ts";

/** 回合末赋状态那条的显式行为：`turn_end_status_grant`。 */
export const grantsOnTurnEnd = (e: SkillEffect) => e.behavior === "turn_end_status_grant";
