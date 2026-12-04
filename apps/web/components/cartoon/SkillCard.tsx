"use client";

import { skillById } from "@roft/client-core";
import { skillArtBackgroundStyle, skillVisualOf, SUIT_TOKENS } from "@roft/design-tokens";

export interface SkillCardProps {
  skillId: string;
  /** 详情弹窗（裸卡查看）展示完整规则；图鉴与抽卡舞台保持极简（仅名称 + 4 字短标签）。 */
  detailed?: boolean;
  className?: string;
}

/**
 * 诸神技能卡（1:1 复刻 Demo 羊皮纸质感 + 左上角大花色圆盾）：
 * - 扑克花色 ♠ ♥ ♦ ♣ 仅专属技能卡；
 * - 已有纯原画直接居中 cover 铺满，其余技能使用花色渐变与卡通纹章兜底。
 */
export function SkillCard({ skillId, detailed = false, className = "" }: SkillCardProps) {
  const skill = skillById(skillId);
  const vis = skillVisualOf(skillId);
  const photoStyle = skillArtBackgroundStyle(skillId, "card");

  if (!skill) {
    return (
      <div
        className={`skill-card ${className}`.trim()}
        style={{
          padding: "34px 16px",
          background: "linear-gradient(155deg, #3b2669, #1d123d)",
          color: "var(--gold-hi)",
          borderColor: "#7e5ec9",
        }}
      >
        <div style={{ fontSize: 44, marginBottom: 8 }}>✦</div>
        <strong style={{ fontSize: 18 }}>技能未亮出</strong>
      </div>
    );
  }

  const suitInfo = SUIT_TOKENS[skill.suit];

  return (
    <div
      className={`skill-card ${className}`.trim()}
      data-suit={skill.suit}
      data-skill-id={skill.id}
    >
      <span
        className="skill-art"
        style={
          photoStyle
            ? undefined
            : { background: `radial-gradient(circle at 50% 34%, ${vis.bgFrom}, ${vis.bgTo})` }
        }
      >
        {photoStyle ? (
          <span className="skill-art-photo" style={photoStyle} aria-hidden="true" />
        ) : (
          <span className="skill-art-emblem" style={{ color: vis.accent }} aria-hidden="true">
            {vis.emblem}
          </span>
        )}
      </span>

      <span className="skill-emblem" aria-label={skill.sigil}>
        {suitInfo.sigil}
        <b>{vis.rank}</b>
      </span>

      <strong className="skill-name">{skill.name}</strong>
      <span className="skill-tag">{vis.tag}</span>

      {detailed ? (
        <p className="skill-full-rule">{skill.l1.replace(/\*\*/g, "")}</p>
      ) : null}
    </div>
  );
}
