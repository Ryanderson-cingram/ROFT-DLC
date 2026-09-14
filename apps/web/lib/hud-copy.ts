import type { Action, ClientSnapshot } from "@roft/engine";
import { CHOICE_LABEL } from "@roft/engine";
import { cardLabel } from "./cards";
import { costActionsOf, playableIds } from "./legal";
import { effectLabel, skillById } from "./skills";

/**
 * 快照 → 玩家读得懂的一句话／一个按钮标签。零 DOM、零规则：
 * 能不能做一律看 `legalActions`，这里只负责把它翻成人话。
 * （文案从已删掉的 `hud.tsx` 逐字搬来。）
 *
 * `PHASES` / `PHASE_STEP` 随阶段条一起删了（P2 拆掉阶段条后零消费者）。
 */

// 窗口选项的人话搬进了引擎的 `label.ts`（AI 玩家要读同一份，而它在 Deno 下跑，
// 够不着 `@/lib`）。这里原样再导出：`dock.test.tsx` 的覆盖率测试照旧从这里 import。
export { CHOICE_LABEL };

/** 座位 → 昵称。快照里只有 userId，昵称由调用方从 room_seats join profiles 映射。 */
export type NameOf = (seat: number) => string;

/** 牌桌中央那句人话。窗口挂着时读条上写的也是它。 */
export function sayFor(s: ClientSnapshot, nameOf: NameOf): string {
  const w = s.pendingWindow;
  const youAreActor = !!w?.actors.includes(s.youSeat);
  const yourTurn = s.currentSeat === s.youSeat;
  const costActions = costActionsOf(s);

  if (s.winner != null) return `${nameOf(s.winner)}赢了这一局。`;
  // U8：终局但没有赢家 = 平局（牌堆洗满两次后又见底）
  if (s.phase === "finished") return "牌摸完了，两次重洗之后还是没人打完：本局平局。";
  if (w?.type === "skillDraft") return "开局：每人挑一个技能带上桌";
  if (w && youAreActor) {
    if (w.type === "punishStack")
      return `被 +2/+4 了：接着叠，或者${eatLabel(s)}${
        // 远星：合法代价牌在手牌里高亮，点一张就等于跟着叠了一张
        costActions.size > 0 ? "；也可以点高亮的牌当代价弃掉，视为你也叠了一张" : ""
      }`;
    if (w.type === "soulHarvest")
      return "轮到你了：亮一张对得上的牌，或者不亮直接摸牌（对方按此攒魂）";
    if (w.type === "swapReturn") return "盲抽完了：从手牌里挑 1 张还给对方";
    // 摸 N 弃 N（03 §2）：洗牌②的「摸一弃一」是 N = 1 的特例，同一句话
    if (w.type === "drawDiscard") return `摸完了：从手牌里挑 ${s.drawDiscard?.picks ?? 1} 张弃掉`;
    // 近卫♥6（01-P12）：吃完 ≥4 的惩罚，每张 +2/+4 可交 1 张手牌给链首
    if (w.type === "handOver")
      return `吃完了：可以从手牌里挑最多 ${s.handOver?.max ?? 1} 张交给${nameOf(s.handOver?.target ?? 0)}，也可以不交`;
    // 合纵/连横①（01-S13）：亮出当下立刻决定，不选 = 无人相应，且**一锤定音**
    if (w.type === "alliance")
      return "对家亮出了另一半：相应就亮出你的技能并互换整副手牌，此后每回合开始都能再换；不相应就此作罢";
    // 「要不要这次摸 N 弃 N」：合纵/连横②（S14 每次可选）与神授♥5（S17b 非强制的摸牌）共用。
    // **来源写在句首**：同一句话在两个来源下最优解相反（合纵②是白给的换牌机会，通常该拿；
    // 神授的重点在后半句「可以不摸」，通常该拒），不点名等于把最关键的那半句藏起来；
    // 而且神授上一轮罚摸时一声不吭、这一轮却弹窗口，不解释就会被当成「引擎有时候忘了问」。
    // 来源不用引擎给：开这个窗口的两条路都是**受问者自己已亮出的**技能，
    // `players[seat].skillId` 本来就在快照里。
    // ponytail: 前提是「开窗口的技能 = 被问的人自己的技能」。真出现替别人开这个窗口的牌，
    // 那时才给 `drawOffer` 加 `by` 字段——在那之前加就是给一个不存在的场景付钱。
    if (w.type === "drawOffer") {
      const n = s.drawOffer?.picks ?? 1;
      const by = skillById(s.players.find((p) => p.seat === s.youSeat)?.skillId ?? null)?.name;
      return `${by ? `${by}：` : ""}可以摸 ${n} 张再弃 ${n} 张，也可以这次不摸`;
    }
    // 洗牌①：手上有洗牌牌的人先到先得，一人取消就作废
    if (w.type === "shuffleCancel")
      return `${nameOf(s.currentSeat ?? 0)}打出了洗牌（全体手牌打乱重分）：点高亮的洗牌牌取消，或者放弃`;
    if (w.type === "diceTakeover")
      return `${nameOf(s.dice?.seat ?? 0)}掷出了 ${s.dice?.values.join("、") ?? "?"}：你可以重掷同样数量并采用你的结果`;
    // 劫营♦10：并列是一张张摆的，窗口只针对刚摆下的那张（= 牌顶）
    if (w.type === "interrupt")
      return `${nameOf(s.currentSeat ?? 0)}刚摆下一张：点高亮的牌打断这一轮，或者放弃`;
    return `等待你响应：${nameOf(s.currentSeat ?? 0)}打出了牌，这一轮只等你要不要打断`;
  }
  // 洗牌③：`actors` 已被引擎遮成「只有你自己」，所以这里既报不出名字、也不该报——
  // 那一串就是「谁手上有洗牌牌」（暗信息）。其余窗口的 actors 由公开事实决定，照旧点名。
  if (w?.type === "shuffleCancel") return "等其他人决定要不要取消这次洗牌，其他操作先停下";
  if (w) return `等${w.actors.map(nameOf).join("、")}响应，其他操作先停下`;
  if (!yourTurn) return `${nameOf(s.currentSeat ?? 0)}的回合，等一等`;
  if (s.drawnPlayable) return "刚摸到的这张能打：打它，或者结束回合";
  // 选了叠就得真叠出来：链没结算前摸牌不合法（P3），别再提示「或者摸牌」。
  if (s.punish) return `接着叠：打一张能接的惩罚牌（累计 ${s.punish.total} 张）`;
  // 被封印只接一截短尾巴，不换句子：被封的回合多半手上有牌可打，那句照着做的话不能丢。
  // 完整说明（为什么、怎么解）进技能弹窗的状态行与那一条 sealed 日志（`sealNote`）。
  const sealed = s.players.find((p) => p.seat === s.youSeat)?.statuses.includes("封印") ? "（技能封印中）" : "";
  // 「可以不摸直接结束」只看 legalActions：同时给了摸牌与结束回合（神授♥5 那条，01-S17）。
  // 不说出来的话，它和「被封 / 手上有牌可打所以必须摸」在坞上逐字相同（issue #15 第 2 条）。
  const types = new Set(s.legalActions.map((a) => a.type));
  if (types.has("drawCard") && types.has("endTurn")) return `你的回合：可以摸牌，也可以不摸直接结束回合${sealed}`;
  return `你的回合：挑一张能打的牌，或者摸牌${sealed}`;
}

/**
 * 封印的完整说明（01-P8/P9/P14、03 §4「封印」）：技能弹窗的状态行、那一条 sealed 日志共用。
 *
 * **以被封的座位为主语**：弹窗对任意座位都开，日志是全场看的——写死「你」就会对错人说话。
 * `youSeat` 给了才会把自己写成「你」；日志不给，一律点名。只认状态，不认技能 id。
 */
export function sealNote(seat: number, by: number, nameOf: NameOf, youSeat?: number): string {
  const who = (n: number) => (n === youSeat ? "你" : nameOf(n));
  return `被${who(by)}的血棘封印：主动、被动一起关着，没亮出的也亮不出来 · 解封（先到先解）：${who(by)}改封别人，或${who(seat)}链首打出 +2/+4`;
}

/**
 * 手牌上方那行「高亮是什么意思」。
 *
 * 两个本地态（快照里没有）由调用方给，其余全部由快照推出来：
 * - `multiPicking` = 正在并列多选
 * - `costPicking` = 正在挑发动技能要弃的那张代价牌（恒心♠1，提交前的本地选择）
 *
 * **按窗口分叉**：司夜②还牌与洗牌②弃牌两个窗口里手牌就是操作对象，
 * 高亮的意思是「可以还给对方」「可以弃掉」，不是「现在能打」。
 */
export function handHint(s: ClientSnapshot, multiPicking: boolean, costPicking = false): string {
  // 摸 N 弃 N：手牌全部可选（要弃的可以是刚摸的、也可以是原本就有的），点够 N 张再提交
  if (s.pendingWindow?.type === "drawDiscard" && s.pendingWindow.actors.includes(s.youSeat))
    return `点选 ${s.drawDiscard?.picks ?? 1} 张弃掉（手牌全部可选）`;
  // 近卫交牌：1 ‥ max 张，凑够 1 张就能交
  if (s.pendingWindow?.type === "handOver" && s.pendingWindow.actors.includes(s.youSeat))
    return `点选最多 ${s.handOver?.max ?? 1} 张交出去（手牌全部可选）`;
  if (multiPicking) return "多打：点选 2 张同色同数 / 4 张同数 / 6 张同色";
  if (costPicking) return "点一张牌弃掉当代价（手牌全部可选）";
  if (costActionsOf(s).size > 0) {
    if (s.pendingWindow?.type === "interrupt") return "高亮 = 能用来打断（同色同数）";
    if (s.pendingWindow?.type === "shuffleCancel") return "高亮 = 能用来取消这次洗牌（点了先定色）";
    return "高亮 = 能当代价弃掉";
  }
  if (s.pendingWindow?.actors.includes(s.youSeat)) {
    if (s.pendingWindow.type === "swapReturn") return "高亮 = 可以还给对方";
  }
  return playableIds(s).size > 0 ? "高亮 = 现在能打" : "这一轮没有能打的牌";
}

/**
 * 「吃下」怎么说：牌桌中央那句与按钮共用。受罚者吃下时要掷骰（伤逝）就说掷几颗，
 * 否则说链上累计几张。掷几颗由引擎算好投进快照（`eatDice`，与结算同一个函数），这里不认技能。
 */
export const eatLabel = (s: ClientSnapshot): string =>
  s.eatDice ? `吃下（掷 ${s.eatDice} 颗骰按点数摸）` : `吃下 ${s.punish?.total ?? 0} 张`;

/** 一条动作 → 按钮上写什么。 */
export function buttonLabel(a: Action, s: ClientSnapshot, nameOf: NameOf): string {
  switch (a.type) {
    // 强袭♦1①：按面值打就点牌，这个按钮是「改用掷骰定倍率」那一条
    case "playCards": {
      const c = s.yourHand.find((x) => x.id === a.cardIds[0]);
      return `掷骰打${c ? cardLabel(c) : ""}（0 / 1 / 2 倍）`;
    }
    case "drawCard":
      return "摸牌";
    case "endTurn":
      return "结束回合";
    case "claimTimeout":
      return "催促超时";
    case "catchUno":
      return `抓${nameOf(a.target)}：没喊 UNO`;
    case "revealSkill":
      return "亮出技能";
    // 司夜♣3②：花 1 盗与谁换牌是玩家的选择，所以每个目标各一个按钮
    case "stealSwap":
      return `花 1 盗与${nameOf(a.target)}换 1 张`;
    // 影歌①②是同一个技能的两条主动：标签必须按 effectKey 分（否则两个按钮字面一样）
    case "activateSkill":
      return `发动技能：${effectLabel(s.players[a.seat]?.skillId ?? null, a.effectKey)}`;
    case "respond": {
      if (a.choice === "accept") return eatLabel(s);
      // 合纵/连横②：几张写在按钮上（1/2/3 三档都可能，连横还会因连击升档）
      if (a.choice === "take" && s.drawOffer) return `摸 ${s.drawOffer.picks} 张再弃 ${s.drawOffer.picks} 张`;
      // 影歌①的亮牌选项：动作自带要亮哪张，按钮就写清楚亮的是什么、亮完摸不摸
      const shown = a.cardIds && s.yourHand.find((c) => c.id === a.cardIds![0]);
      if (shown)
        return `亮出${cardLabel(shown)}${a.choice === "show-exact" ? "（同色同数，不摸牌）" : "（半匹配，摸 1 张）"}`;
      return CHOICE_LABEL[a.choice] ?? a.choice;
    }
    default:
      return a.type;
  }
}
