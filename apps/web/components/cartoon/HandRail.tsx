"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { Card } from "@roft/engine";
import { cardLabel } from "@roft/client-core";
import { UnoCard } from "./UnoCard";

export interface HandRailProps {
  cards: Card[];
  playableIds: Set<string>;
  pickedIds: string[];
  freshIds?: ReadonlySet<string>;
  launchingIds?: ReadonlySet<string>;
  multiMode: boolean;
  /** 定色等仅需查看手牌颜色的模式：不压暗手牌，允许横滑但屏蔽出牌点击。 */
  peekOnly?: boolean;
  onCardClick: (card: Card) => void;
}

/**
 * 最底部 1/3 折叠手牌区（单层卡面，无卡套卡）：
 * - 每张牌稳定露出约 1/3 宽度（margin-left = -0.64 * cw）；
 * - 严格禁止竖向滑动（overflow-y: hidden; touch-action: pan-x）；
 * - 溢出时左右边缘自动呈现渐隐遮罩；
 * - 桌面端鼠标滚轮直接映射为横向滚动；
 * - 新摸进手牌的牌自动播放 3D 翻面入位动效。
 */
export function HandRail({
  cards,
  playableIds,
  pickedIds,
  freshIds,
  launchingIds,
  multiMode,
  peekOnly = false,
  onCardClick,
}: HandRailProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const updateFades = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const maxScroll = vp.scrollWidth - vp.clientWidth;
    setCanLeft(vp.scrollLeft > 4);
    setCanRight(maxScroll - vp.scrollLeft > 4);
  }, []);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      const canScrollX = vp.scrollWidth > vp.clientWidth + 1;
      if (!canScrollX) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta !== 0) {
        e.preventDefault();
        vp.scrollLeft += delta;
        updateFades();
      }
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", updateFades);
    const raf = requestAnimationFrame(updateFades);
    return () => {
      vp.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", updateFades);
      cancelAnimationFrame(raf);
    };
  }, [updateFades, cards.length]);

  const n = cards.length;
  const maxAngle = n > 8 ? 0 : Math.min(8, n * 1.2);

  return (
    <div
      className={`hand-rail${canLeft ? " can-left" : ""}${canRight ? " can-right" : ""}${peekOnly ? " hand-rail--peek" : ""}`}
      data-testid="hand-rail"
    >
      <div
        ref={viewportRef}
        className="hand-viewport"
        data-testid="hand-viewport"
        onScroll={updateFades}
      >
        <div className="hand-arc" role="group" aria-label="你的手牌">
          {cards.map((card, i) => {
            const pickPos = pickedIds.indexOf(card.id);
            const isPicked = pickPos !== -1;
            const isFresh = Boolean(freshIds?.has(card.id));
            const isLaunching = Boolean(launchingIds?.has(card.id));
            const canClick = peekOnly ? true : playableIds.has(card.id) || isPicked;
            const ratio = n <= 1 ? 0 : (i / (n - 1)) * 2 - 1;
            const tilt = n > 8 ? "0deg" : `${(ratio * maxAngle).toFixed(1)}deg`;
            const lift = n > 8 ? "0px" : `${Math.round(ratio * ratio * 5)}px`;

            return (
              <UnoCard
                key={card.id}
                as="button"
                card={card}
                className={`hand-card${isPicked ? " is-picked" : ""}${isFresh ? " is-new-draw" : ""}${isLaunching ? " is-launching" : ""}`}
                style={{ "--tilt": tilt, "--lift": lift, "--z": i + 1 } as CSSProperties}
                disabled={!canClick}
                ariaPressed={isPicked}
                ariaLabel={cardLabel(card)}
                onClick={() => {
                  if (!peekOnly) onCardClick(card);
                }}
              >
                {multiMode && isPicked ? (
                  <span className="pick-index" aria-hidden="true">
                    {pickPos + 1}
                  </span>
                ) : null}
              </UnoCard>
            );
          })}
        </div>
      </div>
    </div>
  );
}
