import type { Card, Color } from "@roft/engine";
import { cardLabel, colorLabel, faceLabel } from "@roft/engine";

// 牌名（红/蓝/停/变色…）住在引擎的 `label.ts`：牌桌、行动记录、AI 玩家的提示词
// 读同一份，不再各自抄。这里原样再导出，消费者的 import 路径不用动。
export { cardLabel, colorLabel, faceLabel };

// 设计稿的 .card 用 data-color / data-face 两个属性画牌面（tokens.css）。
const COLOR_CLASS: Record<Color, string> = { R: "red", B: "blue", Y: "yellow", G: "green" };

export const cardColorClass = (c: Card) => (c.color ? COLOR_CLASS[c.color] : "wild");
export const cardFaceLabel = (c: Card) => faceLabel(c.face);

export const COLORS: { value: Color; label: string }[] = (["R", "B", "Y", "G"] as Color[]).map(
  (value) => ({ value, label: colorLabel(value) }),
);

/** 牌面色 → CSS 变量。无色（开局还没定色）画一段发丝线的灰，别装作有颜色。 */
const COLOR_VAR: Record<Color, string> = {
  R: "var(--card-red)",
  B: "var(--card-blue)",
  Y: "var(--card-yellow)",
  G: "var(--card-green)",
};
export const colorSwatch = (c: Color | null | undefined) => (c ? COLOR_VAR[c] : "var(--edge)");

/**
 * 这个字符串是不是一个颜色码。`Board.chosen` 那个槽**既装色也装选项名**
 * （专精♥9 是亮出时定死的色，吟游♣5 是玩家选的歌），画徽之前得先分开。
 */
export const asColor = (v: string): Color | null => (v in COLOR_VAR ? (v as Color) : null);
/** 变色 / +4 提交前要先定色（契约把 chosenColor 挂在 playCards 上，不开服务端窗口）。 */
export const isWildCard = (c: Card) => c.color === null;
