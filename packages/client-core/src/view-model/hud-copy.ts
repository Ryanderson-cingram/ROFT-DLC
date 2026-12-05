import type { Action, ClientSnapshot } from "@roft/engine";
import { CHOICE_LABEL, choiceLabel, winnersOf } from "@roft/engine";
import { cardLabel } from "./cards.ts";
import {
  costActionsOf,
  drawDiscardPicksOf,
  drawOfferPicksOf,
  eatDiceOf,
  handOverContextOf,
  isAssaultPlay,
  isSkillBoostPlay,
  playableIds,
} from "./legal.ts";
import { effectLabel, isStealSwapEffect, skillById } from "./skills.ts";
import { hasPlayerStatus } from "./status.ts";

export { CHOICE_LABEL };

export type NameOf = (seat: number) => string;

/** 牌桌中央的一句人话（零规则，完全基于 `ClientSnapshot.activeWindow` 与 `legalActions`）。 */
export function sayFor(s: ClientSnapshot, nameOf: NameOf): string {
  const w = s.activeWindow;
  const youAreActor = !!w?.actors.includes(s.youSeat);
  const yourTurn = s.currentSeat === s.youSeat;
  const costActions = costActionsOf(s);

  const winners = winnersOf(s);
  if (winners.length > 1) return `${winners.map(nameOf).join("、")}共同赢了这一局！`;
  if (winners.length === 1) return `${nameOf(winners[0])}赢了这一局。`;
  if (s.phase === "finished") return "牌摸完了，两次重洗之后还是没人打完：本局平局。";
  if (w?.type === "skillDraft") return "开局：每人挑一个技能带上桌";

  if (w && youAreActor) {
    if (w.type === "punishStack")
      return `被 +2/+4 了：接着叠，或者${eatLabel(s)}${
        costActions.size > 0 ? "；也可以点高亮的牌当代价弃掉，视为你也叠了一张" : ""
      }`;
    if (w.type === "soulHarvest")
      return "轮到你了：亮一张对得上的牌，或者不亮直接摸牌（对方按此攒魂）";
    if (w.type === "swapReturn") return "盲抽完了：从手牌里挑 1 张还给对方";
    if (w.type === "drawDiscard") return `摸完了：从手牌里挑 ${drawDiscardPicksOf(s) ?? 1} 张弃掉`;
    if (w.type === "handOver") {
      const ho = handOverContextOf(s);
      return `吃完了：可以从手牌里挑最多 ${ho?.max ?? 1} 张交给${nameOf(ho?.target ?? 0)}，也可以不交`;
    }
    if (w.type === "alliance")
      return "对家亮出了另一半：相应就亮出你的技能并互换整副手牌，此后每回合开始都能再换；不相应就此作罢";
    if (w.type === "drawOffer") {
      const n = drawOfferPicksOf(s) ?? 1;
      const by = skillById(s.players.find((p) => p.seat === s.youSeat)?.skillId ?? null)?.name;
      return `${by ? `${by}：` : ""}可以摸 ${n} 张再弃 ${n} 张，也可以这次不摸`;
    }
    if (w.type === "shuffleCancel")
      return `${nameOf(s.currentSeat ?? 0)}打出了洗牌（全体手牌打乱重分）：点高亮的洗牌牌取消，或者放弃`;
    if (w.type === "diceTakeover")
      return `${nameOf(s.dice?.seat ?? 0)}掷出了 ${s.dice?.values.join("、") ?? "?"}：你可以重掷同样数量并采用你的结果`;
    if (w.type === "interrupt")
      return `${nameOf(s.currentSeat ?? 0)}刚摆下一张：点高亮的牌打断这一轮，或者放弃`;
    if (w.type === "chooseColor")
      return "底牌为无色牌：请任选一种颜色作为你的专精色";
    return `等待你响应：${nameOf(s.currentSeat ?? 0)}打出了牌，这一轮只等你要不要打断`;
  }

  if (w?.type === "shuffleCancel") return "等其他人决定要不要取消这次洗牌，其他操作先停下";
  if (w?.type === "alliance") return "等其他人决定要不要相应结盟，其他操作先停下";
  if (w?.type === "chooseColor") return `等${w.actors.map(nameOf).join("、")}选择颜色，其他操作先停下`;
  if (w) return `等${w.actors.map(nameOf).join("、")}响应，其他操作先停下`;
  if (!yourTurn) return `${nameOf(s.currentSeat ?? 0)}的回合，等一等`;
  if (s.drawnPlayable) return "刚摸到的这张能打：打它，或者结束回合";
  if (s.punish) return `接着叠：打一张能接的惩罚牌（累计 ${s.punish.total} 张）`;

  const me = s.players.find((p) => p.seat === s.youSeat);
  const sealed = hasPlayerStatus(me, "封印") ? "（技能封印中）" : "";
  const types = new Set(s.legalActions.map((a) => a.type));
  if (types.has("drawCard") && types.has("endTurn")) {
    return `你的回合：可以摸牌，也可以不摸直接结束回合${sealed}`;
  }
  return `你的回合：挑一张能打的牌，或者摸牌${sealed}`;
}

/** 封印的完整说明：弹窗与日志共用。 */
export function sealNote(seat: number, by: number, nameOf: NameOf, youSeat?: number): string {
  const who = (n: number) => (n === youSeat ? "你" : nameOf(n));
  return `被${who(by)}的血棘封印：主动、被动一起关着，没亮出的也亮不出来 · 解封（先到先解）：${who(by)}改封别人，或${who(seat)}链首打出 +2/+4`;
}

/** 手牌区上方高亮含义提示。 */
export function handHint(s: ClientSnapshot, multiPicking: boolean, costPicking = false): string {
  const w = s.activeWindow;
  if (w?.type === "drawDiscard" && w.actors.includes(s.youSeat)) {
    return `点选 ${drawDiscardPicksOf(s) ?? 1} 张弃掉（手牌全部可选）`;
  }
  if (w?.type === "handOver" && w.actors.includes(s.youSeat)) {
    return `点选最多 ${handOverContextOf(s)?.max ?? 1} 张交出去（手牌全部可选）`;
  }
  if (multiPicking) return "多打：点选 2 张同色同数 / 4 张同数 / 6 张同色";
  if (costPicking) return "点一张牌弃掉当代价（手牌全部可选）";
  if (costActionsOf(s).size > 0) {
    if (w?.type === "interrupt") return "高亮 = 能用来打断（同色同数）";
    if (w?.type === "shuffleCancel") return "高亮 = 能用来取消这次洗牌（点了先定色）";
    return "高亮 = 能当代价弃掉";
  }
  if (w?.actors.includes(s.youSeat) && w.type === "swapReturn") {
    return "高亮 = 可以还给对方";
  }
  return playableIds(s).size > 0 ? "高亮 = 现在能打" : "这一轮没有能打的牌";
}

/** 「吃下惩罚」文案：自动识别伤逝♥10 的 `eatDice`。 */
export const eatLabel = (s: ClientSnapshot): string => {
  const ed = eatDiceOf(s);
  return ed ? `吃下（掷 ${ed} 颗骰按点数摸）` : `吃下 ${s.punish?.total ?? 0} 张`;
};

/** 单个动作 → 按钮文案（统一适配新版 `activateSkill` 合并 `steal_swap` 与 `activeWindow`）。 */
export function buttonLabel(a: Action, s: ClientSnapshot, nameOf: NameOf): string {
  switch (a.type) {
    case "playCards": {
      const c = s.yourHand.find((x) => x.id === a.cardIds[0]);
      if (isAssaultPlay(a)) {
        return `掷骰打${c ? cardLabel(c) : ""}（0 / 1 / 2 倍）`;
      }
      if (isSkillBoostPlay(a)) {
        return `升 1 点打出${c ? cardLabel(c) : ""}`;
      }
      return c ? `打出${cardLabel(c)}` : "出牌";
    }
    case "drawCard":
      return "摸牌";
    case "endTurn":
      return "结束回合";
    case "callUno":
      return "喊 UNO";
    case "startGame":
      return "开始游戏";
    case "claimTimeout":
      return "催促超时";
    case "catchUno":
      return `抓${nameOf(a.target)}：没喊 UNO`;
    case "revealSkill":
      return "亮出技能";
    case "activateSkill": {
      const skillId = s.players.find((p) => p.seat === a.seat)?.skillId ?? null;
      if (isStealSwapEffect(skillId, a.effectKey) && a.target !== undefined) {
        return `花 1 盗与${nameOf(a.target)}换 1 张`;
      }
      return `发动技能：${effectLabel(skillId, a.effectKey)}`;
    }
    case "respond": {
      if (a.choice === "accept") return eatLabel(s);
      const offerPicks = drawOfferPicksOf(s);
      if (a.choice === "take" && offerPicks !== undefined) {
        return `摸 ${offerPicks} 张再弃 ${offerPicks} 张`;
      }
      if (s.activeWindow?.type === "swapReturn") {
        const picked = s.yourHand.find((c) => c.id === a.choice);
        return picked ? `还回${cardLabel(picked)}` : "还回此牌";
      }
      const firstCard = a.cardIds && s.yourHand.find((c) => c.id === a.cardIds![0]);
      if (firstCard && (a.choice === "show-exact" || a.choice === "show-partial")) {
        return `亮出${cardLabel(firstCard)}${a.choice === "show-exact" ? "（同色同数，不摸牌）" : "（半匹配，摸 1 张）"}`;
      }
      if (firstCard && a.choice === "raid") {
        return `劫营打断（${cardLabel(firstCard)}）`;
      }
      if (firstCard && a.choice === "farstar") {
        return `远星代叠（弃${cardLabel(firstCard)}）`;
      }
      if (firstCard && a.choice === "cancel") {
        return `用${cardLabel(firstCard)}取消洗牌`;
      }
      return choiceLabel(a.choice);
    }
    default:
      return String((a as { type?: string }).type ?? "");
  }
}
