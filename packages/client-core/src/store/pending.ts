import type { Action, Card, ClientSnapshot, Color, Face, ShuffleChoice, SkillBehavior } from "@roft/engine";
import { isWildCard } from "../view-model/cards.ts";
import { drawDiscardPicksOf, handOverContextOf } from "../view-model/legal.ts";
import { discardCostOf, needsDeclaration } from "../view-model/skills.ts";
import type { PendingInput } from "./types.ts";

export type IntentResolution =
  | { kind: "submit"; action: Action }
  | { kind: "pending"; next: PendingInput }
  | { kind: "noop" };

/**
 * 统一处理「打出一张或多张牌」：
 * - 洗牌牌未选卡面模式 → 进入 `shuffleMode`；
 * - 无色牌单张或并列 4 张同数 → 进入 `color`；
 * - 其余直接组装完整 `playCards` 提交（使用新版 `mode` / `modifiers` 字段）。
 */
export function preparePlayCards(
  snapshot: ClientSnapshot,
  cards: Card[],
  opts: { mode?: ShuffleChoice; modifiers?: SkillBehavior[] } = {},
): IntentResolution {
  if (cards.length === 0) return { kind: "noop" };
  const cleanMods = opts.modifiers && opts.modifiers.length > 0 ? opts.modifiers : undefined;

  if (cards.length === 1 && cards[0].face === "shuffle" && !opts.mode) {
    return {
      kind: "pending",
      next: { kind: "shuffleMode", cards, ...(cleanMods ? { modifiers: cleanMods } : {}) },
    };
  }
  if (cards.length === 4 || (cards.length === 1 && isWildCard(cards[0]))) {
    return {
      kind: "pending",
      next: {
        kind: "color",
        cards,
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(cleanMods ? { modifiers: cleanMods } : {}),
      },
    };
  }
  return {
    kind: "submit",
    action: {
      type: "playCards",
      seat: snapshot.youSeat,
      cardIds: cards.map((c) => c.id),
      ...(opts.mode ? { mode: opts.mode } : {}),
      ...(cleanMods ? { modifiers: cleanMods } : {}),
    },
  };
}

/**
 * 统一路由任意来自手牌 / 命令坞 / 技能弹窗的 `Action`：
 * 需要客户端补输入（定色 / 洗牌卡面 / 弃代价牌 / 宣言）的自动转成 `PendingInput`，其余直接提交。
 */
export function prepareActionIntent(snapshot: ClientSnapshot, action: Action): IntentResolution {
  if (action.type === "playCards") {
    const cards = action.cardIds
      .map((id) => snapshot.yourHand.find((c) => c.id === id))
      .filter((c): c is Card => c !== undefined);
    if (cards.length !== action.cardIds.length) return { kind: "noop" };
    if (action.chosenColor !== undefined) {
      return { kind: "submit", action };
    }
    return preparePlayCards(snapshot, cards, {
      mode: action.mode,
      modifiers: action.modifiers,
    });
  }

  if (action.type === "respond" && action.choice === "cancel" && action.chosenColor === undefined) {
    return { kind: "pending", next: { kind: "cancelColor", action } };
  }

  if (action.type === "activateSkill") {
    const skillId = snapshot.players.find((p) => p.seat === snapshot.youSeat)?.skillId ?? null;
    const discard = discardCostOf(skillId, action.effectKey);
    if (discard > 0 && (!action.cardIds || action.cardIds.length < discard)) {
      return {
        kind: "pending",
        next: { kind: "pickDiscardCost", effectKey: action.effectKey, required: discard, picked: [] },
      };
    }
    if (needsDeclaration(skillId, action.effectKey) && !action.declared) {
      return { kind: "pending", next: { kind: "declare", effectKey: action.effectKey } };
    }
  }

  return { kind: "submit", action };
}

/** 进入多选牌模式（自动识别当前是摸 N 弃 N、近卫交牌还是并列多打）。 */
export function createPickManyPending(snapshot: ClientSnapshot): PendingInput | null {
  const w = snapshot.activeWindow;
  if (w?.type === "drawDiscard" && w.actors.includes(snapshot.youSeat)) {
    const picks = drawDiscardPicksOf(snapshot) ?? 1;
    return { kind: "pickMany", purpose: "drawDiscard", picked: [], min: picks, max: picks };
  }
  if (w?.type === "handOver" && w.actors.includes(snapshot.youSeat)) {
    const ho = handOverContextOf(snapshot);
    const max = ho?.max ?? 1;
    return { kind: "pickMany", purpose: "handOver", picked: [], min: 1, max };
  }
  if (snapshot.canPlayMultiple && !w && snapshot.currentSeat === snapshot.youSeat) {
    return { kind: "pickMany", purpose: "parallel", picked: [], min: 2, max: 6 };
  }
  return null;
}

export function resolvePendingShuffleMode(
  snapshot: ClientSnapshot,
  pending: Extract<PendingInput, { kind: "shuffleMode" }>,
  mode: ShuffleChoice,
): IntentResolution {
  return preparePlayCards(snapshot, pending.cards, { mode, modifiers: pending.modifiers });
}

export function resolvePendingColor(
  snapshot: ClientSnapshot,
  pending: Extract<PendingInput, { kind: "color" | "cancelColor" }>,
  chosenColor: Color,
): IntentResolution {
  if (pending.kind === "cancelColor") {
    return { kind: "submit", action: { ...pending.action, chosenColor } };
  }
  return {
    kind: "submit",
    action: {
      type: "playCards",
      seat: snapshot.youSeat,
      cardIds: pending.cards.map((c) => c.id),
      chosenColor,
      ...(pending.mode ? { mode: pending.mode } : {}),
      ...(pending.modifiers ? { modifiers: pending.modifiers } : {}),
    },
  };
}

export function resolvePendingDeclare(
  snapshot: ClientSnapshot,
  pending: Extract<PendingInput, { kind: "declare" }>,
  color: Color,
  face: Face,
): IntentResolution {
  return {
    kind: "submit",
    action: {
      type: "activateSkill",
      seat: snapshot.youSeat,
      effectKey: pending.effectKey,
      declared: { color, face },
    },
  };
}

/** 在 `pickDiscardCost` 或 `pickMany` 状态下点选手牌（弃 1 张代价时点中即刻提交）。 */
export function togglePendingCard(
  snapshot: ClientSnapshot,
  pending: Extract<PendingInput, { kind: "pickDiscardCost" | "pickMany" }>,
  cardId: string,
): IntentResolution {
  if (pending.kind === "pickDiscardCost") {
    const exists = pending.picked.includes(cardId);
    const nextPicked = exists
      ? pending.picked.filter((id) => id !== cardId)
      : [...pending.picked, cardId].slice(0, pending.required);
    if (nextPicked.length === pending.required) {
      return {
        kind: "submit",
        action: {
          type: "activateSkill",
          seat: snapshot.youSeat,
          effectKey: pending.effectKey,
          cardIds: nextPicked,
        },
      };
    }
    return { kind: "pending", next: { ...pending, picked: nextPicked } };
  }

  const exists = pending.picked.includes(cardId);
  const nextPicked = exists
    ? pending.picked.filter((id) => id !== cardId)
    : pending.picked.length >= pending.max
      ? pending.picked
      : [...pending.picked, cardId];
  return { kind: "pending", next: { ...pending, picked: nextPicked } };
}

/** 确认 `pickMany` 多选结果并组装动作（并列 4 张同数会自动落入定色态）。 */
export function confirmPickMany(
  snapshot: ClientSnapshot,
  pending: Extract<PendingInput, { kind: "pickMany" }>,
): IntentResolution {
  if (pending.picked.length < pending.min || pending.picked.length > pending.max) {
    return { kind: "noop" };
  }

  if (pending.purpose === "parallel") {
    const cards = pending.picked
      .map((id) => snapshot.yourHand.find((c) => c.id === id))
      .filter((c): c is Card => c !== undefined);
    return preparePlayCards(snapshot, cards);
  }

  const w = snapshot.activeWindow;
  if (!w) return { kind: "noop" };
  if (pending.purpose === "drawDiscard" && w.type === "drawDiscard") {
    return {
      kind: "submit",
      action: {
        type: "respond",
        seat: snapshot.youSeat,
        windowId: w.id,
        choice: "discard",
        cardIds: pending.picked,
      },
    };
  }
  if (pending.purpose === "handOver" && w.type === "handOver") {
    return {
      kind: "submit",
      action: {
        type: "respond",
        seat: snapshot.youSeat,
        windowId: w.id,
        choice: "give",
        cardIds: pending.picked,
      },
    };
  }
  return { kind: "noop" };
}
