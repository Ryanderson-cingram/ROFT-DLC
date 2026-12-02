"use client";

import { useEffect, useRef, useState } from "react";
import { useAudio } from "@/lib/audio";

export interface AudioControlProps {
  /** 是否在浮层中展示当前正在播放的牌桌曲目名（牌桌页传 true）。 */
  showTrackStatus?: boolean;
}

/**
 * 卡通顶栏声音控制按钮 + 独立混音浮层（BGM / SFX 分离开关与音量滑杆）。
 * - 复用 `.icon-btn.icon-btn--square` 视觉语言，零侵入牌桌布局；
 * - 点击开启 BGM 同步触发 `toggleBgm()`，确保 iOS Safari 首次手势即响。
 */
export function AudioControl({ showTrackStatus = true }: AudioControlProps) {
  const { prefs, bgm, toggleBgm, toggleSfx, setPrefs } = useAudio();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const anyOn = prefs.bgmEnabled || prefs.sfxEnabled;
  const trackLabel = !prefs.bgmEnabled
    ? "已关闭"
    : bgm?.paused
      ? `${bgm.name ?? "大厅曲"} · 封印暂停`
      : `正在放：${bgm?.name ?? "大厅曲"}`;

  const buttonAria = prefs.bgmEnabled
    ? `声音设置（背景音乐：${bgm?.name ?? "大厅曲"}，音效：${prefs.sfxEnabled ? "开" : "关"}）`
    : `声音设置（背景音乐：关，音效：${prefs.sfxEnabled ? "开" : "关"}）`;

  return (
    <div ref={rootRef} className="audio-control">
      <button
        type="button"
        className={`icon-btn icon-btn--square${prefs.bgmEnabled ? " icon-btn--accent" : ""}`}
        aria-label={buttonAria}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="audio-control-btn"
        onClick={() => setOpen((v) => !v)}
      >
        <svg
          viewBox="0 0 24 24"
          width="19"
          height="19"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
          {anyOn ? (
            <>
              <path d="M15.2 9.2a4.2 4.2 0 0 1 0 5.6" />
              {prefs.bgmEnabled ? <path d="M18.2 6.8a7.8 7.8 0 0 1 0 10.4" /> : null}
            </>
          ) : (
            <path d="M15.5 9.5l5 5m0-5l-5 5" />
          )}
        </svg>
      </button>

      {open ? (
        <div
          className="audio-popover"
          role="dialog"
          aria-label="声音设置"
          data-testid="audio-popover"
        >
          <div className="audio-row">
            <div className="audio-row-head">
              <div>
                <strong>背景音乐</strong>
                {showTrackStatus ? <small>{trackLabel}</small> : null}
              </div>
              <button
                type="button"
                className={`audio-toggle${prefs.bgmEnabled ? " is-on" : ""}`}
                aria-pressed={prefs.bgmEnabled}
                data-testid="toggle-bgm-btn"
                onClick={toggleBgm}
              >
                {prefs.bgmEnabled ? "开" : "关"}
              </button>
            </div>
            <input
              type="range"
              className="audio-slider"
              min={0}
              max={100}
              step={5}
              value={Math.round(prefs.bgmVolume * 100)}
              disabled={!prefs.bgmEnabled}
              aria-label="背景音乐音量"
              onChange={(e) => setPrefs({ bgmVolume: Number(e.target.value) / 100 })}
            />
          </div>

          <div className="audio-row">
            <div className="audio-row-head">
              <div>
                <strong>游戏音效</strong>
                <small>{prefs.sfxEnabled ? `音量 ${Math.round(prefs.sfxVolume * 100)}%` : "已静音"}</small>
              </div>
              <button
                type="button"
                className={`audio-toggle${prefs.sfxEnabled ? " is-on" : ""}`}
                aria-pressed={prefs.sfxEnabled}
                data-testid="toggle-sfx-btn"
                onClick={toggleSfx}
              >
                {prefs.sfxEnabled ? "开" : "关"}
              </button>
            </div>
            <input
              type="range"
              className="audio-slider"
              min={0}
              max={100}
              step={5}
              value={Math.round(prefs.sfxVolume * 100)}
              disabled={!prefs.sfxEnabled}
              aria-label="游戏音效音量"
              onChange={(e) => setPrefs({ sfxVolume: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
