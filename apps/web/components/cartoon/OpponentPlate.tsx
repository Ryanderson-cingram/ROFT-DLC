"use client";

import type { ClientSnapshot, SnapshotPlayer } from "@roft/engine";
import { formatSeatPick, hasPlayerStatus, seatPicks, skillById, type SeatEmote } from "@roft/client-core";
import { SEAT_AVATAR_GRADIENTS, skillArtBackgroundStyle, SUIT_TOKENS, UNO_COLORS } from "@roft/design-tokens";
import { EmoteBubble } from "./EmoteBubble";
import type { StatusBadgeItem } from "./NakedSkillPopup";

export type SeatPlacement = "north" | "nw" | "ne" | "west" | "east";

export function extractPlayerStatuses(
  player: SnapshotPlayer,
  nameOf?: (seat: number) => string,
  snapshot?: ClientSnapshot,
): StatusBadgeItem[] {
  const out: StatusBadgeItem[] = [];
  for (const st of player.statuses) {
    if (st.id === "封印") {
      const by = st.bySeat !== undefined && nameOf ? `(${nameOf(st.bySeat)})` : "";
      out.push({ kind: "seal", text: `⛓ 封印${by}` });
    } else if (st.id === "五彩") {
      out.push({ kind: "rainbow", text: "五彩" });
    } else {
      out.push({ kind: "mark", text: st.id });
    }
  }
  if (snapshot) {
    for (const pick of seatPicks(snapshot, player.seat)) {
      const formatted = formatSeatPick(pick);
      out.push({
        kind: "pick",
        text: formatted.text,
        ...(formatted.color ? { dotColor: UNO_COLORS[formatted.color].base } : {}),
      });
    }
  }
  for (const sm of player.seatModifiers ?? []) {
    if (sm.layer === "L2") {
      out.push({ kind: "mark", text: `摸牌 ${sm.value > 0 ? `+${sm.value}` : sm.value}` });
    }
  }
  for (const [k, v] of Object.entries(player.marks)) {
    if (v > 0) out.push({ kind: "mark", text: `${k} ${v}` });
  }
  return out;
}

export interface OpponentPlateProps {
  player: SnapshotPlayer;
  snapshot?: ClientSnapshot;
  name: string;
  placement: SeatPlacement;
  isActing: boolean;
  isDimmed: boolean;
  canCatchUno: boolean;
  activeEmote?: SeatEmote | null;
  onInspect: () => void;
  onCatchUno: () => void;
}

/**
 * 对手一体名牌框：
 * - 头像 + 名字 + 技能收在一个整体铭牌内，点击直接裸弹技能卡；
 * - 铭牌外侧紧贴 魂/盗/异/封印/五彩/座位级定色属性 实时徽章；
 * - 漏喊 UNO 时，右侧弹出大号红金立体圆形「抓」按钮（与 UNO! 同款）。
 */
export function OpponentPlate({
  player,
  snapshot,
  name,
  placement,
  isActing,
  isDimmed,
  canCatchUno,
  activeEmote = null,
  onInspect,
  onCatchUno,
}: OpponentPlateProps) {
  const skill = player.revealed && player.skillId ? skillById(player.skillId) : undefined;
  const avatarStyle =
    player.revealed && player.skillId ? skillArtBackgroundStyle(player.skillId, "avatar") : null;
  const sealed = hasPlayerStatus(player, "封印");
  const statuses = extractPlayerStatuses(player, undefined, snapshot);
  const unoAlert = player.handCount === 1;

  return (
    <div
      className={`opp opp--${placement}${isActing ? " is-acting" : ""}${isDimmed ? " is-dimmed" : ""}${activeEmote ? " has-emote" : ""}`}
      data-seat={player.seat}
    >
      <div style={{ position: "relative" }}>
        <button
          type="button"
          className={`player-plate${sealed ? " is-sealed" : ""}`}
          onClick={onInspect}
          aria-label={`查看 ${name} 的技能与状态`}
        >
          <span className="plate-avatar">
            <span className="turn-ring" aria-hidden="true" />
            <span
              className="avatar"
              style={
                avatarStyle ?? {
                  background: SEAT_AVATAR_GRADIENTS[player.seat % SEAT_AVATAR_GRADIENTS.length],
                }
              }
            >
              {!avatarStyle ? name.slice(0, 1) : null}
            </span>
            <span
              className={unoAlert ? "plate-count plate-count--uno" : "plate-count"}
              aria-label={`剩余 ${player.handCount} 张牌`}
            >
              {player.handCount}
            </span>
          </span>

          <span className="plate-info">
            <span className="plate-name">{name}</span>
            {skill ? (
              <span className="plate-skill">
                <i style={{ color: SUIT_TOKENS[skill.suit].bright, fontStyle: "normal" }}>
                  {skill.sigil}
                </i>
                {skill.name}
              </span>
            ) : (
              <span className="plate-skill plate-skill--hidden">未亮技能</span>
            )}
          </span>
        </button>

        {canCatchUno ? (
          <button
            type="button"
            className="action-orb-red catch-orb"
            onClick={onCatchUno}
            aria-label={`抓 ${name} 漏喊 UNO`}
          >
            抓
          </button>
        ) : null}
      </div>

      {statuses.length > 0 ? (
        <div className="opp-status-row">
          {statuses.map((st, idx) => (
            <span key={`${st.kind}-${idx}`} className={`status-pill status-pill--${st.kind}`}>
              {st.dotColor ? (
                <i className="status-dot" style={{ background: st.dotColor }} aria-hidden="true" />
              ) : null}
              {st.text}
            </span>
          ))}
        </div>
      ) : null}

      {activeEmote ? <EmoteBubble emote={activeEmote} placement={placement} /> : null}
    </div>
  );
}
