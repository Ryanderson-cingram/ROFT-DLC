import type { Card, Color, StatusId } from "@roft/engine";
import type { ClientEvent } from "@roft/protocol";

/**
 * 统一跨端动效原语（Web CSS / Taro 4 共享的事件驱动演出契约）。
 *
 * 长连接 `room.update` 附带本步的 `ClientEvent[]`，经 `planEventCues` 规划为
 * 语义化 `EventCue` 队列；UI 层（无论 Web 还是小程序）只负责消费这些 Cue 播动画，
 * 并在动画完成或超时后调用 `ackCue(id)` 推进下一条。
 */
export type EventCue =
  | {
      id: string;
      seq: number;
      kind: "card_play";
      seat: number;
      cards: Card[];
      chosenColor?: Color;
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "card_draw";
      seat: number;
      count: number;
      /** 只有本座位摸牌时才附带牌面明细，便于手牌入场翻面演出。 */
      cards?: Card[];
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "card_discard";
      seat: number;
      /** 02 §5：弃牌堆全公开，附带全部弃置牌面供飞入弃牌堆与堆顶落地动画复用。 */
      cards: Card[];
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "punish_pulse";
      actors: number[];
      total: number;
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      roomVersion: number;
      kind: "dice_roll";
      seat: number;
      values: number[];
      reason: string;
      skillId?: string;
      sides?: readonly number[];
      isTakeover: boolean;
      target?: number;
      durationMs: number;
      blocking: true;
    }
  | {
      id: string;
      seq: number;
      kind: "skill_reveal";
      seat: number;
      skillId: string;
      durationMs: number;
      blocking: true;
    }
  | {
      id: string;
      seq: number;
      kind: "skill_activate";
      seat: number;
      skillId: string;
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "status_change";
      seat: number;
      status: StatusId;
      action: "grant" | "lift";
      bySeat?: number;
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "uno_alert";
      seat: number;
      variant: "called" | "caught" | "miscalled";
      target?: number;
      durationMs: number;
      blocking: false;
    }
  | {
      id: string;
      seq: number;
      kind: "hands_shuffle";
      seat: number;
      durationMs: number;
      blocking: true;
    }
  | {
      id: string;
      seq: number;
      kind: "game_over";
      winner?: number;
      winners?: readonly number[];
      durationMs: number;
      blocking: true;
    };

/** 默认动效时长基准（毫秒），作为 Web 与小程序演出队列的单一时长权威源。 */
export const CUE_DURATIONS = {
  cardPlay: 280,
  cardDraw: 280,
  cardDiscard: 360,
  punishPulse: 320,
  diceRoll: 1450,
  skillReveal: 1050,
  skillActivate: 900,
  statusChange: 950,
  unoAlert: 1050,
  handsShuffle: 1050,
  gameOver: 800,
} as const;

/** 将单批 `room.update` 事件规划为跨端动效 Cue 列表。 */
export function planEventCues(events: readonly ClientEvent[], youSeat: number): EventCue[] {
  const cues: EventCue[] = [];
  for (const ev of events) {
    const p = ev.public;
    const id = `cue:${ev.roomVersion}:${ev.seq}:${ev.type}`;

    switch (ev.type) {
      case "cardPlayed": {
        const cards = Array.isArray(p.cards) ? (p.cards as Card[]) : p.card ? [p.card as Card] : [];
        cues.push({
          id,
          seq: ev.seq,
          kind: "card_play",
          seat: Number(p.seat ?? 0),
          cards,
          ...(typeof p.chosenColor === "string" ? { chosenColor: p.chosenColor as Color } : {}),
          durationMs: CUE_DURATIONS.cardPlay,
          blocking: false,
        });
        break;
      }
      case "cardsDrawn": {
        const seat = Number(p.seat ?? 0);
        const count = Number(p.count ?? 0);
        if (count <= 0) break;
        const privCards =
          seat === youSeat && Array.isArray(ev.private?.cards) ? (ev.private.cards as Card[]) : undefined;
        cues.push({
          id,
          seq: ev.seq,
          kind: "card_draw",
          seat,
          count,
          ...(privCards ? { cards: privCards } : {}),
          durationMs: CUE_DURATIONS.cardDraw,
          blocking: false,
        });
        break;
      }
      case "cardsDiscarded": {
        const cards = Array.isArray(p.cards) ? (p.cards as Card[]) : [];
        if (cards.length === 0) break;
        cues.push({
          id,
          seq: ev.seq,
          kind: "card_discard",
          seat: Number(p.seat ?? 0),
          cards,
          durationMs: CUE_DURATIONS.cardDiscard,
          blocking: false,
        });
        break;
      }
      case "punishWindowOpened": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "punish_pulse",
          actors: Array.isArray(p.actors) ? (p.actors as number[]) : [],
          total: Number(p.total ?? 0),
          durationMs: CUE_DURATIONS.punishPulse,
          blocking: false,
        });
        break;
      }
      case "diceRolled": {
        const reason = String(p.reason ?? "");
        const sides = Array.isArray(p.sides)
          ? (p.sides as unknown[]).filter((x): x is number => typeof x === "number")
          : undefined;
        cues.push({
          id,
          seq: ev.seq,
          roomVersion: ev.roomVersion,
          kind: "dice_roll",
          seat: Number(p.seat ?? 0),
          values: Array.isArray(p.values) ? (p.values as number[]) : [],
          reason,
          ...(typeof p.skillId === "string" && p.skillId ? { skillId: p.skillId } : {}),
          ...(sides && sides.length > 0 ? { sides } : {}),
          isTakeover: reason.endsWith("-takeover"),
          ...(typeof p.target === "number" ? { target: p.target } : {}),
          durationMs: CUE_DURATIONS.diceRoll,
          blocking: true,
        });
        break;
      }
      case "skillRevealed": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "skill_reveal",
          seat: Number(p.seat ?? 0),
          skillId: String(p.skillId ?? ""),
          durationMs: CUE_DURATIONS.skillReveal,
          blocking: true,
        });
        break;
      }
      case "skillActivated": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "skill_activate",
          seat: Number(p.seat ?? 0),
          skillId: String(p.skillId ?? ""),
          durationMs: CUE_DURATIONS.skillActivate,
          blocking: false,
        });
        break;
      }
      case "statusGranted": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "status_change",
          seat: Number(p.seat ?? 0),
          status: p.status as StatusId,
          action: "grant",
          durationMs: CUE_DURATIONS.statusChange,
          blocking: false,
        });
        break;
      }
      case "sealed": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "status_change",
          seat: Number(p.seat ?? 0),
          status: "封印",
          action: "grant",
          ...(typeof p.by === "number" ? { bySeat: p.by } : {}),
          durationMs: CUE_DURATIONS.statusChange,
          blocking: false,
        });
        break;
      }
      case "sealLifted": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "status_change",
          seat: Number(p.seat ?? 0),
          status: "封印",
          action: "lift",
          durationMs: CUE_DURATIONS.statusChange,
          blocking: false,
        });
        break;
      }
      case "unoCalled":
      case "unoCaught":
      case "unoMiscalled": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "uno_alert",
          seat: Number(p.seat ?? 0),
          variant: ev.type === "unoCalled" ? "called" : ev.type === "unoCaught" ? "caught" : "miscalled",
          ...(typeof p.target === "number" ? { target: p.target } : {}),
          durationMs: CUE_DURATIONS.unoAlert,
          blocking: false,
        });
        break;
      }
      case "handsShuffled": {
        cues.push({
          id,
          seq: ev.seq,
          kind: "hands_shuffle",
          seat: Number(p.seat ?? 0),
          durationMs: CUE_DURATIONS.handsShuffle,
          blocking: true,
        });
        break;
      }
      case "gameEnded": {
        const winners = Array.isArray(p.winners)
          ? (p.winners as unknown[]).filter((x): x is number => typeof x === "number")
          : typeof p.winner === "number"
            ? [p.winner]
            : [];
        cues.push({
          id,
          seq: ev.seq,
          kind: "game_over",
          ...(typeof p.winner === "number" ? { winner: p.winner } : winners.length > 0 ? { winner: winners[0] } : {}),
          ...(winners.length > 0 ? { winners } : {}),
          durationMs: CUE_DURATIONS.gameOver,
          blocking: true,
        });
        break;
      }
    }
  }
  return cues;
}
