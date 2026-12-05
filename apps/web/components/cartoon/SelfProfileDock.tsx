"use client";

import type { Action, ClientSnapshot, SnapshotPlayer } from "@roft/engine";
import { hasPlayerStatus, skillById, type SeatEmote, type Slot } from "@roft/client-core";
import { SEAT_AVATAR_GRADIENTS, skillArtBackgroundStyle } from "@roft/design-tokens";
import { EmoteBubble } from "./EmoteBubble";
import { extractPlayerStatuses } from "./OpponentPlate";

export interface SelfProfileDockProps {
  player: SnapshotPlayer;
  snapshot?: ClientSnapshot;
  name: string;
  skillSlot: Slot;
  /** 是否正在等待己方操作（激活呼吸金光、旋转回合环与「你的回合」徽标）。 */
  isMyTurn?: boolean;
  activeEmote?: SeatEmote | null;
  onInspectSelf: () => void;
  onDispatchSkill: (action: Action) => void;
  /** 多选项主动技能（吟游 4 曲 / 影歌攒魂或跳过 / 司夜选目标等）打开统一居中 Popup 弹窗。 */
  onOpenSkillOptions?: () => void;
  /** 点击当前不可用的技能按钮时反馈通用不可用原因（适配移动端无 hover title 场景）。 */
  onDisabledHint?: (reason: string) => void;
}

/**
 * 底部左侧：己方人物 Profile + 技能展示 + 外露发动按钮。
 * - 点击人物框直接裸弹出技能卡与状态详情；
 * - 单动作主动技能直接点击金色「发动」触发；
 * - 多选项主动技能回调打开统一 Popup 弹窗（替代狭窄的二级弹出条）。
 */
export function SelfProfileDock({
  player,
  snapshot,
  name,
  skillSlot,
  isMyTurn = false,
  activeEmote = null,
  onInspectSelf,
  onDispatchSkill,
  onOpenSkillOptions,
  onDisabledHint,
}: SelfProfileDockProps) {
  const skill = player.skillId ? skillById(player.skillId) : undefined;
  const avatarStyle = player.skillId ? skillArtBackgroundStyle(player.skillId, "avatar") : null;
  const sealed = hasPlayerStatus(player, "封印");
  const statuses = extractPlayerStatuses(player, undefined, snapshot);
  const hasMultiple = skillSlot.actions.length > 1;

  const handleCastClick = () => {
    if (skillSlot.disabled || skillSlot.actions.length === 0) {
      if (skillSlot.reason) onDisabledHint?.(skillSlot.reason);
      return;
    }
    if (skillSlot.actions.length === 1) {
      onDispatchSkill(skillSlot.actions[0]);
    } else {
      onOpenSkillOptions?.();
    }
  };

  const buttonText = sealed
    ? "已封印"
    : skillSlot.disabled
      ? skill?.kind === "被动" && player.revealed
        ? "被动"
        : "发动"
      : skillSlot.actions.length === 1 && skillSlot.actions[0].type === "revealSkill"
        ? "亮出"
        : "发动";

  return (
    <div
      className={`self-col${sealed ? " is-sealed" : ""}${isMyTurn ? " is-my-turn" : ""}`}
      data-testid="self-profile-dock"
    >
      {activeEmote ? <EmoteBubble emote={activeEmote} placement="self" /> : null}
      <button
        type="button"
        className="self-plate"
        onClick={onInspectSelf}
        aria-label={`查看我的技能 ${skill?.name ?? ""}`}
      >
        <span className="self-avatar-wrap">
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
          {sealed ? (
            <span className="self-lock-mask" aria-hidden="true">
              ⛓
            </span>
          ) : null}
        </span>

        <span className="self-plate-meta">
          <strong>{name}</strong>
          <small>{skill ? `${skill.sigil} ${skill.name}` : "待选技能"}</small>
        </span>
      </button>

      {statuses.length > 0 ? (
        <div className="self-status-bar">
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

      <button
        type="button"
        className={`btn btn--gold btn--sm self-cast-btn${skillSlot.disabled ? " is-disabled" : ""}`}
        aria-disabled={skillSlot.disabled}
        title={skillSlot.disabled ? skillSlot.reason : skillSlot.label}
        onClick={handleCastClick}
        data-testid="self-cast-btn"
      >
        {buttonText}
        {hasMultiple && !skillSlot.disabled ? " ⋯" : ""}
      </button>
    </div>
  );
}
