import { winnersOf, type Card, type StatusId } from "@roft/engine";
import type { ClientEvent, EmoteId } from "@roft/protocol";
import type { EventCue } from "../motion/event-cues.ts";
import { isBardSongKey } from "./bgm-selector.ts";
import type { SfxId, SfxPlayCommand } from "./types.ts";

/** 己方 vs 对手操作的视角音量权重：突出本人操作，降低 4 人混战时的听觉拥挤。 */
export const PERSPECTIVE_GAIN = {
  self: 1.0,
  opponent: 0.72,
} as const;

/** 多张连续发牌 / 摸牌 / 并列出牌的交错节奏与听觉封顶（防吃 +12 时连续爆响 12 下）。 */
export const STAGGER_MS = 55;
export const MAX_STAGGER_HITS = 4;

/** 骰子翻滚到落地定格的时间偏移（与 `DiceStage` 380ms 动画严格对齐）。 */
export const DICE_LAND_DELAY_MS = 380;

const NEGATIVE_STATUSES: ReadonlySet<StatusId> = new Set<StatusId>(["五彩", "心盲", "恋战"]);

function perspectiveGain(seat: number | undefined, youSeat: number): number {
  return seat === undefined || seat === youSeat ? PERSPECTIVE_GAIN.self : PERSPECTIVE_GAIN.opponent;
}

/** 按单张牌面决定最贴切的出牌音效。 */
export function sfxIdForCard(card: Card | undefined): SfxId {
  if (!card) return "card_play";
  switch (card.face) {
    case "poison":
      return "card_play_poison";
    case "shuffle":
      return "card_play_shuffle";
    case "wild":
    case "+4":
      return "card_play_wild";
    case "rev":
      return "card_reverse";
    case "skip":
    case "+2":
      return "card_play_func";
    default:
      return "card_play";
  }
}

/** 计算惩罚链累计张数对应的递增音高（+2 起平调，越叠越紧迫，上限 +29%）。 */
export function punishPitchForTotal(total: number): number {
  const clamped = Math.max(0, Math.min(total, 16));
  return Number((1 + Math.max(0, clamped - 2) * 0.018).toFixed(3));
}

const EMOTE_SFX_MAP: Readonly<Record<EmoteId, SfxId>> = {
  nice: "emote_nice",
  smug: "emote_smug",
  shock: "emote_shock",
  boo: "emote_boo",
};

/** 规划单条快捷表情的音效指令（按本人/对手视角调整音量，不压低 BGM）。 */
export function planEmoteAudio(emoteId: EmoteId, seat: number, youSeat: number): SfxPlayCommand {
  return {
    id: EMOTE_SFX_MAP[emoteId],
    gain: seat === youSeat ? 0.92 : PERSPECTIVE_GAIN.opponent,
  };
}

/**
 * 纯函数：将单条跨端动效 `EventCue` 规划为语义化音效指令列表。
 *
 * 与 `selectPresentationFrame` 严格同步：
 * - `spotlight` / `banner` / `ambient` 消费到哪一条 Cue，就同步播放该条返回的指令；
 * - 从而实现「画音同拍」，不会提前或滞后于动效演出。
 */
export function planCueAudio(cue: EventCue, youSeat: number): SfxPlayCommand[] {
  switch (cue.kind) {
    case "card_play": {
      const gain = perspectiveGain(cue.seat, youSeat);
      const count = cue.cards.length;
      if (count <= 1) {
        return [{ id: sfxIdForCard(cue.cards[0]), gain }];
      }
      // 并列多张齐出：快速交错刷牌 + 末尾稍重定音
      const hits = Math.min(count, MAX_STAGGER_HITS);
      const cmds: SfxPlayCommand[] = [];
      for (let i = 0; i < hits; i++) {
        const isLast = i === hits - 1;
        cmds.push({
          id: isLast ? "card_play_func" : "card_play",
          gain: isLast ? gain : Number((gain * 0.82).toFixed(3)),
          pitch: Number((0.96 + i * 0.045).toFixed(3)),
          delayMs: i * 48,
        });
      }
      return cmds;
    }

    case "card_draw": {
      const gain = perspectiveGain(cue.seat, youSeat);
      const hits = Math.max(1, Math.min(cue.count, MAX_STAGGER_HITS));
      const cmds: SfxPlayCommand[] = [];
      for (let i = 0; i < hits; i++) {
        cmds.push({
          id: "card_draw",
          gain,
          pitch: Number((0.97 + i * 0.03).toFixed(3)),
          delayMs: i * STAGGER_MS,
        });
      }
      return cmds;
    }

    case "card_discard": {
      const gain = perspectiveGain(cue.seat, youSeat);
      const hits = Math.max(1, Math.min(cue.cards.length, MAX_STAGGER_HITS));
      const cmds: SfxPlayCommand[] = [];
      for (let i = 0; i < hits; i++) {
        cmds.push({
          id: "card_discard",
          gain,
          pitch: Number((0.97 + i * 0.03).toFixed(3)),
          delayMs: i * STAGGER_MS,
        });
      }
      return cmds;
    }

    case "punish_pulse":
      return [
        {
          id: "punish_stack",
          pitch: punishPitchForTotal(cue.total),
          gain: cue.actors.includes(youSeat) ? 1.0 : 0.82,
        },
      ];

    case "dice_roll": {
      const pitch = cue.isTakeover ? 1.08 : 1.0;
      return [
        { id: "dice_roll", pitch },
        { id: "dice_land", pitch, delayMs: DICE_LAND_DELAY_MS },
      ];
    }

    case "skill_reveal":
      return [{ id: "skill_reveal", gain: perspectiveGain(cue.seat, youSeat), duckBgmMs: 1050 }];

    case "skill_activate":
      return [{ id: "skill_activate", gain: perspectiveGain(cue.seat, youSeat) }];

    case "status_change": {
      const gain = perspectiveGain(cue.seat, youSeat);
      if (cue.status === "封印") {
        return [{ id: cue.action === "grant" ? "seal_grant" : "seal_lift", gain }];
      }
      if (cue.action === "lift") {
        return [{ id: "status_buff", gain: Number((gain * 0.75).toFixed(3)) }];
      }
      return [{ id: NEGATIVE_STATUSES.has(cue.status) ? "status_debuff" : "status_buff", gain }];
    }

    case "uno_alert": {
      if (cue.variant === "called") {
        return [{ id: "uno_call", duckBgmMs: 900 }];
      }
      if (cue.variant === "caught") {
        return [{ id: "uno_catch", duckBgmMs: 1000 }];
      }
      return [{ id: "uno_miscall" }];
    }

    case "hands_shuffle":
      return [{ id: "hands_shuffle", duckBgmMs: 1100 }];

    case "game_over": {
      const winners = winnersOf(cue);
      if (winners.length === 0) {
        return [{ id: "result_draw", duckBgmMs: 1800 }];
      }
      return [{ id: winners.includes(youSeat) ? "result_win" : "result_lose", duckBgmMs: 2200 }];
    }
  }
}

/**
 * 纯函数：规划未纳入 `EventCue`、但具有明确游戏听觉反馈的增量 `ClientEvent[]`。
 *
 * 与 `planCueAudio` 严格互斥（两者不会对同一领域事件重复发声）：
 * - 仅针对增量 `room.update` 产生的事件调用，严禁对 `room.sync` 历史全量调用。
 */
export function planExtraEventAudio(events: readonly ClientEvent[], youSeat: number): SfxPlayCommand[] {
  const cmds: SfxPlayCommand[] = [];
  for (const ev of events) {
    const p = ev.public;
    const seat = typeof p.seat === "number" ? p.seat : undefined;
    switch (ev.type) {
      case "gameStarted":
        cmds.push({ id: "game_start" });
        break;
      case "deckReshuffled":
        cmds.push({ id: "deck_reshuffle" });
        break;
      case "turnEnded":
        cmds.push({ id: "turn_end", gain: perspectiveGain(seat, youSeat) });
        break;
      case "punishAccepted":
        cmds.push({ id: "punish_accept", gain: perspectiveGain(seat, youSeat) });
        break;
      case "shuffleCancelled":
        cmds.push({ id: "shuffle_cancel", duckBgmMs: 750 });
        break;
      case "dissentUsed":
        cmds.push({ id: "dissent_reflect", duckBgmMs: 850 });
        break;
      case "raided":
        cmds.push({ id: "raid_interrupt", duckBgmMs: 750 });
        break;
      case "allianceFormed":
        cmds.push({ id: "alliance_form", duckBgmMs: 900 });
        break;
      case "handsSwapped":
        cmds.push({ id: "hands_swap" });
        break;
      case "optionChosen":
        if (isBardSongKey(p.key)) {
          cmds.push({ id: "bard_switch" });
        }
        break;
      case "marksGained":
        cmds.push({ id: "marks_gain", gain: perspectiveGain(seat, youSeat) });
        break;
      case "marksSpent":
        cmds.push({ id: "marks_spend", gain: perspectiveGain(seat, youSeat) });
        break;
      case "achievementUnlocked": {
        const ids = Array.isArray(p.ids) ? p.ids : [];
        if (seat === youSeat && ids.length > 0) {
          cmds.push({ id: "achievement_unlock", duckBgmMs: 900 });
        }
        break;
      }
      default:
        break;
    }
  }
  return cmds;
}
