import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadedSkills } from "@roft/engine";
import {
  ARENA_ORBIT_SVG_URI,
  EMOTE_BY_ID,
  EMOTE_CONFIG,
  EMOTE_IDS,
  EMOTE_REGISTRY,
  ENV_HORIZON_SVG_URI,
  LAYOUT,
  SKILL_VISUALS,
  skillArtBackgroundStyle,
  skillVisualOf,
} from "../src/index.ts";

describe("@roft/design-tokens", () => {
  it("为引擎池中全部可玩技能提供视觉映射", () => {
    expect(loadedSkills.pool.length).toBeGreaterThanOrEqual(20);
    for (const def of loadedSkills.pool) {
      expect(SKILL_VISUALS[def.id], `缺少技能视觉配置: ${def.id}`).toBeDefined();
      const vis = skillVisualOf(def.id);
      expect(vis.emblem.length).toBeGreaterThan(0);
      expect(vis.bgFrom.startsWith("#")).toBe(true);
      expect(vis.bgTo.startsWith("#")).toBe(true);
    }
  });

  it("纯原画背景直接居中 cover 铺满，无实体卡裁切坐标，且已登记原画文件全部存在", () => {
    expect(skillArtBackgroundStyle("spade-1", "card")).toEqual({
      backgroundImage: 'url("/art/skills/steadfast.jpg")',
      backgroundPosition: "center",
      backgroundSize: "cover",
      backgroundRepeat: "no-repeat",
    });
    expect(skillArtBackgroundStyle("club-3", "avatar")).toEqual({
      backgroundImage: 'url("/art/skills/nightlord.jpg")',
      backgroundPosition: "center",
      backgroundSize: "cover",
      backgroundRepeat: "no-repeat",
    });
    expect(skillArtBackgroundStyle("spade-5", "card")).toBeNull();

    const artDir = resolve(import.meta.dirname, "../../../apps/web/public/art/skills");
    for (const vis of Object.values(SKILL_VISUALS)) {
      if (vis.artFile) {
        expect(existsSync(resolve(artDir, vis.artFile)), `缺少原画文件: ${vis.artFile}`).toBe(true);
      }
    }
  });

  it("静态环境与方向光环 SVG Data URI 合法且可用于双端 Image/CSS", () => {
    expect(ENV_HORIZON_SVG_URI.startsWith("data:image/svg+xml,")).toBe(true);
    expect(ARENA_ORBIT_SVG_URI.startsWith("data:image/svg+xml,")).toBe(true);
    expect(LAYOUT.handFoldOverlapRatio).toBeCloseTo(0.64, 2);
    expect(LAYOUT.handTopLiftPaddingPx).toBeGreaterThanOrEqual(36);
  });

  it("CSS 令牌与样式严格遵守 WXSS 跨端安全子集（无 backdrop-filter / :has / svh / inset / margin-inline）", () => {
    const tokensCss = readFileSync(resolve(import.meta.dirname, "../src/tokens.css"), "utf8");
    const cartoonCss = readFileSync(resolve(import.meta.dirname, "../src/cartoon.css"), "utf8");
    const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const combined = stripComments(`${tokensCss}\n${cartoonCss}`);

    expect(tokensCss).toContain("page");
    expect(combined).not.toMatch(/backdrop-filter\s*:/);
    expect(combined).not.toMatch(/:has\(/);
    expect(combined).not.toMatch(/\dsvh\b/);
    expect(combined).not.toMatch(/\binset\s*:/);
    expect(combined).not.toMatch(/\bmargin-inline\s*:/);
  });

  it("统一骰子舞台不复用带 translate(-50%,-50%) 的 stage-pop，且无冗余 cue-dice 覆盖层", () => {
    const cartoonCss = readFileSync(resolve(import.meta.dirname, "../src/cartoon.css"), "utf8");
    const diceStageBlock = cartoonCss.match(/\.dice-stage\s*\{[^}]*\}/)?.[0] ?? "";

    expect(diceStageBlock).not.toBe("");
    expect(diceStageBlock).not.toMatch(/stage-pop/);
    expect(cartoonCss).toMatch(/\.burst-stage--dice\s*\{[^}]*top:\s*50%/);
    expect(cartoonCss).not.toMatch(/\.cue-dice-(scrim|stage)\b/);
  });

  it("表情注册表提供 4 枚统一画风跨端 SVG Data URI 与配套音效键", () => {
    expect(EMOTE_IDS).toEqual(["nice", "smug", "shock", "boo"]);
    expect(EMOTE_REGISTRY).toHaveLength(4);
    expect(EMOTE_CONFIG.cooldownMs).toBe(2500);
    for (const id of EMOTE_IDS) {
      const def = EMOTE_BY_ID[id];
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.sfxId).toBe(`emote_${id}`);
      expect(def.iconUri.startsWith("data:image/svg+xml,")).toBe(true);
    }
  });

  it("头像转圈容器为 inline-flex 且 line-height: 0（杜绝椭圆变形），且己方铭牌不做卡片呼吸", () => {
    const cartoonCss = readFileSync(resolve(import.meta.dirname, "../src/cartoon.css"), "utf8");
    const plateAvatar = cartoonCss.match(/\.plate-avatar\s*\{[^}]*\}/)?.[0] ?? "";
    const selfAvatarWrap = cartoonCss.match(/\.self-avatar-wrap\s*\{[^}]*\}/)?.[0] ?? "";

    expect(plateAvatar).toMatch(/display:\s*inline-flex/);
    expect(plateAvatar).toMatch(/line-height:\s*0/);
    expect(selfAvatarWrap).toMatch(/display:\s*inline-flex/);
    expect(selfAvatarWrap).toMatch(/line-height:\s*0/);
    expect(cartoonCss).not.toMatch(/self-turn-breathe/);
  });
});
