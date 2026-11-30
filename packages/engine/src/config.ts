/**
 * 引擎统一规则配置（单一参数源）。
 *
 * 从前分散在 8+ 个文件里的基础规则常量（手牌数、座位数、窗口时限、洗牌上限、
 * 牌组配比、惩罚基数、毒牌摸数、骰子面数、UNO 罚摸与宽限）全部收敛于此。
 *
 * - 默认配置：`DEFAULT_ENGINE_CONFIG`（与 4.1 规则书逐项一致）
 * - 按房间覆写：在 `GameState.config.engine` 中传入局部字段，通过 `resolveConfig` 深合并生效
 */
import type { Face, RoomConfig } from "./types.ts";

/** 四色牌面（不含无色牌 wild / +4 / poison / shuffle）。 */
export type ColoredFace = Exclude<Face, "wild" | "+4" | "poison" | "shuffle">;

export interface EngineConfig {
  /** 允许开局的座位数范围（闭区间）。 */
  seats: { min: number; max: number };
  /** 开局每人初始手牌数（01-S1b）。 */
  handSize: number;
  /** 开局技能抽选配置（01-S1）。 */
  draft: {
    /** 每名玩家发几张候选技能。 */
    optionsPerSeat: number;
    /** 抽选窗口时限（毫秒）。 */
    windowMs: number;
  };
  /** 各类倒计时与宽限时限（毫秒）。 */
  timers: {
    /** 通用反应窗口时限（惩罚、劫营、接管、摸弃、结盟、交牌、洗牌取消、攒魂等）。 */
    defaultWindowMs: number;
    /** U7b：交回合后的补喊 UNO 宽限期。 */
    unoGraceMs: number;
  };
  /** 牌组构成与洗牌规则（05 §3 / 01-U8）。 */
  deck: {
    /** 整局最多将出牌堆（除顶）与弃牌堆洗回摸牌堆的次数；洗满后再见底判平局。 */
    maxReshuffles: number;
    /** 四色中每一种颜色的各牌面张数。 */
    perColor: Record<ColoredFace, number>;
    /** 无色牌张数（base 包仅含 wild 与 +4；gods 包额外加入 shuffle 与 poison）。 */
    wilds: { wild: number; "+4": number; shuffle: number; poison: number };
  };
  /** 牌面与基础规则固定摸牌数。 */
  cards: {
    /** P1：+2 / +4 的基础惩罚张数。 */
    punishDraw: { "+2": number; "+4": number };
    /** 05 §2b：打出毒牌时打出者自己摸几张。 */
    poisonDraw: number;
    /** U6：回合内喊 UNO 但交回合时手牌不是 1 张的虚喊罚摸张数。 */
    unoMiscallDraw: number;
    /** U7：抓漏喊 UNO 成立时目标罚摸张数。 */
    unoCatchDraw: number;
  };
  /** 01-R1：骰子各面点数（默认三面骰 0 / 1 / 2）。 */
  dice: {
    sides: readonly number[];
  };
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends readonly unknown[]
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  seats: { min: 3, max: 4 },
  handSize: 7,
  draft: { optionsPerSeat: 3, windowMs: 60_000 },
  timers: {
    defaultWindowMs: 30_000,
    unoGraceMs: 1_000,
  },
  deck: {
    maxReshuffles: 2,
    perColor: {
      "0": 2,
      "1": 3,
      "2": 3,
      "3": 3,
      "4": 3,
      "5": 3,
      "6": 3,
      "7": 3,
      "8": 3,
      "9": 3,
      "+2": 3,
      skip: 4,
      rev: 2,
    },
    wilds: { wild: 4, "+4": 8, shuffle: 3, poison: 5 },
  },
  cards: {
    punishDraw: { "+2": 2, "+4": 4 },
    poisonDraw: 3,
    unoMiscallDraw: 2,
    unoCatchDraw: 2,
  },
  dice: {
    sides: [0, 1, 2],
  },
};

function mergeDefined<T extends object>(base: T, patch?: Partial<T>): T {
  if (!patch) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/**
 * 解析当前房间生效的完整引擎配置：未传覆写时直接返回默认配置（零分配）；
 * 传入 `config.engine` 时逐层合并，忽略显式 `undefined`，未指定的字段自动回落到默认值。
 */
export function resolveConfig(roomConfig?: RoomConfig): EngineConfig {
  const o = roomConfig?.engine;
  if (!o) return DEFAULT_ENGINE_CONFIG;
  return {
    seats: mergeDefined(DEFAULT_ENGINE_CONFIG.seats, o.seats),
    handSize: o.handSize ?? DEFAULT_ENGINE_CONFIG.handSize,
    draft: mergeDefined(DEFAULT_ENGINE_CONFIG.draft, o.draft),
    timers: mergeDefined(DEFAULT_ENGINE_CONFIG.timers, o.timers),
    deck: {
      maxReshuffles: o.deck?.maxReshuffles ?? DEFAULT_ENGINE_CONFIG.deck.maxReshuffles,
      perColor: mergeDefined(DEFAULT_ENGINE_CONFIG.deck.perColor, o.deck?.perColor),
      wilds: mergeDefined(DEFAULT_ENGINE_CONFIG.deck.wilds, o.deck?.wilds),
    },
    cards: {
      punishDraw: mergeDefined(DEFAULT_ENGINE_CONFIG.cards.punishDraw, o.cards?.punishDraw),
      poisonDraw: o.cards?.poisonDraw ?? DEFAULT_ENGINE_CONFIG.cards.poisonDraw,
      unoMiscallDraw: o.cards?.unoMiscallDraw ?? DEFAULT_ENGINE_CONFIG.cards.unoMiscallDraw,
      unoCatchDraw: o.cards?.unoCatchDraw ?? DEFAULT_ENGINE_CONFIG.cards.unoCatchDraw,
    },
    dice: {
      sides: o.dice?.sides && o.dice.sides.length > 0 ? o.dice.sides : DEFAULT_ENGINE_CONFIG.dice.sides,
    },
  };
}
