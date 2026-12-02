import { loadedSkills, type ClientSnapshot, type Color } from "@roft/engine";
import { asColor, colorLabel } from "./cards.ts";

export type Suit = "spade" | "heart" | "diamond" | "club";

export interface SkillCopy {
  kind: "主动" | "被动" | "响应";
  l0: string;
  l1: string;
  effects?: Record<string, string>;
}

export const SUITS: readonly { id: Suit; sigil: string; name: string }[] = [
  { id: "spade", sigil: "♠", name: "黑桃" },
  { id: "heart", sigil: "♥", name: "红桃" },
  { id: "diamond", sigil: "♦", name: "方块" },
  { id: "club", sigil: "♣", name: "梅花" },
];

export const SKILLS: Record<string, SkillCopy> = {
  "spade-1": {
    kind: "主动",
    l0: "弃一张牌，摸一张牌",
    l1: "回合开始阶段用一次：从手牌里丢一张进弃牌堆，再从牌堆摸一张。手牌数不变，专治「一手牌全打不出去」。",
  },
  "heart-1": {
    kind: "被动",
    l0: "被惩罚/被技能摸牌时少摸 2 张（至少 1）",
    l1: "不用挑时机，自动生效：因为惩罚或别人的技能要摸牌时，少摸 2 张，但最少还是要摸 1 张。碰上叠链，是按整条链的总张数减 2，不是每一段各减。",
  },
  "heart-3": {
    kind: "主动",
    l0: "数字牌可当作大 1 点打出（只剩 1 张手牌时失效）",
    l1: "手里的数字牌可以当成大 1 点的那个数打出去，最大只能当到 9。只剩 1 张手牌时这条失效，不能靠它收尾。",
  },
  "heart-4": {
    kind: "主动",
    l0: "两张同色同数 / 四张同数 / 六张同色可一起打出",
    l1: "满足其一就能一次打出多张：两张同色同数、四张同数、六张同色。和神化一起时按「轮」算 —— 神化给你多几轮，并列让你一轮里出多张。",
  },
  "diamond-1": {
    kind: "主动",
    l0: "打出 +2/+4 后掷骰改倍率；可替任何人重掷骰子",
    l1: "你打出 +2 或 +4 之后，可以掷一次三面骰（0/1/2）改这一张的倍率。另外，任何人掷完骰子，你都可以用同样数量的骰子重掷一次，最后采用你的结果。",
  },
  "diamond-2": {
    kind: "被动",
    l0: "你发起的惩罚会封印对方技能",
    l1: "由你发起的惩罚会封住对方的技能，直到解封条件达成。被封的人就算还没亮技能，这段时间也不能亮。回合开始你还可以掷骰，让被你封住的人摸等量的牌。",
    effects: { "1": "掷骰放血：被你封印的人摸等量的牌" },
  },
  "diamond-3": {
    kind: "主动",
    l0: "一次性攒「魂」（最多 6）；花 2 魂跳过回合",
    l1: "回合开始阶段可以攒魂，最多攒到 6 个。花 2 魂跳过一个回合，惩罚回合也能跳。攒魂和跳过都占用你这回合的主动位，一回合只能做一件。",
    effects: { "1": "攒 1 个魂（最多 6）", "2": "花 2 魂跳过这一回合" },
  },
  "diamond-10": {
    kind: "响应",
    l0: "他人一次打多张时，可用同色同数的牌打断",
    l1: "并列（将来还有神化）是一张张摆下去的，每摆一张你都有一次机会：手里正好有同色同数的那张，就打出去打断他。对方摸 1 张，剩下没摆的牌回到他手里，接着从你的下家按你打的这张继续。被打断的人剩下的神化轮作废。",
  },
  "diamond-j": {
    kind: "响应",
    l0: "上家 +2/+4 时弃代价牌并摸 2，视为跟着叠牌",
    l1: "上家出 +2，你弃一张同色的停或转；上家出 +4，你弃一张 +2。然后摸 2 张，就算你也跟着叠了一层。注意：视为的那张 +4 用你弃掉的 +2 的颜色，不能另选颜色。",
  },
  "club-3": {
    kind: "被动",
    l0: "打出变色牌后掷骰获「盗」；花盗换手牌",
    l1: "你每打出一张变色牌，就掷一次骰，得到 0、1 或 2 个「盗」。回合开始阶段可以花盗换手牌。攒到 3 盗或 5 盗时，最后一张牌可以是功能牌或变色牌，但那张仍然必须能合法打出。",
  },
  "heart-9": {
    kind: "被动",
    l0: "亮出时翻底牌定专属色（无色则自选）：该色 +2 罚不到你，跟色是它时可打任意数字",
    l1: "亮出的那一刻，翻看摸牌堆最底下那张牌：若是有色牌，其颜色成为**你的色**；若是无色牌，则由你自选任意一色作为你的色（之后不再变）。此后：别人打出**你的色的 +2**，那几张对你无效——牌照打、惩罚照常传下去，只是轮到你吃时不数那几段（全是你的色就一张都不摸）；当前跟色正好是你的色时，你可以打出**任意数字牌**；你打变色牌只能定成你的色；你**免疫五彩**。",
  },
  "heart-10": {
    kind: "被动",
    l0: "受罚时改成掷骰摸牌：链上每张 +2 掷 1 颗、+4 掷 2 颗",
    l1: "被 +2/+4 指到时，不再按累计张数摸牌，而是数这串链上的牌面掷三面骰（每颗 0/1/2）：**每张 +2 掷 1 颗、每张 +4 掷 2 颗**，点数之和就是你摸的张数——可能一张都不摸。掷出来的数说了算，别人减你的、加你的一概不作数。",
  },
  "heart-5": {
    kind: "被动",
    l0: "无牌可出时可以不摸牌，直接结束回合",
    l1: "只有这五种情形你**一定要**摸牌：受到惩罚、打出毒、受到别人的技能、打出的最后一张是非数字牌、只剩一张没喊 UNO。除此之外的摸牌你都可以不摸——轮到你却一张打不出时可以直接过，其他非强制的摸牌会先问你一句。手牌满 10 张时，你可以在**自己的回合**主动亮出它（不到 10 张亮不了）。",
  },
  "heart-6": {
    kind: "被动",
    l0: "吃下 ≥4 的惩罚时，每张 +2/+4 可交 1 张手牌给链首",
    l1: "被叠到 4 张以上的惩罚指到、你选择吃下时：摸完之后，链上有几张 +2/+4 你就最多能交几张手牌，交给**最先发起**这条链的那个人。交多少随你，一张不交也行。交出去的牌进他的手里，别人只看得见你交了几张。",
  },
  "heart-8": {
    kind: "响应",
    l0: "整局一次把惩罚弹回上家；打出「转」攒异，受罚可弃异少摸",
    l1: "上家用 +2/+4 指到你时，整局有一次机会把这一串原样弹回给他（方向反转、跳过你自己，一张都不摸）。另外你每打出一张「转」攒 1 个「异」；被罚吃下时可以弃掉任意个异，每弃 1 个少摸 1 张。",
  },
  "spade-j": {
    kind: "被动",
    l0: "受罚摸完再多摸等量（最多 6），然后弃掉多摸的那些",
    l1: "吃下惩罚之后，按你这次实际摸到的张数再多摸同样多（最多多摸 6 张），接着从整副手牌里挑出等量的牌弃掉。多摸的那几张不算惩罚，所以别人的减免技能碰不到它。",
  },
  "spade-8": {
    kind: "主动",
    l0: "整局一次：摸 8 弃 8；该回合结束时永久获得「五彩」且此后所有摸牌 +1",
    l1: "回合开始阶段，整局用一次：一口气摸 8 张，然后从**摸完之后的整副手牌**里挑 8 张弃掉——挑哪 8 张随你。这 8 张不受任何改摸牌数的技能影响。代价在**该回合结束时**落地：你永久获得「五彩」（只靠颜色相同的牌打不出去）与「所有摸牌 +1」属性——二者均属于玩家自身永久属性，即便后续被血棘封印或更换技能也不会停止。只亮出、不发动，就没有这些代价。",
    effects: { "1": "摸 8 张，再挑 8 张弃掉" },
  },
  "club-5": {
    kind: "主动",
    l0: "回合开始选一支歌声，**全场**都吃它的效果",
    l1: "上家刚打出的不是 +2/+4 时，你可以在回合开始选一支歌声（选或换都占掉那一回合的主动位）：战争序 = 所有惩罚摸牌 ×2；樱时雨 = 所有惩罚摸牌恒为 1；活泼板 = 所有摸牌 +1；行进曲 = 变色牌打得出但不能改颜色。**四支都是全场生效**，对手吃、你自己也吃——所以它是一把双刃剑，好在每回合都能改。刚亮出时没有歌声。",
    effects: {
      活泼板: "唱活泼板（所有摸牌 +1）",
      战争序: "唱战争序（惩罚摸牌 ×2）",
      樱时雨: "唱樱时雨（惩罚摸牌恒为 1）",
      行进曲: "唱行进曲（变色牌不能改色）",
    },
  },
  "spade-5": {
    kind: "主动",
    l0: "与连横结盟互换手牌；没结盟则每打出一张功能牌可摸 2 弃 2",
    l1: "亮出时，手里有连横的人要当场决定相不相应：相应就双方亮出并**互换整副手牌**，此后你们各自的回合开始都能再换一次（占掉那一回合的主动位）。没人相应就走另一条：之后你每打出一张功能牌（+2 / 停 / 转），都可以选择摸 2 张再弃 2 张。",
    effects: { "1b": "与盟友互换整副手牌" },
  },
  "spade-6": {
    kind: "主动",
    l0: "与合纵结盟互换手牌；没结盟则每打出一张功能牌可摸 1 弃 1（连击 3）",
    l1: "与合纵对称：亮出时手里有合纵的人当场决定相不相应，相应就互换整副手牌、此后每回合开始还能再换。没人相应时，你每打出一张功能牌（+2 / 停 / 转）可以摸 1 弃 1；如果你**上一个自己的回合**也打出过功能牌，这一次就是摸 3 弃 3。",
    effects: { "1b": "与盟友互换整副手牌" },
  },
};

export interface Skill extends SkillCopy {
  id: string;
  name: string;
  sigil: string;
  suit: Suit;
  effectCount: number;
}

export const skillById = (id: string | null): Skill | undefined => {
  const copy = id ? SKILLS[id] : undefined;
  const def = id ? loadedSkills.byId.get(id) : undefined;
  if (!id || !copy || !def) return undefined;
  return {
    ...copy,
    id,
    name: def.name,
    sigil: def.suit_rank,
    suit: id.slice(0, id.indexOf("-")) as Suit,
    effectCount: def.effects?.length ?? 0,
  };
};

export const allSkills = (): Skill[] => Object.keys(SKILLS).flatMap((id) => skillById(id) ?? []);

/** 查技能定义里某条子效果（优先匹配 `key`，兼容吟游选项）。 */
export const effectDefOf = (skillId: string | null, effectKey: string) => {
  if (!skillId) return undefined;
  return loadedSkills.byId.get(skillId)?.effects?.find((e) => e.key === effectKey);
};

/** 借助新版引擎显式 `behavior` 判断该发动是否需要先宣言一张牌（不再硬编码技能 id）。 */
export const needsDeclaration = (skillId: string | null, effectKey: string): boolean =>
  effectDefOf(skillId, effectKey)?.behavior === "soul_harvest";

/** 判断该发动是否需要从手牌中先弃 N 张代价牌（如恒心♠1）。 */
export const discardCostOf = (skillId: string | null, effectKey: string): number =>
  effectDefOf(skillId, effectKey)?.values?.discard ?? 0;

/** 判断该发动是否为司夜盲换（`steal_swap`）。 */
export const isStealSwapEffect = (skillId: string | null, effectKey: string): boolean =>
  effectDefOf(skillId, effectKey)?.behavior === "steal_swap";

export const effectLabel = (skillId: string | null, effectKey: string): string => {
  const s = skillById(skillId);
  return s?.effects?.[effectKey] ?? s?.l0 ?? "发动技能";
};

export type ChosenPick = { skillId: string; key: string; seat: number };

const isGlobalPick = ({ skillId, key }: ChosenPick): boolean =>
  !!loadedSkills.byId.get(skillId)?.effects?.some((e) => e.key === key && e.targeting === "global");

const allPicks = (s: ClientSnapshot): ChosenPick[] =>
  Object.entries(s.chosen ?? {}).map(([skillId, v]) => ({ skillId, key: v.key, seat: v.seat }));

export const globalPicks = (s: ClientSnapshot): ChosenPick[] => allPicks(s).filter(isGlobalPick);

export const seatPicks = (s: ClientSnapshot, seat: number): ChosenPick[] =>
  allPicks(s).filter((p) => p.seat === seat && !isGlobalPick(p));

/** 将座位级永久选项（如专精定色）格式化为通用徽章文案与可选色点（零技能 ID 硬编码）。 */
export const formatSeatPick = (pick: ChosenPick): { text: string; color?: Color } => {
  const name = skillById(pick.skillId)?.name;
  const color = asColor(pick.key);
  if (color) {
    const label = colorLabel(color);
    return { text: name ? `${name}·${label}` : label, color };
  }
  return { text: name ? `${name}·${pick.key}` : pick.key };
};

export const CREED_FOOTNOTE = {
  text: "最后一张牌必须是数字牌才算赢。功能牌（+2 / 停 / 转 / 变色 / +4 / 毒 / 洗牌）打完手牌时要再摸 1 张，牌照常生效，但你没赢。",
  aside: "（司夜的「盗」可以放宽这条）",
};

export const CREED: readonly string[] = [
  "回合开始用技能，然后出牌。",
  "被 +2/+4 时先叠或不叠；叠的时候只算你自己那张的加成。",
  "一人一个技能；亮出来才会生效。",
  "神化 = 多几轮出牌；并列 = 一轮里多张。",
];
