/**
 * 合纵♠5 / 连横♠6：①（相应 → 换牌）与 ②（无相应 → 功能牌后摸弃）。
 *
 * 结盟窗口上下文存于栈顶 `alliance` `WindowFrame`（`publicContext: { by }`、`privateContext: { target }`），
 * 严格遵循 V3 隐私要求，不向旁观者泄露未亮出另一半的座位号。
 */
import { canStackOnChain, commit, reject, windowIdOf } from "../legal.ts";
import { closeTopWindow, popWindow, pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import { SKILL_DATA } from "./draw-passives.ts";
import { paramsOfEffect } from "./params.ts";
import { isSkillSealed } from "./primitives/suppression.ts";
import { liveDef } from "./live.ts";
import type { SkillData } from "./draw-passives.ts";
import type { SkillEffect } from "./types.ts";
import type { ApplyResult, Board, Card, Ctx, EngineEvent, Face, GameState } from "../types.ts";

/** 03 §1 的**功能牌**：+2 / 转 / 停。变色牌（变色 / +4 / 毒 / 洗牌）不在其列。 */
const FUNCTION_FACES: ReadonlySet<Face> = new Set<Face>(["+2", "skip", "rev"]);
export const isFunctionCard = (c: Card) => FUNCTION_FACES.has(c.face);

function offerEffect(b: Board, seat: number, data: SkillData): SkillEffect | undefined {
  if (b.alliance?.allied === true) return undefined;
  return liveDef(b, seat, data)?.effects?.find(offersDrawDiscard);
}

/** ②那条的显式行为：`alliance_draw_offer`（合纵♠5 / 连横♠6②）。 */
export const offersDrawDiscard = (e: SkillEffect) => e.behavior === "alliance_draw_offer";

/** 直接基于已定位的 `alliance_draw_offer` 子效果计算摸弃张数（免重复 `liveDef`）。 */
export function offerPicksFromEffect(b: Board, seat: number, effect: SkillEffect): number {
  if (b.alliance?.allied === true) return 0;
  const { counts } = paramsOfEffect(effect);
  const combo = b.funcPlay?.[seat]?.lastTurn === true;
  return (combo ? counts.draws_combo ?? counts.draws : counts.draws) ?? 0;
}

export function offerPicksFor(b: Board, seat: number, card: Card, data: SkillData = SKILL_DATA): number {
  if (!isFunctionCard(card)) return 0;
  const e = offerEffect(b, seat, data);
  return e ? offerPicksFromEffect(b, seat, e) : 0;
}

export const notePlayedFunction = (b: Board, seat: number, card: Card): Board =>
  isFunctionCard(card)
    ? { ...b, funcPlay: bookOf(b).map((x, i) => (i === seat ? { ...x, thisTurn: true } : x)) }
    : b;

export const rotateFuncPlay = (b: Board, seat: number): Board => ({
  ...b,
  funcPlay: bookOf(b).map((x, i) => (i === seat ? { thisTurn: false, lastTurn: x.thisTurn } : x)),
});

const bookOf = (b: Board) => b.funcPlay ?? b.hands.map(() => ({ thisTurn: false, lastTurn: false }));

// ─────────────────────────────────────────────────────────────── ①：结盟

const ALLY = "ally";
const REFUSE = "refuse";

function pairSeatOf(b: Board, seat: number, data: SkillData): number | undefined {
  const id = b.skills[seat];
  const other = id ? data.byId.get(id)?.pairs_with : undefined;
  if (!other) return undefined;
  const at = b.skills.indexOf(other);
  return at >= 0 && at !== seat ? at : undefined;
}

/** 亮出技能之后：若存在未封印配对另一半则压入 `alliance` `WindowFrame`。 */
export function openAllianceWindow(
  state: GameState,
  b: Board,
  seat: number,
  ctx: Ctx,
  events: EngineEvent[] = [],
  data: SkillData = SKILL_DATA,
): ApplyResult | null {
  if (b.alliance) return null;
  const other = pairSeatOf(b, seat, data);
  if (other === undefined) return null;
  const def = data.byId.get(b.skills[other]!);
  if (!def || def.structured !== true) return null;
  if (isSkillSealed(b, other, def)) {
    return { state: commit(state, { ...b, alliance: { allied: false } }), events };
  }

  const next = pushWindow(
    state,
    b,
    {
      windowType: "alliance",
      actors: [other],
      defaultChoice: REFUSE,
      resume: state.phase,
      publicContext: { by: seat },
      privateContext: { target: other },
    },
    ctx,
  );
  return {
    state: next,
    events: [
      ...events,
      {
        type: "allianceWindowOpened",
        public: { windowId: windowIdOf(next), by: seat, deadline: topWindow(next)!.deadline },
        audit: { seat: other },
      },
    ],
  };
}

/** 结算「相应吗」。相应 → 响应即亮出 + 两人整副手牌互换；不相应 → 写死 `allied: false`。 */
export function settleAlliance(state: GameState, action: { seat: number; choice: string }, ctx: Ctx): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "alliance");
  if (!w || b.alliance) return reject(state, "no_window");
  if (action.choice !== ALLY && action.choice !== REFUSE) return reject(state, "bad_choice");
  const other = pairSeatOf(b, action.seat, SKILL_DATA);
  if (other === undefined) return reject(state, "skill_unavailable");

  if (action.choice === REFUSE) {
    return closeTopWindow(
      state,
      { ...b, alliance: { allied: false }, allianceRefusedBy: action.seat },
      w.resume,
      [{ type: "allianceRefused", public: {}, audit: { seat: action.seat } }],
      [],
      ctx,
    );
  }
  const seats: [number, number] = [action.seat, other];
  const allied: Board = {
    ...swapHands(b, action.seat, other),
    revealed: b.revealed.map((v, i) => (i === action.seat ? true : v)),
    alliance: { allied: true, seats },
    // 换手后原 `drawnPlayable` 可能已换到盟友手中，必须清零避免残留不可打牌引用
    drawnPlayable: null,
  };
  const events: EngineEvent[] = [
    { type: "skillRevealed", public: { seat: action.seat, skillId: b.skills[action.seat] } },
    { type: "allianceFormed", public: { seats } },
    swapEvent(allied, seats),
  ];

  // 若在选完「叠」后的 `play` 阶段（`b.punish` 激活）换走了所有可叠的 +2/+4，重开 `punishStack` 防止死锁
  const popped = popWindow(state);
  const hasOuterFrames = (popped.resolutionStack?.length ?? 0) > 0;
  if (
    !hasOuterFrames &&
    w.resume === "play" &&
    allied.punish &&
    !allied.hands[allied.currentSeat].some((c) => canStackOnChain(c, allied.punish!))
  ) {
    const victim = allied.currentSeat;
    const total = allied.punish.total;
    const reopened = pushWindow(
      popped,
      allied,
      {
        windowType: "punishStack",
        actors: [victim],
        defaultChoice: "accept",
        resume: "play",
        publicContext: { total },
        privateContext: {},
      },
      ctx,
      "afterPlay",
    );
    return {
      state: reopened,
      events: [
        ...events,
        {
          type: "punishWindowOpened",
          public: {
            windowId: windowIdOf(reopened),
            actors: [victim],
            total,
            deadline: topWindow(reopened)!.deadline,
          },
        },
      ],
    };
  }

  return closeTopWindow(state, allied, w.resume, events, [], ctx);
}

export const allianceActions = (seat: number, windowId: string) => [
  { type: "respond" as const, seat, windowId, choice: ALLY },
  { type: "respond" as const, seat, windowId, choice: REFUSE },
];

export function allyOf(b: Board, seat: number, data: SkillData = SKILL_DATA): number | undefined {
  if (b.alliance?.allied !== true) return undefined;
  const [a, c] = b.alliance.seats;
  if (seat !== a && seat !== c) return undefined;
  const defA = b.skills[a] ? data.byId.get(b.skills[a]!) : undefined;
  const defC = b.skills[c] ? data.byId.get(b.skills[c]!) : undefined;
  if (isSkillSealed(b, a, defA) || isSkillSealed(b, c, defC)) return undefined;
  return seat === a ? c : a;
}

export function swapWithAlly(state: GameState, b: Board, seat: number, _ctx: Ctx): ApplyResult {
  const ally = allyOf(b, seat);
  if (ally === undefined) return reject(state, "skill_unavailable");
  const swapped = swapHands(b, seat, ally);
  return { state: commit(state, swapped), events: [swapEvent(swapped, [seat, ally])] };
}

const swapHands = (b: Board, a: number, c: number): Board => ({
  ...b,
  hands: b.hands.map((h, i) => (i === a ? b.hands[c] : i === c ? b.hands[a] : h)),
});

const swapEvent = (b: Board, seats: [number, number]): EngineEvent => ({
  type: "handsSwapped",
  public: { seats, counts: seats.map((s) => b.hands[s].length) },
});
