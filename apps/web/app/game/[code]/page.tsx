"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { ClientEvent } from "@roft/protocol";
import { ArenaView } from "@/components/cartoon/ArenaView";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { ResultView } from "@/components/cartoon/ResultView";
import { fetchOlderRoomEvents, useRoomGameStore } from "@/lib/game-client";

export default function GamePage({ params }: { params: Promise<{ code: string }> }) {
  const { code: rawCode } = use(params);
  const code = rawCode.toUpperCase();
  const router = useRouter();
  const { store, state, authError } = useRoomGameStore(code);
  const [olderEvents, setOlderEvents] = useState<ClientEvent[]>([]);
  const [hasOlderOnServer, setHasOlderOnServer] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // 房主重开回等候室时自动跳转并重置历史分页缓存
  useEffect(() => {
    if (state?.room?.status === "lobby") {
      setOlderEvents([]);
      setHasOlderOnServer(true);
      router.replace(`/room/${code}`);
    }
  }, [state?.room?.status, code, router]);

  useEffect(() => {
    setOlderEvents([]);
    setHasOlderOnServer(true);
    setLoadingOlder(false);
  }, [code]);

  const mergedEvents = useMemo(() => {
    const live = state?.events ?? [];
    if (olderEvents.length === 0) return live;
    const bySeq = new Map<number, ClientEvent>();
    for (const e of olderEvents) bySeq.set(e.seq, e);
    for (const e of live) bySeq.set(e.seq, e);
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }, [olderEvents, state?.events]);

  const earliestSeq = mergedEvents.length > 0 ? mergedEvents[0].seq : undefined;
  const canFetchOlder = Boolean(hasOlderOnServer && earliestSeq !== undefined && earliestSeq > 1);

  const handleLoadOlderLogs = useCallback(async () => {
    if (!canFetchOlder || loadingOlder || earliestSeq === undefined) return;
    setLoadingOlder(true);
    try {
      const page = await fetchOlderRoomEvents(code, earliestSeq, 30);
      if (page.events.length > 0) {
        setOlderEvents((prev) => {
          const map = new Map<number, ClientEvent>();
          for (const e of page.events) map.set(e.seq, e);
          for (const e of prev) map.set(e.seq, e);
          return [...map.values()].sort((a, b) => a.seq - b.seq);
        });
      }
      setHasOlderOnServer(page.hasMore && page.events.length > 0);
    } catch {
      // 网络失败保持可重试状态
    } finally {
      setLoadingOlder(false);
    }
  }, [canFetchOlder, loadingOlder, earliestSeq, code]);

  const snapshot = state?.snapshot;
  const room = state?.room;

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
      events={mergedEvents}
      hasMoreLogsOnServer={canFetchOlder}
      loadingMoreLogs={loadingOlder}
      onLoadOlderLogs={() => void handleLoadOlderLogs()}
      pending={state.pending}
      cues={state.cues}
      handDelta={state.handDelta}
      error={state.error}
      connectionText={connectionText}
      onExit={() => {
        void store.leaveRoom();
        router.push("/");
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
