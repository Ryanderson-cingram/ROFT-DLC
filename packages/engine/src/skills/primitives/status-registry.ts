/**
 * 状态元数据注册表（03-glossary.md §4）。
 *
 * 集中声明全部状态的静态规则元数据：
 * - `expiry`：默认生命周期语义
 * - `exclusiveGroup`：互斥组（如五彩 / 心盲 / 恋战属于 `"negative_trio"`）
 * - `stackable`：是否允许叠加多层（03 §4：全部不可叠层）
 * - `blockedByStatuses`：状态间免疫（如恋战被领域免疫）
 * - `suppressesSkills`：是否触发技能压制层（如封印）
 * - `maxTargetsPerSource`：同一施加者同时可维持的最大目标数（如血棘封印 1，新封自动顶替旧目标）
 * - `liftTriggers`：自动解除触发时机（如封印在链首发起惩罚时解除）
 */

export type StatusId = "五彩" | "心盲" | "恋战" | "领域" | "同命" | "封印";

export type StatusExpiry = "permanent" | "turn_end" | "on_punish_initiated" | "after_play";

export type StatusLiftTrigger = "on_punish_initiated" | "on_turn_end" | "on_play";

export type StatusExclusiveGroup = "negative_trio";

export interface StatusInstance {
  id: StatusId;
  /** 施加者座位号（用于同源目标上限与 `sealedBy` 投影派生） */
  bySeat?: number;
  /** 施加该状态的来源技能 id */
  sourceSkill?: string;
  /** 赋予时的回合序号（`Board.turn`） */
  grantedAtTurn?: number;
}

export interface StatusSpec {
  readonly id: StatusId;
  readonly expiry: StatusExpiry;
  readonly stackable: boolean;
  readonly exclusiveGroup?: StatusExclusiveGroup;
  readonly blockedByStatuses?: readonly StatusId[];
  readonly suppressesSkills?: boolean;
  readonly maxTargetsPerSource?: number;
  readonly liftTriggers?: readonly StatusLiftTrigger[];
}

export const STATUS_REGISTRY: Readonly<Record<StatusId, StatusSpec>> = {
  五彩: {
    id: "五彩",
    expiry: "permanent",
    exclusiveGroup: "negative_trio",
    stackable: false,
  },
  心盲: {
    id: "心盲",
    expiry: "permanent",
    exclusiveGroup: "negative_trio",
    stackable: false,
  },
  恋战: {
    id: "恋战",
    expiry: "permanent",
    exclusiveGroup: "negative_trio",
    stackable: false,
    blockedByStatuses: ["领域"],
  },
  领域: {
    id: "领域",
    expiry: "permanent",
    stackable: false,
  },
  同命: {
    id: "同命",
    expiry: "permanent",
    stackable: false,
  },
  封印: {
    id: "封印",
    expiry: "on_punish_initiated",
    stackable: false,
    suppressesSkills: true,
    maxTargetsPerSource: 1,
    liftTriggers: ["on_punish_initiated"],
  },
};

export const STATUS_IDS = Object.keys(STATUS_REGISTRY) as readonly StatusId[];

export function isStatusId(value: string): value is StatusId {
  return Object.prototype.hasOwnProperty.call(STATUS_REGISTRY, value);
}
