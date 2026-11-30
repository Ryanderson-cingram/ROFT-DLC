"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { UnoCard } from "@/components/cartoon/UnoCard";
import { authMessage } from "@/lib/auth-copy";
import { hasSupabaseConfig } from "@/lib/game-client";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/client";
import "./login.css";

/**
 * 正式账号两步入席：
 * 1. `auth`：邮箱 + 密码登录或注册（已彻底关闭匿名登录，发现历史残留匿名会话自动清理）；
 * 2. `name`：首次入席设定 2–24 字牌桌昵称（遵循 `0010_bots.sql` 列级权限，仅用 `ignoreDuplicates: true` 建档）。
 */
type Step = "checking" | "auth" | "name" | "local";

const MIN_PW = 6;

export default function LoginPage() {
  const router = useRouter();
  const emailId = useId();
  const pwId = useId();
  const nickId = useId();

  const [step, setStep] = useState<Step>("checking");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [caps, setCaps] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nextRef = useRef("/");

  const routeByProfile = useCallback(
    async (userId: string) => {
      const { data } = await createClient()
        .from("profiles")
        .select("id")
        .eq("id", userId)
        .maybeSingle();
      if (data) {
        router.replace(nextRef.current);
        router.refresh();
        return;
      }
      setBusy(false);
      setStep("name");
    },
    [router],
  );

  useEffect(() => {
    nextRef.current = safeNext(new URLSearchParams(window.location.search).get("next"));
    if (!hasSupabaseConfig()) {
      setStep("local");
      return;
    }

    (async () => {
      const supabase = createClient();
      const { data } = await supabase.auth.getUser();
      if (!data.user) {
        setStep("auth");
        return;
      }
      // 历史残留匿名会话自动退出，强制切换为正式账号登录
      if (data.user.is_anonymous) {
        await supabase.auth.signOut();
        setNotice("匿名体验已关闭，请登录或注册正式账号以保存你的命盘战绩。");
        setStep("auth");
        return;
      }
      await routeByProfile(data.user.id);
    })();
  }, [routeByProfile]);

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    const mail = email.trim();
    if (!mail.includes("@") || password.length < MIN_PW) {
      setError(`请填写完整邮箱，且密码至少 ${MIN_PW} 位。`);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);

    const supabase = createClient();
    const { data, error: authError } =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email: mail, password })
        : await supabase.auth.signUp({ email: mail, password });

    if (authError) {
      setBusy(false);
      setError(authMessage(authError));
      return;
    }

    // 若后台开启了邮箱验证，signUp 不立即签发会话（保持兜底兼容）
    if (!data.session) {
      setBusy(false);
      setMode("signin");
      setPassword("");
      setNotice(`确认邮件已发至 ${mail}，点完验证链接后回来登录即可。`);
      return;
    }
    await routeByProfile(data.session.user.id);
  }

  async function sendReset() {
    const mail = email.trim();
    if (!mail.includes("@")) {
      setError("请先填上你的邮箱，我会把重设密码链接发过去。");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const { error: resetError } = await createClient().auth.resetPasswordForEmail(mail, {
      redirectTo: `${window.location.origin}/auth/reset`,
    });
    setBusy(false);
    if (resetError) {
      setError(authMessage(resetError));
      return;
    }
    setNotice(`重设链接已发至 ${mail}（如该邮箱已注册）。请在当前浏览器打开邮件里的链接。`);
  }

  async function submitName(e: React.FormEvent) {
    e.preventDefault();
    const username = name.trim();
    if (username.length < 2 || username.length > 24) {
      setError("昵称需要 2–24 个字。");
      return;
    }
    setBusy(true);
    setError(null);

    const supabase = createClient();
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user || auth.user.is_anonymous) {
      setBusy(false);
      setStep("auth");
      setError("登录状态已过期，请重新登录。");
      return;
    }

    // 遵循 0010_bots.sql 列级权限：建档必须用 ignoreDuplicates: true（ON CONFLICT DO NOTHING）
    const { error: profileError } = await supabase
      .from("profiles")
      .upsert({ id: auth.user.id, username }, { onConflict: "id", ignoreDuplicates: true });

    if (profileError) {
      setBusy(false);
      setError("保存昵称失败：" + profileError.message);
      return;
    }
    router.replace(nextRef.current);
    router.refresh();
  }

  async function signOut() {
    await createClient().auth.signOut();
    setStep("auth");
    setName("");
    setPassword("");
    setError(null);
    setNotice(null);
  }

  function switchMode(next: "signin" | "signup") {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  const signup = mode === "signup";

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

          {step === "checking" ? (
            <>
              <h1 className="art-title">入席确认</h1>
              <p className="auth-sub">正在核对登录状态…</p>
            </>
          ) : null}

          {step === "local" ? (
            <>
              <h1 className="art-title">本地开发模式</h1>
              <p className="auth-sub">当前未配置云端 Supabase，可直接进入大厅使用本地调试会话。</p>
            </>
          ) : null}

          {step === "auth" ? (
            <>
              <h1 className="art-title">{signup ? "开个账号" : "回到牌桌"}</h1>
              <p className="auth-sub">
                {signup
                  ? `一个邮箱 + 密码（至少 ${MIN_PW} 位），注册完取个昵称即可入座。`
                  : "登录后自动同步你的命盘战绩、连胜纪录与封泥成就。"}
              </p>
            </>
          ) : null}

          {step === "name" ? (
            <>
              <h1 className="art-title">先取个名字</h1>
              <p className="auth-sub">同桌牌友与榜单都会通过这个昵称认出你。</p>
            </>
          ) : null}
        </div>

        {step === "local" ? (
          <div className="auth-card">
            <Link className="btn btn--gold" href="/" style={{ width: "100%" }}>
              直接进入大厅 ›
            </Link>
          </div>
        ) : null}

        {step === "auth" ? (
          <>
            <form className="auth-card" onSubmit={(e) => void submitAuth(e)}>
              <div className="auth-tabs" role="tablist" aria-label="账号方式">
                <button
                  type="button"
                  aria-pressed={!signup}
                  onClick={() => switchMode("signin")}
                >
                  登录
                </button>
                <button
                  type="button"
                  aria-pressed={signup}
                  onClick={() => switchMode("signup")}
                >
                  注册
                </button>
              </div>

              <div className="auth-field-group">
                <label className="auth-label" htmlFor={emailId}>
                  邮箱
                </label>
                <input
                  id={emailId}
                  className="auth-input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  spellCheck={false}
                  autoFocus
                />
              </div>

              <div className="auth-field-group">
                <div className="auth-label-row">
                  <label className="auth-label" htmlFor={pwId}>
                    密码
                  </label>
                  {!signup ? (
                    <button
                      type="button"
                      className="auth-link-btn"
                      onClick={() => void sendReset()}
                      disabled={busy}
                    >
                      忘记密码？
                    </button>
                  ) : null}
                </div>
                <div className="auth-pw-wrap">
                  <input
                    id={pwId}
                    className="auth-input"
                    type={showPw ? "text" : "password"}
                    autoComplete={signup ? "new-password" : "current-password"}
                    required
                    minLength={MIN_PW}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyUp={(e) => setCaps(e.getModifierState("CapsLock"))}
                    onBlur={() => setCaps(false)}
                    placeholder={`至少 ${MIN_PW} 位`}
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
              {notice ? (
                <p className="auth-notice" role="status">
                  {notice}
                </p>
              ) : null}

              <button type="submit" className="btn btn--gold" style={{ width: "100%" }} disabled={busy}>
                {busy ? "进桌中…" : signup ? "注册并入席 ›" : "进入大厅 ›"}
              </button>
            </form>

            <p className="auth-foot">
              <span>私房局 · 邮箱仅用于登录，不发营销邮件</span>
              <Link href="/encyclopedia">先看技能图鉴 ›</Link>
            </p>
          </>
        ) : null}

        {step === "name" ? (
          <>
            <form className="auth-card" onSubmit={(e) => void submitName(e)}>
              <div className="auth-field-group">
                <label className="auth-label" htmlFor={nickId}>
                  牌桌昵称（2–24 个字）
                </label>
                <input
                  id={nickId}
                  className="auth-input auth-input--big"
                  type="text"
                  required
                  minLength={2}
                  maxLength={24}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：阿柴"
                  autoComplete="nickname"
                  spellCheck={false}
                  autoFocus
                />
              </div>

              {error ? (
                <p className="auth-alert" role="alert">
                  {error}
                </p>
              ) : null}

              <button type="submit" className="btn btn--gold" style={{ width: "100%" }} disabled={busy}>
                {busy ? "建档中…" : "确认昵称，进入大厅 ›"}
              </button>
            </form>

            <p className="auth-foot">
              <span>不是你的账号？</span>
              <button type="button" className="auth-link-btn" onClick={() => void signOut()}>
                退出登录
              </button>
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}
