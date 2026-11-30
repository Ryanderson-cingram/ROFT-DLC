import { resolveConfig } from "../config.ts";
import { buildDeck, shuffle } from "../deck.ts";
import { openDraft } from "./draft.ts";
import type { ApplyResult, Card, Ctx, EngineEvent, GameState } from "../types.ts";

/**
 * 开局：每人发 `cfg.handSize` 张（默认 7，S1b），翻开牌顶第一张作为起始牌，然后进抽选（S1；
 * S1c 手牌与技能先后不强制，这里先发牌后选技能）。
 * 起始牌翻到无色牌（变色 / +4）时压回牌堆底重翻，直到翻出四色牌为止——
 * 否则 `activeColor` 无从确定。
 */
export function startGame(state: GameState, ctx: Ctx): ApplyResult {
  if (state.phase !== "lobby") return { state, events: [], rejected: { reason: "not_in_lobby" } };
  const cfg = resolveConfig(state.config);
  const n = state.seats.length;
  if (n < cfg.seats.min || n > cfg.seats.max) return { state, events: [], rejected: { reason: "bad_seat_count" } };

  const rulePack = state.config?.rulePack ?? "base";
  const pile = shuffle(buildDeck(rulePack, cfg), ctx.rng);
  // 洗牌结果留档，重放读它而不是重新洗（调研 §4）。绝不能进 public。
  const shuffledOrder = pile.map((c) => c.id);
  const hands: Card[][] = [];
  for (let seat = 0; seat < n; seat++) hands.push(pile.splice(0, cfg.handSize));
  if (pile.length === 0 || !pile.some((c) => c.color !== null)) {
    return { state, events: [], rejected: { reason: "bad_deck_config" } };
  }
  while (pile[0].color === null) pile.push(pile.shift()!);
  const starter = pile.shift()!;

  const events: EngineEvent[] = [
    {
      type: "gameStarted",
      public: { seats: n, handSize: cfg.handSize, starter, firstSeat: 0, drawPile: pile.length },
      audit: { rulePack, shuffledOrder },
    },
    ...hands.map((cards, seat): EngineEvent => ({
      type: "handDealt",
      public: { seat, count: cards.length },
      private: { seat, payload: { cards } },
    })),
  ];
  const drafted = openDraft(state, {
    rulePack,
    drawPile: pile,
    playedPile: [starter],
    discardPile: [],
    hands,
    activeColor: starter.color,
    currentSeat: 0,
    direction: 1,
    saidUno: hands.map(() => false),
    unoThisTurn: hands.map(() => false),
    skills: hands.map(() => null),
    revealed: hands.map(() => false),
    activatedThisTurn: hands.map(() => false),
    marks: hands.map(() => ({})),
    statuses: hands.map(() => []),
    drawnPlayable: null,
  }, ctx, cfg);
  return { state: drafted.state, events: [...events, ...drafted.events] };
}
