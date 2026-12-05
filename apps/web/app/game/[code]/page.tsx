"use client";

import { use, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { selectBgmTrack } from "@roft/client-core";
import { ArenaView } from "@/components/cartoon/ArenaView";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { ResultView } from "@/components/cartoon/ResultView";
import { useAudio } from "@/lib/audio";
import { useRoomGameStore } from "@/lib/game-client";

export default function GamePage({ params }: { params: Promise<{ code: string }> }) {
  const { code: rawCode } = use(params);
  const code = rawCode.toUpperCase();
  const router = useRouter();
  const { store, state, authError, authRequired } = useRoomGameStore(code);
  const { syncBgm } = useAudio();

  useEffect(() => {
    if (authRequired) {
      router.replace(`/login?next=${encodeURIComponent(`/game/${code}`)}`);
    }
  }, [authRequired, code, router]);

  // 房主重开回等候室时自动跳转
  useEffect(() => {
    if (state?.room?.status === "lobby") {
      router.replace(`/room/${code}`);
    }
  }, [state?.room?.status, code, router]);

  const snapshot = state?.snapshot;
  const room = state?.room;

  // 牌桌 BGM：由快照纯函数 `selectBgmTrack` 派生（含吟游四曲切换与封印暂停续播），离开牌桌页自动停止
  const bgmTrack = useMemo(() => (snapshot ? selectBgmTrack(snapshot) : null), [snapshot]);
  useEffect(() => {
    syncBgm(bgmTrack);
  }, [bgmTrack, syncBgm]);
  useEffect(() => () => syncBgm(null), [syncBgm]);

  if (!snapshot || !store || !state) {
    return (
      <div className="screen-shell" style={{ alignItems: "center", justifyContent: "center", gap: 12 }}>
        <EnvBackdrop withTableDeck />
        <strong style={{ fontSize: 18, color: "var(--gold-hi)" }}>
          {authError ?? state?.error?.text ?? "正在接入牌桌…"}
        </strong>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => router.push("/")}>
          返回大厅
        </button>
      </div>
    );
  }

  if (snapshot.phase === "finished" || room?.status === "finished") {
    const isHost = Boolean(room && state.user && room.hostUserId === state.user.id);
    return (
      <ResultView
        snapshot={snapshot}
        roomCode={code}
        nameOf={store.nameOf}
        isHost={isHost}
        onRematch={() => void store.restartGame()}
        onExit={() => {
          void store.leaveRoom();
          router.push("/");
        }}
      />
    );
  }

  const connectionText =
    state.connection === "reconnecting"
      ? "重连中…"
      : state.connection === "connecting"
        ? "连线中…"
        : undefined;

  return (
    <ArenaView
      roomCode={code}
      snapshot={snapshot}
      members={state.members}
      events={state.events}
      hasMoreLogsOnServer={state.hasOlderEvents}
      loadingMoreLogs={state.loadingOlderEvents}
      onLoadOlderLogs={() => void store.loadOlderEvents(20)}
      pending={state.pending}
      inFlightAction={state.inFlightAction}
      cues={state.cues}
      handDelta={state.handDelta}
      lastEmote={state.lastEmote}
      error={state.error}
      connectionText={connectionText}
      onExit={() => {
        void store.leaveRoom();
        router.push("/");
      }}
      onSendEmote={(emoteId) => {
        store.sendEmote(emoteId);
      }}
      onDispatch={(action) => void store.triggerAction(action)}
      onPlayCards={(cards, opts) => void store.playCards(cards, opts)}
      onStartPickMany={() => store.startPickMany()}
      onTogglePendingCard={(id) => void store.togglePendingCard(id)}
      onConfirmPickMany={() => void store.confirmPickMany()}
      onPickColor={(c) => void store.pickColor(c)}
      onPickShuffleMode={(m) => void store.pickShuffleMode(m)}
      onPickDeclaration={(c, face) => void store.pickDeclaration(c, face)}
      onCancelPending={() => store.cancelPending()}
      onAckCue={(id) => store.ackCue(id)}
      onClearError={() => store.clearError()}
    />
  );
}
