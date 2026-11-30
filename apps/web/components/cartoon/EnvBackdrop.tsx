"use client";

import { ENV_HORIZON_SVG_URI } from "@roft/design-tokens";

export interface EnvBackdropProps {
  /** 牌桌页开启暖紫绒布台面纵深效果；大厅/等候室/图鉴默认关闭。 */
  withTableDeck?: boolean;
  /** 胜利结算暖色调背景。 */
  winTone?: boolean;
}

/**
 * 纯奇幻环境场景背景（暮色星穹 + 远景圣殿山峦剪影 + 牌桌台面）。
 * 严禁使用卡牌原画作为背景，双端（Web & Taro 4）共享同一套静态 SVG Data URI。
 */
export function EnvBackdrop({ withTableDeck = false, winTone = false }: EnvBackdropProps) {
  return (
    <div
      className={winTone ? "env-backdrop env-backdrop--win" : "env-backdrop"}
      aria-hidden="true"
    >
      <div className="env-sky-glow" />
      <div className="env-stars" />
      <div
        className="env-horizon"
        style={{ backgroundImage: `url("${ENV_HORIZON_SVG_URI}")` }}
      />
      {withTableDeck ? <div className="env-table-deck" /> : null}
      <div className="env-vignette" />
    </div>
  );
}
