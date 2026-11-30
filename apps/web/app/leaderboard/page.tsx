import Link from "next/link";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { createClient } from "@/lib/supabase/server";
import "./leaderboard.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "荣誉榜单 · ROFT-DLC" };

interface Board {
  total: number;
  rows: { userId: string; name: string; value: number; games: number; rank: number }[];
  mine: { rank: number; value: number } | null;
}

const BOARDS = [
  {
    key: "winRate",
    name: "生涯胜率",
    hint: "满 50 局上榜",
    fmt: (v: number) => `${(v * 100).toFixed(1)}%`,
    sub: (games: number) => `${games} 局`,
  },
  { key: "caught", name: "抓漏喊 UNO", hint: "抓到漏喊次数", fmt: (v: number) => `${v} 次` },
  { key: "streak", name: "最长连胜", hint: "历史最高连胜", fmt: (v: number) => `${v} 连` },
] as const;

export default async function LeaderboardPage() {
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
              荣誉榜单
            </h1>
            <p style={{ margin: 0, color: "var(--ink-soft)", fontSize: 14, lineHeight: 1.6 }}>
              当前为本地无数据库模式，排行榜数据在接入云端 Supabase 账号后自动统计。
            </p>
            <Link className="btn btn--gold" href="/">
              返回大厅
            </Link>
          </div>
        </main>
        <BottomNav current="leaderboard" />
      </div>
    );
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const claims = auth?.claims as { sub?: string; is_anonymous?: boolean } | undefined;
  if (!claims?.sub || claims.is_anonymous) {
    redirect("/login?next=/leaderboard");
  }

  const { data } = await supabase.rpc("leaderboards");
  const boards = (data ?? {}) as Partial<Record<(typeof BOARDS)[number]["key"], Board>>;
  const me = claims.sub;

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <header className="hud-bar">
        <div className="hud-group">
          <Link className="icon-btn" href="/">
            ‹ 大厅
          </Link>
        </div>
        <Link className="room-pill" href="/profile">
          ◎ 我的命盘
        </Link>
      </header>

      <main className="lb-main">
        <section className="lb-head">
          <span className="badge-pill">诸神降临 4.1 · 荣誉榜单</span>
          <h1 className="art-title">谁在牌桌之巅</h1>
          <p className="lb-sub">
            按全真人对局的真实统计排序，每项成绩皆可与个人命盘逐一核对。点选任意牌友即可查看他的命盘与封泥。
          </p>
        </section>

        <div className="lb-grid">
          {BOARDS.map((b) => {
            const board = boards[b.key];
            const rows = board?.rows ?? [];
            return (
              <section key={b.key} className="lb-board">
                <div className="lb-top">
                  <h2>{b.name}</h2>
                  <span>{b.hint}</span>
                </div>

                {rows.length === 0 ? (
                  <p className="lb-empty">还没有人登上这条榜，打完真人对局来占榜首吧。</p>
                ) : (
                  <ol className="lb-rows">
                    {rows.map((r) => (
                      <li key={r.userId} className="lb-row" data-me={r.userId === me ? "" : undefined}>
                        <span className="lb-rk">{r.rank}</span>
                        <Link className="lb-nm" href={`/profile/${r.userId}`}>
                          {r.name}
                        </Link>
                        <span className="lb-v">
                          {b.fmt(r.value)}
                          {"sub" in b ? <small>{b.sub(r.games)}</small> : null}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}

                <p className="lb-me">
                  {board?.mine ? (
                    <>
                      你排第 <b>{board.mine.rank}</b> / {board.total}（{b.fmt(board.mine.value)}）
                    </>
                  ) : (
                    "你尚未登上这条榜。"
                  )}
                </p>
              </section>
            );
          })}
        </div>
      </main>

      <BottomNav current="leaderboard" />
    </div>
  );
}
