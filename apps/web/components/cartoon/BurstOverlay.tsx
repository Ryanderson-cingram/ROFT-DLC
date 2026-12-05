"use client";

import { useEffect, useRef, useState } from "react";
import type { Action, ClientSnapshot, Color, Face, ShuffleChoice } from "@roft/engine";
import {
  buttonLabel,
  COLORS,
  diceCaption,
  DICE_LAND_DELAY_MS,
  eatLabel,
  sayFor,
  wildColorLockFor,
  type EventCue,
  type NameOf,
  type PendingInput,
} from "@roft/client-core";
import { UNO_COLORS } from "@roft/design-tokens";
import { useAudio } from "@/lib/audio";
import { DiceStage } from "./DiceStage";

const DECLARE_FACES: readonly Face[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export interface BurstOverlayProps {
  snapshot: ClientSnapshot;
  pending: PendingInput | null;
  diceCue?: Extract<EventCue, { kind: "dice_roll" }> | null;
  nameOf: NameOf;
  onDispatch: (action: Action) => void;
  onAckDiceCue?: (cueId: string) => void;
  onPickColor: (color: Color) => void;
  onPickShuffleMode: (mode: ShuffleChoice) => void;
  onPickDeclare: (color: Color, face: Face) => void;
  onCancelPending: () => void;
}

/**
 * 桌心焦点转移层（深色遮罩彻底隔离牌桌干扰）：
 * 统一承载：
 * - 四色花瓣定色轮（兼容主色锁定）
 * - 洗牌二选一（全员洗牌 / 摸一弃一）
 * - 影歌宣言速选盘（4 色 × 1–9）
 * - +4/+8 惩罚链分段弹窗 + 实时倒计时 + 吃下（可叠手牌留在遮罩上方高亮）
 * - 掷骰 / 重骰响应舞台
 * - 其它主动响应窗口（结盟、影歌亮牌、摸牌确认、打断等）
 */
export function BurstOverlay({
  snapshot,
  pending,
  diceCue = null,
  nameOf,
  onDispatch,
  onAckDiceCue,
  onPickColor,
  onPickShuffleMode,
  onPickDeclare,
  onCancelPending,
}: BurstOverlayProps) {
  const { playSfx, playBatch } = useAudio();
  const [declareColor, setDeclareColor] = useState<Color>("R");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const windowTotalRef = useRef<{ id: string; totalMs: number } | null>(null);
  const lastWindowIdRef = useRef<string | null>(null);
  const lastDiceRollKeyRef = useRef<string | number | null>(null);
  const lastTickSecRef = useRef<number | null>(null);

  const w = snapshot.activeWindow;
  const isMyWindow = Boolean(w && w.type !== "skillDraft" && w.actors.includes(snapshot.youSeat));
  const respondActions = snapshot.legalActions.filter((a) => a.type === "respond");
  const deadlineMs = isMyWindow && w?.deadline ? Date.parse(w.deadline) : null;
  const validDeadline = deadlineMs !== null && Number.isFinite(deadlineMs) ? deadlineMs : null;

  const interactiveDice =
    isMyWindow &&
    w?.type === "diceTakeover" &&
    snapshot.dice &&
    snapshot.dice.values.length > 0 &&
    respondActions.length > 0
      ? snapshot.dice
      : null;

  const activeDicePopup = interactiveDice
    ? {
        mode: "takeover" as const,
        rollKey: interactiveDice.rolledAt ?? snapshot.version,
        values: interactiveDice.values,
        sides: interactiveDice.sides,
        caption: diceCaption(interactiveDice, nameOf),
      }
    : diceCue && diceCue.values.length > 0
      ? {
          mode: "confirm" as const,
          cueId: diceCue.id,
          rollKey: diceCue.id,
          values: diceCue.values,
          sides: diceCue.sides,
          caption: diceCaption(diceCue, nameOf),
        }
      : null;

  useEffect(() => {
    if (!isMyWindow || !w) {
      lastWindowIdRef.current = null;
      lastTickSecRef.current = null;
      return;
    }
    if (lastWindowIdRef.current !== w.id) {
      lastWindowIdRef.current = w.id;
      lastTickSecRef.current = null;
      if (w.type !== "diceTakeover" && w.type !== "punishStack") {
        playSfx("window_open");
      }
    }
  }, [isMyWindow, w, playSfx]);

  // 本人交互式 `diceTakeover` 舞台承接了起手掷骰（cue-sequencer 自动消除了背景 cue），此处同步发骰音
  const interactiveDiceKey = interactiveDice ? (interactiveDice.rolledAt ?? snapshot.version) : null;
  useEffect(() => {
    if (interactiveDiceKey === null) {
      lastDiceRollKeyRef.current = null;
      return;
    }
    if (lastDiceRollKeyRef.current === interactiveDiceKey) return;
    lastDiceRollKeyRef.current = interactiveDiceKey;
    playBatch([
      { id: "dice_roll" },
      { id: "dice_land", delayMs: DICE_LAND_DELAY_MS },
    ]);
  }, [interactiveDiceKey, playBatch]);

  // 统一掷骰确认弹窗支持 Enter / Escape 快捷确认关闭
  const confirmDiceCueId = !pending && activeDicePopup?.mode === "confirm" ? activeDicePopup.cueId : null;
  useEffect(() => {
    if (!confirmDiceCueId || !onAckDiceCue) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") {
        playSfx("ui_click");
        onAckDiceCue(confirmDiceCueId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDiceCueId, onAckDiceCue, playSfx]);

  // 响应窗口最后 5 秒每秒滴答警示
  useEffect(() => {
    if (!isMyWindow || validDeadline === null) return;
    const left = Math.max(0, validDeadline - nowMs);
    if (left <= 0 || left > 5000) return;
    const sec = Math.ceil(left / 1000);
    if (lastTickSecRef.current !== sec) {
      lastTickSecRef.current = sec;
      playSfx({ id: "countdown_tick", pitch: sec <= 2 ? 1.12 : 1.0 });
    }
  }, [isMyWindow, validDeadline, nowMs, playSfx]);

  useEffect(() => {
    if (!validDeadline || !w) return;
    const now = Date.now();
    setNowMs(now);
    if (windowTotalRef.current?.id !== w.id) {
      windowTotalRef.current = { id: w.id, totalMs: Math.max(15_000, validDeadline - now) };
    }
    const id = setInterval(() => setNowMs(Date.now()), 120);
    return () => clearInterval(id);
  }, [validDeadline, w]);

  // 1. 四色定色轮（手牌保留在遮罩之上清晰可见，便于参照自身花色定色；兼容主色锁定）
  if (pending && (pending.kind === "color" || pending.kind === "cancelColor")) {
    const locked =
      pending.kind === "cancelColor"
        ? snapshot.wildColorLock
        : wildColorLockFor(snapshot, pending.cards.length === 1 ? pending.cards[0] : null);
    return (
      <>
        <div className="focus-scrim is-open" onClick={onCancelPending} aria-hidden="true" />
        <div className="color-wheel" role="dialog" aria-modal="true" aria-label="选择当前颜色">
          {COLORS.map(({ value, label }) => {
            const disabled = locked !== null && locked !== value;
            const isOnlyAllowed = locked !== null && locked === value;
            return (
              <button
                key={value}
                type="button"
                className={`petal petal--${value}${isOnlyAllowed ? " is-only-allowed" : ""}`}
                disabled={disabled}
                onClick={() => {
                  if (!disabled) {
                    playSfx("color_pick");
                    onPickColor(value);
                  }
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </>
    );
  }

  // 2. 洗牌牌二选一
  if (pending && pending.kind === "shuffleMode") {
    return (
      <>
        <div className="focus-scrim is-open" onClick={onCancelPending} aria-hidden="true" />
        <div className="burst-stage burst-stage--panel" role="dialog" aria-modal="true" aria-label="选择洗牌效果">
          <strong style={{ fontSize: 18, color: "var(--gold-hi)" }}>洗牌二选一</strong>
          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              className="btn btn--gold"
              onClick={() => onPickShuffleMode("shuffle")}
            >
              全员洗牌
            </button>
            <button
              type="button"
              className="btn btn--indigo"
              onClick={() => onPickShuffleMode("drawDiscard")}
            >
              摸一弃一
            </button>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCancelPending}>
            取消
          </button>
        </div>
      </>
    );
  }

  // 3. 影歌宣言盘（四色 × 数字 1–9）
  if (pending && pending.kind === "declare") {
    return (
      <>
        <div className="focus-scrim is-open" onClick={onCancelPending} aria-hidden="true" />
        <div className="burst-stage burst-stage--panel" role="dialog" aria-modal="true" aria-label="宣言一张数字牌">
          <strong style={{ fontSize: 17, color: "var(--gold-hi)" }}>宣言色与数字</strong>
          <div style={{ display: "flex", gap: 8 }}>
            {COLORS.map(({ value, label }) => {
              const active = declareColor === value;
              return (
                <button
                  key={value}
                  type="button"
                  className="btn btn--sm"
                  style={{
                    background: UNO_COLORS[value].base,
                    color: value === "Y" ? "#4b2806" : "#fff",
                    borderColor: active ? "#fff" : "#221330",
                    transform: active ? "scale(1.08)" : undefined,
                  }}
                  onClick={() => setDeclareColor(value)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="declare-grid">
            {DECLARE_FACES.map((face) => (
              <button
                key={face}
                type="button"
                className="btn btn--indigo btn--sm"
                onClick={() => onPickDeclare(declareColor, face)}
              >
                {face}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCancelPending}>
            取消
          </button>
        </div>
      </>
    );
  }

  const totalMs =
    w && windowTotalRef.current?.id === w.id ? windowTotalRef.current.totalMs : 30_000;
  const leftMs = validDeadline !== null ? Math.max(0, validDeadline - nowMs) : null;
  const ratio = leftMs !== null ? Math.min(1, leftMs / totalMs) : 0;

  // 4. 统一屏幕中心掷骰弹窗（强袭重掷接管 & 全部非接管掷骰结果确认共用同一套 UI 与逻辑）
  if (activeDicePopup) {
    const isTakeover = activeDicePopup.mode === "takeover";
    return (
      <>
        <div className="focus-scrim is-open" aria-hidden="true" />
        <div
          className="burst-stage burst-stage--dice"
          role="dialog"
          aria-modal="true"
          aria-label={isTakeover ? "掷骰重掷" : "掷骰结果"}
          data-testid={isTakeover ? "dice-takeover-modal" : "dice-confirm-modal"}
        >
          <DiceStage
            rollKey={activeDicePopup.rollKey}
            values={activeDicePopup.values}
            sides={activeDicePopup.sides}
            caption={activeDicePopup.caption}
          />

          {isTakeover && leftMs !== null ? (
            <div className="timer-row">
              <div className="timer-track">
                <div className="timer-fill" style={{ transform: `scaleX(${ratio.toFixed(3)})` }} />
              </div>
              <span className="timer-num">{Math.ceil(leftMs / 1000)}s</span>
            </div>
          ) : null}

          <div className="burst-actions">
            {isTakeover ? (
              respondActions.map((act, idx) => {
                const isPass =
                  act.choice === "pass" ||
                  act.choice === "decline" ||
                  act.choice === "refuse" ||
                  act.choice === "keep";
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`btn btn--cta-sub ${isPass ? "btn--ghost" : "btn--gold"}`}
                    onClick={() => onDispatch(act)}
                  >
                    {buttonLabel(act, snapshot, nameOf)}
                  </button>
                );
              })
            ) : (
              <button
                type="button"
                className="btn btn--gold btn--cta"
                data-testid="dice-confirm-btn"
                onClick={() => {
                  playSfx("ui_click");
                  onAckDiceCue?.(activeDicePopup.cueId);
                }}
              >
                确认
              </button>
            )}
          </div>
        </div>
      </>
    );
  }

  if (!isMyWindow || !w) return null;

  // 手牌直接选牌型窗口（摸 N 弃 N / 交牌 / 换牌）不盖全屏遮罩，直接走手牌多选 + 浮动 CTA
  if (w.type === "drawDiscard" || w.type === "handOver" || w.type === "swapReturn") {
    return null;
  }

  // 5. 通用四色选色窗口（如专精♥9 亮出翻到无色底牌时自选专精色，06-Q72 方案 A）
  if (w.type === "chooseColor") {
    const byColor = new Map(respondActions.map((a) => [a.choice, a]));
    return (
      <>
        <div className="focus-scrim is-open" aria-hidden="true" />
        <div className="burst-stage" role="dialog" aria-modal="true" aria-label="选择颜色">
          <strong style={{ fontSize: 16, color: "var(--gold-hi)", textAlign: "center" }}>
            {sayFor(snapshot, nameOf)}
          </strong>
          {leftMs !== null ? (
            <div className="timer-row">
              <div className="timer-track">
                <div className="timer-fill" style={{ transform: `scaleX(${ratio.toFixed(3)})` }} />
              </div>
              <span className="timer-num">{Math.ceil(leftMs / 1000)}s</span>
            </div>
          ) : null}
          <div className="color-wheel" style={{ position: "static", transform: "none" }}>
            {COLORS.map(({ value, label }) => {
              const act = byColor.get(value);
              return (
                <button
                  key={value}
                  type="button"
                  className={`petal petal--${value}`}
                  disabled={!act}
                  onClick={() => {
                    if (act) {
                      playSfx("color_pick");
                      onDispatch(act);
                    }
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </>
    );
  }

  // 5. 惩罚叠链窗口（+2/+4/+8...）：展示脉冲总数 + 分段链 + 倒计时 + 吃下按钮；可叠牌保留在遮罩之上
  if (w.type === "punishStack" && snapshot.punish) {
    const chain = snapshot.punish;
    const acceptActions = respondActions.filter(
      (a) => a.choice === "accept" || /^accept:\d+$/.test(a.choice),
    );
    const specialActions = respondActions.filter(
      (a) => a.choice !== "accept" && !/^accept:\d+$/.test(a.choice) && !a.cardIds,
    );

    return (
      <>
        <div className="focus-scrim is-open" aria-hidden="true" />
        <div className="burst-stage" role="dialog" aria-modal="false" aria-label="惩罚响应">
          <div className="penalty-orb" data-testid="penalty-total">
            +{chain.total}
          </div>

          <div className="punish-chain-track" data-testid="punish-chain">
            {chain.segments.map((seg, idx) => {
              const colorKey = seg.color ?? "W";
              return (
                <span key={idx} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  {idx > 0 ? <span style={{ opacity: 0.6 }}>›</span> : null}
                  <span className={`chain-seg${idx === 0 ? " chain-seg--init" : ""}`}>
                    <i
                      className="chain-dot"
                      style={{ background: UNO_COLORS[colorKey].base }}
                    />
                    {nameOf(seg.seat)} +{seg.draw}
                  </span>
                </span>
              );
            })}
          </div>

          {leftMs !== null ? (
            <div className="timer-row">
              <div className="timer-track">
                <div className="timer-fill" style={{ transform: `scaleX(${ratio.toFixed(3)})` }} />
              </div>
              <span className="timer-num">{Math.ceil(leftMs / 1000)}s</span>
            </div>
          ) : null}

          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 10 }}>
            {specialActions.map((act, idx) => (
              <button
                key={`sp-${idx}`}
                type="button"
                className="btn btn--gold btn--cta-sub"
                onClick={() => onDispatch(act)}
              >
                {buttonLabel(act, snapshot, nameOf)}
              </button>
            ))}
            {acceptActions.map((act, idx) => (
              <button
                key={`acc-${idx}`}
                type="button"
                className="btn btn--danger btn--cta"
                onClick={() => onDispatch(act)}
              >
                {act.choice === "accept" ? eatLabel(snapshot) : buttonLabel(act, snapshot, nameOf)}
              </button>
            ))}
          </div>
        </div>
      </>
    );
  }

  // 7. 其余响应窗口（结盟 / 影歌亮牌 / 摸牌确认 / 打断）
  if (respondActions.length === 0) return null;

  return (
    <>
      <div className="focus-scrim is-open" aria-hidden="true" />
      <div
        className="burst-stage burst-stage--panel"
        role="dialog"
        aria-modal="true"
        aria-label="响应选择"
      >
        <strong style={{ fontSize: 16, color: "var(--gold-hi)", textAlign: "center" }}>
          {sayFor(snapshot, nameOf)}
        </strong>

        {leftMs !== null ? (
          <div className="timer-row">
            <div className="timer-track">
              <div className="timer-fill" style={{ transform: `scaleX(${ratio.toFixed(3)})` }} />
            </div>
            <span className="timer-num">{Math.ceil(leftMs / 1000)}s</span>
          </div>
        ) : null}

        <div className="burst-actions">
          {respondActions.map((act, idx) => {
            const isPass =
              act.choice === "pass" ||
              act.choice === "decline" ||
              act.choice === "refuse" ||
              act.choice === "keep";
            return (
              <button
                key={idx}
                type="button"
                className={`btn btn--cta-sub ${isPass ? "btn--ghost" : "btn--gold"}`}
                onClick={() => onDispatch(act)}
              >
                {buttonLabel(act, snapshot, nameOf)}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
