/**
 * 通用四色选色反应窗口（`chooseColor`）。
 *
 * 首个用户：专精♥9 亮出翻看摸牌堆底牌为无色牌时，由亮出者自选任意颜色作为本局专精色（06-Q72 方案 A）。
 * 选定后将颜色写入 `Board.chosen[skillId] = { key: color, seat }`，超时默认取 `COLORS[0]`（红）。
 */
import { resolveConfig } from "../config.ts";
import { COLORS } from "../deck.ts";
import { reject, windowIdOf } from "../legal.ts";
import { closeTopWindow, pushWindow, topWindow, topWindowOf } from "../windows/helpers.ts";
import type { Action, ApplyResult, Board, Card, Color, Ctx, GameState } from "../types.ts";

export function chooseColorActions(seat: number, windowId: string): Action[] {
  return COLORS.map((choice): Action => ({ type: "respond", seat, windowId, choice }));
}

export function openChooseColorWindow(
  state: GameState,
  board: Board,
  seat: number,
  skillId: string,
  revealedCard: Pick<Card, "color" | "face"> | undefined,
  ctx: Ctx,
): ApplyResult {
  const cfg = resolveConfig(state.config);
  // 只公开牌面与颜色，剥离牌堆暗牌的内部 id（防止客户端快照追踪暗牌实例）
  const publicCard = revealedCard ? { color: revealedCard.color, face: revealedCard.face } : undefined;
  const next = pushWindow(
    state,
    board,
    {
      windowType: "chooseColor",
      actors: [seat],
      defaultChoice: COLORS[0],
      resume: state.phase,
      publicContext: {
        seat,
        skillId,
        ...(publicCard ? { revealedCard: publicCard } : {}),
      },
      privateContext: {},
    },
    ctx,
    state.phase,
    cfg,
  );
  return {
    state: next,
    events: [{
      type: "colorChoiceOpened",
      public: {
        windowId: windowIdOf(next),
        seat,
        skillId,
        ...(publicCard ? { card: publicCard } : {}),
        deadline: topWindow(next)!.deadline,
      },
    }],
  };
}

export function settleChooseColor(
  state: GameState,
  action: { seat: number; choice: string },
  ctx: Ctx,
): ApplyResult {
  const w = topWindowOf(state, "chooseColor");
  if (!w) return reject(state, "no_window");
  const color = action.choice as Color;
  if (!COLORS.includes(color)) return reject(state, "bad_choice");
  const b = state.board!;
  const { seat, skillId } = w.publicContext;
  const updated: Board = {
    ...b,
    chosen: { ...b.chosen, [skillId]: { key: color, seat } },
  };
  return closeTopWindow(
    state,
    updated,
    w.resume,
    [{ type: "optionChosen", public: { seat, skillId, key: color } }],
    [],
    ctx,
  );
}
