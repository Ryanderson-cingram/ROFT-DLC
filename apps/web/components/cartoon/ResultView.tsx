"use client";

import { useEffect } from "react";
import Link from "next/link";
import type { ClientSnapshot } from "@roft/engine";
import { SEAT_AVATAR_GRADIENTS, skillArtBackgroundStyle } from "@roft/design-tokens";
import { useAudio } from "@/lib/audio";
import { AudioControl } from "./AudioControl";
import { EnvBackdrop } from "./EnvBackdrop";
import { UnoCard } from "./UnoCard";

export interface ResultViewProps {
  snapshot: ClientSnapshot;
  roomCode: string;
  nameOf: (seat: number) => string;
  isHost: boolean;
  onRematch: () => void;
  onExit: () => void;
}

/** 卡通结算屏（1:1 复刻 Demo：大字标题 + 旋转射线勋章舞台 + 两侧斜卡 + 余牌排行）。 */
export function ResultView({
  snapshot,
  roomCode,
  nameOf,
  isHost,
  onRematch,
  onExit,
}: ResultViewProps) {
  const { playSfx } = useAudio();
  const isWin = snapshot.winner === snapshot.youSeat;
  const isDraw = snapshot.winner == null;

  useEffect(() => {
    playSfx({
      id: isDraw ? "result_draw" : isWin ? "result_win" : "result_lose",
      duckBgmMs: isDraw ? 1800 : 2200,
    });
  }, [isWin, isDraw, playSfx]);

  const winnerPlayer =
    snapshot.winner != null ? snapshot.players.find((p) => p.seat === snapshot.winner) : null;
  const winnerAvatar = winnerPlayer?.skillId
    ? skillArtBackgroundStyle(winnerPlayer.skillId, "avatar")
    : null;

  const title = isWin ? "大获全胜!" : isDraw ? "势均力敌" : "惜败一筹";

  return (
    <div className="screen-shell">
      <EnvBackdrop winTone={isWin} />

      <header className="hud-bar">
        <div className="hud-group">
          <button type="button" className="icon-btn" onClick={onExit}>
            ‹ 大厅
          </button>
          <AudioControl />
        </div>
        <span className="room-pill">
          <i className="pack-dot" />
          {roomCode}
        </span>
      </header>

      <main className="result-main">
        <h1 className="art-title">{title}</h1>

        <div className="medal-stage" aria-hidden="true">
          <div className="medal-rays" style={!isWin ? { opacity: 0.25 } : undefined} />
          <UnoCard className="medal-card medal-card--l" demoSpec={{ color: "B", face: "7" }} />
          <UnoCard className="medal-card medal-card--r" demoSpec={{ color: "Y", face: "2" }} />
          <div
            className="medal-circle"
            style={
              winnerAvatar ?? {
                background:
                  SEAT_AVATAR_GRADIENTS[(snapshot.winner ?? 0) % SEAT_AVATAR_GRADIENTS.length],
              }
            }
          >
            {!winnerAvatar ? (winnerPlayer ? nameOf(winnerPlayer.seat).slice(0, 1) : "平") : null}
          </div>
          <span className="medal-chip">
            {winnerPlayer ? nameOf(winnerPlayer.seat) : "平局"}
          </span>
        </div>

        <div className="roster-grid">
          {snapshot.players.map((p) => {
            const avatar = p.revealed && p.skillId ? skillArtBackgroundStyle(p.skillId, "avatar") : null;
            const winRow = p.seat === snapshot.winner;
            return (
              <div key={p.seat} className={`roster-row${winRow ? " is-winner" : ""}`}>
                <span
                  className="avatar"
                  style={
                    avatar ?? {
                      background: SEAT_AVATAR_GRADIENTS[p.seat % SEAT_AVATAR_GRADIENTS.length],
                    }
                  }
                >
                  {!avatar ? nameOf(p.seat).slice(0, 1) : null}
                </span>
                <span className="roster-name">{nameOf(p.seat)}</span>
                <strong>{p.handCount}</strong>
              </div>
            );
          })}
        </div>

        <div style={{ display: "grid", gap: 10, width: "100%", maxWidth: 320 }}>
          {isHost ? (
            <button type="button" className="btn btn--gold" onClick={onRematch}>
              再来一局 ›
            </button>
          ) : (
            <span className="room-pill" style={{ justifyContent: "center" }}>
              等待房主重开…
            </span>
          )}
          <Link className="btn btn--indigo" href="/profile" style={{ width: "100%" }}>
            查看个人命盘 ›
          </Link>
          <button type="button" className="btn btn--ghost" onClick={onExit}>
            返回大厅
          </button>
        </div>
      </main>
    </div>
  );
}
