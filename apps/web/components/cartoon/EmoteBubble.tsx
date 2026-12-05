"use client";

import type { SeatEmote } from "@roft/client-core";
import { emoteDefOf } from "@roft/design-tokens";
import type { SeatPlacement } from "./OpponentPlate";

export interface EmoteBubbleProps {
  emote: SeatEmote;
  placement: SeatPlacement | "self";
}

/**
 * 座位方向表情气泡（单座单槽替换、pointer-events: none、z-index: 11 不遮挡惩罚/骰子/变色轮）。
 */
export function EmoteBubble({ emote, placement }: EmoteBubbleProps) {
  const def = emoteDefOf(emote.emoteId);
  if (!def) return null;

  return (
    <div
      className={`emote-anchor emote-anchor--${placement}`}
      aria-live="polite"
      data-testid={`emote-bubble-${emote.seat}`}
      data-emote-id={def.id}
    >
      <div key={emote.seq} className="emote-bubble">
        <img className="emote-bubble-icon" src={def.iconUri} alt={def.label} />
        <span className="emote-bubble-text">{def.label}</span>
      </div>
    </div>
  );
}
