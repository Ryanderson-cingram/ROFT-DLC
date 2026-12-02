"use client";

import { useEffect, useRef, useState } from "react";
import type { Action, SnapshotPlayer } from "@roft/engine";
import { hasPlayerStatus, skillById, type Slot } from "@roft/client-core";
import { SEAT_AVATAR_GRADIENTS, skillArtBackgroundStyle } from "@roft/design-tokens";
import { extractPlayerStatuses } from "./OpponentPlate";

export interface SelfProfileDockProps {
  player: SnapshotPlayer;
  name: string;
  skillSlot: Slot;
  onInspectSelf: () => void;
  onDispatchSkill: (action: Action) => void;
  /** 点击当前不可用的技能按钮时反馈通用不可用原因（适配移动端无 hover title 场景）。 */
  onDisabledHint?: (reason: string) => void;
}

/**
 * 底部左侧：己方人物 Profile + 技能展示 + 外露发动按钮。
 * - 点击人物框直接裸弹出技能卡与状态详情；
 * - 单动作主动技能直接点击金色「发动」触发，无需进二级页；
 * - 多选项技能（吟游 4 曲 / 影歌攒魂或跳过 / 司夜选目标）向上弹出紧凑胶囊选项条。
 */
export function SelfProfileDock({
  player,
  name,
  skillSlot,
  onInspectSelf,
  onDispatchSkill,
  onDisabledHint,
}: SelfProfileDockProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const skill = player.skillId ? skillById(player.skillId) : undefined;
  const avatarStyle = player.skillId ? skillArtBackgroundStyle(player.skillId, "avatar") : null;
  const sealed = hasPlayerStatus(player, "封印");
  const statuses = extractPlayerStatuses(player);
  const hasMultiple = skillSlot.actions.length > 1;

  useEffect(() => {
    if (skillSlot.disabled || !hasMultiple) {
      setPopoverOpen(false);
    }
  }, [skillSlot.disabled, hasMultiple]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [popoverOpen]);

  const handleCastClick = () => {
    if (skillSlot.disabled || skillSlot.actions.length === 0) {
      if (skillSlot.reason) onDisabledHint?.(skillSlot.reason);
      return;
    }
    if (skillSlot.actions.length === 1) {
      setPopoverOpen(false);
      onDispatchSkill(skillSlot.actions[0]);
    } else {
      setPopoverOpen((v) => !v);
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
    <div ref={rootRef} className={`self-col${sealed ? " is-sealed" : ""}`} data-testid="self-profile-dock">
      {popoverOpen && hasMultiple ? (
        <div className="skill-popover" role="menu" aria-label="选择技能选项">
          {skillSlot.actions.map((act, idx) => (
            <button
              key={idx}
              type="button"
              className="btn btn--gold btn--sm"
              role="menuitem"
              onClick={() => {
                setPopoverOpen(false);
                onDispatchSkill(act);
              }}
            >
              {skillSlot.itemLabels?.[idx] ?? skillSlot.label}
            </button>
          ))}
        </div>
      ) : null}

      <button
        type="button"
        className="self-plate"
        onClick={onInspectSelf}
        aria-label={`查看我的技能 ${skill?.name ?? ""}`}
      >
        <span className="self-avatar-wrap">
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
        {hasMultiple && !skillSlot.disabled ? (popoverOpen ? " ▾" : " ▴") : ""}
      </button>
    </div>
  );
}
