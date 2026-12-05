import type { Card, Color } from "@roft/engine";
import type { ClientEvent } from "@roft/protocol";
import { cardLabel, colorLabel, faceLabel } from "./cards.ts";
import { sealNote, type NameOf } from "./hud-copy.ts";
import { skillById } from "./skills.ts";

export type LogKind = "punish" | "skill" | "uno" | "system";

export interface LogLine {
  seq: number;
  who: string;
  what: string;
  kind?: LogKind;
}

const asCard = (v: unknown) => (v ? cardLabel(v as Card) : "某张牌");
const asList = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/**
 * 将长连接下发的 `ClientEvent` 翻译为玩家可读的行动日志（跑马灯与日志抽屉共用）。
 * 返回 `null` 表示噪音/暗信息事件，不进日志。
 */
export function humanizeEvent(e: ClientEvent, nameOf: NameOf): LogLine | null {
  const p = e.public;
  const seat = p.seat as number;
  const skillName = (id: unknown) => skillById(String(id))?.name ?? String(id);
  const line = (who: string, what: string, kind?: LogKind): LogLine => ({
    seq: e.seq,
    who,
    what,
    ...(kind ? { kind } : {}),
  });

  switch (e.type) {
    case "gameStarted":
      return line("牌桌", `开局：每人 ${p.handSize} 张`, "system");
    case "draftStarted":
      return line("牌桌", "抽 3 选 1：各自挑技能", "system");
    case "skillChosen":
      return line(nameOf(seat), p.byTimeout ? "超时，技能已代选" : "选好了技能", "skill");
    case "draftFinished":
      return line("牌桌", "全员选完技能，开打", "system");
    case "cardPlayed": {
      const color = p.chosenColor
        ? `，定色${{ R: "红", B: "蓝", Y: "黄", G: "绿" }[p.chosenColor as string] ?? ""}`
        : "";
      const cards = asList<Card>(p.cards ?? [p.card]);
      return line(nameOf(seat), `打出 ${cards.map(asCard).join("、")}${color}`);
    }
    case "cardsDrawn":
      return line(nameOf(seat), `摸了 ${p.count} 张${p.replacedBy ? `（按${p.replacedBy}结算）` : ""}`);
    case "turnEnded":
      return line(nameOf(seat), "结束回合");
    case "deckReshuffled":
      return line("牌桌", `洗回 ${p.count} 张进摸牌堆`, "system");
    case "gameEnded": {
      const winners = Array.isArray(p.winners)
        ? (p.winners as unknown[]).filter((x): x is number => typeof x === "number")
        : typeof p.winner === "number"
          ? [p.winner]
          : [];
      if (winners.length > 1) {
        return line(winners.map(nameOf).join(" & "), "共同获胜，本局胜利", "system");
      }
      return winners.length === 1
        ? line(nameOf(winners[0]), "打完最后一张，本局获胜", "system")
        : line("牌桌", "牌堆用尽，本局平局", "system");
    }
    case "punishWindowOpened":
      return line(nameOf(asList<number>(p.actors)[0]), `被惩罚指向（累计 ${p.total} 张）：叠或吃`, "punish");
    case "punishStackChosen":
      return line(nameOf(seat), "选择接着叠", "punish");
    case "punishAccepted":
      return line(nameOf(seat), `吃下惩罚 ${p.total} 张`, "punish");
    case "farstarUsed":
      return line(
        nameOf(seat),
        `远星：弃 ${asList<Card>(p.discarded).map(asCard).join("、")}，视为跟着叠了一张${colorLabel(
          p.color as Color,
        )} ${faceLabel(p.as as Card["face"])}`,
        "skill",
      );
    case "skillRevealed":
      return line(nameOf(seat), `亮出技能 ${skillName(p.skillId)}`, "skill");
    case "skillActivated":
      return line(nameOf(seat), `发动 ${skillName(p.skillId)}`, "skill");
    case "cardsDiscarded":
      return line(nameOf(seat), `弃了 ${asList<Card>(p.cards).map(asCard).join("、")}`, "skill");
    case "soulHarvestStarted":
      return line(nameOf(seat), `指定 ${asCard(p.declared)}：其他人依次亮牌或摸牌`, "skill");
    case "soulHarvestResponse":
      return line(nameOf(seat), p.card ? `亮出 ${asCard(p.card)}` : "不亮牌，摸 3 张", "skill");
    case "soulHarvestEnded":
      return line(nameOf(seat), `攒到 ${p.gained} 个魂（共 ${p.souls} 个）`, "skill");
    case "diceRolled": {
      const verb = `${String(p.reason).endsWith("-takeover") ? "重掷" : "掷骰"} ${asList<number>(p.values).join("、")}`;
      const targetNote = typeof p.target === "number" ? `（目标：${nameOf(p.target)}）` : "";
      return line(nameOf(seat), `${p.skillId ? `${skillName(p.skillId)}：` : ""}${verb}${targetNote}`, "skill");
    }
    case "diceTakeoverOpened":
      return line(nameOf(asList<number>(p.actors)[0]), "可以重掷这次骰子", "skill");
    case "statusGranted":
      return line(nameOf(seat), `${skillName(p.skillId)}：获得「${p.status}」`, "skill");
    case "sealed":
      return line(nameOf(seat), sealNote(seat, p.by as number, nameOf), "skill");
    case "sealLifted":
      return line(
        nameOf(seat),
        p.reason === "replaced" ? "解封了（血棘改封了别人）" : "解封了（自己发起了惩罚）",
        "skill",
      );
    case "marksGained":
      return line(nameOf(seat), `获得 ${p.n} 个「${p.mark}」（共 ${p.total} 个）`, "skill");
    case "marksSpent":
      return line(nameOf(seat), `花掉 ${p.n} 个「${p.mark}」（还剩 ${p.total} 个）`, "skill");
    case "stealSwapDrawn":
      return line(nameOf(seat), `从${nameOf(p.target as number)}手里盲抽了 1 张`, "skill");
    case "stealSwapReturned":
      return line(nameOf(seat), `还了${nameOf(p.target as number)} 1 张`, "skill");
    case "stealSwapPeek":
      return null;
    case "raidWindowOpened": {
      const cards = asList<Card>(p.cards ?? [p.card]);
      return line(nameOf(asList<number>(p.actors)[0]), `可以用同色同数的牌打断${cards.map(asCard).join("、")}`, "skill");
    }
    case "raidPassed":
      return line(nameOf(seat), "不打断", "skill");
    case "raided":
      return line(
        nameOf(p.by as number),
        `打出 ${asCard(p.card)} 打断了${nameOf(p.target as number)}：对方摸 1 张，从劫营者的下家继续`,
        "skill",
      );
    case "handsShuffled":
      return line(
        nameOf(seat),
        `洗牌：全体手牌打乱重分（${asList<number>(p.counts).map((n, i) => `${nameOf(i)} ${n} 张`).join("、")}）`,
      );
    case "optionChosen": {
      const k = String(p.key ?? "");
      const isColor = k === "R" || k === "G" || k === "B" || k === "Y";
      if (isColor) {
        const cardNote = p.card ? `（底牌 ${asCard(p.card)}）` : "";
        return line(nameOf(seat), `${skillName(p.skillId)}：定色「${colorLabel(k as Color)}」${cardNote}`, "skill");
      }
      return line(nameOf(seat), `${skillName(p.skillId)}：改唱「${k}」`, "skill");
    }
    case "colorChoiceOpened":
      return line(
        nameOf(seat),
        `${skillName(p.skillId)}：底牌${p.card ? `为 ${asCard(p.card)}` : "无色"}，正在自选颜色`,
        "skill",
      );
    case "seatModifierGranted": {
      const mods = asList<{ layer?: string; value?: number }>(p.modifiers);
      const desc = mods
        .map((m) => (m.layer === "L2" && typeof m.value === "number" ? `摸牌 ${m.value > 0 ? `+${m.value}` : m.value}` : `${m.layer ?? ""} ${m.value ?? ""}`))
        .filter(Boolean)
        .join("、");
      return line(nameOf(seat), `获得永久属性：${desc || "摸牌修正"}`, "skill");
    }
    case "handOverOpened":
      return line(nameOf(seat), `近卫：最多可交 ${p.max} 张手牌给${nameOf(p.target as number)}`, "skill");
    case "cardsHandedOver":
      return line(nameOf(seat), `交了 ${p.count} 张手牌给${nameOf(p.target as number)}`, "skill");
    case "handOverKept":
      return line(nameOf(seat), "一张也不交", "skill");
    case "allianceWindowOpened":
      return line(nameOf(p.by as number), "亮出了配对技能：等另一半决定要不要相应结盟", "skill");
    case "allianceFormed":
      return line(asList<number>(p.seats).map(nameOf).join("、"), "结盟：此后各自回合开始都能互换整副手牌", "skill");
    case "allianceRefused":
      return line("牌桌", "无人相应结盟（这一桌从此各算各的）", "skill");
    case "handsSwapped":
      return line(
        asList<number>(p.seats).map(nameOf).join("、"),
        `互换整副手牌（${asList<number>(p.seats).map((x, i) => `${nameOf(x)} ${asList<number>(p.counts)[i]} 张`).join("、")}）`,
        "skill",
      );
    case "drawOfferOpened":
      return line(nameOf(seat), `可以摸 ${p.picks} 张再弃 ${p.picks} 张（也可以不摸）`, "skill");
    case "drawOfferDeclined":
      return line(nameOf(seat), "这次不摸弃", "skill");
    case "drawDiscardOpened":
      return line(nameOf(seat), `摸完了：正在挑要弃的 ${p.picks ?? 1} 张牌`);
    case "shuffleCancelWindowOpened":
      return line(nameOf(seat), "打出洗牌（全体手牌打乱重分）：等其他人决定要不要取消");
    case "shuffleCancelled":
      return line(
        nameOf(p.by as number),
        `打出 ${asCard(p.card)}（定色${colorLabel(p.color as Color)}）取消了${nameOf(
          p.target as number,
        )}的洗牌：手牌一张没动，从取消者的下家继续`,
      );
    case "dissentUsed":
      return line(nameOf(seat), "异议：把这串惩罚原样弹回给上家", "skill");
    case "turnSkipped":
      return line(nameOf(seat), p.reason === "soulSkip" ? "花魂跳过本回合" : "跳过本回合", "skill");
    case "unoCalled":
      return line(nameOf(seat), "喊了 UNO！", "uno");
    case "unoMiscalled":
      return line(nameOf(seat), "回合结束时手牌不是 1 张，喊的 UNO 不作数——罚摸 2 张", "uno");
    case "unoCaught":
      return line(nameOf(seat), `抓了${nameOf(p.target as number)}没喊 UNO——摸 2 张`, "uno");
    case "achievementUnlocked": {
      const n = asList<string>(p.ids).length;
      return n === 0 ? null : line(nameOf(seat), `解锁了 ${n} 枚封泥`, "system");
    }
    case "handDealt":
    case "draftOptionsDealt":
      return null;
    default:
      return line("牌桌", e.type, "system");
  }
}

/** 批量翻译事件并按最新在前返回（用于日志抽屉与顶部跑马灯）。 */
export function buildLogLines(events: readonly ClientEvent[], nameOf: NameOf): LogLine[] {
  const out: LogLine[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const line = humanizeEvent(events[i], nameOf);
    if (line) out.push(line);
  }
  return out;
}
