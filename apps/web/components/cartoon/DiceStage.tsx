"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { DICE_LAND_DELAY_MS, diceSidesOf } from "@roft/client-core";

export interface DiceStageProps {
  /** 每次掷骰 / 重掷的单调唯一键（由服务端 `rolledAt` 或 `cue.id` 提供），变更即重新播放完整翻滚动画。 */
  rollKey: string | number;
  /** 1 颗或 2 颗（或更多）骰子的最终权威点数。 */
  values: readonly number[];
  /** 骰面定义（来自引擎 `EngineConfig.dice.sides`，缺省回退 `@roft/client-core` 统一定值）。 */
  sides?: readonly number[];
  /** 顶部说明，如「血棘掷骰 · 阿凛」（由 `@roft/client-core::diceCaption` 统一生成）。 */
  caption?: string;
}

/**
 * 纯展示 1～N 颗 3D 翻滚骰子舞台（零领域文案硬编码）：
 * - 每次 `rollKey` 变更先执行 380ms 的多颗交错翻滚 + 跳字演出；
 * - 落地瞬间定格服务端权威点数并点亮金光；
 * - 统一承载血棘、伤逝、司夜、强袭（含多次重掷）全部掷骰场景。
 */
export function DiceStage({ rollKey, values, sides, caption }: DiceStageProps) {
  const [rolling, setRolling] = useState(true);
  const [tick, setTick] = useState(0);
  const facePool = diceSidesOf({ sides });

  useEffect(() => {
    setRolling(true);
    setTick(0);
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 58);
    const done = setTimeout(() => {
      clearInterval(interval);
      setRolling(false);
    }, DICE_LAND_DELAY_MS);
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
          const shown = rolling ? facePool[(tick + idx * 2 + val) % facePool.length] : val;
          return (
            <span
              key={`${rollKey}-${idx}`}
              className={`die-cube${rolling ? " is-rolling" : " is-landed"}`}
              style={{ "--die-delay": `${idx * 55}ms` } as CSSProperties}
              aria-label={`第 ${idx + 1} 颗骰子 ${val} 点`}
            >
              {shown}
            </span>
          );
        })}
      </div>
      <div className={`dice-result-pill${rolling ? " is-rolling" : ""}`}>
        {rolling
          ? "掷骰中…"
          : values.length === 1
            ? `掷出 ${values[0]} 点`
            : `掷出 ${values.join(" / ")} 点`}
      </div>
    </div>
  );
}
