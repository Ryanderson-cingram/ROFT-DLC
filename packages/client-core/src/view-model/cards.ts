import type { Card, Color, Face } from "@roft/engine";
import { cardLabel, colorLabel, faceLabel } from "@roft/engine";

export { cardLabel, colorLabel, faceLabel };

const COLOR_CLASS: Record<Color, string> = { R: "red", B: "blue", Y: "yellow", G: "green" };

export const cardColorClass = (c: Card): "red" | "blue" | "yellow" | "green" | "wild" =>
  c.color ? (COLOR_CLASS[c.color] as "red" | "blue" | "yellow" | "green") : "wild";

export const cardFaceLabel = (c: Card): string => faceLabel(c.face);

export const COLORS: readonly { value: Color; label: string }[] = (["R", "B", "Y", "G"] as Color[]).map(
  (value) => ({ value, label: colorLabel(value) }),
);

const COLOR_VAR: Record<Color, string> = {
  R: "var(--card-r)",
  B: "var(--card-b)",
  Y: "var(--card-y)",
  G: "var(--card-g)",
};

export const colorSwatch = (c: Color | null | undefined): string => (c ? COLOR_VAR[c] : "var(--card-w)");

/** 判断字符串是否为牌面颜色码（区分专精定色与吟游歌声名）。 */
export const asColor = (v: string): Color | null => (v in COLOR_VAR ? (v as Color) : null);

/** 无色牌（变色 / +4 / 洗牌 / 毒）在提交前需要先定色。 */
export const isWildCard = (c: Card): boolean => c.color === null;

/** 影歌①可宣言的牌面清单：四色 × 数字 1–9（不含 0 与功能牌）。 */
export const DECLARABLE_CARDS: readonly Card[] = (["R", "B", "Y", "G"] as Color[]).flatMap((color) =>
  (["1", "2", "3", "4", "5", "6", "7", "8", "9"] as Face[]).map((face) => ({
    id: `decl:${color}${face}`,
    color,
    face,
  })),
);

// ────────────────────────────────────── 手牌恒定排序与增量变化

const COLORED_TAIL: readonly Face[] = ["skip", "rev", "+2"];
const WILD_ORDER: readonly Face[] = ["wild", "+4", "shuffle", "poison"];

const at = (order: readonly Face[], f: Face): number => {
  const idx = order.indexOf(f);
  return idx < 0 ? order.length : idx;
};

const cardRank = (c: Card): number => {
  if (c.color === null) return 1000 + at(WILD_ORDER, c.face);
  const group = COLORS.findIndex((x) => x.value === c.color);
  const face = /^[0-9]$/.test(c.face) ? Number(c.face) : 10 + at(COLORED_TAIL, c.face);
  return group * 100 + face;
};

/**
 * 客户端恒定手牌排序（红→蓝→黄→绿；数字 0→9；停/转/+2；无色变色/+4/洗牌/毒）。
 * 返回新数组，稳定排序，不修改引擎快照。
 */
export const sortHand = (cards: readonly Card[]): Card[] => [...cards].sort((a, b) => cardRank(a) - cardRank(b));

export interface HandDelta {
  /** 本帧新进入手牌的牌 id（用于摸牌入场动效） */
  addedIds: string[];
  /** 本帧离开手牌的牌 id（用于出牌/弃牌离场动效） */
  removedIds: string[];
}

/** 计算前后两帧手牌的增量（供 Web 与 Taro 4 统一触发摸牌/出牌动效）。 */
export function diffHand(prev: readonly Card[], next: readonly Card[]): HandDelta {
  const prevSet = new Set(prev.map((c) => c.id));
  const nextSet = new Set(next.map((c) => c.id));
  const addedIds: string[] = [];
  const removedIds: string[] = [];
  for (const c of next) {
    if (!prevSet.has(c.id)) addedIds.push(c.id);
  }
  for (const c of prev) {
    if (!nextSet.has(c.id)) removedIds.push(c.id);
  }
  return { addedIds, removedIds };
}
