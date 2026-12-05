/**
 * 对局快捷表情注册表（Web React & 微信小程序 Taro 4 共享唯一真相源）。
 *
 * 画风策略：
 * - 对标免版权 Microsoft Fluent Emoji Color（MIT）糖果暖色渐变质感 + 统一深紫粗描边 `#241338`；
 * - 使用跨端 `data:image/svg+xml` URI，Web `<img>` 与 Taro 4 `<Image>` 均零外链、零额外请求直出。
 */

const toSvgDataUri = (svg: string): string =>
  `data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, " ").trim())}`;

export const EMOTE_IDS = ["nice", "smug", "shock", "boo"] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];

export interface EmoteDef {
  readonly id: EmoteId;
  readonly label: string;
  readonly tone: "positive" | "taunt" | "react" | "boo";
  readonly sfxId: `emote_${EmoteId}`;
  readonly accent: string;
  readonly iconUri: string;
}

export const EMOTE_CONFIG = {
  /** 同座位连续发送最小冷却（ms），服务端权威执行，客户端镜像倒计时。 */
  cooldownMs: 2500,
  /** 服务端滑动窗口时长（ms）。 */
  burstWindowMs: 30_000,
  /** 滑动窗口内单座位最大发送次数。 */
  burstMaxCount: 6,
  /** 气泡在牌桌展示时长（ms）。 */
  displayDurationMs: 2400,
} as const;

export const EMOTE_REGISTRY: readonly EmoteDef[] = [
  {
    id: "nice",
    label: "赞！",
    tone: "positive",
    sfxId: "emote_nice",
    accent: "#ffd24d",
    iconUri: toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <radialGradient id="fn" cx="38%" cy="28%" r="72%">
      <stop offset="0%" stop-color="#FFF28A"/>
      <stop offset="58%" stop-color="#FFC72C"/>
      <stop offset="100%" stop-color="#F28A18"/>
    </radialGradient>
    <linearGradient id="sn" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFE761"/>
      <stop offset="100%" stop-color="#FF5E3A"/>
    </linearGradient>
  </defs>
  <circle cx="32" cy="32" r="27" fill="url(#fn)" stroke="#241338" stroke-width="3.2"/>
  <ellipse cx="17" cy="38" rx="4.5" ry="2.8" fill="#FF7C6B" opacity="0.55"/>
  <ellipse cx="47" cy="38" rx="4.5" ry="2.8" fill="#FF7C6B" opacity="0.55"/>
  <path d="M20 15.5l2.7 5.7 6.3.8-4.6 4.4 1.2 6.2-5.6-3-5.6 3 1.2-6.2-4.6-4.4 6.3-.8Z" fill="url(#sn)" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
  <path d="M44 15.5l2.7 5.7 6.3.8-4.6 4.4 1.2 6.2-5.6-3-5.6 3 1.2-6.2-4.6-4.4 6.3-.8Z" fill="url(#sn)" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
  <path d="M20 39.5c2.2 7.5 7 11 12 11s9.8-3.5 12-11c-3.5 1.8-7.5 2.4-12 2.4s-8.5-.6-12-2.4Z" fill="#5D162C" stroke="#241338" stroke-width="2.3" stroke-linejoin="round"/>
  <path d="M25.5 46.8c2-1.9 4.3-2.6 6.5-2.6s4.5.7 6.5 2.6c-1.8 2.2-4 3.4-6.5 3.4s-4.7-1.2-6.5-3.4Z" fill="#FF6B85"/>
</svg>`),
  },
  {
    id: "smug",
    label: "得意",
    tone: "taunt",
    sfxId: "emote_smug",
    accent: "#ff9b3d",
    iconUri: toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <radialGradient id="fs" cx="38%" cy="28%" r="72%">
      <stop offset="0%" stop-color="#FFF080"/>
      <stop offset="58%" stop-color="#FFB924"/>
      <stop offset="100%" stop-color="#E67A12"/>
    </radialGradient>
    <linearGradient id="ls" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#4B3B78"/>
      <stop offset="100%" stop-color="#19102E"/>
    </linearGradient>
  </defs>
  <circle cx="32" cy="32" r="27" fill="url(#fs)" stroke="#241338" stroke-width="3.2"/>
  <path d="M9.5 23.5h45v3.8l-2.6 1c-.9 5.9-4.5 9.6-10.3 9.6-5.2 0-8.2-3-9.6-7.6-1.4 4.6-4.4 7.6-9.6 7.6-5.8 0-9.4-3.7-10.3-9.6l-2.6-1Z" fill="url(#ls)" stroke="#241338" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M15.5 26.5l5.5 8.2M21.5 26.5l3 4.5M38.5 26.5l5.5 8.2M44.5 26.5l3 4.5" stroke="#B7E4FF" stroke-width="2.2" stroke-linecap="round" opacity="0.72"/>
  <path d="M23 44.5c4.2 3.2 12.2 2.9 18.5-2.6" fill="none" stroke="#241338" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M40.5 40.5l3.5 1.8" stroke="#241338" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M53 11l1.5 3.6 3.5 1.4-3.5 1.4L53 21l-1.5-3.6-3.5-1.4 3.5-1.4Z" fill="#FFF299" stroke="#241338" stroke-width="1.4" stroke-linejoin="round"/>
</svg>`),
  },
  {
    id: "shock",
    label: "啊这",
    tone: "react",
    sfxId: "emote_shock",
    accent: "#7cc0ff",
    iconUri: toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="fk" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#8FD8FF"/>
      <stop offset="38%" stop-color="#FFE77A"/>
      <stop offset="100%" stop-color="#F2941D"/>
    </linearGradient>
  </defs>
  <circle cx="32" cy="32" r="27" fill="url(#fk)" stroke="#241338" stroke-width="3.2"/>
  <path d="M15 21.5c2.2-2.6 5.2-3.7 8.4-3.2M49 21.5c-2.2-2.6-5.2-3.7-8.4-3.2" fill="none" stroke="#241338" stroke-width="2.7" stroke-linecap="round"/>
  <ellipse cx="22.5" cy="29.5" rx="6.2" ry="7.2" fill="#FFFDF8" stroke="#241338" stroke-width="2.4"/>
  <ellipse cx="41.5" cy="29.5" rx="6.2" ry="7.2" fill="#FFFDF8" stroke="#241338" stroke-width="2.4"/>
  <circle cx="22.5" cy="30" r="2.2" fill="#241338"/>
  <circle cx="41.5" cy="30" r="2.2" fill="#241338"/>
  <ellipse cx="32" cy="46" rx="6.8" ry="8.4" fill="#5D162C" stroke="#241338" stroke-width="2.6"/>
  <path d="M51 15c2.8 4 4.3 6.9 4.3 9.2a4.3 4.3 0 1 1-8.6 0c0-2.3 1.5-5.2 4.3-9.2Z" fill="#52C8FF" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
</svg>`),
  },
  {
    id: "boo",
    label: "嘘！",
    tone: "boo",
    sfxId: "emote_boo",
    accent: "#ff6685",
    iconUri: toSvgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="hb" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#FFF28A"/>
      <stop offset="55%" stop-color="#FFC229"/>
      <stop offset="100%" stop-color="#E87C14"/>
    </linearGradient>
    <linearGradient id="cb" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#6A46B8"/>
      <stop offset="100%" stop-color="#38206E"/>
    </linearGradient>
  </defs>
  <path d="M9 19l4.5 6.5M5 27l5 5.5" stroke="#FF5C78" stroke-width="3.2" stroke-linecap="round"/>
  <rect x="44" y="13" width="12" height="24" rx="5" fill="url(#cb)" stroke="#241338" stroke-width="2.8"/>
  <path d="M44 15H24.5a5.5 5.5 0 0 0-5.4 4.5l-2.6 13.8a5.5 5.5 0 0 0 5.4 6.5h4.2l-1.8 9.2a4.8 4.8 0 0 0 4.7 5.8h1.1c2.5 0 4.6-1.8 5.1-4.3l2.6-11.5H44Z" fill="url(#hb)" stroke="#241338" stroke-width="3" stroke-linejoin="round"/>
  <path d="M20.5 22.5h13.5M19 29h14M19.5 35h11.5" stroke="#B65B12" stroke-width="2.4" stroke-linecap="round"/>
</svg>`),
  },
] as const;

export const EMOTE_BY_ID: Readonly<Record<EmoteId, EmoteDef>> = Object.fromEntries(
  EMOTE_REGISTRY.map((def) => [def.id, def]),
) as Record<EmoteId, EmoteDef>;

export function emoteDefOf(id: string | null | undefined): EmoteDef | null {
  if (!id) return null;
  return (EMOTE_BY_ID as Record<string, EmoteDef | undefined>)[id] ?? null;
}
