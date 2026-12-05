/**
 * 通用领域事件触发总线（Generalized Trigger Bus）。
 *
 * 取代散落在 `runtime/stepper.ts`、`actions/play-cards.ts`、`actions/skill.ts`、`index.ts` 中的
 * 硬编码技能调用（`offerPicksFor` / `stealDiceFor` / `gainDissentMark` / `openAllianceWindow` /
 * `settleOnReveal` / `raidActors` / `grantsAtTurnEnd` 等）：
 * - 所有领域事件均以可序列化 `TriggerEvent` 形式经 `{ kind: "trigger", event }` 帧入栈；
 * - 所有规则与技能触发器统一注册在 `TRIGGER_REGISTRY`，按显式 `priority DESC` 确定性排序（默认注册表预索引缓存）；
 * - 支持廉价前置谓词 `when` 与座位收集范围 `behaviorScope`（`"event_seat"` / `"all_seats"`），
 *   避免热路径对无关牌面或非触发座位重复调用 `liveDef`；
 * - 声明了 `behavior?: SkillBehavior` 的绑定自动筛选场上生效持有者，并按
 *   `effect.priority DESC → APNAP 行动顺位` 排序后注入 `ctx.actors`；
 * - 任意绑定均可返回 `frames`（含 `WindowFrame`），总线自动把未执行完的剩余绑定
 *   以 `{ kind: "trigger", event, nextIndex }` 压在下方，待内层窗口/帧结完后无缝恢复！
 */
import { resolveConfig } from "../config.ts";
import { openChooseColorWindow } from "../actions/choose-color.ts";
import { rollWithTakeover } from "../actions/dice.ts";
import { drawCards, drawEvents, giveTo } from "../actions/draw.ts";
import { openDrawOffer } from "../actions/draw-discard.ts";
import { finishGame, settleEmptyHand, settleWin } from "../actions/endgame.ts";
import { stealDiceFromEffect } from "../actions/nightlord.ts";
import { openPunishWindow, punishFace } from "../actions/punish.ts";
import { canSeatRaid, openRaidWindow } from "../actions/raid.ts";
import { playShuffleCard } from "../actions/shuffle-card.ts";
import { isNumberCard, isWild } from "../legal.ts";
import {
  isFunctionCard, notePlayedFunction, offerPicksFromEffect, openAllianceWindow, rotateFuncPlay,
} from "../skills/alliance.ts";
import { SKILL_DATA } from "../skills/data.ts";
import { gainDissentMarkFromEffect } from "../skills/dissent.ts";
import { liveDef } from "../skills/live.ts";
import { apnapDistance, priorityOfEffect } from "../skills/primitives/draw-modifier.ts";
import { isStatusId } from "../skills/primitives/status-registry.ts";
import { applyStatusGrant } from "../skills/primitives/statuses.ts";
import { bottomCard } from "../skills/specialty.ts";
import { consumeDelayedTurnEndEffects, isDelayedPermanentTurnEndEffect } from "../skills/turn-end.ts";
import { topWindow } from "./stack.ts";
import type { SkillData } from "../skills/data.ts";
import type { SkillBehavior, SkillDef, SkillEffect } from "../skills/types.ts";
import type { Board, Ctx, EngineEvent, GameState, Phase } from "../types.ts";
import type { ResolutionFrame, TriggerEvent, TriggerEventOf, TriggerEventType } from "./types.ts";

/** 命中的技能持有者条目，已按 `effect.priority DESC -> APNAP` 顺位排好序。 */
export interface TriggerActor {
  seat: number;
  def: SkillDef;
  effect: SkillEffect;
  priority: number;
}

export type BehaviorScope = "all_seats" | "event_seat";

export interface TriggerContext<T extends TriggerEventType = TriggerEventType> {
  /** 用于构造 `WindowFrame` / 计算下一版本号（`baseState.version + 1`）的无栈基准状态。 */
  baseState: GameState;
  board: Board;
  phase: Phase;
  event: TriggerEventOf<T>;
  ctx: Ctx;
  data: SkillData;
  /** 若绑定声明了 `behavior`，这里给出全部命中且已按 `effect.priority DESC -> APNAP` 排序的条目。 */
  actors: readonly TriggerActor[];
}

export interface TriggerResult {
  board?: Board;
  phase?: Phase;
  events?: EngineEvent[];
  /** 要压入 `resolutionStack` 的帧（LIFO：最后一个元素在栈顶最先执行，可含 `WindowFrame`）。 */
  frames?: readonly ResolutionFrame[];
  /** 若存在则立刻终局（清空全部结算栈，写入 `winner`）。 */
  finished?: { winner?: number };
  /** 停止继续执行本次同一 `TriggerEvent` 的更低优先级绑定。 */
  stopPropagation?: boolean;
}

export interface TriggerBinding<T extends TriggerEventType = TriggerEventType> {
  readonly id: string;
  readonly event: T;
  /** 显式确定性优先级：数值越大越先执行（同优先级按注册顺序）。 */
  readonly priority: number;
  /** 可选廉价前置事件/牌桌守卫：不通过时直接跳过，避免扫描 `liveDef`。 */
  when?(event: TriggerEventOf<T>, board: Board): boolean;
  /** 可选：仅当场上存在持有该生效 `SkillBehavior` 的座位时才触发。 */
  readonly behavior?: SkillBehavior;
  /**
   * 声明 `behavior` 时的座位收集范围：
   * - `"all_seats"`（默认）：扫描全场座位并按 `effect.priority DESC -> APNAP` 排序；
   * - `"event_seat"`：仅检查 `event.seat` 本人，避免对无关座位重复调用 `liveDef`。
   */
  readonly behaviorScope?: BehaviorScope;
  collect(ctx: TriggerContext<T>): TriggerResult | null | undefined | void;
}

export type TriggerStepOutcome =
  | { done: true; state: GameState; stack: readonly ResolutionFrame[]; events: EngineEvent[] }
  | { done: false; board: Board; phase: Phase; stack: readonly ResolutionFrame[]; events: EngineEvent[] };

const EMPTY_ACTORS: readonly TriggerActor[] = [];

function collectSeatBehaviorActors(
  board: Board,
  seat: number,
  behavior: SkillBehavior,
  data: SkillData,
  out: TriggerActor[] = [],
): TriggerActor[] {
  const def = liveDef(board, seat, data);
  if (!def) return out;
  for (const effect of def.effects ?? []) {
    if (effect.behavior !== behavior) continue;
    out.push({
      seat,
      def,
      effect,
      priority: priorityOfEffect(effect) ?? 0,
    });
  }
  return out;
}

/**
 * 收集场上持有指定生效 `SkillBehavior` 的全部座位条目，
 * 按 `effect.priority DESC → APNAP 行动顺位（自 `apnapOrigin` 沿 direction）` 确定性排序。
 */
export function collectBehaviorActors(
  board: Board,
  behavior: SkillBehavior,
  data: SkillData = SKILL_DATA,
  apnapOrigin: number = board.currentSeat,
): TriggerActor[] {
  const n = board.hands.length;
  const out: TriggerActor[] = [];
  for (let seat = 0; seat < n; seat++) {
    collectSeatBehaviorActors(board, seat, behavior, data, out);
  }
  if (out.length <= 1) return out;
  return out.sort((a, b) => {
    const pDiff = b.priority - a.priority;
    if (pDiff !== 0) return pDiff;
    return (
      apnapDistance(a.seat, apnapOrigin, board.direction, n) -
      apnapDistance(b.seat, apnapOrigin, board.direction, n)
    );
  });
}

/** 辅助函数：构造带类型收窄的 `TriggerBinding`。 */
function binding<T extends TriggerEventType>(b: TriggerBinding<T>): TriggerBinding {
  return b as unknown as TriggerBinding;
}

/**
 * 全局领域触发器注册表（确定性优先级顺序）：
 *
 * `card_played_pre_settle`:
 *   900 win_check > 850 func_play_note > 800 dissent_gain > 700 raid_interrupt
 *   > 600 alliance_draw_offer > 500 card_face_effect > 450 play_proceed
 *
 * `card_face_settled`:
 *   400 empty_hand_refill > 300 steal_dice > 200 assault_or_punish > 100 card_turn_pass
 *
 * `skill_revealed`:
 *   800 specialty_color_on_reveal > 700 alliance_pair_on_reveal
 *
 * `turn_ended`:
 *   800 func_play_rotate > 700 turn_end_status_grant
 */
export const TRIGGER_REGISTRY: readonly TriggerBinding[] = [
  // ────────────────────────────── card_played_pre_settle ──────────────────────────────

  binding({
    id: "win_check",
    event: "card_played_pre_settle",
    priority: 900,
    when: (event, board) => board.hands[event.seat].length === 0,
    collect: ({ board, event, data }) => {
      if (event.isParallel) {
        return { finished: { winner: event.seat } };
      }
      const card = event.cards[0];
      if (!card) return null;
      const win = settleWin(board, event.seat, card, data);
      if (!win) return null;
      return { board: win.board, events: win.events, finished: { winner: event.seat } };
    },
  }),

  binding({
    id: "func_play_note",
    event: "card_played_pre_settle",
    priority: 850,
    when: (event) => !event.isParallel && !!event.cards[0] && isFunctionCard(event.cards[0]),
    collect: ({ board, event }) => {
      const next = notePlayedFunction(board, event.seat, event.cards[0]);
      return next === board ? null : { board: next };
    },
  }),

  binding({
    id: "dissent_gain",
    event: "card_played_pre_settle",
    priority: 800,
    when: (event) => !event.isParallel && event.cards[0]?.face === "rev",
    behavior: "dissent_gain",
    behaviorScope: "event_seat",
    collect: ({ board, event, actors }) => {
      const gained = gainDissentMarkFromEffect(board, event.seat, actors[0].effect);
      if (gained.events.length === 0) return null;
      return { board: { ...board, marks: gained.marks }, events: gained.events };
    },
  }),

  binding({
    id: "raid_interrupt",
    event: "card_played_pre_settle",
    priority: 700,
    when: (event, board) => board.hands[event.seat].length > 0 && event.cards.some(isNumberCard),
    behavior: "raid_interrupt",
    collect: ({ baseState, board, event, ctx, actors }) => {
      const raidSeats: number[] = [];
      for (const a of actors) {
        if (a.seat === event.seat || raidSeats.includes(a.seat)) continue;
        if (canSeatRaid(board, a.seat, event.cards)) raidSeats.push(a.seat);
      }
      if (raidSeats.length === 0) return null;
      const opened = openRaidWindow(
        baseState,
        board,
        event.seat,
        raidSeats,
        event.cards,
        event.isParallel,
        event.dice,
        ctx,
        [],
      );
      const win = topWindow(opened.state);
      return {
        board: opened.state.board!,
        phase: opened.state.phase,
        events: opened.events,
        frames: win ? [win] : [],
      };
    },
  }),

  binding({
    id: "alliance_draw_offer",
    event: "card_played_pre_settle",
    priority: 600,
    when: (event, board) =>
      !event.isParallel &&
      !!event.cards[0] &&
      isFunctionCard(event.cards[0]) &&
      board.hands[event.seat].length > 0 &&
      board.alliance?.allied !== true,
    behavior: "alliance_draw_offer",
    behaviorScope: "event_seat",
    collect: ({ baseState, board, event, ctx, actors }) => {
      const picks = offerPicksFromEffect(board, event.seat, actors[0].effect);
      if (picks <= 0) return null;
      const opened = openDrawOffer(
        baseState,
        board,
        event.seat,
        { kind: "skill", base: picks, seat: event.seat },
        { kind: "afterFace" },
        ctx,
        [],
      );
      const win = topWindow(opened.state);
      return {
        board: opened.state.board!,
        phase: opened.state.phase,
        events: opened.events,
        frames: win ? [win] : [],
      };
    },
  }),

  binding({
    id: "card_face_effect",
    event: "card_played_pre_settle",
    priority: 500,
    when: (event) => !event.isParallel && (event.cards[0]?.face === "poison" || event.cards[0]?.face === "shuffle"),
    collect: ({ baseState, board, event, ctx, data }) => {
      const card = event.cards[0];
      if (card.face === "poison") {
        const cfg = resolveConfig(baseState.config);
        const r = drawCards(
          board,
          { kind: "rule", base: cfg.cards.poisonDraw, seat: event.seat, reason: "poison" },
          ctx.rng,
          [],
          cfg,
        );
        return {
          board: { ...r.board, hands: giveTo(r.board, event.seat, r.drawn) },
          events: drawEvents(event.seat, r.drawn, r.reshuffledOrder),
        };
      }
      const res = playShuffleCard(
        baseState,
        board,
        event.seat,
        event.mode ?? "shuffle",
        ctx,
        [],
        data,
      );
      if (res.state.phase === "finished") {
        return {
          board: res.state.board!,
          events: res.events,
          finished: { winner: res.state.board?.winner },
        };
      }
      const win = topWindow(res.state);
      return {
        board: res.state.board!,
        phase: res.state.phase,
        events: res.events,
        ...(win ? { frames: [win] } : {}),
      };
    },
  }),

  binding({
    id: "play_proceed",
    event: "card_played_pre_settle",
    priority: 450,
    collect: ({ event }) => {
      if (event.isParallel) {
        return { frames: [{ kind: "passTurn", from: event.seat }] };
      }
      const card = event.cards[0];
      if (!card) return null;
      return {
        frames: [{ kind: "trigger", event: { type: "card_face_settled", seat: event.seat, card, dice: event.dice } }],
      };
    },
  }),

  // ────────────────────────────── card_face_settled ──────────────────────────────

  binding({
    id: "empty_hand_refill",
    event: "card_face_settled",
    priority: 400,
    when: (event, board) => board.hands[event.seat].length === 0,
    collect: ({ baseState, board, event, ctx }) => {
      const empty = settleEmptyHand(board, event.seat, ctx, resolveConfig(baseState.config));
      if (empty.board === board && empty.events.length === 0) return null;
      return { board: empty.board, events: empty.events };
    },
  }),

  binding({
    id: "steal_dice",
    event: "card_face_settled",
    priority: 300,
    when: (event) => isWild(event.card),
    behavior: "steal_dice",
    behaviorScope: "event_seat",
    collect: ({ baseState, board, event, ctx, data, actors }) => {
      const steal = stealDiceFromEffect(actors[0].effect);
      if (steal <= 0) return null;
      const rolled = rollWithTakeover(
        baseState,
        board,
        event.seat,
        "nightlord-steal",
        steal,
        { kind: "nightlord", seat: event.seat, face: event.card.face === "+4" ? "+4" : null },
        ctx,
        data,
      );
      return {
        board: rolled.state.board!,
        phase: rolled.state.phase,
        events: rolled.events,
        frames: rolled.state.resolutionStack ?? [],
      };
    },
  }),

  binding({
    id: "assault_or_punish",
    event: "card_face_settled",
    priority: 200,
    when: (event) => punishFace(event.card) !== null,
    collect: ({ baseState, board, event, ctx, data }) => {
      const face = punishFace(event.card)!;
      if (event.dice > 0) {
        const rolled = rollWithTakeover(
          baseState,
          board,
          event.seat,
          "assault-multiplier",
          event.dice,
          { kind: "assault", seat: event.seat, face },
          ctx,
          data,
        );
        return {
          board: rolled.state.board!,
          phase: rolled.state.phase,
          events: rolled.events,
          frames: rolled.state.resolutionStack ?? [],
          stopPropagation: true,
        };
      }
      const opened = openPunishWindow(baseState, board, event.seat, ctx);
      const win = topWindow(opened.state);
      return {
        board: opened.state.board!,
        phase: opened.state.phase,
        events: opened.events,
        frames: win ? [win] : [],
        stopPropagation: true,
      };
    },
  }),

  binding({
    id: "card_turn_pass",
    event: "card_face_settled",
    priority: 100,
    collect: ({ event }) => {
      const step = event.card.face === "skip" ? 2 : 1;
      return { frames: [{ kind: "passTurn", from: event.seat, step }] };
    },
  }),

  // ────────────────────────────── skill_revealed ──────────────────────────────

  binding({
    id: "specialty_color_on_reveal",
    event: "skill_revealed",
    priority: 800,
    behavior: "specialty_color",
    behaviorScope: "event_seat",
    collect: ({ baseState, board, event, ctx, actors }) => {
      const def = actors[0].def;
      const bottom = bottomCard(board);
      if (bottom?.color) {
        const publicCard = { color: bottom.color, face: bottom.face };
        return {
          board: { ...board, chosen: { ...board.chosen, [def.id]: { key: bottom.color, seat: event.seat } } },
          events: [{ type: "optionChosen", public: { seat: event.seat, skillId: def.id, key: bottom.color, card: publicCard } }],
        };
      }
      // 06-Q72 方案 A：底牌为无色牌（或摸牌堆空）→ 开启通用 `chooseColor` 选色窗口自选任意色
      const opened = openChooseColorWindow(baseState, board, event.seat, def.id, bottom, ctx);
      const win = topWindow(opened.state);
      return {
        board: opened.state.board!,
        phase: opened.state.phase,
        events: opened.events,
        ...(win ? { frames: [win] } : {}),
      };
    },
  }),

  binding({
    id: "alliance_pair_on_reveal",
    event: "skill_revealed",
    priority: 700,
    when: (_event, board) => !board.alliance,
    behavior: "alliance_pair",
    behaviorScope: "event_seat",
    collect: ({ baseState, board, event, ctx, data }) => {
      const opened = openAllianceWindow(baseState, board, event.seat, ctx, [], data);
      if (!opened) return null;
      const win = topWindow(opened.state);
      return {
        board: opened.state.board!,
        phase: opened.state.phase,
        events: opened.events,
        ...(win ? { frames: [win] } : {}),
      };
    },
  }),

  // ────────────────────────────── turn_ended ──────────────────────────────

  binding({
    id: "func_play_rotate",
    event: "turn_ended",
    priority: 800,
    collect: ({ board, event }) => ({
      board: rotateFuncPlay(board, event.seat),
    }),
  }),

  binding({
    id: "delayed_turn_end_effects",
    event: "turn_ended",
    priority: 750,
    when: (event, board) =>
      !!board.delayedEffects?.some((d) => d.trigger === "turn_ended" && d.seat === event.seat),
    collect: ({ board, event, data }) => consumeDelayedTurnEndEffects(board, event.seat, data),
  }),

  binding({
    id: "turn_end_status_grant",
    event: "turn_ended",
    priority: 700,
    behavior: "turn_end_status_grant",
    behaviorScope: "event_seat",
    collect: ({ board, event, data, actors }) => {
      let curBoard = board;
      const events: EngineEvent[] = [];
      for (const actor of actors) {
        // 绑定到某次发动的一次性永久回合末效果走 `delayed_turn_end_effects`（06-Q73），此处仅跑常驻回合末被动
        if (isDelayedPermanentTurnEndEffect(actor.effect)) continue;
        for (const status of (actor.effect.grants ?? []).filter(isStatusId)) {
          const res = applyStatusGrant(curBoard, event.seat, status, {
            bySeat: event.seat,
            sourceSkill: curBoard.skills[event.seat] ?? undefined,
            data,
          });
          if (!res.granted) continue;
          curBoard = res.board;
          events.push({ type: "statusGranted", public: { seat: event.seat, status, skillId: curBoard.skills[event.seat] } });
        }
      }
      if (curBoard === board && events.length === 0) return null;
      return { board: curBoard, events };
    },
  }),
];

function sortBindingsFor<T extends TriggerEventType>(
  eventType: T,
  registry: readonly TriggerBinding[],
): readonly TriggerBinding<T>[] {
  const matched: { b: TriggerBinding<T>; idx: number }[] = [];
  for (let i = 0; i < registry.length; i++) {
    const b = registry[i];
    if (b.event === eventType) matched.push({ b: b as unknown as TriggerBinding<T>, idx: i });
  }
  matched.sort((a, b) => b.b.priority - a.b.priority || a.idx - b.idx);
  return matched.map((x) => x.b);
}

/** 默认 `TRIGGER_REGISTRY` 按事件类型预索引并排好序的只读缓存（热路径零分配、零重排）。 */
const DEFAULT_BINDINGS_BY_EVENT: { readonly [K in TriggerEventType]: readonly TriggerBinding<K>[] } = {
  card_played_pre_settle: sortBindingsFor("card_played_pre_settle", TRIGGER_REGISTRY),
  card_face_settled: sortBindingsFor("card_face_settled", TRIGGER_REGISTRY),
  skill_revealed: sortBindingsFor("skill_revealed", TRIGGER_REGISTRY),
  turn_ended: sortBindingsFor("turn_ended", TRIGGER_REGISTRY),
};

/** 按 `priority DESC`（同优先级保持注册顺序）取出某个领域事件的全部触发绑定。 */
export function bindingsFor<T extends TriggerEventType>(
  eventType: T,
  registry: readonly TriggerBinding[] = TRIGGER_REGISTRY,
): readonly TriggerBinding<T>[] {
  if (registry === TRIGGER_REGISTRY) {
    return DEFAULT_BINDINGS_BY_EVENT[eventType];
  }
  return sortBindingsFor(eventType, registry);
}

/**
 * 执行栈顶的一条 `{ kind: "trigger", event, nextIndex }` 帧。
 *
 * 按 `priority DESC` 依次派发绑定；遇到任意绑定压入 `frames` 时，若尚未停止传播且仍有后续绑定，
 * 自动把 `{ kind: "trigger", event, nextIndex: i + 1 }` 留在新压入帧下方，由 `stepper.ts` 推进。
 */
export function executeTriggerFrame(
  baseState: GameState,
  board: Board,
  phase: Phase,
  frame: { kind: "trigger"; event: TriggerEvent; nextIndex?: number },
  rest: readonly ResolutionFrame[],
  ctx: Ctx,
  data: SkillData = SKILL_DATA,
  registry: readonly TriggerBinding[] = TRIGGER_REGISTRY,
): TriggerStepOutcome {
  const bindings = bindingsFor(frame.event.type, registry);
  let curBoard = board;
  let curPhase = phase;
  const events: EngineEvent[] = [];

  for (let i = frame.nextIndex ?? 0; i < bindings.length; i++) {
    const b = bindings[i];
    if (b.when && !b.when(frame.event as never, curBoard)) continue;

    let actors: readonly TriggerActor[] = EMPTY_ACTORS;
    if (b.behavior) {
      if (b.behaviorScope === "event_seat") {
        const own = collectSeatBehaviorActors(curBoard, frame.event.seat, b.behavior, data);
        if (own.length > 1) own.sort((a, c) => c.priority - a.priority);
        actors = own;
      } else {
        // `turn_ended` 触发时 `curBoard.currentSeat` 可能已轮转至下一位，APNAP 起点必须固定为离场座位 `event.seat`
        const apnapOrigin = frame.event.type === "turn_ended" ? frame.event.seat : curBoard.currentSeat;
        actors = collectBehaviorActors(curBoard, b.behavior, data, apnapOrigin);
      }
      if (actors.length === 0) continue;
    }

    const res = b.collect({
      baseState,
      board: curBoard,
      phase: curPhase,
      event: frame.event as never,
      ctx,
      data,
      actors,
    });
    if (!res) continue;

    if (res.board) curBoard = res.board;
    if (res.phase) curPhase = res.phase;
    if (res.events?.length) events.push(...res.events);

    if (res.finished) {
      if (res.finished.winner !== undefined) {
        const finished = finishGame(baseState, curBoard, res.finished.winner, events, data);
        return { done: true, state: finished.state, stack: [], events: finished.events };
      }
      return {
        done: true,
        state: { ...baseState, version: baseState.version + 1, phase: "finished", board: curBoard },
        stack: [],
        events,
      };
    }

    if (res.frames && res.frames.length > 0) {
      const remaining: ResolutionFrame[] =
        !res.stopPropagation && i + 1 < bindings.length
          ? [{ kind: "trigger", event: frame.event, nextIndex: i + 1 }]
          : [];
      return {
        done: false,
        board: curBoard,
        phase: curPhase,
        stack: [...rest, ...remaining, ...res.frames],
        events,
      };
    }

    if (res.stopPropagation) break;
  }

  return { done: false, board: curBoard, phase: curPhase, stack: rest, events };
}
