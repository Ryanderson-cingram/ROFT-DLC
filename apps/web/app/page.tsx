"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RulePack } from "@roft/engine";
import { skillArtBackgroundStyle } from "@roft/design-tokens";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { UnoCard } from "@/components/cartoon/UnoCard";
import {
  createRoomViaGateway,
  loadActiveNickname,
  previewRoomViaGateway,
  updateNickname,
} from "@/lib/game-client";

export default function LobbyPage() {
  const router = useRouter();
  const [rulePack, setRulePack] = useState<RulePack>("base");
  const [nickname, setNickname] = useState("阿凛");
  const [joinOpen, setJoinOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("阿凛");
  const [roomCode, setRoomCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadActiveNickname().then((saved) => {
      if (active && saved) {
        setNickname(saved);
        setNameDraft(saved);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCreateRoom = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      const created = await createRoomViaGateway(rulePack, nickname);
      setNickname(created.session.user.username);
      router.push(`/room/${created.code}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "创建房间失败，请检查游戏服务是否启动");
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async () => {
    const code = roomCode.trim().toUpperCase();
    if (code.length < 4) return;
    setBusy(true);
    setErrorText(null);
    try {
      const preview = await previewRoomViaGateway(code);
      if (!preview) {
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
      setErrorText("连接游戏服务失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveName = async () => {
    const next = nameDraft.trim().slice(0, 16);
    if (next.length < 2) return;
    setBusy(true);
    setErrorText(null);
    try {
      const session = await updateNickname(next);
      setNickname(session.user.username);
      setNameOpen(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "修改昵称失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <header className="hud-bar">
        <button
          type="button"
          className="profile-pill"
          onClick={() => {
            setNameDraft(nickname);
            setNameOpen(true);
          }}
        >
          <span
            className="avatar"
            style={skillArtBackgroundStyle("spade-1", "avatar") ?? undefined}
            aria-hidden="true"
          />
          <strong>{nickname}</strong>
        </button>

        <div className="hud-group">
          <Link className="icon-btn icon-btn--square" href="/encyclopedia" aria-label="技能图鉴">
            ♠
          </Link>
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
            onClick={() => setRulePack("base")}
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
            onClick={() => setRulePack("gods")}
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
            disabled={busy}
            onClick={() => void handleCreateRoom()}
          >
            {busy ? "创建中…" : "创建房间 ›"}
          </button>
          <button
            type="button"
            className="btn btn--indigo"
            onClick={() => {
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

      <nav className="bottom-nav" aria-label="主导航">
        <Link className="nav-item is-current" href="/">
          <b>◆</b>大厅
        </Link>
        <Link className="nav-item" href="/encyclopedia">
          <b>♠</b>技能图鉴
        </Link>
      </nav>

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
              <h2>修改昵称</h2>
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
              maxLength={16}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="输入牌桌昵称（2–16 字）"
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
