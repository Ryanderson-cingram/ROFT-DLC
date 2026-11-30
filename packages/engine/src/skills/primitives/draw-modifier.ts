/**
 * 摸牌数结算层级（原语 `drawModifier`）。规格：02-methodology.md §7 的 L0–L6。
 *
 * 同一次摸牌可被多个来源修改。**任何摸牌事件按固定层级结算一次**，不做技能间 ad-hoc
 * 排序（spec §8 明令禁止）。同层冲突（多条 L1 或多条 L4）按确定性优先级仲裁：
 * `priority DESC → scope (self > global) → APNAP 行动顺位距离（从 currentSeat 起按 direction）`。
 *
 * 掷骰之类的随机在**组装修正之前**由调用方用注入的 rng 做完，落到 L1 的 `value` 上，
 * 所以本函数是纯的，没有随机源。
 */

/** L0 定型的前半：事件类型。惩罚 = 仅因 +2/+4 的摸牌（01-P1）。 */
export type DrawEventKind = "punish" | "skill" | "rule";

/**
 * `applies_to` 的取值（02 §6）：事件类型，外加一个**限定**——
 * `skill_others` = 他人技能造成的摸牌（06-Q56 给恩惠♥1 的口径）。
 * 那条限定是恩惠**自己的卡面文字**，不是通则：活泼板的「所有摸牌 +1」就不分你我。
 */
export type DrawEventFilter = DrawEventKind | "skill_others";

/**
 * 这次摸牌**为什么**发生。`kind` 分不出来的那几种规则摸牌才要写它——
 * 01-S17b（神授♥5「一定要摸」的五种情形）里的 ②打出毒 / ④末牌非数字的补摸 /
 * ⑤UNO 罚摸，三者都是 `kind: "rule"`，光看 kind 认不出。缺席 = 普通规则摸牌（U1 那张）。
 */
export type DrawReason = "poison" | "lastCard" | "unoPenalty";

/**
 * 技能/效果冲突优先级分级基准（02-methodology §6）：
 * - `low (-10)`：显式延后/兜底效果（低于默认）
 * - `normal (0)`：默认优先级（省略或 `false`）
 * - `elevated (1)`：轻度优先（向后兼容旧布尔写法 `priority: true`）
 * - `high (10)`：常规高优技能效果（覆盖同层/同事件普通技能）
 * - `override (50)`：强干预/封印级高优效果（如「优先其他技能」级别）
 * - `absolute (100)`：神格/元规则级绝对优先
 *
 * 与 `scripts/gen-skill-defs.ts::PRIORITY_TIERS` 双向同步（由 `skill-defs.test.ts` 守门）。
 */
export const PRIORITY_TIERS = {
  low: -10,
  normal: 0,
  elevated: 1,
  high: 10,
  override: 50,
  absolute: 100,
} as const;

export type PriorityTier = keyof typeof PRIORITY_TIERS;

/** 同层冲突仲裁元数据：消费 `SkillEffect.priority` 与来源座位号。 */
export interface DrawModifierMeta {
  /** 冲突优先级（数值越大越优先；见 `PRIORITY_TIERS`，`true` → 1，默认 0）。 */
  priority?: number;
  /** 来源技能持有者座位（用于 APNAP 行动顺位决胜）。 */
  seat?: number;
}

export type DrawModifier =
  /** L1 替换：整体改写计算（伤逝按张数掷骰）。值由调用方先算好。 */
  | ({ layer: "L1"; source: string; value: number; scope?: "self" | "global" } & DrawModifierMeta)
  /** L2 加减：同层全部累加。 */
  | ({ layer: "L2"; source: string; delta: number } & DrawModifierMeta)
  /** L3 倍率。 */
  | ({ layer: "L3"; source: string; factor: number } & DrawModifierMeta)
  /** L4 覆盖：恒定值/归零。`self` = 作用于受罚者自身，冲突时胜过 `global`。 */
  | ({ layer: "L4"; source: string; scope: "self" | "global"; value: number } & DrawModifierMeta)
  /** L5 钳制：效果自带下限（恩惠「至少 1」）；下限不得高于 L0 基数。 */
  | ({ layer: "L5"; source: string; min: number } & DrawModifierMeta)
  /**
   * L6 后置程序：不改数字，只改执行方式（忍戒摸后弃、近卫交牌、染手改来源…）。
   * `values` 是这条效果**整张**数值表（02 §6）：忍戒读 `L6`（多摸上限），
   * 近卫读 `L6`（门槛）+ `give`（每段交几张）。一个数装不下第二支程序，所以带的是整张表。
   */
  | ({ layer: "L6"; source: string; procedure: string; values: Readonly<Record<string, number>> } & DrawModifierMeta);

export type DrawProcedure = Extract<DrawModifier, { layer: "L6" }>;

/** 忍戒♠J：按最终值 N 多摸 min(N, 上限) 张，再弃等量（02 §7 L6 / 04 ♠J）。 */
export const DRAW_THEN_DISCARD = "draw_then_discard";
/** 近卫♥6：受 ≥ 门槛的惩罚时，每张 +2/+4 可交 1 张手牌给链首（02 §7 L6 / 04 ♥6 / 01-P12）。 */
export const HAND_OVER = "hand_over";
/**
 * 引擎**真的会执行**的后置程序名。数据（04 的 `procedure`）点了这里没有的名字就抛——
 * L6 的消费者是按名字分派的，认不出的名字会静默什么都不做，那正是本项目最想堵的病。
 */
export const PROCEDURES: ReadonlySet<string> = new Set([DRAW_THEN_DISCARD, HAND_OVER]);

export interface DrawRequest {
  kind: DrawEventKind;
  /**
   * 谁在摸这张牌。修正的采集是**按摸牌者**做的（恩惠 `targeting: self` 只改自己那次摸牌，
   * L4 的 `scope: "self"` 同理），所以摸牌者是这个事件的一部分，不是调用方的私事——
   * 放在请求里，任何摸牌路径都绕不开它。
   */
  seat: number;
  /**
   * L0 基础值。惩罚事件传的必须是**链上各段贡献的加总**（01-P11「先加总各段贡献再套用」），
   * 而各段「只作用于自己打出的那一张」的修正在**进链时**就已经计入该段贡献（01-P6）——
   * 所以这里绝不能再加一遍。`PunishChain.total` 正是那个加总。
   */
  base: number;
  /**
   * 是**谁的技能**造成了这次摸牌（技能持有者的座位）。恩惠的原文是「因惩罚或**他人**技能的摸牌」，
   * 06-Q56 裁定「他人」= 发起者不是摸牌者本人，所以引擎必须能分出这一笔账。
   * 缺席视为「自己造成的」（恒心那种自摸自受的路径不必改调用）。
   */
  initiator?: number;
  /** 见 `DrawReason`。只有 01-S17b 点名的那几种规则摸牌需要写。 */
  reason?: DrawReason;
}

/** 同层冲突仲裁上下文（APNAP 行动顺位）。 */
export interface DrawArbitrationContext {
  /** 当前行动者座位（APNAP 起点，缺席时回退到 `req.seat`）。 */
  currentSeat: number;
  /** 行动方向（默认 `1` 顺时针）。 */
  direction?: 1 | -1;
  /** 玩家总数（用于环形距离取模；缺席时自动取已知最大座位号 + 1）。 */
  seatCount?: number;
}

export interface DrawResolution {
  count: number;
  /** L6：调用方拿去改执行方式，不影响 count。 */
  procedures: DrawProcedure[];
  /** L1 命中时是谁替换的，供事件与调试；没命中则 undefined。 */
  replacedBy?: string;
}

/** 把 `SkillEffect.priority` 归一化为数值优先级：`true` → `PRIORITY_TIERS.elevated` (1)，数字透传，`false`/缺席 → undefined。 */
export function priorityOfEffect(e: { priority?: boolean | number | null }): number | undefined {
  if (typeof e.priority === "number") return e.priority;
  return e.priority === true ? PRIORITY_TIERS.elevated : undefined;
}

/** 计算 `seat` 相对 `currentSeat` 沿 `direction` 的 APNAP 顺位距离（0 = 当前行动者最先）。 */
export function apnapDistance(
  seat: number,
  currentSeat: number,
  direction: 1 | -1 = 1,
  seatCount = Math.max(seat, currentSeat) + 1,
): number {
  const n = Math.max(seatCount, seat + 1, currentSeat + 1);
  return ((((seat - currentSeat) * direction) % n) + n) % n;
}

const scopeRank = (m: { scope?: "self" | "global" }): number => (m.scope === "self" ? 1 : 0);

/**
 * 同层修正仲裁比较器（返回值 < 0 表示 `a` 胜过 `b`）：
 * 1. `priority DESC`（高优先级优先）
 * 2. `scope`: `self` > `global`
 * 3. APNAP 行动顺位距离 `ASC`（从 `currentSeat` 起沿 `direction` 更近者优先；无 `seat` 者排后）
 */
export function compareModifiers(
  a: { priority?: number; scope?: "self" | "global"; seat?: number },
  b: { priority?: number; scope?: "self" | "global"; seat?: number },
  currentSeat: number,
  direction: 1 | -1 = 1,
  seatCount = 0,
): number {
  const priorityDiff = (b.priority ?? 0) - (a.priority ?? 0);
  if (priorityDiff !== 0) return priorityDiff;
  const scopeDiff = scopeRank(b) - scopeRank(a);
  if (scopeDiff !== 0) return scopeDiff;
  const distA = a.seat === undefined ? Number.POSITIVE_INFINITY : apnapDistance(a.seat, currentSeat, direction, seatCount);
  const distB = b.seat === undefined ? Number.POSITIVE_INFINITY : apnapDistance(b.seat, currentSeat, direction, seatCount);
  return distA - distB;
}

const pick = <L extends DrawModifier["layer"]>(mods: readonly DrawModifier[], layer: L) =>
  mods.filter((m): m is Extract<DrawModifier, { layer: L }> => m.layer === layer);

export function resolveDrawCount(
  req: DrawRequest,
  mods: readonly DrawModifier[] = [],
  arbitration?: DrawArbitrationContext,
): DrawResolution {
  const currentSeat = arbitration?.currentSeat ?? req.seat;
  const direction = arbitration?.direction ?? 1;
  const maxSeat = mods.reduce((m, x) => (x.seat !== undefined ? Math.max(m, x.seat) : m), Math.max(req.seat, currentSeat));
  const seatCount = arbitration?.seatCount ?? maxSeat + 1;
  const sortLayer = <T extends { priority?: number; scope?: "self" | "global"; seat?: number }>(items: T[]): T[] =>
    items.length <= 1
      ? items
      : items.slice().sort((a, b) => compareModifiers(a, b, currentSeat, direction, seatCount));

  // L1 替换：冲突时按 priority DESC → scope (self > global) → APNAP 顺位决胜
  const [replacement] = sortLayer(pick(mods, "L1"));
  let v: number;

  if (replacement) {
    // L1 命中 → 直接得最终值，跳过 L2/L3/L4（伤逝原文「不受其他技能影响」），但仍走 L5
    v = replacement.value;
  } else {
    // L2 加减：同层全部累加，故与顺序无关
    v = req.base + pick(mods, "L2").reduce((sum, m) => sum + m.delta, 0);
    // L3 倍率
    v = pick(mods, "L3").reduce((x, m) => x * m.factor, v);
    // L4 覆盖：按 priority DESC → scope (self > global) → APNAP 顺位决胜
    const [override] = sortLayer(pick(mods, "L4"));
    if (override) v = override.value;
  }

  // L5 钳制：效果自带下限，再兜全局最终值 ≥ 0。
  // 2026-07-31 裁定：下限**不得高于 L0 基数**——它是减免的地板，不是无中生有的保底。
  // 强袭掷 0 时惩罚基数就是 0，亮着恩惠的人不该反而摸 1 张（基数 ≤ 下限时不抬）。
  const count = Math.max(0, ...pick(mods, "L5").map((m) => Math.min(m.min, req.base)), v);

  return {
    count,
    procedures: sortLayer(pick(mods, "L6")),
    ...(replacement && { replacedBy: replacement.source }),
  };
}
