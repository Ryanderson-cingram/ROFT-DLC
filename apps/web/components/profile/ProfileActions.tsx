"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOutSession, updateNickname } from "@/lib/game-client";

export interface ProfileActionsProps {
  currentUsername: string;
}

/**
 * 个人命盘页的本人账号操作条（修改昵称 / 修改密码 / 退出登录）。
 * 严格遵循 `0010_bots.sql` 列级权限：改名走 `UPDATE (username)`。
 */
export function ProfileActions({ currentUsername }: ProfileActionsProps) {
  const router = useRouter();
  const [nameOpen, setNameOpen] = useState(false);
  const [draft, setDraft] = useState(currentUsername);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = draft.trim();
    if (next.length < 2 || next.length > 24) {
      setError("昵称需要 2–24 个字");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await updateNickname(next);
      setNameOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "修改昵称失败");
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

  return (
    <>
      <div className="profile-actions">
        <button
          type="button"
          className="btn btn--indigo btn--sm"
          disabled={busy}
          onClick={() => {
            setDraft(currentUsername);
            setError(null);
            setNameOpen(true);
          }}
        >
          修改昵称
        </button>
        <Link className="btn btn--ghost btn--sm" href="/auth/reset">
          修改密码
        </Link>
        <button
          type="button"
          className="btn btn--danger btn--sm"
          disabled={busy}
          onClick={() => void handleSignOut()}
        >
          退出登录
        </button>
      </div>

      {nameOpen ? (
        <div className="modal-layer" onClick={() => setNameOpen(false)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="修改昵称" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>修改牌桌昵称</h2>
              <button
                type="button"
                className="icon-btn icon-btn--square"
                aria-label="关闭"
                onClick={() => setNameOpen(false)}
              >
                ×
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveName(e)}>
              <input
                className="name-input"
                type="text"
                minLength={2}
                maxLength={24}
                required
                value={draft}
                onChange={(e) => {
                  setError(null);
                  setDraft(e.target.value);
                }}
                placeholder="输入新昵称（2–24 字）"
                autoFocus
              />
              {error ? (
                <div
                  className="room-pill"
                  role="alert"
                  style={{ justifyContent: "center", borderColor: "var(--danger)", color: "#ffb8c4", marginBottom: 10 }}
                >
                  {error}
                </div>
              ) : null}
              <button
                type="submit"
                className="btn btn--gold"
                style={{ width: "100%" }}
                disabled={busy || draft.trim().length < 2}
              >
                {busy ? "保存中…" : "确认修改"}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
