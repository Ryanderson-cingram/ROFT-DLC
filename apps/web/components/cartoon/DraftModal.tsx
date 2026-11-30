"use client";

import { useEffect, useState, type CSSProperties } from "react";
import type { Action, ClientSnapshot } from "@roft/engine";
import { draftOptionsOf, skillById } from "@roft/client-core";
import { SkillCard } from "./SkillCard";

export interface DraftModalProps {
  snapshot: ClientSnapshot;
  onDispatch: (action: Action) => void;
}

/** 开局三选一技能抽卡舞台（三张卡交错 3D 翻牌亮出）。 */
export function DraftModal({ snapshot, onDispatch }: DraftModalProps) {
  const options = draftOptionsOf(snapshot);
  const [selected, setSelected] = useState<string | null>(options?.[0] ?? null);

  useEffect(() => {
    if (options && options.length > 0 && (!selected || !options.includes(selected))) {
      setSelected(options[0]);
    }
  }, [options, selected]);

  if (!options || options.length === 0) return null;

  const pickedSkill = selected ? skillById(selected) : undefined;
  const confirmAction = snapshot.legalActions.find(
    (a) => a.type === "respond" && a.choice === selected,
  );

  return (
    <div className="modal-layer" role="dialog" aria-modal="true" aria-label="选择你的技能">
      <div className="modal-card modal-card--wide">
        <div className="modal-head">
          <h2>择一技能</h2>
          <span className="room-pill">3 选 1</span>
        </div>

        <div className="draft-stage">
          {options.map((id, idx) => {
            const isSel = id === selected;
            return (
              <button
                key={id}
                type="button"
                className={`draft-card-btn${isSel ? " is-selected" : ""}`}
                aria-pressed={isSel}
                onClick={() => setSelected(id)}
              >
                <div className="flip-card-wrap">
                  <div
                    className="flip-card-inner"
                    style={{ "--flip-delay": `${idx * 95}ms` } as CSSProperties}
                  >
                    <div className="flip-face--front">
                      <SkillCard skillId={id} />
                    </div>
                    <div className="flip-face--back" aria-hidden="true">
                      <span className="flip-back-crest">✦</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {pickedSkill ? <div className="draft-summary">{pickedSkill.l0}</div> : null}

        <div style={{ display: "flex", justifyContent: "center" }}>
          <button
            type="button"
            className="btn btn--gold btn--cta"
            disabled={!confirmAction}
            onClick={() => confirmAction && onDispatch(confirmAction)}
          >
            锁定 {pickedSkill?.name ?? "技能"} ›
          </button>
        </div>
      </div>
    </div>
  );
}
