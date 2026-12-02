"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RulePack } from "@roft/engine";
import { LOBBY_BGM } from "@roft/client-core";
import { skillArtBackgroundStyle } from "@roft/design-tokens";
import { AudioControl } from "@/components/cartoon/AudioControl";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { UnoCard } from "@/components/cartoon/UnoCard";
import { useAudio } from "@/lib/audio";
import {
  AuthRequiredError,
  createRoomViaGateway,
  hasSupabaseConfig,
  loadActiveProfile,
  previewRoomViaGateway,
  signOutSession,
  updateNickname,
  type ActiveProfile,
} from "@/lib/game-client";

export default function LobbyPage() {
  const router = useRouter();
  const { playSfx, syncBgm } = useAudio();
  const isCloudAuth = hasSupabaseConfig();
  const [rulePack, setRulePack] = useState<RulePack>("base");
  const [profile, setProfile] = useState<ActiveProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(!isCloudAuth);
  const [joinOpen, setJoinOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    syncBgm(LOBBY_BGM);
  }, [syncBgm]);

  useEffect(() => {
    let active = true;
    void loadActiveProfile().then((loaded) => {
      if (!active) return;
      if (isCloudAuth && !loaded) {
        router.replace("/login");
        return;
      }
      setProfile(loaded);
      setNameDraft(loaded?.username ?? "");
      setAuthChecked(true);
    });
    return () => {
      active = false;
    };
  }, [isCloudAuth, router]);

  const handleCreateRoom = async () => {
    playSfx("ui_click");
    setBusy(true);
    setErrorText(null);
    try {
      const created = await createRoomViaGateway(rulePack);
      setProfile({
        id: created.session.user.id,
        username: created.session.user.username,
        kind: created.session.kind,
      });
      router.push(`/room/${created.code}`);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        router.replace("/login");
        return;
      }
      playSfx("ui_error");
      setErrorText(err instanceof Error ? err.message : "创建房间失败，请检查游戏服务是否启动");
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async () => {
    const code = roomCode.trim().toUpperCase();
    if (code.length < 4) return;
    playSfx("ui_click");
    setBusy(true);
    setErrorText(null);
    try {
      const preview = await previewRoomViaGateway(code);
      if (!preview) {
        playSfx("ui_error");
        setErrorText("找不到该房间码");
        return;
      }
      setJoinOpen(false);
      router.push(
        preview.status === "playing" || preview.status === "finished"
          ? `/game/${preview.code}`
          : `/room/${preview.code}`,
      );
    } catch {
      playSfx("ui_error");
      setErrorText("连接游戏服务失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveName = async () => {
    const next = nameDraft.trim().slice(0, 24);
    if (next.length < 2) return;
    setBusy(true);
    setErrorText(null);
    try {
      const session = await updateNickname(next);
      setProfile({ id: session.user.id, username: session.user.username, kind: session.kind });
      setNameOpen(false);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        router.replace("/login");
        return;
      }
      setErrorText(err instanceof Error ? err.message : "修改昵称失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOutSession();
      router.replace("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const displayName = profile?.username ?? (isCloudAuth ? "载入中…" : "本地玩家");

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <header className="hud-bar">
        {isCloudAuth ? (
          <Link className="profile-pill" href={profile ? `/profile/${profile.id}` : "/profile"}>
            <span
              className="avatar"
              style={skillArtBackgroundStyle("spade-1", "avatar") ?? undefined}
              aria-hidden="true"
            />
            <strong>{displayName}</strong>
          </Link>
        ) : (
          <button
            type="button"
            className="profile-pill"
            onClick={() => {
              setNameDraft(profile?.username ?? "");
              setNameOpen(true);
            }}
          >
            <span
              className="avatar"
              style={skillArtBackgroundStyle("spade-1", "avatar") ?? undefined}
              aria-hidden="true"
            />
            <strong>{displayName}</strong>
          </button>
        )}

        <div className="hud-group">
          <AudioControl />
          {isCloudAuth ? (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={() => void handleSignOut()}
            >
              退出
            </button>
          ) : (
            <Link className="icon-btn icon-btn--square" href="/encyclopedia" aria-label="技能图鉴">
              ♠
            </Link>
          )}
        </div>
      </header>

      <main className="lobby-main">
        <div className="lobby-head">
          <span className="badge-pill">诸神降临 4.1</span>
          <h1 className="art-title">选个牌局</h1>
        </div>

        <div className="mode-grid" role="radiogroup" aria-label="选择规则包">
          <button
            type="button"
            className={`mode-card${rulePack === "base" ? " is-selected" : ""}`}
            aria-checked={rulePack === "base"}
            onClick={() => {
              playSfx("ui_click");
              setRulePack("base");
            }}
          >
            <span
              className="mode-bg"
              style={skillArtBackgroundStyle("spade-1", "card") ?? undefined}
              aria-hidden="true"
            />
            <span className="mode-tick" aria-hidden="true">
              ✓
            </span>
            <span className="mode-fan" aria-hidden="true">
              <UnoCard demoSpec={{ color: "G", face: "5" }} />
              <UnoCard demoSpec={{ color: "B", face: "7" }} />
              <UnoCard demoSpec={{ color: "R", face: "3" }} />
            </span>
            <span className="mode-foot">
              <strong>基础包</strong>
              <span>经典牌组 · 3–4 人</span>
            </span>
          </button>

          <button
            type="button"
            className={`mode-card mode-card--gods${rulePack === "gods" ? " is-selected" : ""}`}
            aria-checked={rulePack === "gods"}
            onClick={() => {
              playSfx("ui_click");
              setRulePack("gods");
            }}
          >
            <span
              className="mode-bg"
              style={skillArtBackgroundStyle("diamond-2", "card") ?? undefined}
              aria-hidden="true"
            />
            <span className="mode-tick" aria-hidden="true">
              ✓
            </span>
            <span className="mode-fan" aria-hidden="true">
              <UnoCard demoSpec={{ color: "Y", face: "+2" }} />
              <UnoCard demoSpec={{ color: "W", face: "shuffle" }} />
              <UnoCard demoSpec={{ color: "W", face: "poison" }} />
            </span>
            <span className="mode-foot">
              <strong>诸神包</strong>
              <span>含毒牌 · 洗牌</span>
            </span>
          </button>
        </div>

        <div className="lobby-cta">
          <button
            type="button"
            className="btn btn--gold"
            disabled={busy || !authChecked}
            onClick={() => void handleCreateRoom()}
          >
            {busy ? "创建中…" : "创建房间 ›"}
          </button>
          <button
            type="button"
            className="btn btn--indigo"
            disabled={!authChecked}
            onClick={() => {
              playSfx("ui_modal");
              setErrorText(null);
              setJoinOpen(true);
            }}
          >
            输入房间码
          </button>
        </div>

        {errorText ? (
          <div className="room-pill" style={{ justifyContent: "center", borderColor: "var(--danger)", color: "#ffb8c4" }}>
            {errorText}
          </div>
        ) : null}
      </main>

      <BottomNav current="lobby" />

      {joinOpen ? (
        <div className="modal-layer" onClick={() => setJoinOpen(false)}>
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>输入房间码</h2>
              <button
                type="button"
                className="icon-btn icon-btn--square"
                aria-label="关闭"
                onClick={() => setJoinOpen(false)}
              >
                ×
              </button>
            </div>
            <input
              className="code-input"
              type="text"
              maxLength={6}
              placeholder="KX7Q2M"
              value={roomCode}
              onChange={(e) => {
                setErrorText(null);
                setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
              }}
            />
            {errorText ? (
              <div
                className="room-pill"
                role="alert"
                style={{ justifyContent: "center", borderColor: "var(--danger)", color: "#ffb8c4", marginBottom: 10 }}
              >
                {errorText}
              </div>
            ) : null}
            <button
              type="button"
              className="btn btn--gold"
              style={{ width: "100%" }}
              disabled={busy || roomCode.length < 4}
              onClick={() => void handleJoinRoom()}
            >
              进入房间
            </button>
          </div>
        </div>
      ) : null}

      {nameOpen ? (
        <div className="modal-layer" onClick={() => setNameOpen(false)}>
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>修改本地昵称</h2>
              <button
                type="button"
                className="icon-btn icon-btn--square"
                aria-label="关闭"
                onClick={() => setNameOpen(false)}
              >
                ×
              </button>
            </div>
            <input
              className="name-input"
              type="text"
              minLength={2}
              maxLength={24}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="输入牌桌昵称（2–24 字）"
            />
            <button
              type="button"
              className="btn btn--gold"
              style={{ width: "100%" }}
              disabled={busy || nameDraft.trim().length < 2}
              onClick={() => void handleSaveName()}
            >
              确认昵称
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
