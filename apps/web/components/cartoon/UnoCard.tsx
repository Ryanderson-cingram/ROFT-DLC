"use client";

import type { CSSProperties, ReactNode } from "react";
import type { Card, Face } from "@roft/engine";

const FACE_TO_DISPLAY: Partial<Record<Face, { display: string; isWord?: boolean }>> = {
  skip: { display: "⊘" },
  rev: { display: "⇄" },
  "+2": { display: "+2" },
  wild: { display: "变色", isWord: true },
  "+4": { display: "+4" },
  shuffle: { display: "洗牌", isWord: true },
  poison: { display: "毒", isWord: true },
};

export interface UnoCardProps {
  card?: Card;
  /** 展示卡背（如摸牌堆）。 */
  back?: boolean;
  /** 演示牌面（如大厅模式卡扇面 / 结算勋章两侧牌）。 */
  demoSpec?: { color: "R" | "B" | "Y" | "G" | "W"; face: Face };
  /** 单层元素形态：手牌直接传 `as="button"`，彻底杜绝「卡套卡」双层嵌套。 */
  as?: "span" | "button";
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  ariaLabel?: string;
  ariaPressed?: boolean;
  onClick?: () => void;
  children?: ReactNode;
}

/**
 * 正统 UNO 玩法牌（1:1 对齐 Demo v4）：
 * - 单层元素即牌面本身，不套壳；
 * - 无色牌（变色 / +4 / 洗牌 / 毒）采用炭黑底 + 四色轮核心 + 白色粗描边字；
 * - 牌角严禁出现扑克花色（♠ ♥ ♦ ♣ 仅专属技能卡）。
 */
export function UnoCard({
  card,
  back = false,
  demoSpec,
  as = "span",
  className = "",
  style,
  disabled,
  ariaLabel,
  ariaPressed,
  onClick,
  children,
}: UnoCardProps) {
  let dataColor: "R" | "B" | "Y" | "G" | "W" | "back" = "back";
  let face: Face = "0";

  if (!back) {
    if (demoSpec) {
      dataColor = demoSpec.color;
      face = demoSpec.face;
    } else if (card) {
      dataColor = card.color ?? "W";
      face = card.face;
    }
  }

  const mapped = FACE_TO_DISPLAY[face];
  const display = mapped?.display ?? face;
  const isWord = Boolean(mapped?.isWord);
  const isWild = dataColor === "W";

  const renderCorner = (extraCls: string) => (
    <span className={extraCls ? `card-corner ${extraCls}` : "card-corner"} aria-hidden="true">
      {isWild ? (
        face === "+4" ? (
          "+4"
        ) : (
          <span className="wild-pip" />
        )
      ) : (
        display
      )}
    </span>
  );

  const inner = back ? (
    <span className="card-back-mark" aria-hidden="true">
      UNO
    </span>
  ) : (
    <>
      {renderCorner("")}
      <strong
        className={isWord ? "card-face card-face--word" : "card-face"}
        aria-hidden="true"
      >
        {display}
      </strong>
      {renderCorner("card-corner--end")}
      {children}
    </>
  );

  const cls = `play-card ${className}`.trim();

  if (as === "button") {
    return (
      <button
        type="button"
        className={cls}
        data-color={dataColor}
        style={style}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-pressed={ariaPressed}
        onClick={onClick}
      >
        {inner}
      </button>
    );
  }

  return (
    <span className={cls} data-color={dataColor} style={style} aria-hidden="true">
      {inner}
    </span>
  );
}
