import type { Action, ClientSnapshot } from "../../engine/src/index.ts";
import { buildOptions } from "./table.ts";

/**
 * 不调模型也能决定的两头。中间那段（真正的取舍）才交给模型。
 *
 * - `reflex`：这一步压根不是决策 → 直接给动作，**0 token**。
 * - `fallback`：模型不可用 / 答不上来 → 确定性兜底。**牌桌永不因为 bot 卡住。**
 *
 * 普通回合没有截止时间（只有反应窗口有 `deadline` + `claimTimeout`），
 * 所以 bot 一旦沉默，整桌人只能干等——兜底不是「更差的 AI」，是可用性底线。
 *
 * 三个函数都收一个 `skip`：驱动循环（`drive.ts`）把本次调用里被引擎拒过的动作从这里剔掉，
 * 否则反射层每一轮都会重选同一条注定被拒的动作，整条链原地打转。
 */

/** 不剔除任何动作。 */
const keepAll = (_a: Action) => false;

/** U7b：`target` 此刻还在补喊宽限里，抓不得。 */
const inGrace = (v: ClientSnapshot, target: number, now: string) =>
  !!v.unoGrace && v.unoGrace.seat === target && Date.parse(now) < Date.parse(v.unoGrace.until);

/**
 * 这个座位此刻欠不欠一个动作。与引擎 `legalActions` 同一个口径：
 * **有窗口时只有窗口里的 actor 欠**——当前回合的人被窗口挂起（打出 +2 等对方叠/吃、
 * 抽 3 选 1 期间 0 号座位已经选完），此刻只剩 UNO 那两条，什么都欠不上。
 *
 * 不抄 `dock-slots` 的 skillDraft 排除：那是界面的事，而 AI 必须自己参与抽 3 选 1。
 */
export const owesAction = (v: ClientSnapshot): boolean =>
  v.phase !== "finished" &&
  (v.pendingWindow ? v.pendingWindow.actors.includes(v.youSeat) : v.currentSeat === v.youSeat);

/**
 * 不用想的那几步。返回 null = 该动脑子了。
 *
 * 前两条**不看欠不欠**（U6/U7 的动作本来就随时合法），所以它们也是 bot 驱动循环的
 * 继续条件：打到只剩 1 张之后回合已经交出去了，不靠这里就永远轮不到自己补喊。
 */
export function reflex(v: ClientSnapshot, now: string, skip: (a: Action) => boolean = keepAll): Action | null {
  const me = v.players[v.youSeat];
  // U6：只在**回合外**补喊。自己回合内持 1 张本来就抓不到（`catchable` 排除当前座位），
  // 而「本回合按过」要在交回合那一刻结算：手牌不是恰 1 张就罚摸 2（洗牌①重分、被劫营打断……）。
  // 回合一交出去就轮到这一条，靠 U7b 那 1 秒宽限赶在别人抓之前喊上。
  if (me.handCount === 1 && !me.saidUno && v.currentSeat !== v.youSeat) {
    const call = v.legalActions.find((a) => a.type === "callUno" && !skip(a));
    if (call) return call;
  }
  // U7：抓漏喊白送对方摸 2，没有代价。
  // U7b 的补喊宽限要在这里躲开：`legalActions` 只问 `catchable`（不认时钟），
  // 真正的那道闸在引擎的 `catchUno` 里，抓早了会被 `uno_grace` 拒——白跑一趟。
  // 判据整条来自快照的 `unoGrace`，与牌桌上那颗按钮延后出现是同一份真相。
  const caught = v.legalActions.find(
    (a) => a.type === "catchUno" && !inGrace(v, a.target, now) && !skip(a),
  );
  if (caught) return caught;
  if (!owesAction(v)) return null;
  // 去掉 UNO 那两条、把定色之类展开之后只剩一条路 → 没得选
  const only = buildOptions(v).filter((o) => !skip(o.action));
  return only.length === 1 ? only[0].action : null;
}

/**
 * 此刻欠着动作（或欠一次补喊/抓漏喊）的那个 AI 座位。**入参只有快照**——同 `table.ts` 的隐私保证。
 *
 * 补喊排在最前：不然同桌的另一个 AI 会按扫描顺序抢先把刚打到 1 张的队友抓了。
 * 选人条件是「欠动作或有反射」，**不是**「清单非空」：V2 允许回合外亮出的技能
 * （极运、寄生）会让清单常年非空，按清单选人等于逼 AI 亮技能。
 */
export function nextBotSeat(
  bots: { seat: number; view: ClientSnapshot }[],
  now: string,
  skip: (a: Action) => boolean = keepAll,
): { seat: number; view: ClientSnapshot } | null {
  return (
    bots.find((b) => reflex(b.view, now, skip)?.type === "callUno") ??
    bots.find((b) => owesAction(b.view) || reflex(b.view, now, skip)) ??
    null
  );
}

/**
 * 动作类型的兜底优先级：出牌 > 响应 > 发动 > 盗换 > 亮出 > 结束回合 > 摸牌。
 * 蠢，但确定：出得掉总比摸牌强，其余按「副作用从小到大」排。
 *
 * 结束回合排在摸牌前面：两条同时合法只有「可以不摸直接结束」（神授）这一种局面，
 * 这时结束严格更好；摸到可打的牌之后清单里是「打它 / 结束」，出牌照样优先。
 */
const ORDER: Action["type"][] = [
  "playCards", "respond", "activateSkill", "stealSwap", "revealSkill", "endTurn", "drawCard",
];

export function fallback(v: ClientSnapshot, skip: (a: Action) => boolean = keepAll): Action | null {
  const options = buildOptions(v).filter((o) => !skip(o.action));
  if (!options.length) return null;
  // 窗口里优先按引擎自己的默认选项——那正是超时判定会走的那一条，最安全
  const byDefault = options.find(
    (o) => o.action.type === "respond" && o.action.choice === v.pendingWindow?.defaultChoice,
  );
  if (byDefault) return byDefault.action;
  for (const type of ORDER) {
    const hit = options.find((o) => o.action.type === type);
    if (hit) return hit.action;
  }
  return options[0].action;
}

/**
 * 单步思考上限。**必须小于 web 看门狗的间隔**（`game-channel.ts::BOT_WATCHDOG_MS`）减去几次查库：
 * 想得比看门狗久，每个开着页面的真人都会补一枪，同一步重复起链。
 *
 * ponytail: 链总时长不另设预算——MAX_CHAIN(12) × 6s + 查库 ≈ 80s，低于 Edge 免费档 150s 的
 * wall-clock。谁调大这里或 `MAX_CHAIN`，谁负责重算这笔账。
 */
export const STEP_CAP_MS = 6_000;
/** 窗口里留给落库的余量，也避开真人客户端到点发 `claimTimeout` 的竞速。 */
const WINDOW_MARGIN_MS = 2_000;
/** 剩下的时间连一次短调用都不够就别问了，直接兜底。 */
const MIN_THINK_MS = 1_500;

/** 这一步最多给模型想多少毫秒。0 = 不问模型。 */
export function thinkBudgetMs(v: ClientSnapshot, nowMs: number): number {
  const ms = v.pendingWindow
    ? Math.min(STEP_CAP_MS, Date.parse(v.pendingWindow.deadline) - nowMs - WINDOW_MARGIN_MS)
    : STEP_CAP_MS;
  return ms >= MIN_THINK_MS ? ms : 0;
}
