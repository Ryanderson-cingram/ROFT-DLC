"use client";

import { useEffect, useRef, useState } from "react";
import { SEAT_AVATAR_GRADIENTS, skillArtBackgroundStyle } from "@roft/design-tokens";
import { SkillCard } from "./SkillCard";

export interface StatusBadgeItem {
  kind: "seal" | "mark" | "rainbow" | "pick";
  text: string;
  /** 可选色点（如专精定色等座位级带色属性）。 */
  dotColor?: string;
}

export interface NakedSkillPopupProps {
  open: boolean;
  skillId: string | null;
  owner?: { name: string; seat: number; skillId: string | null } | null;
  statuses?: StatusBadgeItem[];
  onClose: () => void;
}

const EMPTY_STATUSES: StatusBadgeItem[] = [];

/**
 * 裸卡直出 Popup（不套外层大弹窗框，点击空白遮罩即可关闭）：
 * - 打开时遮罩淡入 + 3D 翻牌亮出技能正面；关闭时平滑退场 160ms；
 * - 上方仅展示轻量角色胶囊（图鉴打开时隐藏）；
 * - 中央裸出技能卡本身；
 * - 下方外侧展示该玩家当前的封印 / 魂 / 盗 / 异 / 五彩状态。
 */
export function NakedSkillPopup({
  open,
  skillId,
  owner,
  statuses = EMPTY_STATUSES,
  onClose,
}: NakedSkillPopupProps) {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const cachedRef = useRef({ skillId, owner, statuses });

  if (open) {
    cachedRef.current = { skillId, owner, statuses };
  }

  useEffect(() => {
    if (open) {
      setClosing(false);
      setRendered(true);
      return;
    }
    if (!rendered) return;
    setClosing(true);
    const t = setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 160);
    return () => clearTimeout(t);
  }, [open, rendered]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!rendered) return null;

  const activeSkillId = open ? skillId : cachedRef.current.skillId;
  const activeOwner = open ? owner : cachedRef.current.owner;
  const activeStatuses = open ? statuses : cachedRef.current.statuses;
  const ownerAvatar = activeOwner?.skillId ? skillArtBackgroundStyle(activeOwner.skillId, "avatar") : null;

  return (
    <div
      className={`naked-layer${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={activeOwner ? `${activeOwner.name} 的技能详情` : "技能卡详情"}
      onClick={onClose}
    >
      <div className="naked-stage" onClick={(e) => e.stopPropagation()}>
        {activeOwner ? (
          <div className="naked-owner">
            <span
              className="avatar"
              style={
                ownerAvatar ?? {
                  background: SEAT_AVATAR_GRADIENTS[activeOwner.seat % SEAT_AVATAR_GRADIENTS.length],
                }
              }
            >
              {!ownerAvatar ? activeOwner.name.slice(0, 1) : null}
            </span>
            <strong>{activeOwner.name}</strong>
          </div>
        ) : null}

        <div className="flip-card-wrap" key={activeSkillId ?? "unknown"}>
          <div className="flip-card-inner">
            <div className="flip-face--front">
              <SkillCard skillId={activeSkillId ?? ""} detailed />
            </div>
            <div className="flip-face--back" aria-hidden="true">
              <span className="flip-back-crest">✦</span>
            </div>
          </div>
        </div>

        {activeStatuses.length > 0 ? (
          <div className="naked-status-box">
            {activeStatuses.map((s, idx) => (
              <span key={`${s.kind}-${idx}`} className={`status-pill status-pill--${s.kind}`}>
                {s.dotColor ? (
                  <i className="status-dot" style={{ background: s.dotColor }} aria-hidden="true" />
                ) : null}
                {s.text}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
