/**
 * 通用终局胜利解析器注册表（Victory Resolver Registry）。
 *
 * 取代在 `endgame.ts` 或 UI 里硬编码「合纵/连横」「主神/神官」等技能 ID：
 * - 所有改写终局胜者集合的技能在知识库声明 `modifies: [victory_rule]` + 显式 `behavior`；
 * - 终局唯一出口 `actions/endgame.ts::finishGame` 调用 `resolveWinners`，
 *   扫描全场经 `liveDef` 放行（已亮出且未被封印）的 `victory_rule` 效果并按 `VICTORY_RESOLVERS[behavior]` 解析；
 * - 自动遵循引擎统一压制层（例如合纵/连横受血棘双封压制，未结盟或任一方被封时仅主胜者单胜）。
 */
import { allyOf } from "./alliance.ts";
import { SKILL_DATA } from "./data.ts";
import { liveDef } from "./live.ts";
import type { SkillData } from "./data.ts";
import type { SkillBehavior, SkillEffect } from "./types.ts";
import type { Board } from "../types.ts";

export type VictoryResolver = (
  board: Board,
  ownerSeat: number,
  primaryWinner: number,
  effect: SkillEffect,
  data: SkillData,
) => readonly number[];

const modifiesVictoryRule = (e: SkillEffect): boolean =>
  Boolean(e.modifies?.includes("victory_rule"));

/**
 * 显式胜利规则解析表（按 `SkillBehavior` 分派，零硬编码技能 ID）。
 * 新增共同胜利/胜利改写技能（如未来飞升主神与神官同胜）只需在此登记一条。
 */
export const VICTORY_RESOLVERS: Partial<Record<SkillBehavior, VictoryResolver>> = {
  /** 合纵♠5 / 连横♠6 ①c：已结盟且双方均未被血棘封印（由 `liveDef` + `allyOf` 统一兜底）时，任一方胜则双方同胜。 */
  alliance_co_win: (board, ownerSeat, primaryWinner, _effect, data) => {
    if (ownerSeat !== primaryWinner) return [];
    const ally = allyOf(board, primaryWinner, data);
    return ally === undefined ? [] : [ally];
  },
};

/**
 * 通用终局胜者集合解析管线：
 * 首位恒为 `primaryWinner`（打完手牌者），其余共胜座位按座位扫描顺序去重追加。
 */
export function resolveWinners(
  board: Board,
  primaryWinner: number,
  data: SkillData = SKILL_DATA,
): number[] {
  const winners: number[] = [primaryWinner];
  const seen = new Set<number>([primaryWinner]);
  const seatCount = board.hands.length;

  for (let ownerSeat = 0; ownerSeat < seatCount; ownerSeat++) {
    const def = liveDef(board, ownerSeat, data);
    if (!def?.effects) continue;
    for (const effect of def.effects) {
      if (!modifiesVictoryRule(effect) || !effect.behavior) continue;
      const resolver = VICTORY_RESOLVERS[effect.behavior];
      if (!resolver) continue;
      for (const seat of resolver(board, ownerSeat, primaryWinner, effect, data)) {
        if (seat >= 0 && seat < seatCount && !seen.has(seat)) {
          seen.add(seat);
          winners.push(seat);
        }
      }
    }
  }
  return winners;
}

/** 统一兼容读取胜者列表：优先 `winners`，老快照/老事件自动回退单人 `winner`。 */
export function winnersOf(
  source: { winner?: number; winners?: readonly number[] } | null | undefined,
): number[] {
  if (!source) return [];
  if (Array.isArray(source.winners) && source.winners.length > 0) {
    return [...source.winners];
  }
  return typeof source.winner === "number" ? [source.winner] : [];
}
