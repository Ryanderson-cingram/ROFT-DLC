/**
 * 喊 UNO 与抓漏喊（01-U6/U7，原 Q26）。
 *
 * 两个动作都不关闭栈顶反应窗口，而是先调用 `freezeTopWindowId` 冻结当前窗口 id，
 * 再 version+1 与 `syncUno`，避免把正在响应的其他玩家打成 `stale_window`。
 */
import { DEFAULT_ENGINE_CONFIG, resolveConfig } from "../config.ts";
import { calledThisTurn, reject, syncUno } from "../legal.ts";
import { freezeTopWindowId, topWindow } from "../runtime/stack.ts";
import { drawModifiersFor } from "../skills/draw-passives.ts";
import { resolveDrawCount } from "../skills/primitives/draw-modifier.ts";
import { drawCards, drawEvents, giveTo } from "./draw.ts";
import type { EngineConfig } from "../config.ts";
import type { ApplyResult, Board, Ctx, GameState } from "../types.ts";

/** 抓成立时目标要摸的那一笔（U7：规则摸牌，非惩罚 P1）。`catchUno` 与 `catchLands` 共用这一处。 */
const catchReq = (target: number, cfg: EngineConfig) =>
  ({ kind: "rule", base: cfg.cards.unoCatchDraw, seat: target, reason: "unoPenalty" }) as const;

/** 抓了能不能罚到至少一张（06-Q89 暂按）。 */
export function catchLands(b: Board, target: number, cfg: EngineConfig = DEFAULT_ENGINE_CONFIG): boolean {
  const req = catchReq(target, cfg);
  const { count } = resolveDrawCount(
    req,
    drawModifiersFor(b, req),
    { currentSeat: b.currentSeat, direction: b.direction, seatCount: b.hands.length },
  );
  if (count <= 0) return false;
  return (
    b.drawPile.length > 0 ||
    ((b.reshuffles ?? 0) < cfg.deck.maxReshuffles && (b.playedPile.length > 1 || b.discardPile.length > 0))
  );
}

/**
 * version+1 但保留栈顶窗口。涨版本前先用 `freezeTopWindowId` 把当前窗口 id 冻进 `WindowFrame`，
 * 免得抓一次漏喊把全场正在响应的人打成 `stale_window`（U7）。
 */
const bump = (state: GameState, board: Board): GameState => {
  const frozen = freezeTopWindowId(state);
  return {
    ...frozen,
    version: frozen.version + 1,
    board: syncUno(board),
  };
};

/** U6（2026-08-02 再改判）：按钮常亮，按下只记录「这回合喊过」，交回合时统一结算。 */
export function callUno(state: GameState, seat: number, _ctx: Ctx): ApplyResult {
  const b = state.board;
  if (!b) return reject(state, "not_started");
  if (state.phase === "lobby" || state.phase === "dealing" || state.phase === "finished")
    return reject(state, "wrong_phase");
  if (b.saidUno[seat]) return reject(state, "already_said");
  return {
    state: bump(state, {
      ...b,
      saidUno: b.saidUno.map((v, i) => (i === seat ? true : v)),
      unoThisTurn: b.saidUno.map((_, i) => (i === seat && seat === b.currentSeat ? true : calledThisTurn(b, i))),
    }),
    events: [{ type: "unoCalled", public: { seat } }],
  };
}

/**
 * U7：目标此刻抓不抓得着。
 * - 本人回合内是宽限期，抓不得；
 * - 栈顶为司夜② `swapReturn` 窗口期间，被盲抽走一张的 `target` 手上是假象的 1 张，抓不得。
 */
export function catchable(state: GameState, target: number): boolean {
  const b = state.board;
  if (!b) return false;
  const top = topWindow(state);
  const swapTarget = top?.windowType === "swapReturn" ? top.publicContext.target : undefined;
  return (
    b.hands[target].length === 1 &&
    !b.saidUno[target] &&
    target !== b.currentSeat &&
    swapTarget !== target
  );
}

/** U7b：目标还在交回合后的补喊宽限里（默认 1 秒）。 */
const inUnoGrace = (b: Board, target: number, now: string) =>
  b.unoGrace?.seat === target && Date.parse(now) < Date.parse(b.unoGrace.until);

/** U7 抓漏喊：目标持 1 张且未喊即可抓；摸的 2 张是规则摸牌，不是惩罚（P1）。 */
export function catchUno(state: GameState, action: { seat: number; target: number }, ctx: Ctx): ApplyResult {
  const { seat, target } = action;
  const b = state.board;
  if (!b) return reject(state, "not_started");
  if (state.phase === "lobby" || state.phase === "dealing" || state.phase === "finished")
    return reject(state, "wrong_phase");
  if (target < 0 || target >= b.hands.length || target === seat) return reject(state, "bad_target");
  if (!catchable(state, target)) return reject(state, "not_catchable");
  if (inUnoGrace(b, target, ctx.now)) return reject(state, "uno_grace");

  const cfg = resolveConfig(state.config);
  const { board, drawn, reshuffledOrder } =
    drawCards(b, catchReq(target, cfg), ctx.rng, [], cfg);
  if (drawn.length === 0) return reject(state, "deck_empty");
  return {
    state: bump(state, { ...board, hands: giveTo(board, target, drawn) }),
    events: [
      { type: "unoCaught", public: { seat, target } },
      ...drawEvents(target, drawn, reshuffledOrder),
    ],
  };
}
