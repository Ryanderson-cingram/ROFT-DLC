"use client";

import { useEffect, useState, type CSSProperties } from "react";

const DICE_SIDES = [0, 1, 2] as const;

/** 将引擎 `diceRolled.reason` 映射为易懂的中文技能标题。 */
export function diceReasonLabel(reason?: string): string {
  if (!reason) return "掷骰";
  if (reason.startsWith("bloodthorn")) return "血棘掷骰";
  if (reason.startsWith("assault")) return "强袭掷骰";
  if (reason.startsWith("damnation")) return "伤逝掷骰";
  if (reason.startsWith("nightlord")) return "司夜掷骰";
  return "掷骰";
}

export interface DiceStageProps {
  /** 每次掷骰 / 重掷唯一键，变更即重新播放完整翻滚动画。 */
  rollKey: string | number;
  /** 1 颗或 2 颗（或更多）骰子的最终权威点数。 */
  values: readonly number[];
  /** 顶部说明，如「血棘掷骰 · 阿凛」。 */
  caption?: string;
}

/**
 * 通用 1～N 颗 3D 翻滚骰子舞台：
 * - 每次 `rollKey` 变更先执行 ~380ms 的多颗交错翻滚 + 跳字演出；
 * - 落地瞬间定格服务端权威点数并点亮金光；
 * - 适用于血棘、伤逝、司夜、强袭（含多次重掷）全部掷骰场景。
 */
export function DiceStage({ rollKey, values, caption }: DiceStageProps) {
  const [rolling, setRolling] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setRolling(true);
    setTick(0);
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 58);
    const done = setTimeout(() => {
      clearInterval(interval);
      setRolling(false);
    }, 380);
    return () => {
      clearInterval(interval);
      clearTimeout(done);
    };
  }, [rollKey]);

  if (values.length === 0) return null;

  return (
    <div className="dice-stage" data-testid="dice-stage" data-rolling={rolling ? "true" : "false"}>
      {caption ? <div className="dice-caption">{caption}</div> : null}
      <div className="dice-row">
        {values.map((val, idx) => {
          const shown = rolling ? DICE_SIDES[(tick + idx * 2 + val) % DICE_SIDES.length] : val;
          return (
            <span
              key={`${rollKey}-${idx}`}
              className={`die-cube${rolling ? " is-rolling" : " is-landed"}`}
              style={{ "--die-delay": `${idx * 75}ms` } as CSSProperties}
              aria-label={`第 ${idx + 1} 颗骰子 ${val} 点`}
            >
              {shown}
            </span>
          );
        })}
      </div>
      {!rolling ? (
        <div className="dice-result-pill">
          {values.length === 1 ? `掷出 ${values[0]} 点` : `掷出 ${values.join(" / ")} 点`}
        </div>
      ) : null}
    </div>
  );
}
