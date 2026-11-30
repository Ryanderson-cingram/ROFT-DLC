import { DEFAULT_ENGINE_CONFIG } from "./config.ts";
import type { ColoredFace, EngineConfig } from "./config.ts";
import type { Card, Color, Face, RulePack } from "./types.ts";

/** 四色。`deck.ts` 只依赖 config.ts / types.ts，是叶子模块，不会跟任何业务模块成环。 */
export const COLORS: Color[] = ["R", "G", "B", "Y"];
const COLORED_FACES: readonly ColoredFace[] = [
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "+2", "skip", "rev",
];

/** 无色牌：变色 / +4（诸神包的毒、洗牌同样无色）。 */
export const isWild = (c: Card) => c.color === null;

/** U5：功能牌不能作为最后一张牌结束游戏，只有数字牌能打完获胜。 */
const NUMBER_FACES = new Set<Face>(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
// 正着列举数字面而不是反着排除功能面：宣言的牌面是客户端送上来的，反着排除会放行非法牌面。
export const isNumberCard = (c: { face: Face }) => NUMBER_FACES.has(c.face);

/**
 * 05 §3 的 172 张满编牌组（张数配比统一读自 `EngineConfig.deck`）。
 *
 * 「基础包」为 172 张减去毒 5 张、洗牌 3 张 = 164 张；「诸神包」包含全部 172 张。
 */
export function buildDeck(pack: RulePack, cfg: EngineConfig = DEFAULT_ENGINE_CONFIG): Card[] {
  const deck: Card[] = [];
  const push = (color: Color | null, face: Face, n: number) => {
    for (let i = 0; i < n; i++) deck.push({ id: `${color ?? "W"}${face}#${i}`, color, face });
  };
  for (const color of COLORS) {
    for (const face of COLORED_FACES) push(color, face, cfg.deck.perColor[face]);
  }
  push(null, "wild", cfg.deck.wilds.wild);
  push(null, "+4", cfg.deck.wilds["+4"]);
  if (pack === "gods") {
    push(null, "shuffle", cfg.deck.wilds.shuffle);
    push(null, "poison", cfg.deck.wilds.poison);
  }
  return deck;
}

/** Fisher-Yates。纯函数，返回新数组；随机源只来自注入的 `rng`。 */
export function shuffle<T>(items: T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
