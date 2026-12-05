/**
 * 端无关音频语义契约（Web Audio API / 未来 Taro 4 微信小程序共用）。
 *
 * 原则：
 * - `@roft/client-core` 只定义语义化 `SfxId`、播放指令与状态派生，不触碰任何 DOM / 浏览器 / 小程序 API；
 * - 端侧驱动（`AudioDriver`）负责资源解码、总线混音、限流、手势解锁与前后台静音。
 */

export type SfxId =
  // P0 核心手牌与出牌物理反馈
  | "card_select"
  | "card_deselect"
  | "card_play"
  | "card_play_func"
  | "card_play_wild"
  | "card_reverse"
  | "card_draw"
  // P0 回合节奏、惩罚与 UNO
  | "turn_yours"
  | "punish_stack"
  | "punish_accept"
  | "uno_call"
  | "uno_catch"
  // P0 技能、骰子与胜负结算
  | "skill_reveal"
  | "skill_activate"
  | "dice_roll"
  | "dice_land"
  | "result_win"
  | "result_lose"
  // P1 诸神特色、状态、倒计时与等候室
  | "card_play_poison"
  | "card_play_shuffle"
  | "card_discard"
  | "uno_miscall"
  | "window_open"
  | "countdown_tick"
  | "draft_flip"
  | "draft_lock"
  | "seal_grant"
  | "seal_lift"
  | "status_debuff"
  | "status_buff"
  | "hands_shuffle"
  | "shuffle_cancel"
  | "dissent_reflect"
  | "raid_interrupt"
  | "alliance_form"
  | "hands_swap"
  | "bard_switch"
  | "result_draw"
  | "achievement_unlock"
  | "game_start"
  | "room_join"
  | "room_leave"
  | "room_ready"
  | "ui_error"
  | "color_pick"
  // P2 细节抛光
  | "deck_reshuffle"
  | "turn_end"
  | "marks_gain"
  | "marks_spend"
  | "ui_click"
  | "ui_modal"
  // 对局快捷表情（4 预设）
  | "emote_nice"
  | "emote_smug"
  | "emote_shock"
  | "emote_boo";

export type BgmTrackId = "lobby" | "huopoban" | "zhanzhengxu" | "yingshiyu" | "xingjinqu";

/** 单条语义化音效播放指令（由纯函数规划，交端侧音频引擎执行）。 */
export interface SfxPlayCommand {
  readonly id: SfxId;
  /** 相对该音效基准音量的倍率（默认 1.0；如对手动作常用 0.72）。 */
  readonly gain?: number;
  /** 相对播放速率/音高倍率（默认 1.0；如惩罚链递增升调）。 */
  readonly pitch?: number;
  /** 相对当前时刻的延迟播放毫秒数（用于多张发牌/摸牌/翻牌交错演出）。 */
  readonly delayMs?: number;
  /** 触发期间临时压低 BGM（侧链闪避）的持续毫秒数。 */
  readonly duckBgmMs?: number;
}

/** 快照派生出的此刻应播 BGM 状态。 */
export interface BgmSelection {
  readonly trackId: BgmTrackId;
  readonly src: string;
  /** 吟游唱歌者被封印时为 true：暂停而非切回大厅曲，解封后从原处续播。 */
  readonly paused: boolean;
  /** 当前全局歌声名称；常态大厅曲时为 null。 */
  readonly name: string | null;
}

/** 用户持久化音频偏好（SFX 与 BGM 独立控制）。 */
export interface AudioPrefs {
  readonly sfxEnabled: boolean;
  /** 0.0 ~ 1.0 */
  readonly sfxVolume: number;
  readonly bgmEnabled: boolean;
  /** 0.0 ~ 1.0 */
  readonly bgmVolume: number;
}

export const DEFAULT_AUDIO_PREFS: AudioPrefs = {
  sfxEnabled: true,
  sfxVolume: 0.85,
  bgmEnabled: false,
  bgmVolume: 0.35,
};

/** 跨端音频驱动接口（Web 与未来 Taro 4 小程序各自实现）。 */
export interface AudioDriver {
  play(cmd: SfxPlayCommand | SfxId): void;
  playBatch(cmds: readonly SfxPlayCommand[]): void;
  syncBgm(selection: BgmSelection | null): void;
  getPrefs(): AudioPrefs;
  setPrefs(patch: Partial<AudioPrefs>): AudioPrefs;
  /** 必须在用户同步交互事件内调用（iOS Safari / 浏览器 Autoplay 政策解锁）。 */
  unlock(): void;
  dispose(): void;
}
