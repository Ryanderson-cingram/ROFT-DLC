"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { skillById } from "@roft/client-core";
import { skillArtUrl, skillVisualOf, type SuitKey } from "@roft/design-tokens";
import type { Tier } from "@roft/stats";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { signOutSession, updateNickname } from "@/lib/game-client";
import { PLATE_TICKS, type AchievementView, type ProfileView, type RecentView } from "@/lib/profile-view";
import { Count, Reveal } from "./animate";

export interface ProfileExperienceProps {
  username: string;
  createdAt: string;
  isSelf: boolean;
  profile: ProfileView;
  recent: RecentView | null;
  allyName: string | null;
  nemesisName: string | null;
  collectedGodIds: string[];
}

interface ShowcaseSkill {
  id: string;
  suit: SuitKey;
  sigil: string;
  name: string;
  tag: string;
  badgeText: string;
  games: number | null;
  artUrl: string | null;
  emblem: string;
  bgFrom: string;
  bgTo: string;
  accentColor: string;
  rule: string;
}

const THEME_KEY = "roft.profile.theme";

const SUIT_CSS: Record<SuitKey, { accent: string; hi: string; bg: string }> = {
  spade: { accent: "var(--pf-spade)", hi: "var(--pf-spade-hi)", bg: "var(--pf-spade-bg)" },
  heart: { accent: "var(--pf-heart)", hi: "var(--pf-heart-hi)", bg: "var(--pf-heart-bg)" },
  diamond: { accent: "var(--pf-diamond)", hi: "var(--pf-diamond-hi)", bg: "var(--pf-diamond-bg)" },
  club: { accent: "var(--pf-club)", hi: "var(--pf-club-hi)", bg: "var(--pf-club-bg)" },
};

const TIER_CSS: Record<Tier, { color: string; bg: string }> = {
  凡: { color: "var(--pf-club)", bg: "var(--pf-club-bg)" },
  玄: { color: "var(--pf-spade)", bg: "var(--pf-spade-bg)" },
  天: { color: "var(--pf-heart)", bg: "var(--pf-heart-bg)" },
  神: { color: "var(--pf-diamond)", bg: "var(--pf-diamond-bg)" },
};

const GOD_SPECS = [
  { id: "god-ricin", glyph: "※", name: "古神 Ricin" },
  { id: "god-fade", glyph: "❂", name: "时神 Fade" },
  { id: "god-omorph", glyph: "✣", name: "邪神 Omorph" },
  { id: "god-tindra", glyph: "⌘", name: "主神 Tindra" },
] as const;

const DEFAULT_SHOWCASE_IDS = ["spade-1", "heart-1", "diamond-2", "club-3"] as const;

const DICE_QUOTES = [
  "掷出了 0 点 · 轻轻避开了一场风波 ☁",
  "掷出了 1 点 · 稳稳当当刚刚好 ✦",
  "掷出了 2 点 · 今天手气暖洋洋的！★",
] as const;

const RUN_LABEL = { W: "胜", L: "负", D: "平" } as const;

function resolveSuit(id: string): SuitKey {
  if (id.startsWith("heart-")) return "heart";
  if (id.startsWith("diamond-")) return "diamond";
  if (id.startsWith("club-")) return "club";
  return "spade";
}

function buildShowcaseSkill(
  id: string,
  fallbackName: string,
  fallbackSigil: string,
  games: number | null,
  winPct: number | null,
): ShowcaseSkill {
  const copy = skillById(id);
  const vis = skillVisualOf(id);
  const suit = copy?.suit ?? resolveSuit(id);
  return {
    id,
    suit,
    sigil: copy?.sigil ?? fallbackSigil,
    name: copy?.name ?? fallbackName,
    tag: vis.tag || copy?.l0 || "专属技能",
    badgeText: winPct !== null ? `${winPct}% 胜` : "精选图鉴",
    games,
    artUrl: skillArtUrl(id),
    emblem: vis.emblem,
    bgFrom: vis.bgFrom,
    bgTo: vis.bgTo,
    accentColor: vis.accent,
    rule: (copy?.l1 ?? copy?.l0 ?? "亮出后即可在牌桌触发该技能效果。").replace(/\*\*/g, ""),
  };
}

function pickPlayerTitle(v: ProfileView): { chip: string; quote: string } {
  if (v.empty) {
    return {
      chip: "初登牌桌",
      quote: "手账刚翻开第一页，打完第一场全真人对局，这里就会慢慢亮起来。",
    };
  }
  if (v.godsCollected >= 2) {
    return {
      chip: "诸神见证者",
      quote: "在诸神降临的牌桌上留下过足迹，顺手就能翻出意想不到的剧本。",
    };
  }
  if (v.streakCur >= 3) {
    return {
      chip: `${v.streakCur} 连胜热手中`,
      quote: "最近手感正暖，每一张手牌都恰好落在最顺心的节奏里。",
    };
  }
  if ((v.winRate.pct ?? 0) >= 60) {
    return {
      chip: "常胜稳健派",
      quote: "不疾不徐地把每一张手牌理顺，偏爱在恰当的回合轻轻反手一击。",
    };
  }
  return {
    chip: "牌桌漫游者",
    quote: "输赢之外更爱牌桌上的每次反转、结盟与意料之外的好手气。",
  };
}

function smoothWavePath(pts: ReadonlyArray<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M 0 ${pts[0].y.toFixed(1)} L 640 ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const mx = ((p0.x + p1.x) / 2).toFixed(1);
    const my = ((p0.y + p1.y) / 2).toFixed(1);
    d += ` Q ${p0.x.toFixed(1)} ${p0.y.toFixed(1)}, ${mx} ${my}`;
  }
  const last = pts[pts.length - 1];
  d += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function ProfileExperience({
  username,
  createdAt,
  isSelf,
  profile,
  recent,
  allyName,
  nemesisName,
  collectedGodIds,
}: ProfileExperienceProps) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const featureCardRef = useRef<HTMLDivElement>(null);

  const [theme, setTheme] = useState<"day" | "night">("day");
  const [scrolled, setScrolled] = useState(false);
  const [activeSection, setActiveSection] = useState("sec-hero");
  const [showcaseIdx, setShowcaseIdx] = useState(0);
  const [cardPopKey, setCardPopKey] = useState(0);
  const [activeRunIdx, setActiveRunIdx] = useState(() => (recent ? recent.runs.length - 1 : 0));
  const [tierFilter, setTierFilter] = useState<"all" | Tier>("all");

  // 互动三面骰状态
  const [rolledFace, setRolledFace] = useState<number>(() => {
    const [h0, h1, h2] = profile.dice.hist;
    if (h2 >= h1 && h2 >= h0) return 2;
    if (h1 >= h0) return 1;
    return 0;
  });
  const [diceRollKey, setDiceRollKey] = useState(0);
  const [diceWhisper, setDiceWhisper] = useState("点右上角红骰，测测此刻手气 ✦");

  // 弹层与账号状态
  const [inspectSkill, setInspectSkill] = useState<ShowcaseSkill | null>(null);
  const [inspectSeal, setInspectSeal] = useState<AchievementView | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [displayName, setDisplayName] = useState(username);
  const [draftName, setDraftName] = useState(username);
  const [busy, setBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setDisplayName(username);
  }, [username]);

  // 水合后恢复用户偏好的晨光/暮夜主题（避免 SSR hydration 不一致）
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      if (saved === "night" || saved === "day") setTheme(saved);
    } catch {
      // 忽略隐身模式 storage 限制
    }
  }, []);

  const toggleTheme = () => {
    const next = theme === "night" ? "day" : "night";
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(null), 2200);
  };

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // 本命技能卡列表（优先用玩家真实本命，未满 8 局则优雅展示 4 张精选纯原画）
  const showcaseSkills = useMemo<ShowcaseSkill[]>(() => {
    if (profile.mastery.length > 0) {
      return profile.mastery.slice(0, 4).map((m) =>
        buildShowcaseSkill(m.id, m.name, m.sigil, m.games, m.winPct),
      );
    }
    return DEFAULT_SHOWCASE_IDS.map((id) => buildShowcaseSkill(id, id, "✦", null, null));
  }, [profile.mastery]);

  const activeSkill = showcaseSkills[showcaseIdx % showcaseSkills.length] ?? showcaseSkills[0];
  const activeSuitStyle = SUIT_CSS[activeSkill.suit];
  const titleMeta = useMemo(() => pickPlayerTitle(profile), [profile]);
  const collectedGodSet = useMemo(() => new Set(collectedGodIds), [collectedGodIds]);

  const sections = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [{ id: "sec-hero", label: "名片" }];
    if (!profile.empty) {
      list.push({ id: "sec-mastery", label: "本命技能" });
      if (recent) list.push({ id: "sec-wave", label: "近期手感" });
      list.push({ id: "sec-quirks", label: "牌桌小记" });
    }
    list.push({ id: "sec-seals", label: "封泥手账" });
    return list;
  }, [profile.empty, recent]);

  // 60fps 滚动 + 指针视差 & 顶部阅读进度条
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const floats = Array.from(root.querySelectorAll<HTMLElement>("[data-pf-parallax]"));

    let px = 0;
    let py = 0;
    let raf = 0;

    const tick = () => {
      raf = 0;
      const y = window.scrollY;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      if (progressRef.current) {
        progressRef.current.style.transform = `scaleX(${Math.min(1, y / maxScroll).toFixed(4)})`;
      }
      setScrolled(y > 14);
      if (reduced) return;
      for (const el of floats) {
        const speed = Number(el.dataset.pfParallax || 0);
        const ty = -(y * speed * 0.42);
        const mx = px * speed * 40;
        const my = py * speed * 30;
        el.style.transform = `translate3d(${mx.toFixed(1)}px, ${(ty + my).toFixed(1)}px, 0)`;
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const onPointer = (e: PointerEvent) => {
      px = e.clientX / Math.max(1, window.innerWidth) - 0.5;
      py = e.clientY / Math.max(1, window.innerHeight) - 0.5;
      schedule();
    };

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("pointermove", onPointer, { passive: true });
    tick();

    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("pointermove", onPointer);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // 章节导航点同步
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const secEls = Array.from(root.querySelectorAll<HTMLElement>("[data-pf-section]"));
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const id = entry.target.getAttribute("data-pf-section");
            if (id) setActiveSection(id);
          }
        }
      },
      { threshold: 0.45 },
    );
    secEls.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [sections]);

  // ESC 关闭弹层
  useEffect(() => {
    if (!inspectSkill && !inspectSeal && !renameOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setInspectSkill(null);
        setInspectSeal(null);
        setRenameOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspectSkill, inspectSeal, renameOpen]);

  // 近期柔波数据
  const waveData = useMemo(() => {
    if (!recent || recent.runs.length === 0) return null;
    let acc = 0;
    const pts = recent.runs.map((run, i) => {
      if (run.result === "W") acc++;
      const rate = acc / (i + 1);
      const x = recent.runs.length > 1 ? (i / (recent.runs.length - 1)) * 640 : 320;
      const y = 144 - rate * 124;
      return { x, y, run };
    });
    const line = smoothWavePath(pts);
    const area = recent.runs.length > 1 ? `${line} L 640 160 L 0 160 Z` : `${line} L 640 160 L 0 160 Z`;
    return { pts, line, area };
  }, [recent]);

  const safeRunIdx = recent ? Math.min(activeRunIdx, Math.max(0, recent.runs.length - 1)) : 0;
  const activeRun = recent?.runs[safeRunIdx] ?? null;

  // 封泥筛选列表
  const filteredSeals = useMemo(
    () => (tierFilter === "all" ? profile.achievements : profile.achievements.filter((a) => a.tier === tierFilter)),
    [profile.achievements, tierFilter],
  );

  // 本命卡 3D 指针微倾
  const handleFeatureMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = featureCardRef.current;
    if (!el) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const rx = (0.5 - y) * 13;
    const ry = (x - 0.5) * 15;
    el.style.transform = `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) translateY(-4px)`;
    el.style.setProperty("--pf-mx", `${(x * 100).toFixed(0)}%`);
    el.style.setProperty("--pf-my", `${(y * 100).toFixed(0)}%`);
  };

  const handleFeatureLeave = () => {
    if (featureCardRef.current) featureCardRef.current.style.transform = "";
  };

  const selectShowcase = (nextIdx: number) => {
    setShowcaseIdx(nextIdx % showcaseSkills.length);
    setCardPopKey((k) => k + 1);
  };

  const handleDiceRoll = () => {
    const rolled = Math.floor(Math.random() * 3);
    setRolledFace(rolled);
    setDiceRollKey((k) => k + 1);
    setDiceWhisper(DICE_QUOTES[rolled]);
  };

  const handleShare = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(window.location.href);
        showToast("名片链接已复制，发给牌友看看吧 ✦");
        return;
      }
    } catch {
      // ignore clipboard errors
    }
    showToast("可从浏览器地址栏复制链接分享 ✦");
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = draftName.trim();
    if (next.length < 2 || next.length > 24) {
      setRenameError("昵称需要 2–24 个字");
      return;
    }
    setBusy(true);
    setRenameError(null);
    try {
      await updateNickname(next);
      setDisplayName(next);
      setRenameOpen(false);
      showToast("已换上新昵称 ✦");
      router.refresh();
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "修改昵称失败");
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

  const rootAccentVars = {
    "--pf-accent": activeSuitStyle.accent,
    "--pf-accent-hi": activeSuitStyle.hi,
    "--pf-accent-bg": activeSuitStyle.bg,
  } as CSSProperties;

  const diceMax = Math.max(1, ...profile.dice.hist);
  const joinDate = createdAt.slice(0, 10);

  return (
    <div ref={rootRef} className="pf-root" data-pf-theme={theme} style={rootAccentVars}>
      {/* 多层视差温柔背景 */}
      <div className="pf-sky" aria-hidden="true">
        <div className="pf-blob pf-blob--a" data-pf-parallax="0.12" />
        <div className="pf-blob pf-blob--b" data-pf-parallax="-0.08" />
        <div className="pf-blob pf-blob--c" data-pf-parallax="0.06" />

        <svg className="pf-float" data-pf-parallax="0.16" style={{ top: "13%", left: "6%", width: 148 }} viewBox="0 0 180 76">
          <path className="pf-cloud" d="M36 66h112a22 22 0 0 0 4-43.6A32 32 0 0 0 92 14a28 28 0 0 0-50 14A20 20 0 0 0 36 66Z" />
        </svg>
        <svg className="pf-float" data-pf-parallax="0.22" style={{ top: "34%", right: "7%", width: 126 }} viewBox="0 0 180 76">
          <path className="pf-cloud" d="M36 66h112a22 22 0 0 0 4-43.6A32 32 0 0 0 92 14a28 28 0 0 0-50 14A20 20 0 0 0 36 66Z" />
        </svg>
        <svg className="pf-float" data-pf-parallax="0.14" style={{ top: "70%", left: "9%", width: 118 }} viewBox="0 0 180 76">
          <path className="pf-cloud" d="M36 66h112a22 22 0 0 0 4-43.6A32 32 0 0 0 92 14a28 28 0 0 0-50 14A20 20 0 0 0 36 66Z" />
        </svg>

        <span className="pf-float pf-charm" data-pf-parallax="0.26" style={{ top: "22%", left: "16%" }}>♠</span>
        <span className="pf-float pf-charm" data-pf-parallax="0.20" style={{ top: "49%", right: "14%" }}>♥</span>
        <span className="pf-float pf-charm" data-pf-parallax="0.28" style={{ top: "75%", right: "18%" }}>♦</span>
        <span className="pf-float pf-charm" data-pf-parallax="0.18" style={{ top: "88%", left: "22%" }}>♣</span>
      </div>

      {/* 极简悬浮顶栏 */}
      <header className={`pf-topbar${scrolled ? " is-scrolled" : ""}`}>
        <Link className="pf-brand" href="/">
          <span className="pf-brand-dot" aria-hidden="true">‹</span>
          <span>返回大厅</span>
        </Link>

        <div className="pf-topbar-actions">
          {!isSelf ? (
            <Link className="pf-pill" href="/profile">
              我的手账
            </Link>
          ) : null}
          <Link className="pf-pill" href="/leaderboard">
            ♛ 榜单
          </Link>
          <button
            className="pf-pill"
            type="button"
            onClick={toggleTheme}
            aria-label="切换晨光或暮夜主题"
          >
            {theme === "night" ? "☾ 暮夜" : "☀ 晨光"}
          </button>
          <button className="pf-pill" type="button" onClick={() => void handleShare()}>
            分享
          </button>
        </div>
      </header>
      <div className="pf-progress" ref={progressRef} aria-hidden="true" />

      {/* 右侧章节指示点 */}
      <nav className="pf-rail" aria-label="手账章节">
        {sections.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className={`pf-rail-dot${activeSection === s.id ? " is-active" : ""}`}
            data-label={s.label}
            aria-label={s.label}
          />
        ))}
      </nav>

      <main className="pf-main">
        {/* ================= Screen 1 · 温柔初见 Hero ================= */}
        <section className="pf-section" id="sec-hero" data-pf-section="sec-hero">
          <div className="pf-hero-grid">
            <Reveal className="pf-reveal">
              <div className="pf-identity">
                <div className="pf-avatar-wrap">
                  <div className="pf-avatar-ring" aria-hidden="true" />
                  <div
                    className="pf-avatar"
                    style={
                      activeSkill.artUrl
                        ? { backgroundImage: `url("${activeSkill.artUrl}")` }
                        : { background: `radial-gradient(circle at 50% 35%, ${activeSkill.bgFrom}, ${activeSkill.bgTo})` }
                    }
                    aria-hidden="true"
                  >
                    {activeSkill.artUrl ? null : activeSkill.emblem}
                  </div>
                </div>
                <div>
                  <div className="pf-name-row">
                    <h1 className="pf-name">{displayName}</h1>
                    <span className="pf-title-chip">✦ {titleMeta.chip}</span>
                  </div>
                  <p className="pf-bio">
                    入盘于 {joinDate} · 真人局 {profile.games} 场
                  </p>
                </div>
              </div>

              <p className="pf-quote">{titleMeta.quote}</p>

              <div className="pf-metrics">
                <div className="pf-metric">
                  <div className="pf-metric-val">
                    <Count value={profile.winRate.pct} dec={1} />
                    {profile.winRate.pct === null ? null : <small>%</small>}
                  </div>
                  <div className="pf-metric-label">生涯胜率</div>
                </div>
                <div className="pf-metric">
                  <div className="pf-metric-val">
                    <Count value={profile.games} />
                    <small>场</small>
                  </div>
                  <div className="pf-metric-label">真人对局</div>
                </div>
                <div className="pf-metric">
                  <div className="pf-metric-val">
                    <Count value={profile.streakBest} />
                    <small>连胜</small>
                  </div>
                  <div className="pf-metric-label">最佳手气</div>
                </div>
              </div>

              {isSelf ? (
                <div className="pf-cta-row">
                  <button
                    type="button"
                    className="pf-pill pf-pill--primary"
                    disabled={busy}
                    onClick={() => {
                      setDraftName(displayName);
                      setRenameError(null);
                      setRenameOpen(true);
                    }}
                  >
                    ✎ 更改昵称
                  </button>
                  <Link className="pf-pill" href="/auth/reset">
                    修改密码
                  </Link>
                  <button
                    type="button"
                    className="pf-pill pf-pill--danger"
                    disabled={busy}
                    onClick={() => void handleSignOut()}
                  >
                    退出登录
                  </button>
                </div>
              ) : null}
            </Reveal>

            {/* 右侧：互动 3D 视差本命技能卡 */}
            <Reveal className="pf-reveal">
              <div className="pf-stage">
                <div className="pf-halo" aria-hidden="true" />
                <div
                  key={cardPopKey}
                  ref={featureCardRef}
                  className={`pf-feature-card${cardPopKey > 0 ? " is-popping" : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`当前展示技能：${activeSkill.name}，点击切换下一张`}
                  onClick={() => selectShowcase(showcaseIdx + 1)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectShowcase(showcaseIdx + 1);
                    }
                  }}
                  onPointerMove={handleFeatureMove}
                  onPointerLeave={handleFeatureLeave}
                >
                  <div
                    className="pf-art-box"
                    style={
                      activeSkill.artUrl
                        ? undefined
                        : { background: `radial-gradient(circle at 50% 35%, ${activeSkill.bgFrom}, ${activeSkill.bgTo})` }
                    }
                  >
                    {activeSkill.artUrl ? (
                      <img className="pf-art-img" src={activeSkill.artUrl} alt={`${activeSkill.name}原画`} />
                    ) : (
                      <span className="pf-art-fallback" style={{ color: activeSkill.accentColor }} aria-hidden="true">
                        {activeSkill.emblem}
                      </span>
                    )}
                    <div className="pf-sheen" aria-hidden="true" />
                    <span className="pf-shield">{activeSkill.sigil}</span>
                  </div>
                  <div className="pf-feature-foot">
                    <div>
                      <div className="pf-feature-name">{activeSkill.name}</div>
                      <div className="pf-feature-tag">{activeSkill.tag}</div>
                    </div>
                    <span className="pf-feature-wr">{activeSkill.badgeText}</span>
                  </div>
                </div>

                {showcaseSkills.length > 1 ? (
                  <div className="pf-switcher" role="tablist" aria-label="切换展示技能卡">
                    {showcaseSkills.map((sk, idx) => (
                      <button
                        key={sk.id}
                        type="button"
                        role="tab"
                        aria-selected={idx === showcaseIdx % showcaseSkills.length}
                        className={`pf-suit-dot${idx === showcaseIdx % showcaseSkills.length ? " is-active" : ""}`}
                        onClick={() => selectShowcase(idx)}
                      >
                        {sk.sigil} {sk.name}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </Reveal>
          </div>

          <a className="pf-scroll-hint" href={profile.empty ? "#sec-empty" : "#sec-mastery"}>
            向下翻阅牌桌手记 ↓
          </a>
        </section>

        {profile.empty ? (
          <section className="pf-section pf-section--compact" id="sec-empty">
            <Reveal className="pf-reveal">
              <div className="pf-card pf-empty-card">
                <span className="pf-eyebrow">✦ 这本手账还是空白的</span>
                <h2>{isSelf ? "打完第一场全真人对局，这里就会亮起来" : "他还没打完过全真人对局"}</h2>
                <p>
                  生涯胜率、本命技能与封泥成就在每场全真人对局终局时沉淀入库（含 AI 练习局不计入榜单）。下面 {profile.achievements.length} 枚封泥印章正静静等待点亮。
                </p>
                {isSelf ? (
                  <Link className="pf-pill pf-pill--primary" href="/">
                    回到大厅开一桌 ›
                  </Link>
                ) : null}
              </div>
            </Reveal>
          </section>
        ) : (
          <>
            {/* ================= Screen 2 · 本命三卡与图鉴足迹 ================= */}
            <section className="pf-section" id="sec-mastery" data-pf-section="sec-mastery">
              <Reveal className="pf-reveal">
                <div className="pf-head">
                  <span className="pf-eyebrow">♠ 本命神职</span>
                  <h2 className="pf-title">最趁手的几张牌</h2>
                  <p className="pf-sub">同一技能打满 8 局就会登上展台，轻点卡片可以翻看它的规则小注。</p>
                </div>
              </Reveal>

              {profile.mastery.length > 0 ? (
                <Reveal className="pf-reveal">
                  <div className="pf-mastery-grid">
                    {profile.mastery.slice(0, 3).map((m) => {
                      const sk = buildShowcaseSkill(m.id, m.name, m.sigil, m.games, m.winPct);
                      const suitStyle = SUIT_CSS[sk.suit];
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className="pf-card pf-mastery-card"
                          style={{ "--pf-card-accent": suitStyle.accent } as CSSProperties}
                          onClick={() => setInspectSkill(sk)}
                        >
                          <div
                            className="pf-mastery-thumb"
                            style={
                              sk.artUrl
                                ? undefined
                                : { background: `radial-gradient(circle at 50% 35%, ${sk.bgFrom}, ${sk.bgTo})` }
                            }
                          >
                            {sk.artUrl ? (
                              <img src={sk.artUrl} alt={sk.name} />
                            ) : (
                              <span className="pf-art-fallback" style={{ color: sk.accentColor }} aria-hidden="true">
                                {sk.emblem}
                              </span>
                            )}
                            <span className="pf-mastery-rank">{sk.sigil}</span>
                          </div>
                          <div className="pf-mastery-top">
                            <span className="pf-mastery-title">{sk.name}</span>
                            <span className="pf-mastery-games">{m.games} 场</span>
                          </div>
                          <div className="pf-bar-track">
                            <div className="pf-bar-fill" style={{ "--pf-pct": `${m.winPct}%` } as CSSProperties} />
                          </div>
                          <div className="pf-mastery-meta">
                            <span>{sk.tag}</span>
                            <b>{m.winPct}% 胜</b>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </Reveal>
              ) : (
                <Reveal className="pf-reveal">
                  <div className="pf-card pf-mastery-whisper">
                    同一技能累计使用满 8 局后，会自动点亮「本命展台」✦
                  </div>
                </Reveal>
              )}

              <Reveal className="pf-reveal">
                <div className="pf-card pf-collection-bar">
                  <div className="pf-coll-left">
                    <div className="pf-coll-head">
                      <span className="pf-coll-title">✦ 图鉴足迹</span>
                      <span className="pf-coll-num">
                        已点亮 <b>{profile.collected}</b> / {PLATE_TICKS} 枚技能
                      </span>
                    </div>
                    <div className="pf-bar-track">
                      <div
                        className="pf-bar-fill"
                        style={
                          {
                            "--pf-pct": `${Math.min(100, (profile.collected / PLATE_TICKS) * 100).toFixed(1)}%`,
                          } as CSSProperties
                        }
                      />
                    </div>
                  </div>
                  <div className="pf-god-pips" aria-label={`遇见四神：${profile.godsCollected} / 4`}>
                    <span className="pf-god-label">遇见四神</span>
                    {GOD_SPECS.map((g) => {
                      const on = collectedGodSet.has(g.id);
                      return (
                        <span
                          key={g.id}
                          className={`pf-god-pip${on ? " is-on" : ""}`}
                          title={on ? `已遇见：${g.name}` : `尚未遇见：${g.name}`}
                        >
                          {g.glyph}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </Reveal>
            </section>

            {/* ================= Screen 3 · 近期手感柔波 ================= */}
            {recent && waveData ? (
              <section className="pf-section" id="sec-wave" data-pf-section="sec-wave">
                <Reveal className="pf-reveal">
                  <div className="pf-head">
                    <span className="pf-eyebrow">♥ 近期状态</span>
                    <h2 className="pf-title">最近 {recent.runs.length} 场的手感起伏</h2>
                    <p className="pf-sub">从左到右缓缓流淌；轻点任意一颗小珠，翻看那一局的小记忆。</p>
                  </div>
                </Reveal>

                <Reveal className="pf-reveal">
                  <div className="pf-card pf-wave-card">
                    <div className="pf-wave-top">
                      <div className="pf-wave-stats">
                        <span className="pf-chip pf-chip--win">
                          近 {recent.runs.length} 场 · {recent.wins} 胜
                        </span>
                        {profile.streakCur >= 2 ? (
                          <span className="pf-chip pf-chip--gold">当前 {profile.streakCur} 连胜</span>
                        ) : null}
                      </div>
                      {activeRun ? (
                        <div className="pf-inspector" aria-live="polite">
                          <span className={`pf-wave-badge pf-wave-badge--${activeRun.result}`}>
                            {RUN_LABEL[activeRun.result]}
                          </span>
                          <span>{activeRun.tip}</span>
                        </div>
                      ) : null}
                    </div>

                    <div className="pf-wave-svg-wrap">
                      <svg
                        className="pf-wave-svg"
                        viewBox="0 0 640 160"
                        role="img"
                        aria-label={`最近 ${recent.runs.length} 场滚动胜率，胜 ${recent.wins} 场`}
                      >
                        <defs>
                          <linearGradient id="pfWaveGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--pf-accent-hi)" stopOpacity="0.34" />
                            <stop offset="100%" stopColor="var(--pf-accent-hi)" stopOpacity="0" />
                          </linearGradient>
                        </defs>
                        <line className="pf-wave-baseline" x1="0" y1="80" x2="640" y2="80" />
                        <path className="pf-wave-area" d={waveData.area} fill="url(#pfWaveGrad)" />
                        <path className="pf-wave-path" d={waveData.line} />
                        <g>
                          {waveData.pts.map((pt, idx) => (
                            <circle
                              key={idx}
                              cx={pt.x.toFixed(1)}
                              cy={pt.y.toFixed(1)}
                              r={idx === safeRunIdx ? 7.5 : 4.2}
                              fill={
                                pt.run.result === "W"
                                  ? "var(--pf-win)"
                                  : pt.run.result === "L"
                                    ? "var(--pf-loss)"
                                    : "var(--pf-draw)"
                              }
                              stroke="var(--pf-surface)"
                              strokeWidth={idx === safeRunIdx ? 3 : 2}
                              className="pf-wave-dot"
                              onMouseEnter={() => setActiveRunIdx(idx)}
                              onClick={() => setActiveRunIdx(idx)}
                            />
                          ))}
                        </g>
                      </svg>
                    </div>

                    <div className="pf-bead-row" role="list" aria-label={`近 ${recent.runs.length} 场结果`}>
                      {recent.runs.map((run, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className={`pf-bead pf-bead--${run.result}${idx === safeRunIdx ? " is-active" : ""}`}
                          title={run.tip}
                          onMouseEnter={() => setActiveRunIdx(idx)}
                          onClick={() => setActiveRunIdx(idx)}
                        >
                          {RUN_LABEL[run.result]}
                        </button>
                      ))}
                    </div>
                  </div>
                </Reveal>
              </section>
            ) : null}

            {/* ================= Screen 4 · 牌桌小记（轻交互三卡） ================= */}
            <section className="pf-section" id="sec-quirks" data-pf-section="sec-quirks">
              <Reveal className="pf-reveal">
                <div className="pf-head">
                  <span className="pf-eyebrow">♦ 牌桌小记</span>
                  <h2 className="pf-title">数字之外的小故事</h2>
                  <p className="pf-sub">只挑最有趣的几个瞬间记下来——点一点中间那颗三面骰试试此刻手气。</p>
                </div>
              </Reveal>

              <Reveal className="pf-reveal">
                <div className="pf-quirks-grid">
                  {/* 卡片 1 · 羁绊与宿敌 */}
                  <div className="pf-card pf-quirk-card">
                    <div className="pf-quirk-head">
                      <h3 className="pf-quirk-title">羁绊与宿敌</h3>
                      <span className="pf-quirk-tag">常碰面的人</span>
                    </div>
                    {profile.ally || profile.nemesis ? (
                      <div className="pf-bond-list">
                        {profile.ally ? (
                          <Link className="pf-bond-row" href={`/profile/${profile.ally.userId}`}>
                            <div
                              className="pf-bond-avatar"
                              style={{ backgroundImage: 'url("/art/skills/grace.jpg")' }}
                              aria-hidden="true"
                            />
                            <div className="pf-bond-info">
                              <div className="pf-bond-role">最默契盟友</div>
                              <div className="pf-bond-name">{allyName ?? "某位牌友"}</div>
                            </div>
                            <span className="pf-bond-stat pf-bond-stat--ally">{profile.ally.winPct}% 胜</span>
                          </Link>
                        ) : null}
                        {profile.nemesis ? (
                          <Link className="pf-bond-row" href={`/profile/${profile.nemesis.userId}`}>
                            <div
                              className="pf-bond-avatar"
                              style={{ backgroundImage: 'url("/art/skills/assault.jpg")' }}
                              aria-hidden="true"
                            />
                            <div className="pf-bond-info">
                              <div className="pf-bond-role">头号宿敌</div>
                              <div className="pf-bond-name">{nemesisName ?? "某位对手"}</div>
                            </div>
                            <span className="pf-bond-stat pf-bond-stat--foe">
                              {profile.nemesis.n - profile.nemesis.lost} - {profile.nemesis.lost}
                            </span>
                          </Link>
                        ) : null}
                      </div>
                    ) : (
                      <div className="pf-bond-empty">和固定牌友多打几局，羁绊与宿敌就会浮现 ✦</div>
                    )}
                  </div>

                  {/* 卡片 2 · 三面骰互动卡 */}
                  <div className="pf-card pf-quirk-card">
                    <div className="pf-quirk-head">
                      <div>
                        <h3 className="pf-quirk-title">三面骰手气</h3>
                        <span className="pf-quirk-tag">
                          {profile.dice.total > 0 ? `生涯共掷 ${profile.dice.total} 次` : "暂无掷骰记录"}
                        </span>
                      </div>
                      <button
                        key={diceRollKey}
                        type="button"
                        className={`pf-dice-btn${diceRollKey > 0 ? " is-rolling" : ""}`}
                        aria-label="点击掷一颗三面骰试手气"
                        title="试手气：点击掷一颗三面骰"
                        onClick={handleDiceRoll}
                      >
                        {rolledFace}
                      </button>
                    </div>

                    <div className="pf-dice-bars">
                      {profile.dice.hist.map((count, face) => {
                        const pct = profile.dice.total > 0 ? Math.round((count / profile.dice.total) * 100) : 0;
                        const barPx = profile.dice.total > 0 ? Math.max(18, Math.round((count / diceMax) * 80)) : 28;
                        return (
                          <div
                            key={face}
                            className={`pf-dice-col${rolledFace === face ? " is-highlight" : ""}`}
                          >
                            <span className="pf-dice-pct">{profile.dice.total > 0 ? `${pct}%` : "—"}</span>
                            <div className="pf-dice-pillar" style={{ "--pf-h": `${barPx}px` } as CSSProperties} />
                            <span className="pf-dice-face">{face} 点</span>
                          </div>
                        );
                      })}
                    </div>

                    <p className="pf-dice-whisper">{diceWhisper}</p>
                  </div>

                  {/* 卡片 3 · 高光三则 */}
                  <div className="pf-card pf-quirk-card">
                    <div className="pf-quirk-head">
                      <h3 className="pf-quirk-title">高光瞬间</h3>
                      <span className="pf-quirk-tag">个人最佳</span>
                    </div>
                    <div className="pf-record-list">
                      <div className="pf-record-row">
                        <span className="pf-record-label">最快收官</span>
                        <span className="pf-record-val">
                          {profile.records.fastestWin === null ? "—" : `${profile.records.fastestWin} 回合`}
                        </span>
                      </div>
                      <div className="pf-record-row">
                        <span className="pf-record-label">单回合最多出牌</span>
                        <span className="pf-record-val">{profile.records.mostCardsOneTurn} 张</span>
                      </div>
                      <div className="pf-record-row">
                        <span className="pf-record-label">
                          {profile.punish.deflectedMax > 0 ? "单次反手弹罚" : "最长承受惩罚"}
                        </span>
                        <span className="pf-record-val">
                          +{profile.punish.deflectedMax > 0 ? profile.punish.deflectedMax : profile.punish.max} 张
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </Reveal>
            </section>
          </>
        )}

        {/* ================= Screen 5 · 封泥手账 ================= */}
        <section className="pf-section" id="sec-seals" data-pf-section="sec-seals">
          <Reveal className="pf-reveal">
            <div className="pf-head">
              <span className="pf-eyebrow">♣ 封泥手账</span>
              <h2 className="pf-title">
                已经盖下的 {profile.achievementsOwned} / {profile.achievements.length} 枚印章
              </h2>
              <p className="pf-sub">不急着全集齐，打得开心时它们会自己落进手账里。轻点任意一枚可近距离细看。</p>
            </div>
          </Reveal>

          <Reveal className="pf-reveal">
            <div className="pf-seal-toolbar">
              <div className="pf-filter-pills" role="tablist" aria-label="按品级筛选封泥">
                {(["all", "凡", "玄", "天", "神"] as const).map((tier) => {
                  const count =
                    tier === "all"
                      ? profile.achievements.length
                      : profile.achievements.filter((a) => a.tier === tier).length;
                  return (
                    <button
                      key={tier}
                      type="button"
                      role="tab"
                      aria-selected={tierFilter === tier}
                      className={`pf-filter-pill${tierFilter === tier ? " is-active" : ""}`}
                      onClick={() => setTierFilter(tier)}
                    >
                      {tier === "all" ? `全部 (${count})` : `${tier} (${count})`}
                    </button>
                  );
                })}
              </div>
              {profile.nextUp && profile.nextUp.progress ? (
                <span className="pf-next-whisper">
                  ✦ 离「{profile.nextUp.name}」还差 {profile.nextUp.progress[1] - profile.nextUp.progress[0]} 次
                </span>
              ) : null}
            </div>
          </Reveal>

          <Reveal className="pf-reveal">
            <div className="pf-seal-grid">
              {filteredSeals.map((a) => {
                const st = TIER_CSS[a.tier];
                return (
                  <button
                    key={a.id}
                    type="button"
                    className={`pf-seal-item${a.owned ? "" : " is-locked"}`}
                    style={
                      {
                        "--pf-seal-color": a.owned ? st.color : "var(--pf-ink-mute)",
                        "--pf-seal-bg": a.owned ? st.bg : "var(--pf-bg-soft)",
                      } as CSSProperties
                    }
                    onClick={() => setInspectSeal(a)}
                  >
                    <span className="pf-seal-stamp">{a.owned ? a.mark : "▢"}</span>
                    <span className="pf-seal-name">{a.name}</span>
                    <span className="pf-seal-tier">
                      {a.tier}品 ·{" "}
                      {a.owned
                        ? "已落印"
                        : a.progress
                          ? `${a.progress[0]} / ${a.progress[1]}`
                          : "待解锁"}
                    </span>
                  </button>
                );
              })}
            </div>
          </Reveal>
        </section>
      </main>

      <BottomNav current="profile" />

      {/* 技能详卡弹层 */}
      {inspectSkill ? (
        <div className="pf-modal-backdrop" role="dialog" aria-modal="true" aria-label={inspectSkill.name} onClick={() => setInspectSkill(null)}>
          <div className="pf-modal-box" onClick={(e) => e.stopPropagation()}>
            {inspectSkill.artUrl ? (
              <img className="pf-modal-art" src={inspectSkill.artUrl} alt={inspectSkill.name} />
            ) : (
              <div
                className="pf-modal-stamp"
                style={{ background: `radial-gradient(circle at 50% 35%, ${inspectSkill.bgFrom}, ${inspectSkill.bgTo})`, color: inspectSkill.accentColor }}
              >
                {inspectSkill.emblem}
              </div>
            )}
            <h3 className="pf-modal-title">
              {inspectSkill.sigil} {inspectSkill.name}
            </h3>
            <p className="pf-modal-desc">{inspectSkill.rule}</p>
            <span className="pf-modal-meta">
              {inspectSkill.games !== null ? `出战 ${inspectSkill.games} 场 · ${inspectSkill.badgeText}` : inspectSkill.tag}
            </span>
            <div className="pf-modal-actions">
              <button type="button" className="pf-pill pf-pill--primary" onClick={() => setInspectSkill(null)}>
                知道了
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 封泥落印弹层 */}
      {inspectSeal ? (
        <div className="pf-modal-backdrop" role="dialog" aria-modal="true" aria-label={inspectSeal.name} onClick={() => setInspectSeal(null)}>
          <div className="pf-modal-box" onClick={(e) => e.stopPropagation()}>
            <div
              className="pf-modal-stamp"
              style={
                {
                  "--pf-seal-color": inspectSeal.owned ? TIER_CSS[inspectSeal.tier].color : "var(--pf-ink-mute)",
                  "--pf-seal-bg": inspectSeal.owned ? TIER_CSS[inspectSeal.tier].bg : "var(--pf-bg-soft)",
                } as CSSProperties
              }
            >
              {inspectSeal.owned ? inspectSeal.mark : "▢"}
            </div>
            <h3 className="pf-modal-title">{inspectSeal.name}</h3>
            <p className="pf-modal-desc">{inspectSeal.descr}</p>
            <span className="pf-modal-meta">
              {inspectSeal.tier}品封泥
              {inspectSeal.progress ? ` · 进度 ${inspectSeal.progress[0]} / ${inspectSeal.progress[1]}` : ""}
              {inspectSeal.rate !== null ? ` · 全服 ${(inspectSeal.rate * 100).toFixed(1)}% 拥有` : ""}
            </span>
            <div className="pf-modal-actions">
              <button type="button" className="pf-pill pf-pill--primary" onClick={() => setInspectSeal(null)}>
                收起手账
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 修改昵称弹层（对接真实 updateNickname） */}
      {renameOpen ? (
        <div className="pf-modal-backdrop" role="dialog" aria-modal="true" aria-label="修改昵称" onClick={() => setRenameOpen(false)}>
          <div className="pf-modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 className="pf-modal-title">换一个新称呼</h3>
            <p className="pf-modal-desc">牌桌和排行榜都会一起换上这个名字（2–24 字）。</p>
            <form onSubmit={(e) => void handleSaveName(e)}>
              <input
                className="pf-modal-input"
                type="text"
                minLength={2}
                maxLength={24}
                required
                value={draftName}
                onChange={(e) => {
                  setRenameError(null);
                  setDraftName(e.target.value);
                }}
                placeholder="输入新昵称（2–24 字）"
                autoFocus
              />
              {renameError ? (
                <p className="pf-modal-error" role="alert">
                  {renameError}
                </p>
              ) : null}
              <div className="pf-modal-actions">
                <button type="button" className="pf-pill" onClick={() => setRenameOpen(false)}>
                  先不改
                </button>
                <button
                  type="submit"
                  className="pf-pill pf-pill--primary"
                  disabled={busy || draftName.trim().length < 2}
                >
                  {busy ? "保存中…" : "保存称呼"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* 轻提示气泡 */}
      <div className={`pf-toast${toastMsg ? " is-show" : ""}`} role="status" aria-live="polite">
        {toastMsg ?? ""}
      </div>
    </div>
  );
}
