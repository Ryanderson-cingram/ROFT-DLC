/**
 * 把「谁的定义声明了改摸牌数」翻译成 `resolveDrawCount` 吃的修正列表。
 *
 * 这里**没有一行是恩惠专属的**：它扫全场**在生效**的子效果（`liveDef`），凡是 `modifies` 含
 * `draw_count` 的子效果，就按它自己声明的 `layer` 逐层产出修正，数值从参数表读。
 * 所以「再来一个改摸牌数的技能」= 改 JSON + 加一行数值，这个文件不动。
 *
 * 摆在 `skills/` 而不是 `actions/`，是因为它依赖定义与参数；`drawCards` 反过来调它，
 * 一个方向，没有环。规则：01-V3（亮出才生效）、01-P9/02 §2（封印）、02 §6 的逐条闸门、02 §7。
 */
import { SKILL_DATA } from "./data.ts";
import { paramsOfEffect } from "./params.ts";
import { liveDef } from "./live.ts";
import { priorityOfEffect, PROCEDURES } from "./primitives/draw-modifier.ts";
import type { SkillData } from "./data.ts";
import type { EffectParams } from "./params.ts";
import type { DrawLayer, SkillEffect } from "./types.ts";
import type { DrawModifier, DrawRequest } from "./primitives/draw-modifier.ts";
import type { Board } from "../types.ts";

export { SKILL_DATA } from "./data.ts";
export type { SkillData } from "./data.ts";

/** 一层修正的形状：`values` 里那个数按层各有各的含义（加减 / 倍率 / 覆盖 / 下限 / 程序参数）。 */
function toModifier(
  layer: DrawLayer,
  source: string,
  n: number | undefined,
  e: SkillEffect,
  seat: number,
): DrawModifier {
  // 计划 §1：数据点名了一层，引擎给不出它的值——静默失效比报错难查得多，宁可炸。
  if (n === undefined) throw new Error(`${source}: 定义声明了 ${layer}，但 values 里没有它的数值`);
  const priority = priorityOfEffect(e);
  const meta = { seat, ...(priority !== undefined ? { priority } : {}) };
  switch (layer) {
    case "L2":
      return { layer, source, delta: n, ...meta };
    case "L3":
      return { layer, source, factor: n, ...meta };
    case "L4":
      // 02 §7：`self` 胜过 `global`；歌声是全场的，时神那支永久樱时雨才是 self
      return { layer, source, scope: e.targeting === "self" ? "self" : "global", value: n, ...meta };
    case "L5":
      return { layer, source, min: n, ...meta };
    case "L6": {
      // L6 不改数字，只改执行方式，所以名字才是它的全部内容（02 §6 的 `procedure`）。
      // 认不出的名字 = 消费者会静默跳过，同上，宁可炸。
      const procedure = e.procedure;
      if (!procedure || !PROCEDURES.has(procedure))
        throw new Error(`${source}: L6 的 procedure「${procedure ?? "缺席"}」引擎没有实现`);
      // 带整张 values（02 §6）：这支程序要几个参数由它自己说，采集器不挑
      return { layer, source, procedure, values: e.values ?? {}, ...meta };
    }
    default:
      // L1 在上面就被跳过了（值由调用方给），L0 从来不是修正——真走到这里就是数据坏了
      throw new Error(`${source}: ${layer} 不是修正层`);
  }
}

/**
 * 这条子效果此刻是否作用于 `req` 这次摸牌。
 * `targeting: "self"` = 只改自己那次摸牌（恩惠救不了别人）。
 * 技能摸牌还要过 06-Q56 那一关：`applies_to` 里的 `skill` 指的是**他人**技能造成的摸牌，
 * 所以发起者就是摸牌者本人（含缺席 = 自己）时不生效——恒心自己弃 1 摸 1 不该被自己的恩惠减掉。
 */
const applies = (e: SkillEffect, holder: number, req: DrawRequest, p: EffectParams) =>
  (e.targeting !== "self" || holder === req.seat) && matchesEvent(p.appliesTo, req);

/**
 * `applies_to` 与这次摸牌事件对不对得上（02 §6）。
 * `skill_others` 是**限定**而不是事件类型：他人技能造成的摸牌才算（06-Q56 给恩惠♥1 的口径）。
 * 从前这条限定写死在采集器里、套在**所有**效果上，于是活泼板的「所有摸牌 +1」
 * 会漏掉自己发动造成的那些——限定归数据之后就没这回事了。
 */
const matchesEvent = (appliesTo: readonly NonNullable<EffectParams["appliesTo"]>[number][] | undefined, req: DrawRequest) =>
  !appliesTo ||
  appliesTo.some((f) =>
    f === "skill_others"
      ? req.kind === "skill" && (req.initiator ?? req.seat) !== req.seat
      : f === req.kind,
  );

export function drawModifiersFor(b: Board, req: DrawRequest, data: SkillData = SKILL_DATA): DrawModifier[] {
  const mods: DrawModifier[] = [];
  b.skills.forEach((_id, seat) => {
    // V3 / 部分标注 / P9 封印 / 选项与 `after_used` 闸门全在 `liveDef` 里：
    // 部分标注的条目（狂欢/伤逝/吟游…只搬了 §7 的 layer）跟着 layer 走只会撞上没有数值的层，所以也挡在那里
    const def = liveDef(b, seat, data);
    if (!def) return;
    for (const e of def.effects ?? []) {
      // `window: turn_end` 的永久摸牌修正（如八门♠8 2b，06-Q73）在回合末落地进 `Board.seatModifiers`，不从技能被动直接生效
      if (e.window === "turn_end") continue;
      // 改数字的（L0–L5，`draw_count`）与只改执行方式的（L6，`draw_procedure`）走同一条采集：
      // 02 §7 的层级机器把两者一起算完，L6 落在 `resolution.procedures` 里交给调用方执行
      if (!e.modifies?.some((m) => m === "draw_count" || m === "draw_procedure") || !e.layer) continue;
      const p = paramsOfEffect(e);
      // 按标记自选张数计价的修正（`behavior: dissent_spend`）不从纯采集器产出：
      // 玩家这次实付了几枚由调用方决定，算好后通过 `drawCards` 的 `mods` 传入（见 `skills/dissent.ts::payDissent`）。
      if (e.behavior === "dissent_spend") continue;
      if (!applies(e, seat, req, p)) continue;
      for (const layer of e.layer) {
        // **L1 不从这里产**。替换层的值可能是掷出来的（伤逝按链上张数掷骰求和），
        // 而这个函数是纯的、拿不到 rng——所以 L1 一律由调用方先算好、走 `drawCards` 的
        // `mods` 参数传进来（见 `skills/damnation.ts` 与 draw-modifier.ts 的顶注）。
        // 跳过而不是报错：定义里标 `layer: [L1]` 是对的，只是它的值不走这条路。
        if (layer === "L1") continue;
        mods.push(toModifier(layer, def.name, p.draw[layer], e, seat));
      }
    }
  });

  // 座位级永久摸牌属性（06-Q73）：独立于技能持有与封印，直接参与 L0–L6 归约
  for (const sm of b.seatModifiers?.[req.seat] ?? []) {
    if (!matchesEvent(sm.appliesTo, req)) continue;
    switch (sm.layer) {
      case "L2":
        mods.push({ layer: "L2", source: sm.source, delta: sm.value, seat: req.seat });
        break;
      case "L3":
        mods.push({ layer: "L3", source: sm.source, factor: sm.value, seat: req.seat });
        break;
      case "L4":
        mods.push({ layer: "L4", source: sm.source, scope: "self", value: sm.value, seat: req.seat });
        break;
      case "L5":
        mods.push({ layer: "L5", source: sm.source, min: sm.value, seat: req.seat });
        break;
    }
  }

  return mods;
}
