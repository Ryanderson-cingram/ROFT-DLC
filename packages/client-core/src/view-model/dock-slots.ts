import { loadedSkills, STATUS_REGISTRY, winnersOf, type Action, type ClientSnapshot } from "@roft/engine";
import { buttonLabel, handHint, sayFor, type NameOf } from "./hud-copy.ts";
import { costActionsOf, isAssaultPlay } from "./legal.ts";
import { isStealSwapEffect, skillById } from "./skills.ts";
import { hasPlayerStatus } from "./status.ts";

export type SlotTone = "primary" | "danger" | "ghost";

export interface Slot {
  actions: Action[];
  label: string;
  tone?: SlotTone;
  disabled: boolean;
  reason?: string;
  note?: string;
  itemLabels?: string[];
}

export type SlotName = "skill" | "main" | "yield";
export type DockSlots = Record<SlotName, Slot>;

const IDLE_LABEL: Record<SlotName, string> = { skill: "发动技能", main: "出牌", yield: "摸牌" };

const isRespond = (a: Action, choice: string) => a.type === "respond" && a.choice === choice;

/** 左槽：亮出 / 主动技能发动（含合并后的司夜 `steal_swap` 与影歌② `soul-skip`）。 */
const isSkillAction = (a: Action): boolean =>
  a.type === "activateSkill" || a.type === "revealSkill" || isRespond(a, "soul-skip");

const YIELD_CHOICES = ["accept", "pass", "draw3", "decline", "refuse", "keep"];
const isAcceptChoice = (choice: string) => choice === "accept" || /^accept:\d+$/.test(choice);

/** 右槽：退让、摸牌、吃下、结束回合。 */
const isYieldAction = (a: Action): boolean =>
  a.type === "drawCard" ||
  a.type === "endTurn" ||
  (a.type === "respond" && (YIELD_CHOICES.includes(a.choice) || isAcceptChoice(a.choice)));

/** 中槽：推进主操作（强袭掷骰打 / 叠 / 接管重掷 / 亮牌）。 */
const isMainAction = (a: Action, s: ClientSnapshot, hasCostCards: boolean): boolean => {
  if (isSkillAction(a) || isYieldAction(a)) return false;
  if (a.type === "playCards") return isAssaultPlay(a);
  if (a.type !== "respond") return false;
  const w = s.activeWindow?.type;
  if (w === "swapReturn" || w === "drawDiscard" || w === "handOver") return false;
  return !(a.cardIds && hasCostCards);
};

const toneOf = (a: Action): SlotTone | undefined => {
  if (a.type === "playCards") return "primary";
  if (a.type === "respond") {
    return isAcceptChoice(a.choice)
      ? "danger"
      : a.choice === "pass" || a.choice === "decline" || a.choice === "refuse" || a.choice === "keep"
        ? "ghost"
        : "primary";
  }
  return undefined;
};

const GROUP_LABEL: Partial<Record<Action["type"], string>> = {
  activateSkill: "发动技能",
  playCards: "掷骰打",
  drawCard: "摸牌 / 结束回合",
};

function groupLabel(name: SlotName, actions: Action[], s: ClientSnapshot): string {
  const [a] = actions;
  if (a.type === "activateSkill") {
    const skillId = s.players.find((p) => p.seat === a.seat)?.skillId ?? null;
    if (actions.every((x) => x.type === "activateSkill" && isStealSwapEffect(skillId, x.effectKey))) {
      return "花 1 盗换牌";
    }
    return "发动技能";
  }
  if (a.type === "respond") {
    if (name === "yield") return "吃下惩罚";
    if (s.activeWindow?.type === "soulHarvest") return "亮牌";
    if (s.activeWindow?.type === "punishStack") return "应对惩罚";
    return "选择响应";
  }
  return GROUP_LABEL[a.type] ?? IDLE_LABEL[name];
}

function fill(name: SlotName, actions: Action[], s: ClientSnapshot, nameOf: NameOf, reason: string): Slot {
  if (actions.length === 0) {
    return { actions: [], label: IDLE_LABEL[name], disabled: true, reason };
  }
  const itemLabels = actions.map((x) => buttonLabel(x, s, nameOf));
  const many = actions.length > 1;
  return {
    actions,
    label: many ? groupLabel(name, actions, s) : itemLabels[0],
    tone: toneOf(actions[0]),
    disabled: false,
    ...(many ? { itemLabels } : {}),
  };
}

/** 通用技能不可用原因派生（纯数据驱动，读取技能定义 `reveal_when` / `kind` 与 `STATUS_REGISTRY`，零技能 ID 硬编码）。 */
function deriveSkillDisabledReason(s: ClientSnapshot, nameOf: NameOf, yourMove: boolean): string {
  const w = s.activeWindow;
  const you = s.players.find((p) => p.seat === s.youSeat);
  if (!you?.skillId) return "你还没有技能";

  const suppressedByStatus = you.statuses.some((st) => STATUS_REGISTRY[st.id]?.suppressesSkills);
  if (suppressedByStatus) return "技能封印中（链首发起惩罚或血棘改封后解封）";

  const pair = s.alliance?.allied ? s.alliance.seats : null;
  const ally = pair?.includes(s.youSeat) ? pair.find((x) => x !== s.youSeat) : undefined;
  const allyPlayer = ally !== undefined ? s.players.find((p) => p.seat === ally) : undefined;
  if (hasPlayerStatus(allyPlayer, "封印")) return "盟友被封，结盟暂时失效";

  if (w?.type === "punishStack") return "惩罚回合不能用主动技能";

  const def = loadedSkills.byId.get(you.skillId);
  const copy = skillById(you.skillId);
  if (!you.revealed) {
    const minHand = def?.reveal_when?.hand_at_least;
    if (typeof minHand === "number" && s.yourHand.length < minHand) {
      return `手牌需满 ${minHand} 张才能亮出（当前 ${s.yourHand.length}/${minHand}）`;
    }
    if (!yourMove) return "轮到你的回合才能亮出技能";
    return "当前时机无法亮出技能";
  }

  if (copy?.kind === "被动") return "被动技能已生效，满足条件自动触发";
  if (you.activatedThisTurn) return "本回合已发动过主动技能";
  if (!yourMove) return sayFor(s, nameOf);
  if (s.phase !== "turnStart") return "主动技能仅限回合开始阶段发动";
  return "当前条件不满足，暂无法发动";
}

/**
 * 命令坞三固定槽位计算（完全平台无关，供 Web 与 Taro 4 共用）。
 */
export function dockSlots(s: ClientSnapshot, nameOf: NameOf): DockSlots {
  const w = s.activeWindow;
  const yourMove =
    winnersOf(s).length === 0 &&
    s.phase !== "finished" &&
    (w ? w.type !== "skillDraft" && w.actors.includes(s.youSeat) : s.currentSeat === s.youSeat);

  const skillReason = deriveSkillDisabledReason(s, nameOf, yourMove);
  const skillActions = s.legalActions.filter(isSkillAction);

  if (!yourMove) {
    const reason = sayFor(s, nameOf);
    return {
      skill: fill("skill", skillActions, s, nameOf, skillReason),
      main: fill("main", [], s, nameOf, reason),
      yield: fill("yield", [], s, nameOf, reason),
    };
  }

  const hasCostCards = costActionsOf(s).size > 0;
  const handPick = w?.type === "swapReturn" || w?.type === "drawDiscard" || w?.type === "handOver";
  const mainReason = handPick ? sayFor(s, nameOf) : handHint(s, false);

  return {
    skill: fill("skill", skillActions, s, nameOf, skillReason),
    main: fill("main", s.legalActions.filter((a) => isMainAction(a, s, hasCostCards)), s, nameOf, mainReason),
    yield: fill("yield", s.legalActions.filter(isYieldAction), s, nameOf, sayFor(s, nameOf)),
  };
}
