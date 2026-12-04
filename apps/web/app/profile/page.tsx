import Link from "next/link";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { createClient } from "@/lib/supabase/server";
import "./[id]/profile.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "玩家手账 · ROFT-DLC" };

/**
 * `/profile` 统一入口：
 * - 云端模式校验正式账号后自动跳转到 `/profile/<userId>`（导航栏零客户端等待）；
 * - 纯本地无 Supabase 环境变量开发时展示同风格的温柔提示页。
 */
export default async function MyProfileRedirectPage() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    return (
      <div className="pf-root" data-pf-theme="day">
        <div className="pf-sky" aria-hidden="true">
          <div className="pf-blob pf-blob--a" />
          <div className="pf-blob pf-blob--b" />
        </div>
        <header className="pf-topbar">
          <Link className="pf-brand" href="/">
            <span className="pf-brand-dot" aria-hidden="true">‹</span>
            <span>返回大厅</span>
          </Link>
          <span className="pf-pill">本地开发模式</span>
        </header>
        <main className="pf-main">
          <section className="pf-section">
            <div className="pf-card pf-empty-card">
              <span className="pf-eyebrow">✦ 玩家手账</span>
              <h2>本地模式下暂未连接云端战绩库</h2>
              <p>
                生涯胜率、本命技能与封泥手账在接入云端 Supabase 账号后自动沉淀记录。你现在可以直接回到大厅体验本地牌局。
              </p>
              <Link className="pf-pill pf-pill--primary" href="/">
                返回大厅开桌 ›
              </Link>
            </div>
          </section>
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
