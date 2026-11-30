import Link from "next/link";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "个人命盘 · ROFT-DLC" };

/**
 * `/profile` 统一入口：
 * - 云端模式校验正式账号后自动跳转到 `/profile/<userId>`（导航栏零客户端等待）；
 * - 纯本地无 Supabase 环境变量开发时展示友好说明。
 */
export default async function MyProfileRedirectPage() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    return (
      <div className="screen-shell">
        <EnvBackdrop />
        <header className="hud-bar">
          <Link className="icon-btn" href="/">
            ‹ 大厅
          </Link>
          <span className="room-pill">本地开发模式</span>
        </header>
        <main className="lobby-main">
          <div className="modal-card" style={{ textAlign: "center", display: "grid", gap: 12 }}>
            <h1 className="art-title" style={{ fontSize: 28 }}>
              个人命盘
            </h1>
            <p style={{ margin: 0, color: "var(--ink-soft)", fontSize: 14, lineHeight: 1.6 }}>
              当前为本地无数据库模式，生涯战绩与封泥成就在接入云端 Supabase 账号后自动记录。
            </p>
            <Link className="btn btn--gold" href="/">
              返回大厅开桌
            </Link>
          </div>
        </main>
        <BottomNav current="profile" />
      </div>
    );
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const claims = auth?.claims as { sub?: string; is_anonymous?: boolean } | undefined;
  if (!claims?.sub || claims.is_anonymous) {
    redirect("/login?next=/profile");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", claims.sub)
    .maybeSingle();
  if (!profile) {
    redirect("/login?next=/profile");
  }

  redirect(`/profile/${claims.sub}`);
}
