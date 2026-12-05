import type { SfxId } from "@roft/client-core";

export interface SfxManifestEntry {
  readonly src: string;
  /** 混音基准增益（Tier1: 0.85~1.0, Tier2: 0.75~0.85, Tier3: 0.55~0.72, Tier4: 0.28~0.42）。 */
  readonly baseGain: number;
  /** 同类音效最小触发间隔（ms），防止同帧多事件叠加爆音。 */
  readonly cooldownMs: number;
  /** 随机音高微扰幅度（如 0.06 = ±6%），用于高频纸牌防机械疲劳；旋律/号角类为 0。 */
  readonly pitchJitter: number;
  /** 随机音量微扰幅度（如 0.05 = ±5%）。 */
  readonly gainJitter: number;
  /** 是否在牌桌解锁后后台预解码（P0 高频核心音为 true）。 */
  readonly preload: boolean;
}

const entry = (
  id: SfxId,
  baseGain: number,
  opts: { cooldownMs?: number; pitchJitter?: number; gainJitter?: number; preload?: boolean } = {},
): SfxManifestEntry => ({
  src: `/sfx/${id}.m4a`,
  baseGain,
  cooldownMs: opts.cooldownMs ?? 50,
  pitchJitter: opts.pitchJitter ?? 0,
  gainJitter: opts.gainJitter ?? 0,
  preload: opts.preload ?? false,
});

/**
 * 全量语义音效清单（静态路径全部位于 `apps/web/public/sfx/`，纯 ASCII 小写命名）。
 */
export const SFX_MANIFEST: Readonly<Record<SfxId, SfxManifestEntry>> = {
  // P0 核心手牌与出牌物理反馈
  card_select: entry("card_select", 0.36, { cooldownMs: 40, pitchJitter: 0.05, gainJitter: 0.04, preload: true }),
  card_deselect: entry("card_deselect", 0.30, { cooldownMs: 40, pitchJitter: 0.04, gainJitter: 0.04, preload: true }),
  card_play: entry("card_play", 0.68, { cooldownMs: 35, pitchJitter: 0.06, gainJitter: 0.05, preload: true }),
  card_play_func: entry("card_play_func", 0.74, { cooldownMs: 40, pitchJitter: 0.04, gainJitter: 0.04, preload: true }),
  card_play_wild: entry("card_play_wild", 0.80, { cooldownMs: 50, pitchJitter: 0.02, preload: true }),
  card_reverse: entry("card_reverse", 0.74, { cooldownMs: 60, preload: true }),
  card_draw: entry("card_draw", 0.62, { cooldownMs: 35, pitchJitter: 0.06, gainJitter: 0.05, preload: true }),

  // P0 回合节奏、惩罚与 UNO
  turn_yours: entry("turn_yours", 0.82, { cooldownMs: 120, preload: true }),
  punish_stack: entry("punish_stack", 0.84, { cooldownMs: 50, preload: true }),
  punish_accept: entry("punish_accept", 0.82, { cooldownMs: 80, preload: true }),
  uno_call: entry("uno_call", 0.94, { cooldownMs: 120, preload: true }),
  uno_catch: entry("uno_catch", 0.96, { cooldownMs: 120, preload: true }),

  // P0 技能、骰子与胜负结算
  skill_reveal: entry("skill_reveal", 0.90, { cooldownMs: 100, preload: true }),
  skill_activate: entry("skill_activate", 0.72, { cooldownMs: 60, preload: true }),
  dice_roll: entry("dice_roll", 0.72, { cooldownMs: 80, pitchJitter: 0.04, preload: true }),
  dice_land: entry("dice_land", 0.80, { cooldownMs: 80, pitchJitter: 0.03, preload: true }),
  result_win: entry("result_win", 0.95, { cooldownMs: 300 }),
  result_lose: entry("result_lose", 0.85, { cooldownMs: 300 }),

  // P1 诸神特色、状态、倒计时与等候室
  card_play_poison: entry("card_play_poison", 0.78, { cooldownMs: 60 }),
  card_play_shuffle: entry("card_play_shuffle", 0.78, { cooldownMs: 60 }),
  card_discard: entry("card_discard", 0.56, { cooldownMs: 40, pitchJitter: 0.05 }),
  uno_miscall: entry("uno_miscall", 0.82, { cooldownMs: 120 }),
  window_open: entry("window_open", 0.65, { cooldownMs: 100 }),
  countdown_tick: entry("countdown_tick", 0.68, { cooldownMs: 200 }),
  draft_flip: entry("draft_flip", 0.62, { cooldownMs: 30, pitchJitter: 0.04 }),
  draft_lock: entry("draft_lock", 0.82, { cooldownMs: 100 }),
  seal_grant: entry("seal_grant", 0.82, { cooldownMs: 80 }),
  seal_lift: entry("seal_lift", 0.80, { cooldownMs: 80 }),
  status_debuff: entry("status_debuff", 0.70, { cooldownMs: 80 }),
  status_buff: entry("status_buff", 0.72, { cooldownMs: 80 }),
  hands_shuffle: entry("hands_shuffle", 0.88, { cooldownMs: 150 }),
  shuffle_cancel: entry("shuffle_cancel", 0.88, { cooldownMs: 100 }),
  dissent_reflect: entry("dissent_reflect", 0.92, { cooldownMs: 100 }),
  raid_interrupt: entry("raid_interrupt", 0.88, { cooldownMs: 100 }),
  alliance_form: entry("alliance_form", 0.88, { cooldownMs: 150 }),
  hands_swap: entry("hands_swap", 0.78, { cooldownMs: 100 }),
  bard_switch: entry("bard_switch", 0.76, { cooldownMs: 120 }),
  result_draw: entry("result_draw", 0.82, { cooldownMs: 300 }),
  achievement_unlock: entry("achievement_unlock", 0.90, { cooldownMs: 200 }),
  game_start: entry("game_start", 0.76, { cooldownMs: 200 }),
  room_join: entry("room_join", 0.60, { cooldownMs: 100 }),
  room_leave: entry("room_leave", 0.52, { cooldownMs: 100 }),
  room_ready: entry("room_ready", 0.58, { cooldownMs: 60 }),
  ui_error: entry("ui_error", 0.68, { cooldownMs: 120 }),
  color_pick: entry("color_pick", 0.52, { cooldownMs: 45, pitchJitter: 0.04 }),

  // P2 细节抛光
  deck_reshuffle: entry("deck_reshuffle", 0.62, { cooldownMs: 150 }),
  turn_end: entry("turn_end", 0.45, { cooldownMs: 60, pitchJitter: 0.04 }),
  marks_gain: entry("marks_gain", 0.52, { cooldownMs: 50, pitchJitter: 0.05 }),
  marks_spend: entry("marks_spend", 0.50, { cooldownMs: 50, pitchJitter: 0.04 }),
  ui_click: entry("ui_click", 0.32, { cooldownMs: 40, pitchJitter: 0.04 }),
  ui_modal: entry("ui_modal", 0.34, { cooldownMs: 60 }),

  // 对局快捷表情（Tier 3 清晰轻巧，不压过 UNO / 技能亮牌）
  emote_nice: entry("emote_nice", 0.64, { cooldownMs: 180, pitchJitter: 0.02, preload: true }),
  emote_smug: entry("emote_smug", 0.64, { cooldownMs: 180, pitchJitter: 0.02, preload: true }),
  emote_shock: entry("emote_shock", 0.66, { cooldownMs: 180, pitchJitter: 0.02, preload: true }),
  emote_boo: entry("emote_boo", 0.64, { cooldownMs: 180, pitchJitter: 0.02, preload: true }),
};

export const PRELOAD_SFX_IDS: readonly SfxId[] = (Object.keys(SFX_MANIFEST) as SfxId[]).filter(
  (id) => SFX_MANIFEST[id].preload,
);
