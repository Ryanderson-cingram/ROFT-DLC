// 相对路径而不是 `@roft/engine`：边缘函数在 Deno 下跑，那边没有 import map。
// 同 `packages/stats/src/tally.ts` 的理由，跟着走。
import type { Action, ClientSnapshot, Color, Face, ShuffleChoice, SnapshotPlayer } from "../../engine/src/index.ts";
import { cardLabel, choiceLabel, colorLabel, loadedSkills } from "../../engine/src/index.ts";

/**
 * 快照 → 编号清单 + 牌桌文本。**纯函数，入参只有 `ClientSnapshot`。**
 *
 * 那条入参类型就是 AI 玩家的隐私保证：它看得见的东西与人类客户端逐字段相同，
 * 而 `projectView` 的隐私由 `engine/test/edge/snapshot-privacy.test.ts` 守着。
 * 所以这里不再重复测一遍「有没有偷看别人手牌」——类型系统已经答完了。
 *
 * 规则也一条都不判：能做什么全看 `legalActions`（同 `apps/web/lib/legal.ts` 的口径）。
 * 这里只做两件 `legalActions` 表达不了的事：
 * 1. **展开**扇出有界的「提交前客户端选择」（定色 4 条、洗牌卡面 2 条）——展开之后
 *    模型只剩一个决定，不必懂「什么时候要定色」；
 * 2. **代填**扇出无界的那些（弃 N 张、交 N 张、影歌的宣言）——组合会爆炸，不进清单。
 */

type Play = Extract<Action, { type: "playCards" }>;
type Respond = Extract<Action, { type: "respond" }>;
type Activate = Extract<Action, { type: "activateSkill" }>;

export interface BotOption {
  /** 给模型看的一行人话。 */
  label: string;
  /** 引擎能直接吃的**完整**动作：提交前的客户端选择都已经填好。 */
  action: Action;
}

/** U6/U7 那两条每回合都合法，由反射层处理（见 `policy.ts::reflex`），绝不进清单。 */
export const isUno = (a: Action) => a.type === "callUno" || a.type === "catchUno";

const handCard = (v: ClientSnapshot, id: string) => v.yourHand.find((c) => c.id === id);

/** 无色牌能定成哪些色。锁色（专精 / 五彩 / 行进曲）时只有一条——快照已经算好了。 */
const colorsFor = (v: ClientSnapshot): Color[] =>
  v.wildColorLock ? [v.wildColorLock] : ["R", "B", "Y", "G"];

/**
 * 手牌保留价值，越大越该留。要交出 N 张时交分最低的 N 张。
 *
 * ponytail: 天花板是「不看牌河、不看别人还剩几张」。真打得差了再换成带记牌的评分——
 * 这个函数是唯一的落点，换它不影响别的任何地方。
 */
const keepScore = (v: ClientSnapshot, c: { color: Color | null }) =>
  c.color === null ? 3 : c.color === v.activeColor ? 2 : 1;

const worstIds = (v: ClientSnapshot, n: number) =>
  [...v.yourHand]
    .sort((a, b) => keepScore(v, a) - keepScore(v, b))
    .slice(0, n)
    .map((c) => c.id);

/**
 * 影歌①要当众指定一张「色 + 数」（限数字牌且不是 0，见 `soul-harvest.ts::isDeclarable`）。
 * 不要求手里真有，所以随便指一张自己有的数字牌即可。
 *
 * ponytail: 最优解是「指一张别人多半没有的」，那要记牌。同 `keepScore`，唯一落点。
 */
function declare(v: ClientSnapshot): { color: Color; face: Face } {
  // 数字牌且不是 0（`isDeclarable`）。正着认数字面，不反着排除功能面——同 `legal.ts` 的道理
  const c = v.yourHand.find((x) => x.color !== null && /^[1-9]$/.test(x.face));
  return c?.color ? { color: c.color, face: c.face } : { color: v.activeColor ?? "R", face: "5" };
}

/** 打一张牌：无色牌 × 四色、洗牌牌 × 卡面两项，全部展开成互不重叠的完整动作。 */
function expandPlay(v: ClientSnapshot, a: Play): BotOption[] {
  const card = handCard(v, a.cardIds[0]);
  if (!card) return [];
  const tag = a.modifiers?.includes("card_value_boost")
    ? "（当作大 1 点用，占掉本回合的主动）"
    : a.modifiers?.includes("assault_dice")
      ? "（强袭：改用掷骰定倍率，可能是 0 倍）"
      : "";
  const colors: (Color | null)[] = card.color === null ? colorsFor(v) : [null];
  const choices: (ShuffleChoice | null)[] = card.face === "shuffle" ? ["shuffle", "drawDiscard"] : [null];
  return colors.flatMap((color) =>
    choices.map((choice) => ({
      label:
        `打出 ${cardLabel(card)}` +
        (color ? `，定色为${colorLabel(color)}` : "") +
        (choice ? `，卡面选「${choice === "shuffle" ? "全体手牌打乱重分" : "摸 1 弃 1"}」` : "") +
        tag,
      action: {
        ...a,
        ...(color ? { chosenColor: color } : {}),
        ...(choice ? { mode: choice } : {}),
      },
    })),
  );
}

/**
 * 发动主动：把「提交前的客户端选择」一并带上。
 * `cardIds` 的张数从定义读（`values.discard`，目前只有恒心♠1）；
 * `declared` 无条件带——引擎按效果各取所需，不需要的那一份 handler 根本不会去读
 * （`actions/skill.ts::activateSkill` 只是把它原样转交），带多了不会被当成伪造。
 */
function expandActivate(v: ClientSnapshot, a: Activate): BotOption[] {
  const def = loadedSkills.byId.get(v.players[v.youSeat].skillId ?? "");
  const effect = def?.effects?.find((e) => e.key === a.effectKey || e.option_of === a.effectKey);
  if (effect?.behavior === "steal_swap" && a.target !== undefined) {
    return [{ label: `花 1 盗，与座位 ${a.target + 1} 盲换一张牌`, action: a }];
  }
  const discard = effect?.values?.discard ?? 0;
  const cost = discard > 0 ? worstIds(v, discard) : undefined;
  return [{
    label:
      `发动技能 ${def?.name ?? "?"} 的第 ${a.effectKey} 条` +
      (a.target !== undefined ? `（目标：座位 ${a.target + 1}）` : "") +
      (cost ? `（代价：弃 ${cost.map((id) => cardLabel(handCard(v, id)!)).join("、")}）` : ""),
    action: { ...a, ...(cost ? { cardIds: cost } : {}), declared: declare(v) },
  }];
}

/**
 * 响应窗口里的一条。三处要补东西，其余原样。
 *
 * 这里认的 choice 字符串（`cancel` / `discard` / `give`）在引擎里是模块私有常量，
 * 但它们早就是公开词汇——`label.ts::CHOICE_LABEL` 逐条列着，覆盖率由 dock 测试守着。
 */
function expandRespond(v: ClientSnapshot, a: Respond): BotOption[] {
  // 洗牌③的取消牌是无色牌，跟出无色牌走同一条路：展开成四色（锁色时只一条）
  if (a.choice === "cancel")
    return colorsFor(v).map((color) => ({
      label: `${respondLabel(v, a)}，定色为${colorLabel(color)}`,
      action: { ...a, chosenColor: color },
    }));
  if (a.choice === "discard" && v.activeWindow?.type === "drawDiscard") {
    const picks = Number(v.activeWindow.context.picks ?? 0);
    const ids = worstIds(v, picks);
    return [{ label: `弃掉 ${ids.map((id) => cardLabel(handCard(v, id)!)).join("、")}`, action: { ...a, cardIds: ids } }];
  }
  if (a.choice === "give" && v.activeWindow?.type === "handOver") {
    const max = Number(v.activeWindow.context.max ?? 0);
    const ids = worstIds(v, max);
    return [{
      label: `交 ${ids.length} 张给链首（${ids.map((id) => cardLabel(handCard(v, id)!)).join("、")}）`,
      action: { ...a, cardIds: ids },
    }];
  }
  return [{ label: respondLabel(v, a), action: a }];
}

/**
 * 一条 respond 的人话。三种 choice 语义共用这一处：
 * 技能 id（抽 3 选 1）、牌 id（司夜②还牌）、以及 `CHOICE_LABEL` 里的固定词。
 * 都查不到就原样显示 choice——总好过一个空标签（同 `humanReason` 的口径）。
 */
function respondLabel(v: ClientSnapshot, a: Respond): string {
  const skill = loadedSkills.byId.get(a.choice);
  if (skill) return `选技能：${skill.name} — ${skill.summary}`;
  const picked = handCard(v, a.choice);
  if (picked) return `交出 ${cardLabel(picked)}`;
  const carried = (a.cardIds ?? []).map((id) => handCard(v, id)).filter(Boolean).map((c) => cardLabel(c!));
  return choiceLabel(a.choice) + (carried.length ? `（${carried.join("、")}）` : "");
}

/**
 * 此刻可选的**完整**动作清单。顺序原样跟着 `legalActions` 走——那本来就是引擎里
 * 写死的领域序（亮出 → 发动 → 出牌 → 摸牌 → 结束回合），稳定、可复现，不用再排一次。
 */
export function buildOptions(v: ClientSnapshot): BotOption[] {
  return v.legalActions.filter((a) => !isUno(a)).flatMap((a): BotOption[] => {
    switch (a.type) {
      case "playCards":
        return expandPlay(v, a);
      case "activateSkill":
        return expandActivate(v, a);
      case "respond":
        return expandRespond(v, a);
      case "revealSkill":
        return [{ label: "亮出自己的技能（此后被动生效、主动可发动，但全场都知道了）", action: a }];
      case "drawCard":
        return [{ label: "摸一张牌", action: a }];
      case "endTurn":
        return [{ label: "结束回合", action: a }];
      default:
        return [];
    }
  });
}

// ────────────────────────────────────── 牌桌文本

const marksText = (p: SnapshotPlayer, cap: Record<string, number>) => {
  const marks = Object.entries(p.marks)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => (cap[k] ? `${k} ${n}/${cap[k]}` : `${k} ${n}`));
  return marks.length ? `　标记：${marks.join("、")}` : "";
};

const skillText = (v: ClientSnapshot, p: SnapshotPlayer) => {
  if (!p.skillId) return "";
  const def = loadedSkills.byId.get(p.skillId);
  // 自己的技能自己总看得见；别人的只有亮出后快照里才有 id，所以这里非空即可说内容
  const detail = (p.revealed || p.seat === v.youSeat) && def?.summary ? ` — ${def.summary}` : "";
  return `　技能：${def?.name ?? p.skillId}${p.revealed ? "（已亮）" : "（未亮）"}${detail}`;
};

const seatText = (seat: number, nameOf: (seat: number) => string) => `座位 ${seat + 1}（${nameOf(seat)}）`;

/**
 * 挂着的骰子（当众掷的，快照原样投）。没有这一行，接管窗口里「重掷 / 放过」就是盲选。
 *
 * 原因写掷骰者**看得见的**技能名，后面带引擎的 `reason` 原词（`assault-multiplier` 之类）——
 * 技能名说是谁的招，原词说是这招的哪一段；看不见技能就只剩原词。字段以快照为准，缺了就省。
 */
function diceText(v: ClientSnapshot, d: NonNullable<ClientSnapshot["dice"]>, nameOf: (seat: number) => string) {
  const skill = loadedSkills.byId.get(v.players[d.seat]?.skillId ?? "")?.name;
  const why = [skill, d.reason].filter(Boolean).join("·");
  return (
    `${seatText(d.seat, nameOf)}${why ? `因 ${why} ` : ""}掷出 ${d.values.join("、")}` +
    (d.target !== undefined ? `（目标 ${seatText(d.target, nameOf)}）` : "")
  );
}

/**
 * 一次决策要交给模型的**全部**动态内容：牌桌 + 编号清单。
 * 系统提示与工具定义是逐字节冻结的常量（`llm.ts`，走前缀缓存），所以任何会变的东西都必须落在这里。
 */
export function renderTable(
  v: ClientSnapshot,
  nameOf: (seat: number) => string,
  options: BotOption[],
): string {
  const top = v.playedTop;
  const lines = [
    `你是座位 ${v.youSeat + 1}「${nameOf(v.youSeat)}」。`,
    "",
    `牌顶：${top ? cardLabel(top) : "（还没有）"}　跟色：${colorLabel(v.activeColor)}　跟面：${v.followFace}`,
    `方向：${v.direction === 1 ? "顺时针" : "逆时针"}　摸牌堆：${v.drawPileCount} 张　弃牌堆：${v.discardPile.length} 张`,
  ];
  if (v.punish)
    lines.push(`惩罚链：共 ${v.punish.total} 张，由座位 ${v.punish.initiator + 1} 发起，已叠 ${v.punish.segments.length} 段`);
  if (v.drawnPlayable) lines.push(`你刚摸到 ${cardLabel(v.drawnPlayable)}，这一回合只能打它或结束回合。`);
  if (v.dice) lines.push(diceText(v, v.dice, nameOf));

  lines.push("", "座位：");
  for (const p of v.players)
    lines.push(
      `  ${p.seat + 1} ${nameOf(p.seat)}${p.seat === v.youSeat ? "（你）" : ""}　${p.handCount} 张` +
        (p.saidUno ? "　★已喊 UNO" : "") +
        (p.statuses.length ? `　状态：${p.statuses.map((st) => st.id).join("、")}` : "") +
        (p.seatModifiers?.length
          ? `　永久属性：${p.seatModifiers.map((m) => (m.layer === "L2" ? `摸牌${m.value > 0 ? `+${m.value}` : m.value}` : `${m.source}`)).join("、")}`
          : "") +
        marksText(p, v.marksCap) +
        skillText(v, p),
    );

  lines.push(
    "",
    `你的手牌（${v.yourHand.length} 张）：${v.yourHand.map(cardLabel).join("　") || "（空）"}`,
    "",
    "你此刻能做的（只能选其中一条）：",
    ...options.map((o, i) => `  ${i + 1}. ${o.label}`),
  );
  return lines.join("\n");
}
