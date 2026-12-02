"use client";

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LOBBY_BGM } from "@roft/client-core";
import { SEAT_AVATAR_GRADIENTS } from "@roft/design-tokens";
import { AudioControl } from "@/components/cartoon/AudioControl";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { useAudio } from "@/lib/audio";
import { hasSupabaseConfig, useRoomGameStore } from "@/lib/game-client";

export default function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code: rawCode } = use(params);
  const code = rawCode.toUpperCase();
  const router = useRouter();
  const { store, state, authError, authRequired } = useRoomGameStore(code);
  const { playSfx, syncBgm } = useAudio();
  const [copied, setCopied] = useState(false);
  const [addingSlotIdx, setAddingSlotIdx] = useState<number | null>(null);
  const [metaRetryHint, setMetaRetryHint] = useState<string | null>(null);

  useEffect(() => {
    syncBgm(LOBBY_BGM);
  }, [syncBgm]);

  const room = state?.room;
  const members = state?.members ?? [];
  const youUserId = state?.user?.id;
  const pendingMetaOp = state?.pendingMetaOp ?? null;
  const addingBot = pendingMetaOp?.op === "addBot";
  const removingBotId = pendingMetaOp?.op === "removeBot" ? pendingMetaOp.userId : null;
  const togglingReady = pendingMetaOp?.op === "toggleReady";
  const startingGame = Boolean(state?.submitting);
  const metaBusy = pendingMetaOp !== null || startingGame;
  const prevMemberCountRef = useRef<number | null>(null);

  useEffect(() => {
    if (!room) return;
    if (prevMemberCountRef.current === null) {
      prevMemberCountRef.current = members.length;
      return;
    }
    if (members.length > prevMemberCountRef.current) {
      playSfx("room_join");
    } else if (members.length < prevMemberCountRef.current) {
      playSfx("room_leave");
    }
    prevMemberCountRef.current = members.length;
  }, [room, members.length, playSfx]);

  useEffect(() => {
    if (authRequired) {
      router.replace(`/login?next=${encodeURIComponent(`/room/${code}`)}`);
    }
  }, [authRequired, code, router]);

  // 开局或终局自动切入牌桌/结算页
  useEffect(() => {
    if (room?.status === "playing" || room?.status === "finished") {
      router.replace(`/game/${code}`);
    }
  }, [room?.status, code, router]);

  const isHost = Boolean(room && youUserId && room.hostUserId === youUserId);
  const selfMember = members.find((m) => m.userId === youUserId);
  // 房主直接点「开始开桌」，AI 默认就绪；其余真人需已准备
  const readyCount = members.filter((m) => m.ready || m.isBot || m.userId === room?.hostUserId).length;
  const notReadyCount = members.length - readyCount;
  const canStart = Boolean(
    store &&
      isHost &&
      selfMember &&
      room?.status === "lobby" &&
      members.length >= 3 &&
      members.length <= 4 &&
      notReadyCount === 0 &&
      !state?.submitting,
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      playSfx("ui_click");
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore
    }
  };

  const handleLeave = async () => {
    playSfx("ui_click");
    await store?.leaveRoom();
    router.push("/");
  };

  const handleAddBot = async (slotIdx: number) => {
    if (!isHost || !store || metaBusy) return;
    playSfx("ui_click");
    setMetaRetryHint(null);
    setAddingSlotIdx(slotIdx);
    const res = await store.addBot();
    setAddingSlotIdx(null);
    if (!res.ok) {
      playSfx("ui_error");
      setMetaRetryHint("添加 AI 失败，请点击空位重试。");
    }
  };

  const handleRemoveBot = async (botUserId: string) => {
    if (!isHost || !store || metaBusy) return;
    playSfx("ui_click");
    setMetaRetryHint(null);
    const res = await store.removeBot(botUserId);
    if (!res.ok) {
      playSfx("ui_error");
      setMetaRetryHint("请离 AI 失败，请稍后重试。");
    }
  };

  const handleToggleReady = async () => {
    if (!store || !selfMember || metaBusy) return;
    playSfx("room_ready");
    setMetaRetryHint(null);
    const res = await store.toggleReady(!selfMember.ready);
    if (!res.ok) {
      playSfx("ui_error");
    }
  };

  const handleStartGame = async () => {
    if (!canStart || !store || metaBusy) return;
    playSfx("ui_click");
    setMetaRetryHint(null);
    const res = await store.startGame();
    if (!res.ok) {
      playSfx("ui_error");
    }
  };

  const emptyCount = Math.max(0, 4 - members.length);

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <header className="hud-bar">
        <div className="hud-group">
          <button type="button" className="icon-btn" onClick={() => void handleLeave()}>
            ‹ 离开
          </button>
          <AudioControl showTrackStatus={false} />
          <span className="room-pill">
            <i className="pack-dot" />
            {room?.rulePack === "gods" ? "诸神包" : "基础包"}
          </span>
        </div>
        <span className="room-pill">{state?.connection === "connected" ? "已连线" : "连接中…"}</span>
      </header>

      <main className="room-main">
        <div className="code-hero">
          <div>
            <small>房间码</small>
            <strong>{code}</strong>
          </div>
          <button
            type="button"
            className="btn btn--indigo btn--sm"
            onClick={() => void handleCopy()}
          >
            {copied ? "已复制 ✓" : "复制邀请"}
          </button>
        </div>

        <div className="seat-grid">
          {members.map((m) => {
            const seatIsHost = room?.hostUserId === m.userId;
            return (
              <div key={m.userId} className={`lobby-seat${m.ready ? " is-ready" : ""}`}>
                {seatIsHost ? <span className="seat-badge">房主</span> : null}
                {m.isBot ? <span className="seat-badge seat-badge--bot">AI</span> : null}
                {isHost && m.isBot ? (
                  <button
                    type="button"
                    className="seat-kick"
                    aria-label={`请离 ${m.username}`}
                    disabled={metaBusy}
                    onClick={() => void handleRemoveBot(m.userId)}
                  >
                    {removingBotId === m.userId ? (
                      <span className="btn-spinner" aria-hidden="true" />
                    ) : (
                      "×"
                    )}
                  </button>
                ) : null}

                <span
                  className="avatar"
                  style={{ background: SEAT_AVATAR_GRADIENTS[m.seat % SEAT_AVATAR_GRADIENTS.length] }}
                >
                  {m.username.slice(0, 1)}
                </span>
                {!m.isBot && hasSupabaseConfig() ? (
                  <Link
                    href={`/profile/${m.userId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontWeight: 900, textDecoration: "underline", textUnderlineOffset: 3 }}
                    title={`查看 ${m.username} 的命盘`}
                  >
                    {m.username}
                  </Link>
                ) : (
                  <strong>{m.username}</strong>
                )}
                <span className="seat-state">
                  {m.isBot ? "AI 就绪" : m.ready ? "已准备" : "未准备"}
                </span>
              </div>
            );
          })}

          {Array.from({ length: emptyCount }).map((_, idx) => {
            const isAddingHere = addingBot && (addingSlotIdx === idx || (addingSlotIdx === null && idx === 0));
            return (
              <button
                key={`empty-${idx}`}
                type="button"
                className="lobby-seat is-empty"
                disabled={!isHost || metaBusy}
                aria-busy={isAddingHere}
                data-testid={`add-bot-slot-${idx}`}
                onClick={() => void handleAddBot(idx)}
              >
                {isAddingHere ? (
                  <>
                    <span className="btn-spinner btn-spinner--lg" aria-hidden="true" />
                    <span style={{ color: "var(--gold-hi)", fontSize: 12, fontWeight: 800 }}>
                      正在添加 AI…
                    </span>
                  </>
                ) : (
                  <>
                    <strong style={{ fontSize: 26, color: "var(--gold)" }}>+</strong>
                    <span style={{ color: "var(--ink-soft)", fontSize: 12 }}>
                      {isHost ? "添加 AI 补位" : "等待玩家加入"}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>

        {authError || state?.error || metaRetryHint ? (
          <div
            className="room-pill"
            role="alert"
            style={{ justifyContent: "center", borderColor: "var(--danger)", color: "#ffb8c4" }}
          >
            {authError ?? state?.error?.text ?? metaRetryHint}
          </div>
        ) : null}
      </main>

      <footer className="room-foot">
        <button
          type="button"
          className={`btn ${selfMember?.ready ? "btn--indigo" : "btn--ghost"}`}
          disabled={!store || !selfMember || metaBusy}
          aria-busy={togglingReady}
          onClick={() => void handleToggleReady()}
        >
          {togglingReady ? (
            <>
              <span className="btn-spinner" aria-hidden="true" />
              <span>提交中…</span>
            </>
          ) : selfMember?.ready ? (
            "已准备 ✓"
          ) : (
            "点击准备"
          )}
        </button>
        <button
          type="button"
          className="btn btn--gold"
          disabled={!canStart || metaBusy}
          aria-busy={startingGame}
          onClick={() => void handleStartGame()}
        >
          {startingGame ? (
            <>
              <span className="btn-spinner" aria-hidden="true" />
              <span>开桌中…</span>
            </>
          ) : members.length < 3 ? (
            `需满 3 人 (${members.length}/3)`
          ) : notReadyCount > 0 ? (
            `等待 ${notReadyCount} 人准备`
          ) : isHost ? (
            "开始开桌 ›"
          ) : (
            "等待房主开桌"
          )}
        </button>
      </footer>
    </div>
  );
}
