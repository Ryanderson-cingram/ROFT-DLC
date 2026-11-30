"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { UnoCard } from "@/components/cartoon/UnoCard";
import { authMessage } from "@/lib/auth-copy";
import { hasSupabaseConfig } from "@/lib/game-client";
import { createClient } from "@/lib/supabase/client";
import "../../login/login.css";

const MIN_PW = 6;

/**
 * 重设 / 修改密码页：
 * - 来自邮件重设链接时，`createBrowserClient` 自动完成 PKCE code 兑换并建立会话；
 * - 已登录玩家从个人命盘点「修改密码」直达本页也可直接改密，改完自动回大厅。
 */
export default function ResetPasswordPage() {
  const router = useRouter();
  const pwId = useId();

  const [ready, setReady] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [caps, setCaps] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hasSupabaseConfig()) {
      setReady(false);
      return;
    }
    (async () => {
      const { data } = await createClient().auth.getUser();
      setReady(Boolean(data.user && !data.user.is_anonymous));
    })();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < MIN_PW) {
      setError(`密码至少 ${MIN_PW} 位。`);
      return;
    }
    setBusy(true);
    setError(null);
    const { error: updateError } = await createClient().auth.updateUser({ password });
    if (updateError) {
      setBusy(false);
      setError(authMessage(updateError));
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <main className="auth-main">
        <div className="auth-fan" aria-hidden="true">
          <UnoCard demoSpec={{ color: "G", face: "7" }} />
          <UnoCard demoSpec={{ color: "Y", face: "+2" }} />
          <UnoCard demoSpec={{ color: "W", face: "+4" }} />
          <UnoCard demoSpec={{ color: "R", face: "skip" }} />
          <UnoCard demoSpec={{ color: "B", face: "3" }} />
        </div>

        <div className="auth-head">
          <span className="badge-pill">ROFT-DLC · 诸神降临 4.1</span>
          {ready === null ? (
            <>
              <h1 className="art-title">验证链接</h1>
              <p className="auth-sub">正在核对身份…</p>
            </>
          ) : ready === false ? (
            <>
              <h1 className="art-title">链接已失效</h1>
              <p className="auth-sub">
                多半是链接已过期，或换了另一个浏览器打开。回登录页重新发一封即可。
              </p>
            </>
          ) : (
            <>
              <h1 className="art-title">设个新密码</h1>
              <p className="auth-sub">修改成功后直接回到大厅，无需再次登录。</p>
            </>
          )}
        </div>

        {ready === false ? (
          <div className="auth-card">
            <Link className="btn btn--gold" href="/login" style={{ width: "100%" }}>
              ‹ 返回登录页
            </Link>
          </div>
        ) : null}

        {ready === true ? (
          <>
            <form className="auth-card" onSubmit={(e) => void submit(e)}>
              <div className="auth-field-group">
                <label className="auth-label" htmlFor={pwId}>
                  新密码（至少 {MIN_PW} 位）
                </label>
                <div className="auth-pw-wrap">
                  <input
                    id={pwId}
                    className="auth-input"
                    type={showPw ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    minLength={MIN_PW}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyUp={(e) => setCaps(e.getModifierState("CapsLock"))}
                    onBlur={() => setCaps(false)}
                    placeholder={`至少 ${MIN_PW} 位`}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="auth-pw-toggle"
                    aria-pressed={showPw}
                    onClick={() => setShowPw(!showPw)}
                  >
                    {showPw ? "隐藏" : "显示"}
                  </button>
                </div>
                {caps ? (
                  <p className="auth-warn" role="status">
                    当前大写锁定（Caps Lock）已开启
                  </p>
                ) : null}
              </div>

              {error ? (
                <p className="auth-alert" role="alert">
                  {error}
                </p>
              ) : null}

              <button type="submit" className="btn btn--gold" style={{ width: "100%" }} disabled={busy}>
                {busy ? "修改中…" : "保存新密码，进大厅 ›"}
              </button>
            </form>

            <p className="auth-foot">
              <Link href="/profile">‹ 返回个人命盘</Link>
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}
