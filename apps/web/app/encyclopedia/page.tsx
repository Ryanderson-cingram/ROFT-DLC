"use client";

import { useState } from "react";
import Link from "next/link";
import { allSkills, SUITS, type Suit } from "@roft/client-core";
import { BottomNav } from "@/components/cartoon/BottomNav";
import { EnvBackdrop } from "@/components/cartoon/EnvBackdrop";
import { NakedSkillPopup } from "@/components/cartoon/NakedSkillPopup";
import { SkillCard } from "@/components/cartoon/SkillCard";

export default function EncyclopediaPage() {
  const [filter, setFilter] = useState<"all" | Suit>("all");
  const [inspectId, setInspectId] = useState<string | null>(null);
  const skills = allSkills();
  const visible = filter === "all" ? skills : skills.filter((s) => s.suit === filter);

  return (
    <div className="screen-shell">
      <EnvBackdrop />

      <header className="hud-bar">
        <div className="hud-group">
          <Link className="icon-btn" href="/">
            ‹ 大厅
          </Link>
        </div>
        <span className="room-pill">共 {skills.length} 枚技能</span>
      </header>

      <main className="gallery-main">
        <h1 className="art-title" style={{ textAlign: "center", fontSize: "clamp(34px, 7vw, 54px)" }}>
          技能图鉴
        </h1>

        <div className="suit-filter" role="tablist" aria-label="按花色筛选">
          <button
            type="button"
            className={`btn btn--sm ${filter === "all" ? "btn--gold" : "btn--ghost"}`}
            onClick={() => setFilter("all")}
          >
            全部
          </button>
          {SUITS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`btn btn--sm ${filter === s.id ? "btn--gold" : "btn--ghost"}`}
              onClick={() => setFilter(s.id)}
            >
              {s.sigil} {s.name}
            </button>
          ))}
        </div>

        <div className="gallery-grid">
          {visible.map((skill) => (
            <button
              key={skill.id}
              type="button"
              onClick={() => setInspectId(skill.id)}
              style={{ cursor: "pointer", textAlign: "left" }}
            >
              <SkillCard skillId={skill.id} />
            </button>
          ))}
        </div>
      </main>

      <NakedSkillPopup
        open={inspectId !== null}
        skillId={inspectId}
        onClose={() => setInspectId(null)}
      />

      <BottomNav current="encyclopedia" />
    </div>
  );
}
