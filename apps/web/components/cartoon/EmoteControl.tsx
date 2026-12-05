"use client";

import { useEffect, useRef, useState } from "react";
import type { EmoteId } from "@roft/protocol";
import { EMOTE_CONFIG, EMOTE_REGISTRY } from "@roft/design-tokens";

export interface EmoteControlProps {
  muted: boolean;
  onToggleMute: () => void;
  onSendEmote: (emoteId: EmoteId) => void;
  onOpenChange?: (open: boolean) => void;
}

/**
 * 快捷表情发射器（位于 UNO! 旁）：
 * - 4 槽横向胶囊面板，点击直接发送并进入 2.5s 冷却倒计时；
 * - 静音开关使用纯矢量单色喇叭图标（零系统 emoji）；
 * - 等待他人回合时依然保持全亮可点，点击空白或按 Esc 自动收起。
 */
export function EmoteControl({
  muted,
  onToggleMute,
  onSendEmote,
  onOpenChange,
}: EmoteControlProps) {
  const [open, setOpen] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const setTrayOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (cooldownUntil <= Date.now()) {
      setCooldownSec(0);
      return;
    }
    const tick = () => {
      const rem = cooldownUntil - Date.now();
      if (rem <= 0) {
        setCooldownSec(0);
        setCooldownUntil(0);
      } else {
        setCooldownSec(Math.ceil(rem / 1000));
      }
    };
    tick();
    const timer = setInterval(tick, 120);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrayOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setTrayOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const isCooling = cooldownSec > 0;

  const handlePick = (emoteId: EmoteId) => {
    if (isCooling) return;
    setTrayOpen(false);
    setCooldownUntil(Date.now() + EMOTE_CONFIG.cooldownMs);
    onSendEmote(emoteId);
  };

  return (
    <div ref={wrapRef} className="emote-trigger-wrap" data-testid="emote-control">
      {open ? (
        <div className="emote-tray" role="menu" aria-label="发送快捷表情" data-testid="emote-tray">
          <div className="emote-tray-grid">
            {EMOTE_REGISTRY.map((em) => (
              <button
                key={em.id}
                type="button"
                role="menuitem"
                className="emote-slot-btn"
                data-testid={`emote-slot-${em.id}`}
                onClick={() => handlePick(em.id)}
              >
                <img className="emote-slot-icon" src={em.iconUri} alt="" aria-hidden="true" />
                <span className="emote-slot-label">{em.label}</span>
              </button>
            ))}
          </div>

          <span className="emote-tray-divider" aria-hidden="true" />

          <button
            type="button"
            className={`emote-mute-btn${muted ? " is-muted" : ""}`}
            aria-pressed={muted}
            aria-label={muted ? "已屏蔽对手表情，点击开启" : "屏蔽对手表情"}
            title={muted ? "已屏蔽对手表情，点击开启" : "屏蔽对手表情"}
            data-testid="emote-mute-btn"
            onClick={onToggleMute}
          >
            <svg
              className="emote-mute-svg"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
              {muted ? (
                <path d="M15.5 9.5l5 5m0-5l-5 5" />
              ) : (
                <>
                  <path d="M15.2 9.2a4.2 4.2 0 0 1 0 5.6" />
                  <path d="M18.2 6.8a7.8 7.8 0 0 1 0 10.4" />
                </>
              )}
            </svg>
          </button>
        </div>
      ) : null}

      <button
        type="button"
        className={`emote-btn${open ? " is-open" : ""}${isCooling ? " is-cooling" : ""}${muted ? " is-muted" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={isCooling ? `表情冷却中（${cooldownSec}秒）` : "打开快捷表情"}
        data-testid="emote-toggle-btn"
        onClick={() => {
          if (isCooling) return;
          setTrayOpen(!open);
        }}
      >
        <svg className="emote-btn-svg" viewBox="0 0 28 28" aria-hidden="true">
          <path
            d="M5 12.5C5 7.8 9.1 4 14 4s9 3.8 9 8.5c0 4.7-4.1 8.5-9 8.5-1.4 0-2.7-.3-3.9-.8L5.2 22.5l1.4-4C5.6 16.9 5 14.8 5 12.5Z"
            fill="#ffe68a"
            stroke="#241338"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <circle cx="11" cy="11.5" r="1.4" fill="#241338" />
          <circle cx="17" cy="11.5" r="1.4" fill="#241338" />
          <path
            d="M10.8 14.8c.9 1.3 2.1 1.8 3.2 1.8s2.3-.5 3.2-1.8"
            fill="none"
            stroke="#241338"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
        {isCooling ? (
          <span className="emote-cd-badge" data-testid="emote-cd-badge">
            {cooldownSec}
          </span>
        ) : null}
      </button>
    </div>
  );
}
