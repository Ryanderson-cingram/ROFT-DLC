/**
 * 反应窗口统一注册表（Window Registry）。
 *
 * 收敛 11 种反应窗口的 `legalActions` / `respond` / `timeout` / `project`：
 * - 所有窗口状态均读取自 `GameState.resolutionStack` 栈顶的强类型 `WindowFrame`；
 * - 每种窗口自行实现 `project(frame, state, seat)`，`index.ts::projectView` 零窗口特判；
 * - 编译期穷尽检查确保新增 `WindowType` 必须补齐全部 4 个钩子。
 */
import { chooseColorActions, settleChooseColor } from "../actions/choose-color.ts";
import { settleTakeover, TAKEOVER_CHOICES } from "../actions/dice.ts";
import { settleDraftPick, settleDraftTimeout } from "../actions/draft.ts";
import { drawDiscardActions, drawOfferActions, settleDrawDiscard, settleDrawOffer } from "../actions/draw-discard.ts";
import { settleSwapReturn } from "../actions/nightlord.ts";
import { eatDice, punishStackActions, settlePunishStack, settlePunishTimeout } from "../actions/punish.ts";
import { raidActions, settleRaid } from "../actions/raid.ts";
import { settleShuffleCancel, shuffleCancelActions } from "../actions/shuffle-card.ts";
import { harvestActions, settleHarvest } from "../actions/soul-harvest.ts";
import { reject, windowIdOf } from "../legal.ts";
import { topWindow, topWindowOf } from "../runtime/stack.ts";
import { runResolutionStack } from "../runtime/stepper.ts";
import { allianceActions, settleAlliance } from "../skills/alliance.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { handOverActions, settleHandOver } from "../skills/guard.ts";
import type { SkillData } from "../skills/data.ts";
import type { Action, ApplyResult, Ctx, GameState } from "../types.ts";
import type { ProjectedWindow, RespondAction, WindowFrame, WindowHandler, WindowType } from "./types.ts";

const baseProject = (
  frame: WindowFrame,
  state: GameState,
  overrides: { actors?: number[]; context?: Record<string, unknown> } = {},
): ProjectedWindow => ({
  id: windowIdOf(state)!,
  type: frame.windowType,
  actors: overrides.actors ?? frame.actors,
  deadline: frame.deadline,
  defaultChoice: frame.defaultChoice,
  resume: frame.resume,
  context: overrides.context ?? { ...frame.publicContext },
});

export const WINDOW_REGISTRY: Readonly<{ [K in WindowType]: WindowHandler<K> }> = {
  skillDraft: {
    type: "skillDraft",
    semantics: "collect_all",
    legalActions: (state, seat, windowId) =>
      (topWindowOf(state, "skillDraft")?.privateContext.options[seat] ?? []).map((id): Action => ({
        type: "respond", seat, windowId, choice: id,
      })),
    respond: (state, action, ctx) => settleDraftPick(state, action.seat, action.choice, ctx),
    timeout: (state, ctx) => settleDraftTimeout(state, ctx),
    // 只投当前视角自己的候选技能，别人的候选绝不外泄
    project: (frame, state, seat) =>
      baseProject(frame, state, {
        context: { options: frame.privateContext.options[seat] ?? [] },
      }),
  },

  punishStack: {
    type: "punishStack",
    semantics: "first_wins",
    legalActions: (state, seat, windowId, data) => punishStackActions(state.board!, seat, windowId, data),
    respond: (state, action, ctx) => settlePunishStack(state, action, ctx),
    timeout: (state, ctx) => settlePunishTimeout(state, ctx),
    // 伤逝♥10 的 eatDice 仅在当前视角是惩罚响应者时计算并附加进 context
    project: (frame, state, seat) => {
      const b = state.board;
      const ed = b?.punish && frame.actors.includes(seat)
        ? eatDice(b, seat, b.punish) || undefined
        : undefined;
      return baseProject(frame, state, {
        context: {
          total: frame.publicContext.total,
          ...(ed !== undefined ? { eatDice: ed } : {}),
        },
      });
    },
  },

  diceTakeover: {
    type: "diceTakeover",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) =>
      TAKEOVER_CHOICES.map((choice): Action => ({ type: "respond", seat, windowId, choice })),
    respond: (state, action, ctx, data) => settleTakeover(state, action.seat, action.choice, ctx, data),
    timeout: (state, ctx, data) => {
      const w = topWindow(state)!;
      return settleTakeover(state, w.actors[0], w.defaultChoice, ctx, data);
    },
    project: (frame, state) => baseProject(frame, state),
  },

  soulHarvest: {
    type: "soulHarvest",
    semantics: "sequential",
    legalActions: (state, seat, windowId) => harvestActions(state, seat, windowId),
    respond: (state, action, ctx, data) => settleHarvest(state, action, ctx, data),
    timeout: (state, ctx, data) => {
      const w = topWindow(state)!;
      return settleHarvest(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx, data);
    },
    project: (frame, state) => baseProject(frame, state),
  },

  swapReturn: {
    type: "swapReturn",
    semantics: "first_wins",
    legalActions: (state, seat, windowId) =>
      state.board!.hands[seat].map((c): Action => ({ type: "respond", seat, windowId, choice: c.id })),
    respond: (state, action, ctx) => settleSwapReturn(state, action, ctx),
    timeout: (state, ctx) => settleSwapReturn(state, { choice: topWindow(state)!.defaultChoice }, ctx),
    project: (frame, state) => baseProject(frame, state),
  },

  interrupt: {
    type: "interrupt",
    semantics: "first_wins",
    legalActions: (state, seat, windowId) => raidActions(state, seat, windowId),
    respond: (state, action, ctx, data) => settleRaid(state, action, ctx, data),
    timeout: (state, ctx, data) => {
      const w = topWindow(state)!;
      return settleRaid(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx, data);
    },
    project: (frame, state) => baseProject(frame, state),
  },

  drawDiscard: {
    type: "drawDiscard",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) => drawDiscardActions(seat, windowId),
    respond: (state, action, ctx) => settleDrawDiscard(state, action, ctx),
    timeout: (state, ctx) => settleDrawDiscard(state, { choice: topWindow(state)!.defaultChoice }, ctx),
    project: (frame, state) => baseProject(frame, state),
  },

  drawOffer: {
    type: "drawOffer",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) => drawOfferActions(seat, windowId),
    respond: (state, action, ctx) => settleDrawOffer(state, action, ctx),
    timeout: (state, ctx) => settleDrawOffer(state, { choice: topWindow(state)!.defaultChoice }, ctx),
    project: (frame, state) => baseProject(frame, state),
  },

  alliance: {
    type: "alliance",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) => allianceActions(seat, windowId),
    respond: (state, action, ctx) => settleAlliance(state, action, ctx),
    timeout: (state, ctx) => {
      const w = topWindow(state)!;
      return settleAlliance(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx);
    },
    // V3 暗信息：只保留当前视角自己是否在 actors 中，且 privateContext.target 绝不进入 context
    project: (frame, state, seat) =>
      baseProject(frame, state, {
        actors: frame.actors.filter((a) => a === seat),
      }),
  },

  handOver: {
    type: "handOver",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) => handOverActions(seat, windowId),
    respond: (state, action, ctx) => settleHandOver(state, action, ctx),
    timeout: (state, ctx) => settleHandOver(state, { choice: topWindow(state)!.defaultChoice }, ctx),
    project: (frame, state) => baseProject(frame, state),
  },

  shuffleCancel: {
    type: "shuffleCancel",
    semantics: "first_wins",
    legalActions: (state, seat, windowId) => shuffleCancelActions(state.board!, seat, windowId),
    respond: (state, action, ctx) => settleShuffleCancel(state, action, ctx),
    timeout: (state, ctx) => {
      const w = topWindow(state)!;
      return settleShuffleCancel(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx);
    },
    // `shuffleCancel` 的 actors 正是「谁手上有洗牌牌」的暗信息：只保留当前视角自己是否在列
    project: (frame, state, seat) =>
      baseProject(frame, state, {
        actors: frame.actors.filter((a) => a === seat),
      }),
  },

  chooseColor: {
    type: "chooseColor",
    semantics: "first_wins",
    legalActions: (_state, seat, windowId) => chooseColorActions(seat, windowId),
    respond: (state, action, ctx) => settleChooseColor(state, action, ctx),
    timeout: (state, ctx) => {
      const w = topWindow(state)!;
      return settleChooseColor(state, { seat: w.actors[0], choice: w.defaultChoice }, ctx);
    },
    project: (frame, state) => baseProject(frame, state),
  },
};

/** 查表获取当前栈顶窗口内 `seat` 的合法响应动作（不含 UNO 通用动作）。 */
export function windowLegalActions(
  state: GameState,
  seat: number,
  windowId: string,
  data: SkillData = SKILL_DATA,
): Action[] {
  const w = topWindow(state);
  if (!w) return [];
  const handler = WINDOW_REGISTRY[w.windowType];
  return handler ? handler.legalActions(state, seat, windowId, data) : [];
}

/** 将栈顶活动窗口按对应 handler 的 `project` 钩子投影为脱敏的 `ProjectedWindow`。 */
export function projectActiveWindow(
  state: GameState,
  seat: number,
): ProjectedWindow | undefined {
  const frame = topWindow(state);
  if (!frame) return undefined;
  const project = WINDOW_REGISTRY[frame.windowType].project as (
    f: WindowFrame,
    s: GameState,
    viewer: number,
  ) => ProjectedWindow;
  return project(frame, state, seat);
}

/** 通用窗口响应入口：先完成存在性 / 版本 / actor 校验，再按注册表分派并推进结算栈。 */
export function respondWindow(
  state: GameState,
  action: RespondAction,
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const w = topWindow(state);
  if (!w) return reject(state, "no_window");
  if (action.windowId !== windowIdOf(state)) return reject(state, "stale_window");
  if (!w.actors.includes(action.seat)) return reject(state, "not_your_window");
  const handler = WINDOW_REGISTRY[w.windowType];
  if (!handler) return reject(state, "unknown_window");
  return runResolutionStack(handler.respond(state, action, ctx, data), ctx, data);
}

/** spec §7：任意成员可在 deadline 之后催促结算，按各窗口注册的超时策略收场，防 AFK 卡死全桌。 */
export function claimWindowTimeout(
  state: GameState,
  action: { windowId: string },
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
): ApplyResult {
  const w = topWindow(state);
  if (!w) return reject(state, "no_window");
  if (action.windowId !== windowIdOf(state)) return reject(state, "stale_window");
  if (Date.parse(ctx.now) <= Date.parse(w.deadline)) return reject(state, "not_yet_expired");
  const handler = WINDOW_REGISTRY[w.windowType];
  if (!handler) return reject(state, "unknown_window");
  return runResolutionStack(handler.timeout(state, ctx, data), ctx, data);
}
