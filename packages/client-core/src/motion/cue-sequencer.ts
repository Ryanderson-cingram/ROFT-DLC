import type { Action, ClientSnapshot } from "@roft/engine";
import type { EventCue } from "./event-cues.ts";

export type BannerCue = Extract<
  EventCue,
  { kind: "uno_alert" | "skill_activate" | "status_change" }
>;

export type SpotlightCue = Extract<
  EventCue,
  { kind: "dice_roll" | "skill_reveal" | "hands_shuffle" }
>;

export type AmbientEffectCue = Extract<
  EventCue,
  { kind: "card_play" | "card_draw" | "card_discard" | "punish_pulse" }
>;

export interface PresentationFrame {
  /**
   * 严格串行（FIFO）的中心阻断演出队头：
   * 一次只播放 1 条（如 1/2 颗掷骰、技能亮牌、全员洗牌），播放完毕调用 `ackCue` 后自动推进下一条，
   * 彻底杜绝同一回合连续多次掷骰或亮牌互相覆盖。
   */
  readonly spotlight: SpotlightCue | null;
  /**
   * 非阻断横幅队头（UNO 爆字 / 技能发动 / 状态变更），同样按 FIFO 顺序依次消费，互不覆盖。
   */
  readonly banner: BannerCue | null;
  /**
   * 立即执行的环境即时反馈（飞牌方向 / 摸牌入位 / 惩罚桌震），不阻塞中心舞台。
   */
  readonly ambient: readonly AmbientEffectCue[];
  /**
   * 已被当前交互窗口（如本人的 `diceTakeover` 接管窗）完整承接、应自动确认消费的冗余 Cue ID。
   */
  readonly supersededIds: readonly string[];
}

const isSpotlightCue = (c: EventCue): c is SpotlightCue =>
  c.kind === "dice_roll" || c.kind === "skill_reveal" || c.kind === "hands_shuffle";

const isBannerCue = (c: EventCue): c is BannerCue =>
  c.kind === "uno_alert" || c.kind === "skill_activate" || c.kind === "status_change";

const isAmbientEffectCue = (c: EventCue): c is AmbientEffectCue =>
  c.kind === "card_play" || c.kind === "card_draw" || c.kind === "card_discard" || c.kind === "punish_pulse";

/**
 * 中心演出是否采用「弹窗手动确认关闭」语义（而非超时一闪而过）：
 * - 掷骰（`dice_roll`）复用强袭同款弹窗舞台，不可重掷时点击「确认」仅关闭弹窗并推进队列、不发任何网络请求；
 * - 其余非交互演出（亮出技能、全员洗牌）仍按 `durationMs` 自动收口。
 */
export const requiresManualDismiss = (cue: SpotlightCue | null | undefined): boolean =>
  cue?.kind === "dice_roll";

/**
 * 纯函数演出队列调度器（Presentation Sequencer）：
 * 将 `GameStore.cues` + `ClientSnapshot` 规划为严格分层、互不覆盖的当前演出帧，
 * 供 Web 与 Taro 4 小程序共用，零组件内散落特判。
 */
export function selectPresentationFrame(
  cues: readonly EventCue[],
  snapshot: ClientSnapshot | null,
): PresentationFrame {
  const ownInteractiveDice =
    snapshot?.activeWindow?.type === "diceTakeover" &&
    snapshot.activeWindow.actors.includes(snapshot.youSeat) &&
    Boolean(snapshot.dice && snapshot.dice.values.length > 0)
      ? snapshot.dice!
      : null;

  const supersededIds: string[] = [];
  let spotlight: SpotlightCue | null = null;
  let banner: BannerCue | null = null;
  const ambient: AmbientEffectCue[] = [];

  for (const cue of cues) {
    if (isAmbientEffectCue(cue)) {
      ambient.push(cue);
      continue;
    }

    if (isBannerCue(cue)) {
      if (!banner) banner = cue;
      continue;
    }

    if (isSpotlightCue(cue)) {
      // 本人正在操作交互式 `diceTakeover` 窗口时，本次起手掷骰已由交互舞台呈现，不再在后台重复播一遍
      if (
        ownInteractiveDice &&
        cue.kind === "dice_roll" &&
        !cue.isTakeover &&
        ((ownInteractiveDice.rolledAt !== undefined && cue.roomVersion === ownInteractiveDice.rolledAt) ||
          (ownInteractiveDice.rolledAt === undefined &&
            cue.seat === ownInteractiveDice.seat &&
            cue.reason === ownInteractiveDice.reason))
      ) {
        supersededIds.push(cue.id);
        continue;
      }

      if (!spotlight) spotlight = cue;
    }
  }

  return { spotlight, banner, ambient, supersededIds };
}

/**
 * 从 `GameStoreState.inFlightAction` 推导正在乐观飞出的手牌 ID 集合。
 * 单一事实源：仅当动作已通过 `pending` 状态机并真正发出网络包时才包含对应牌 ID，UI 零规则重复。
 */
export function inFlightPlayCardIds(inFlightAction: Action | null | undefined): ReadonlySet<string> {
  if (inFlightAction?.type === "playCards" && inFlightAction.cardIds.length > 0) {
    return new Set(inFlightAction.cardIds);
  }
  return EMPTY_SET;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
