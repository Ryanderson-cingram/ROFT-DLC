/**
 * 影歌♦3① 的攒魂窗口（04 ♦3 / 01-S15 / 06-Q46 / 06-Q56）。
 *
 * 窗口语义是 `sequential`（依次轮转）：上下文统一存在栈顶 `soulHarvest` `WindowFrame` 中
 * （`publicContext: { seat, declared, drawn }`、`privateContext: { queue, effectKey }`），
 * 每轮转一位调用 `replaceTopWindow`，队列清零时发魂并 `closeTopWindow`。
 */
import { resolveConfig } from "../config.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import { COLORS } from "../deck.ts";
import { isNumberCard, nextSeat, reject } from "../legal.ts";
import { paramsOf } from "../skills/params.ts";
import { gainMarks, markCount } from "../skills/primitives/marks.ts";
import { closeTopWindow, deadlineAt, pushWindow, replaceTopWindow, topWindowOf } from "../windows/helpers.ts";
import type { SkillData } from "../skills/draw-passives.ts";
import type { Action, ApplyResult, Board, Card, Color, Ctx, EngineEvent, Face, GameState } from "../types.ts";

/** 三选一。`draw3` 是「亮不出或不愿亮」，也是超时的默认。 */
const CHOICES = ["show-exact", "show-partial", "draw3"] as const;
type Choice = (typeof CHOICES)[number];

type DeclaredCard = { color: Color; face: Face };

/** 亮出的这张牌与宣言牌匹配得上吗。exact = 同色且同数，partial = 同色或同数。 */
const matches = (c: Card, d: DeclaredCard, choice: Choice) =>
  choice === "show-exact" ? c.color === d.color && c.face === d.face : c.color === d.color || c.face === d.face;

/** 可以被宣言的牌面：四色 × **1–9**（04 2026-08-02 裁定）。 */
const isDeclarable = (d: DeclaredCard) => isNumberCard(d) && d.face !== "0";

/** 发动①：校验宣言并压入 `soulHarvest` `WindowFrame`。 */
export function openHarvest(
  state: GameState,
  b: Board,
  seat: number,
  effectKey: string,
  declared: DeclaredCard | undefined,
  ctx: Ctx,
): ApplyResult {
  if (!declared) return reject(state, "declaration_required");
  if (!COLORS.includes(declared.color) || !isDeclarable(declared)) return reject(state, "bad_declaration");

  const cleanDeclared: DeclaredCard = { color: declared.color, face: declared.face };
  const queue = b.hands.map((_, i) => nextSeat(b, seat, i + 1)).slice(0, b.hands.length - 1);
  return {
    state: pushWindow(
      state,
      b,
      {
        windowType: "soulHarvest",
        actors: [queue[0]],
        defaultChoice: "draw3",
        resume: "turnStart",
        publicContext: { seat, declared: cleanDeclared, drawn: 0 },
        privateContext: { queue, effectKey },
      },
      ctx,
    ),
    events: [{ type: "soulHarvestStarted", public: { seat, declared: cleanDeclared, actors: queue } }],
  };
}

/** 当前 actor 交卷。由 `windows/registry.ts` 在通用校验之后转来。 */
export function settleHarvest(
  state: GameState,
  action: { seat: number; choice: string; cardIds?: string[] },
  ctx: Ctx,
  data: SkillData,
): ApplyResult {
  const b = state.board!;
  const w = topWindowOf(state, "soulHarvest");
  if (!w) return reject(state, "no_window");
  const { seat: owner, declared, drawn } = w.publicContext;
  const { queue, effectKey } = w.privateContext;
  const choice = action.choice as Choice;
  if (!CHOICES.includes(choice)) return reject(state, "bad_choice");
  const p = paramsOf(b.skills[owner] ?? "", effectKey, data.byId);

  const events: EngineEvent[] = [];
  let base = 0;
  let shown: Card | undefined;
  if (choice === "draw3") {
    base = p.counts.draws ?? 0;
  } else {
    if (action.cardIds?.length !== 1) return reject(state, "bad_choice");
    shown = b.hands[action.seat].find((c) => c.id === action.cardIds![0]);
    if (!shown) return reject(state, "not_in_hand");
    if (!matches(shown, declared, choice)) return reject(state, "bad_choice");
    base = choice === "show-partial" ? (p.counts.draws_partial ?? 0) : 0;
  }
  events.push({ type: "soulHarvestResponse", public: { seat: action.seat, choice, card: shown ?? null } });

  const cfg = resolveConfig(state.config);
  let board = b;
  let got = 0;
  if (base > 0) {
    const r = drawCards(b, { kind: "skill", base, seat: action.seat, initiator: owner }, ctx.rng, [], cfg);
    board = { ...r.board, hands: giveTo(r.board, action.seat, r.drawn) };
    got = r.drawn.length;
    events.push(...drawEvents(action.seat, r.drawn, r.reshuffledOrder));
  }

  const nextQueue = queue.slice(1);
  const nextDrawn = drawn + got;
  if (nextQueue.length > 0) {
    return {
      state: replaceTopWindow(
        state,
        board,
        {
          ...w,
          actors: [nextQueue[0]],
          deadline: deadlineAt(ctx.now, cfg.timers.defaultWindowMs),
          publicContext: { seat: owner, declared, drawn: nextDrawn },
          privateContext: { queue: nextQueue, effectKey },
        },
        state.phase,
      ),
      events,
    };
  }

  const effectDef = data.byId.get(b.skills[owner] ?? "")?.effects?.find((x) => x.key === effectKey);
  const mark = effectDef?.mark ?? Object.keys(p.markCap)[0] ?? "";
  const cap = mark ? p.markCap[mark] : undefined;
  const ended = mark ? gainMarks(board, owner, mark, nextDrawn, cap) : board;
  return closeTopWindow(
    state,
    ended,
    w.resume,
    [
      ...events,
      {
        type: "soulHarvestEnded",
        public: { seat: owner, gained: nextDrawn, souls: markCount(ended, owner, mark) },
      },
    ],
    [],
    ctx,
  );
}

/** 攒魂窗口里当前 actor 的合法动作。 */
export function harvestActions(state: GameState, seat: number, windowId: string): Action[] {
  const b = state.board!;
  const d = topWindowOf(state, "soulHarvest")!.publicContext.declared;
  return [
    ...b.hands[seat].flatMap((c): Action[] =>
      CHOICES.filter((choice) => choice !== "draw3" && matches(c, d, choice)).map(
        (choice): Action => ({ type: "respond", seat, windowId, choice, cardIds: [c.id] }),
      ),
    ),
    { type: "respond", seat, windowId, choice: "draw3" },
  ];
}
