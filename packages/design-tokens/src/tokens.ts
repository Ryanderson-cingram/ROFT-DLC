/**
 * 诸神降临 4.1 跨端卡通设计令牌（Web React & 微信小程序 Taro 4 共用）。
 *
 * 数值与 `src/tokens.css` 保持严格一致；任何动效时长、色板、层叠层级
 * 都从此处单一真源读取。
 */

export const PALETTE = {
  bgNight: "#120d29",
  bgMid: "#241852",
  inkLight: "#fff8eb",
  inkSoft: "#d8cef0",
  inkDark: "#381d25",
  goldHi: "#fff09c",
  gold: "#ffd24d",
  goldLo: "#eb9a1c",
  goldEdge: "#5c2f0c",
  danger: "#ff3b5c",
  dangerLo: "#b51535",
  indigo: "#6640cc",
  indigoLo: "#3e2294",
  scrim: "rgba(5, 3, 16, 0.86)",
  scrimFocus: "rgba(5, 3, 16, 0.84)",
} as const;

export const UNO_COLORS = {
  R: { hi: "#ff667a", base: "#ef425c", lo: "#b31936", glow: "rgba(239, 66, 92, 0.56)", label: "红" },
  B: { hi: "#60beff", base: "#2f95f5", lo: "#125bc2", glow: "rgba(47, 149, 245, 0.56)", label: "蓝" },
  Y: { hi: "#ffe359", base: "#f5b822", lo: "#bf7406", glow: "rgba(245, 184, 34, 0.54)", label: "黄" },
  G: { hi: "#61e09d", base: "#28b873", lo: "#117545", glow: "rgba(40, 184, 115, 0.54)", label: "绿" },
  W: { hi: "#3a384a", base: "#1d1b29", lo: "#0d0b16", glow: "rgba(255, 210, 77, 0.45)", label: "黑" },
} as const;

export type UnoColorKey = keyof typeof UNO_COLORS;

export const SUIT_TOKENS = {
  spade: { sigil: "♠", color: "#2d5585", bright: "#7cc0ff", label: "黑桃" },
  heart: { sigil: "♥", color: "#c62849", bright: "#ff8aa0", label: "红桃" },
  diamond: { sigil: "♦", color: "#c97316", bright: "#ffd47a", label: "方块" },
  club: { sigil: "♣", color: "#1c7c54", bright: "#7ce8b4", label: "梅花" },
} as const;

export type SuitKey = keyof typeof SUIT_TOKENS;

export const MOTION = {
  easePop: "cubic-bezier(0.22, 1.32, 0.36, 1)",
  easeOut: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  fastMs: 160,
  normalMs: 240,
  toastMs: 950,
  reverseSpinMs: 900,
} as const;

export const LAYOUT = {
  /** 微信小程序右上角胶囊预留安全宽度（px）。 */
  wxCapsuleWidthPx: 96,
  /** 手牌默认折叠重叠比例（-0.64 → 每张露出约 36% ≈ 1/3）。 */
  handFoldOverlapRatio: 0.64,
  /** 手牌顶部为上浮选中态与多选序号徽章预留的安全内边距（px）。 */
  handTopLiftPaddingPx: 36,
} as const;

export const Z_INDEX = {
  backdrop: -1,
  ring: 0,
  opponents: 3,
  pile: 5,
  dock: 8,
  catchOrb: 9,
  hud: 10,
  handFade: 12,
  focusScrim: 15,
  dockPenalty: 20,
  burstStage: 24,
  colorWheel: 28,
  toast: 35,
  modal: 40,
  nakedPopup: 45,
} as const;
