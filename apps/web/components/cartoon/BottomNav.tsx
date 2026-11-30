"use client";

import Link from "next/link";

export type BottomNavTab = "lobby" | "profile" | "leaderboard" | "encyclopedia";

const NAV_ITEMS: ReadonlyArray<{ id: BottomNavTab; href: string; icon: string; label: string }> = [
  { id: "lobby", href: "/", icon: "◆", label: "大厅" },
  { id: "profile", href: "/profile", icon: "◎", label: "命盘" },
  { id: "leaderboard", href: "/leaderboard", icon: "♛", label: "榜单" },
  { id: "encyclopedia", href: "/encyclopedia", icon: "♠", label: "图鉴" },
];

export function BottomNav({ current }: { current: BottomNavTab }) {
  return (
    <nav className="bottom-nav" aria-label="主导航">
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.id}
          className={`nav-item${current === item.id ? " is-current" : ""}`}
          href={item.href}
          aria-current={current === item.id ? "page" : undefined}
        >
          <b aria-hidden="true">{item.icon}</b>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
