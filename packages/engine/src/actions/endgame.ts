/**
 * 末牌收官判定与 U5 补摸（从 `play-cards.ts` 抽离的共享底层动作工具）。
 *
 * `play-cards.ts`、`shuffle-card.ts`、`runtime/stepper.ts` 共用这两条规则判定，
 * 抽离至此彻底切断 `shuffle-card.ts` → `play-cards.ts` 的反向依赖。
 */
import { DEFAULT_ENGINE_CONFIG } from "../config.ts";
import { commit, isNumberCard } from "../legal.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { resolveWinners } from "../skills/victory.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { finalCardCost, payFinalCard } from "./nightlord.ts";
import type { EngineConfig } from "../config.ts";
import type { SkillData } from "../skills/data.ts";
import type { ApplyResult, Board, Card, Ctx, EngineEvent, GameState } from "../types.ts";

/**
 * 末牌收官判定（U2 数字牌 / 司夜③ 的放宽）。收不了官 → null。
 *
 * **判定时点是「牌一离手」，排在这张牌自身的效果之前**（规则制定人 2026-08-01，原 06-Q59/Q61）：
 * 原话「如果盗标记够五个，可以打功能牌，**打出后无论选择什么都算胜利并结束**」。
 * 所以毒的摸 3、洗牌的三选一都不再结算，别人也**取消不掉**已经到手的胜利。
 *
 * 与之相对，01-U5 的**补摸 1 张**判在效果结算**之后**（见 `settleEmptyHand`）——
 * 两个判定时点不同，是两条独立的规则，别合并。
 */
export function settleWin(
  b: Board,
  seat: number,
  card: Card,
  data: SkillData = SKILL_DATA,
): { board: Board; events: EngineEvent[] } | null {
  if (b.hands[seat].length !== 0) return null;
  // U2/U5：默认只有数字牌能打完获胜
  if (isNumberCard(card)) return { board: b, events: [] };

  // 司夜♣3③：持够盗则末牌放宽（3 盗 → 功能牌，5 盗 → 变色牌，含毒与洗牌），
  // 自动扣盗收官（01-S16 / 06-Q11 / 06-Q57）
  const payment = finalCardCost(b, seat, card, data);
  if (!payment) return null;
  const { board, event } = payFinalCard(b, seat, payment);
  return { board, events: [event] };
}

/**
 * 终局唯一出口：经 `VICTORY_RESOLVERS` 解析完整胜者集合（含合纵/连横等共同胜利），
 * 清掉未结算惩罚链并进入 `finished`（`commit` 自动清空剩余结算栈）。
 */
export const finishGame = (
  state: GameState,
  board: Board,
  seat: number,
  events: EngineEvent[],
  data: SkillData = SKILL_DATA,
): ApplyResult => {
  const winners = resolveWinners(board, seat, data);
  return {
    state: commit(state, { ...board, punish: undefined, winner: winners[0], winners }, "finished"),
    events,
  };
};

/**
 * 01-U5：这张牌**自身的效果全部结算完**、手牌仍为 0 → 补摸 1 张，游戏继续。
 *
 * 判定时点是 2026-07-31 澄清的（原话「打完毒之后会摸三张，结束回合时手里仍然有牌所以不需要
 * 额外摸」）。收官判定**不在这里**——它排在牌面效果之前，见 `settleWin`。
 * 摸的这张不是惩罚（01-P1）。
 */
export function settleEmptyHand(
  b: Board,
  seat: number,
  ctx: Ctx,
  cfg: EngineConfig = DEFAULT_ENGINE_CONFIG,
): { board: Board; events: EngineEvent[] } {
  if (b.hands[seat].length !== 0) return { board: b, events: [] };
  // 01-S17b ④：打出的最后一张牌是非数字牌 → 这一张是**一定要摸**的，神授也免不掉
  const { board, drawn, reshuffledOrder } = drawCards(b, { kind: "rule", base: 1, seat, reason: "lastCard" }, ctx.rng, [], cfg);
  return {
    board: { ...board, hands: giveTo(board, seat, drawn) },
    events: drawEvents(seat, drawn, reshuffledOrder),
  };
}
