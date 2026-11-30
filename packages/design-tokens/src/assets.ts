import type { SuitKey } from "./tokens.ts";

/**
 * 跨端静态 SVG 矢量数据 URI（直接用于 Web <img> / CSS background-image 与 Taro 4 <Image>），
 * 避免微信小程序不支持内联 HTML <svg> 标签的问题。
 */
const toSvgDataUri = (svg: string): string =>
  `data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, " ").trim())}`;

/** 奇幻暮色远山与圣殿遗迹剪影（零卡牌底图干扰）。 */
export const ENV_HORIZON_SVG_URI = toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 540" preserveAspectRatio="none">
  <path d="M0 320 Q180 210 380 280 T780 250 T1160 275 T1440 220 L1440 540 L0 540 Z" fill="#21144a" opacity="0.72"/>
  <g fill="#2b1b5d" opacity="0.65">
    <rect x="130" y="190" width="26" height="120" rx="4"/>
    <rect x="180" y="210" width="22" height="100" rx="4"/>
    <path d="M122 194 L210 194 L196 174 L136 174 Z"/>
    <rect x="1230" y="175" width="28" height="135" rx="4"/>
    <rect x="1282" y="198" width="22" height="112" rx="4"/>
    <path d="M1222 178 L1312 178 L1296 156 L1238 156 Z"/>
  </g>
  <path d="M0 375 Q260 300 540 355 T1080 340 T1440 315 L1440 540 L0 540 Z" fill="#180f38" opacity="0.9"/>
</svg>
`);

/** 桌心 4 枚高对比顺时针方向大箭头（逆时针通过容器 scaleX(-1) 镜像）。 */
export const ARENA_ORBIT_SVG_URI = toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <circle cx="100" cy="100" r="88" fill="none" stroke="rgba(255,240,196,0.34)" stroke-width="2.2" stroke-dasharray="18 14"/>
  <g fill="#ffe999" stroke="#28143e" stroke-width="1.6">
    <path d="M96 5 L116 12 L96 20 L101 12 Z"/>
    <path d="M195 96 L188 116 L180 96 L188 101 Z"/>
    <path d="M104 195 L84 188 L104 180 L99 188 Z"/>
    <path d="M5 104 L12 84 L20 104 L12 99 Z"/>
  </g>
</svg>
`);

export interface ArtCrop {
  x: string;
  y: string;
  size: string;
}

export interface SkillVisual {
  id: string;
  suit: SuitKey;
  /** 花色圆盾内嵌点数（如 1 / 2 / 3 / 10 / J）。 */
  rank: string;
  /** 极简短标签（对齐 Demo 风格，不铺大段说明）。 */
  tag: string;
  /** 已有精绘原画文件名（Web: /art/skills/<file>，小程序拼 CDN 前缀）。 */
  artFile?: string;
  /** 与 Demo 一致的原画卡面裁剪焦点。 */
  artCrop?: ArtCrop;
  /** 与 Demo 一致的圆形头像裁剪焦点。 */
  avatarCrop?: ArtCrop;
  /** 无原画时的同风格卡通纹章兜底。 */
  emblem: string;
  bgFrom: string;
  bgTo: string;
  accent: string;
}

export const DEFAULT_ART_CROP: ArtCrop = { x: "50%", y: "18%", size: "136%" };
export const DEFAULT_AVATAR_CROP: ArtCrop = { x: "50%", y: "22%", size: "220%" };

/**
 * 引擎池全部 20 个可玩技能的视觉映射表（完全对齐 Demo 原画与裁剪参数）。
 */
export const SKILL_VISUALS: Record<string, SkillVisual> = {
  "spade-1": {
    id: "spade-1",
    suit: "spade",
    rank: "1",
    tag: "弃 1 摸 1",
    artFile: "steadfast.jpg",
    artCrop: { x: "50%", y: "16%", size: "122%" },
    avatarCrop: { x: "52%", y: "27%", size: "224%" },
    emblem: "⛨",
    bgFrom: "#304f87",
    bgTo: "#182348",
    accent: "#7cc0ff",
  },
  "spade-5": {
    id: "spade-5",
    suit: "spade",
    rank: "5",
    tag: "结盟换牌",
    emblem: "⇄",
    bgFrom: "#28588a",
    bgTo: "#142647",
    accent: "#6ee0ff",
  },
  "spade-6": {
    id: "spade-6",
    suit: "spade",
    rank: "6",
    tag: "连击摸弃",
    emblem: "⇵",
    bgFrom: "#2e4d91",
    bgTo: "#16214a",
    accent: "#8ab8ff",
  },
  "spade-8": {
    id: "spade-8",
    suit: "spade",
    rank: "8",
    tag: "摸 8 弃 8",
    artFile: "sage.jpg",
    artCrop: { x: "50%", y: "17%", size: "136%" },
    emblem: "✦",
    bgFrom: "#3d3f96",
    bgTo: "#1a1847",
    accent: "#a5b4ff",
  },
  "spade-j": {
    id: "spade-j",
    suit: "spade",
    rank: "J",
    tag: "受罚再洗",
    emblem: "⚖",
    bgFrom: "#29547d",
    bgTo: "#13243f",
    accent: "#7dd4f0",
  },
  "heart-1": {
    id: "heart-1",
    suit: "heart",
    rank: "1",
    tag: "受罚 -2",
    artFile: "grace.jpg",
    artCrop: { x: "50%", y: "17%", size: "136%" },
    avatarCrop: { x: "51%", y: "36%", size: "238%" },
    emblem: "✿",
    bgFrom: "#9e2d54",
    bgTo: "#46142c",
    accent: "#ff99b8",
  },
  "heart-3": {
    id: "heart-3",
    suit: "heart",
    rank: "3",
    tag: "点数 +1",
    artFile: "elite.jpg",
    artCrop: { x: "50%", y: "17%", size: "136%" },
    emblem: "▲",
    bgFrom: "#b0324c",
    bgTo: "#4e1427",
    accent: "#ff8da3",
  },
  "heart-4": {
    id: "heart-4",
    suit: "heart",
    rank: "4",
    tag: "并列多打",
    emblem: "❖",
    bgFrom: "#9e2a62",
    bgTo: "#471235",
    accent: "#ff9be0",
  },
  "heart-5": {
    id: "heart-5",
    suit: "heart",
    rank: "5",
    tag: "免摸过牌",
    emblem: "☾",
    bgFrom: "#8c2c5d",
    bgTo: "#3a1330",
    accent: "#f7a8d0",
  },
  "heart-6": {
    id: "heart-6",
    suit: "heart",
    rank: "6",
    tag: "受罚交牌",
    emblem: "◈",
    bgFrom: "#a63648",
    bgTo: "#4a1723",
    accent: "#ffb09c",
  },
  "heart-8": {
    id: "heart-8",
    suit: "heart",
    rank: "8",
    tag: "反弹惩罚",
    emblem: "⟲",
    bgFrom: "#b32d58",
    bgTo: "#4c1229",
    accent: "#ff88ad",
  },
  "heart-9": {
    id: "heart-9",
    suit: "heart",
    rank: "9",
    tag: "专属主色",
    emblem: "♛",
    bgFrom: "#9a2a4f",
    bgTo: "#441226",
    accent: "#ffd278",
  },
  "heart-10": {
    id: "heart-10",
    suit: "heart",
    rank: "10",
    tag: "骰定受罚",
    artFile: "pursuit.jpg",
    artCrop: { x: "50%", y: "20%", size: "123%" },
    avatarCrop: { x: "66%", y: "35%", size: "230%" },
    emblem: "⚅",
    bgFrom: "#aa3056",
    bgTo: "#4c142a",
    accent: "#ff9ec4",
  },
  "diamond-1": {
    id: "diamond-1",
    suit: "diamond",
    rank: "1",
    tag: "掷骰倍率",
    artFile: "assault.jpg",
    artCrop: { x: "50%", y: "17%", size: "136%" },
    emblem: "⚡",
    bgFrom: "#b85c1b",
    bgTo: "#4d210b",
    accent: "#ffd47a",
  },
  "diamond-2": {
    id: "diamond-2",
    suit: "diamond",
    rank: "2",
    tag: "惩罚封印",
    artFile: "bloodthorn.jpg",
    artCrop: { x: "50%", y: "17%", size: "136%" },
    avatarCrop: { x: "71%", y: "26%", size: "248%" },
    emblem: "⛓",
    bgFrom: "#9e283b",
    bgTo: "#47101d",
    accent: "#ff7e8f",
  },
  "diamond-3": {
    id: "diamond-3",
    suit: "diamond",
    rank: "3",
    tag: "攒魂跳过",
    emblem: "◈",
    bgFrom: "#8a42b3",
    bgTo: "#361654",
    accent: "#e3a6ff",
  },
  "diamond-10": {
    id: "diamond-10",
    suit: "diamond",
    rank: "10",
    tag: "同牌打断",
    emblem: "⚔",
    bgFrom: "#bf6619",
    bgTo: "#52250a",
    accent: "#ffe08a",
  },
  "diamond-j": {
    id: "diamond-j",
    suit: "diamond",
    rank: "J",
    tag: "弃牌代叠",
    emblem: "⛨",
    bgFrom: "#ab4c1f",
    bgTo: "#4a1c0d",
    accent: "#ffb980",
  },
  "club-3": {
    id: "club-3",
    suit: "club",
    rank: "3",
    tag: "花盗换牌",
    artFile: "duality.jpg",
    artCrop: { x: "50%", y: "20%", size: "123%" },
    emblem: "✦",
    bgFrom: "#1f785c",
    bgTo: "#0e362e",
    accent: "#7ce8b4",
  },
  "club-5": {
    id: "club-5",
    suit: "club",
    rank: "5",
    tag: "全场歌声",
    emblem: "♪",
    bgFrom: "#247d64",
    bgTo: "#0f3830",
    accent: "#88f2cb",
  },
};

const FALLBACK_VISUAL: SkillVisual = {
  id: "unknown",
  suit: "spade",
  rank: "?",
  tag: "未亮出",
  emblem: "✦",
  bgFrom: "#442c78",
  bgTo: "#1c123d",
  accent: "#ffd24d",
};

export function skillVisualOf(skillId: string | null | undefined): SkillVisual {
  if (!skillId) return FALLBACK_VISUAL;
  return SKILL_VISUALS[skillId] ?? FALLBACK_VISUAL;
}

/** 拼接技能卡原画地址（支持 Web 默认 `/art/skills` 或小程序 CDN 前缀）。 */
export function skillArtUrl(skillId: string | null | undefined, basePath = "/art/skills"): string | null {
  const vis = skillVisualOf(skillId);
  if (!vis.artFile) return null;
  const prefix = basePath.endsWith("/") ? basePath.slice(0, -1) : basePath;
  return `${prefix}/${vis.artFile}`;
}

/** 生成与 Demo 一致的 CSS 原画背景样式（用于卡面或圆形头像）。 */
export function skillArtBackgroundStyle(
  skillId: string | null | undefined,
  mode: "card" | "avatar",
  basePath = "/art/skills",
): { backgroundImage: string; backgroundPosition: string; backgroundSize: string; backgroundRepeat: "no-repeat" } | null {
  const url = skillArtUrl(skillId, basePath);
  if (!url) return null;
  const vis = skillVisualOf(skillId);
  const crop = mode === "avatar" ? (vis.avatarCrop ?? DEFAULT_AVATAR_CROP) : (vis.artCrop ?? DEFAULT_ART_CROP);
  return {
    backgroundImage: `url("${url}")`,
    backgroundPosition: `${crop.x} ${crop.y}`,
    backgroundSize: `${crop.size} auto`,
    backgroundRepeat: "no-repeat",
  };
}

/** 玩家座位默认头像颜色（无技能原画时兜底，稳定按 seat 映射）。 */
export const SEAT_AVATAR_GRADIENTS = [
  "linear-gradient(145deg, #ffd24d, #d96b1f)",
  "linear-gradient(145deg, #ff668a, #9e1f4c)",
  "linear-gradient(145deg, #60beff, #1f55b8)",
  "linear-gradient(145deg, #61e09d, #197a54)",
] as const;
