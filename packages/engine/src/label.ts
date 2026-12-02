/**
 * 牌桌词汇的中文表。**纯数据 + 纯字符串函数，零依赖**。
 *
 * 三个消费者读同一份：牌桌 UI（`apps/web/lib/cards.ts` / `hud-copy.ts` 原样再导出）、
 * 行动记录（`lib/room-log.ts`）、AI 玩家的提示词（`packages/bot`）。
 * 从前牌名住在 `apps/web/lib`，边缘函数（Deno，没有 `@/` 别名）够不着，
 * bot 只能再抄一份——抄出来的第二份迟早跟这份说不一样的话。
 *
 * 它在引擎里不代表引擎开始管文案：引擎照旧不产出面向玩家的句子（那是 `humanize` /
 * `sayFor` 的活）。这里只有**词**——牌名与窗口选项名，两者都是引擎自己定义的枚举的
 * 直译，所以真相跟着枚举走最省事。
 */
import type { Card, Color, Face } from "./types.ts";

const FACE_LABEL: Partial<Record<Face, string>> = {
  skip: "停",
  rev: "转",
  wild: "变色",
  poison: "毒",
  shuffle: "洗牌",
};
const COLOR_LABEL: Record<Color, string> = { R: "红", B: "蓝", Y: "黄", G: "绿" };

export const faceLabel = (f: Face) => FACE_LABEL[f] ?? f;
/** `null` = 无色牌，或者开局还没定过跟色。 */
export const colorLabel = (c: Color | null) => (c ? COLOR_LABEL[c] : "无色");
export const cardLabel = (c: Card) => `${colorLabel(c.color)} ${faceLabel(c.face)}`;

/**
 * 反应窗口里那些 `choice` 字符串的人话。查不到就把 choice 原样显示，总比空按钮强。
 *
 * 覆盖率由 `apps/web/components/game/dock.test.tsx` 守着：引擎新加一个 choice
 * 而这里没跟上就红（带 `cardIds` 的那几个走手牌高亮，不出按钮，见测试里的例外表）。
 */
export const CHOICE_LABEL: Record<string, string> = {
  stack: "接着叠",
  accept: "吃下",
  // 劫营♦10 打断的 choice 是 "raid"（`actions/raid.ts::RAID`）；窗口类型才叫 interrupt
  raid: "劫营打断",
  farstar: "远星：弃代价牌，视为跟着叠",
  cancel: "取消这次洗牌",
  pass: "放弃",
  draw3: "不亮牌，摸 3 张",
  "soul-skip": "花魂跳过本回合",
  takeover: "重掷，采用我的结果",
  // 异议♥8①：反转方向 + 跳过自己 = 这串惩罚原样弹回上家（整局一次）
  dissent: "异议：原样弹回给上家",
  // 合纵/连横②（01-S14 每次可选）：张数是变的，按钮上那句由 `buttonLabel` 带 picks 写全
  take: "摸牌再弃掉",
  decline: "这次不摸",
  // 合纵/连横①（01-S13）：相应即亮出并互换整副手牌
  ally: "相应：亮出并互换整副手牌",
  refuse: "不相应",
  // 近卫♥6（01-P12）：交几张手牌给链首。张数由坞里的确认键带，这里只写兜底
  give: "交牌给链首",
  keep: "不交牌",
  // 通用四色选色窗口（如专精♥9 亮出底牌为无色牌时自选专精色，06-Q72 方案 A）
  R: "选红色",
  G: "选绿色",
  B: "选蓝色",
  Y: "选黄色",
};

const ACCEPT_DISCARD_RE = /^accept:(\d+)$/;

/**
 * 窗口选项 `choice` 的人话（含参数化选项如异议♥8②的 `accept:N`）。
 * 查不到就把 choice 原样返回，总比空按钮强。
 */
export function choiceLabel(choice: string): string {
  const m = ACCEPT_DISCARD_RE.exec(choice);
  if (m) return `吃下（弃 ${m[1]} 个异，少摸 ${m[1]} 张）`;
  return CHOICE_LABEL[choice] ?? choice;
}
