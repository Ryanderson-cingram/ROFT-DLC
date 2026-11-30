/**
 * 驱动循环 `runBotTurn`：真引擎 + 内存库。
 *
 * 内存库照着服务端的写路径做（`_shared/apply.ts` + `apply_room_action`）：
 * 幂等预检查 → 在**最新**状态上跑引擎（拒了 400）→ CAS 版本（对不上 409）→ 落账。
 * 认领照 `claim_bot_step` 的语义：同一个 version 只认领一次，新 version 总能认领。
 * 每次提交把时钟推 1.5 秒，好跨过 U7b 那 1 秒补喊宽限。
 *
 * 「AI 被抓」直接记违规，不去问 `reflex` 该不该喊（那是拿被测函数当裁判）：内存桌里
 * 真人从不抓人（只从 `buildOptions` 里挑），补喊在 `nextBotSeat` 里排最前、交回合后下一轮就发，
 * 所以 AI 被抓只可能是 AI 该喊没喊。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAction, projectView, topWindow } from "../../engine/src/index.ts";
import type { Action, GameState, RulePack } from "../../engine/src/index.ts";
import { NOW, card, ctx, lcg, lobby, table } from "../../engine/test/helpers.ts";
import {
  MAX_CHAIN, botKey, buildOptions, fallback, nextBotSeat, reflex, runBotTurn,
  type BotTurnDeps, type CommitOutcome,
} from "../src/index.ts";

const ROOM = "room-1";
const iso = (ms: number) => new Date(ms).toISOString();

function makeRoom(initial: GameState, bots: number[], opts: { seed?: number; hop?: () => Promise<void> } = {}) {
  const rng = lcg(opts.seed ?? 1);
  const hop = opts.hop ?? (async () => {});
  const isBot = (seat: number) => bots.includes(seat);
  const room = {
    state: initial,
    clock: Date.parse(NOW),
    keys: new Set<string>(),
    claimedVersion: -1,
    calls: 0,
    /** 每一次问模型时快照的 version */
    asked: [] as number[],
    /** 每一次提交尝试：`${version}:${seat}:${动作}` */
    attempts: [] as string[],
    violations: [] as string[],
  };

  /** 服务端写路径。人类的动作也走这里（没有幂等键）。 */
  function apply(action: Action, expectedVersion: number, key?: string): CommitOutcome {
    const now = iso(room.clock);
    const before = room.state;
    const r = applyAction(before, action, ctx(rng, now));
    if (r.rejected) return { ok: false, status: 400, reason: r.rejected.reason };
    if (before.version !== expectedVersion) return { ok: false, status: 409 };
    for (const e of r.events) {
      const seat = e.public.seat as number;
      const target = e.public.target as number;
      if (e.type === "unoMiscalled" && isBot(seat)) room.violations.push(`v${before.version} AI 座位 ${seat} 被判虚喊`);
      if (e.type === "unoCaught" && isBot(target)) room.violations.push(`v${before.version} AI 座位 ${target} 被抓漏喊`);
    }
    room.state = r.state;
    if (key) room.keys.add(key);
    room.clock += 1_500;
    return { ok: true, status: 200 };
  }

  const deps: BotTurnDeps = {
    loadState: async () => (await hop(), room.state),
    isBot,
    nameOf: (seat) => `座位${seat + 1}`,
    nowMs: () => room.clock,
    claim: async (version) => {
      await hop();
      if (room.claimedVersion >= version) return null;
      room.claimedVersion = version;
      return ++room.calls;
    },
    commit: async ({ seat, version, action }) => {
      await hop();
      room.attempts.push(`${version}:${seat}:${JSON.stringify(action)}`);
      const key = botKey(ROOM, version, seat);
      if (room.keys.has(key)) return { ok: true, status: 200, idempotent: true };
      return apply(action, version, key);
    },
    askModel: async (view, options) => {
      room.asked.push(view.version);
      await hop();
      return options[Math.floor(rng() * options.length)].action;
    },
    maxCallsPerRoom: Number.POSITIVE_INFINITY,
  };
  return { room, deps, apply, rng };
}

const botViews = (s: GameState, bots: number[]) => bots.map((seat) => ({ seat, view: projectView(s, seat) }));
const owedSeats = (s: GameState) => topWindow(s)?.actors ?? [s.board!.currentSeat];
const started = (seats: number, rulePack: RulePack, seed: number) =>
  applyAction(lobby(seats, rulePack), { type: "startGame", seat: 0 }, ctx(lcg(seed))).state;

/**
 * 反复唤醒直到终局。AI 走完一段就轮到真人（随机挑一条清单，不喊 UNO——好让 AI 去抓）。
 * `wake` 决定一次唤醒怎么跑：单发，或者两条交错。
 */
async function playout(
  seed: number,
  seats: number,
  rulePack: RulePack,
  bots: number[],
  wake: (deps: BotTurnDeps) => Promise<number> = async (d) => (await runBotTurn(d)).acted,
  hop?: () => Promise<void>,
) {
  const { room, deps, apply, rng } = makeRoom(started(seats, rulePack, seed), bots, { seed, hop });
  // 函数而不是直接比较：`wake` 会改 room.state，TS 的窄化看不见
  const over = () => room.state.phase === "finished";
  for (let round = 0; round < 3_000 && !over(); round++) {
    const acted = await wake(deps);
    if (over()) break;
    const next = nextBotSeat(botViews(room.state, bots), iso(room.clock));
    if (next) {
      // 只可能是撞了 MAX_CHAIN：再唤醒一次（看门狗）。一步没走就是卡死
      expect(acted, `seed ${seed} 第 ${round} 轮：AI ${next.seat} 欠着动作，唤醒却一步没走`).toBeGreaterThan(0);
      continue;
    }
    // 没有 AI 该动 ⇒ 欠动作的只能是真人
    const owed = owedSeats(room.state);
    expect(owed.filter((s) => bots.includes(s)), `seed ${seed} 第 ${round} 轮：AI 欠着动作却没被选中`).toEqual([]);
    const options = buildOptions(projectView(room.state, owed[0]));
    expect(options.length, `seed ${seed} 第 ${round} 轮：谁都走不动`).toBeGreaterThan(0);
    const human = options[Math.floor(rng() * options.length)].action;
    expect(apply(human, room.state.version).ok).toBe(true);
  }
  expect(room.state.phase, `seed ${seed}：没打完`).toBe("finished");
  expect(room.violations).toEqual([]);
  return room;
}

/** 开局后第一个要问模型的 AI 状态（base 包，回合开始至少两条可选）。 */
function needsModel() {
  const s = started(3, "base", 7);
  const v = projectView(s, s.board!.currentSeat);
  expect(reflex(v, NOW)).toBeNull();
  expect(buildOptions(v).length).toBeGreaterThan(1);
  return s;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("整局", () => {
  for (const rulePack of ["base", "gods"] as RulePack[])
    for (const seats of [3, 4])
      it(`全 AI 桌 ${rulePack} / ${seats} 人：打完、没有 AI 被判虚喊或被抓漏喊`, async () => {
        const all = Array.from({ length: seats }, (_, i) => i);
        for (let seed = 1; seed <= 3; seed++) await playout(seed * 17 + seats, seats, rulePack, all);
      });

  for (const rulePack of ["base", "gods"] as RulePack[])
    it(`混合桌 ${rulePack}：只有真人欠动作时 AI 不动，真人一动 AI 接着走`, async () => {
      for (let seed = 1; seed <= 3; seed++) {
        await playout(seed * 7, 4, rulePack, [1, 2, 3]);
        await playout(seed * 11, 4, rulePack, [0, 2]);
      }
    });
});

describe("并发唤醒", () => {
  it("两条 runBotTurn 交错跑同一内存库：没有哪个 version 被问两次模型", async () => {
    let n = 0;
    // 随机深度的微任务跳：两条链在每个 await 处交错
    const hop = async () => {
      for (let i = (n++ * 7) % 4; i > 0; i--) await null;
    };
    const both = async (d: BotTurnDeps) => {
      const [a, b] = await Promise.all([runBotTurn(d), runBotTurn(d)]);
      return a.acted + b.acted;
    };
    for (const seed of [3, 5]) {
      const room = await playout(seed, 4, "gods", [0, 1, 2, 3], both, hop);
      expect(room.asked.length).toBeGreaterThan(0);
      expect(new Set(room.asked).size, `seed ${seed}`).toBe(room.asked.length);
    }
  });

  it("提交撞上幂等（别人已经推进了这一步）就收手，不再问模型", async () => {
    const { room, deps } = makeRoom(needsModel(), [0, 1, 2]);
    const commit = vi.fn(async (): Promise<CommitOutcome> => ({ ok: true, status: 200, idempotent: true }));
    const r = await runBotTurn({ ...deps, commit });
    expect(r.acted).toBe(0);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(room.asked).toHaveLength(1);
  });

  it("认领为 null（别的调用正在想这一步）：不问模型、不提交", async () => {
    const { room, deps } = makeRoom(needsModel(), [0, 1, 2]);
    const commit = vi.fn(deps.commit);
    const r = await runBotTurn({ ...deps, claim: async () => null, commit });
    expect(r.acted).toBe(0);
    expect(room.asked).toHaveLength(0);
    expect(commit).not.toHaveBeenCalled();
  });

  it("超过 maxCallsPerRoom：不问模型，按兜底走", async () => {
    const s = needsModel();
    const seat = s.board!.currentSeat;
    const { room, deps } = makeRoom(s, [seat]);
    const commit = vi.fn(deps.commit);
    await runBotTurn({ ...deps, commit, maxCallsPerRoom: 0 });
    expect(room.asked).toHaveLength(0);
    expect(commit.mock.calls[0][0]).toEqual({ seat, version: s.version, action: fallback(projectView(s, seat)) });
  });

  it("maxCallsPerRoom 边界：累计次数等于上限时照问，超过才走兜底", async () => {
    const { room, deps } = makeRoom(needsModel(), [0, 1, 2]);
    await runBotTurn({ ...deps, maxCallsPerRoom: 1 });
    // 第一次认领拿到 1 → 问；之后的认领拿到 2、3… → 兜底
    expect(room.calls).toBeGreaterThanOrEqual(2);
    expect(room.asked).toHaveLength(1);
  });
});

/** 座位 1 打 +2 给座位 2：座位 2 手里有 +2，「叠 / 吃」两条都在，得问模型。 */
function plus2Window() {
  const plus2 = card("R", "+2");
  const s0 = table(
    [[card("G", "1"), card("G", "2")], [plus2, card("R", "5"), card("R", "6")], [card("B", "+2"), card("G", "3"), card("Y", "4")]],
    { playedPile: [card("R", "7")], currentSeat: 1 },
  );
  const s = applyAction(s0, { type: "playCards", seat: 1, cardIds: [plus2.id] }, ctx()).state;
  expect(topWindow(s)?.actors).toEqual([2]);
  expect(reflex(projectView(s, 2), NOW)).toBeNull();
  return s;
}

describe("窗口与抽选", () => {
  it("AI 打 +2 给 AI：同一次唤醒里受害的 AI 就响应了，不等 30 秒超时", async () => {
    const s = plus2Window();
    const { room, deps } = makeRoom(s, [1, 2]);
    const r = await runBotTurn(deps);
    expect(r.acted).toBeGreaterThan(0);
    expect(room.attempts[0]).toMatch(/^\d+:2:\{"type":"respond"/);
    expect(topWindow(room.state)?.actors ?? []).not.toContain(2);
    expect(room.violations).toEqual([]);
  });

  it("抽 3 选 1 里 0 号座位是 AI：一次唤醒三个 AI 全部选完", async () => {
    const s = started(3, "gods", 7);
    expect(topWindow(s)?.windowType).toBe("skillDraft");
    const { room, deps } = makeRoom(s, [0, 1, 2]);
    await runBotTurn(deps);
    expect(topWindow(room.state)?.windowType).not.toBe("skillDraft");
    expect(room.state.board!.skills.every(Boolean)).toBe(true);
  });

  it("混合桌抽选：AI 选完就停，只剩真人欠着", async () => {
    const s = started(3, "gods", 7);
    const { room, deps } = makeRoom(s, [0, 1]);
    await runBotTurn(deps);
    expect(topWindow(room.state)).toMatchObject({ windowType: "skillDraft", actors: [2] });
    expect(nextBotSeat(botViews(room.state, [0, 1]), iso(room.clock))).toBeNull();
  });
});

describe("K5 思考预算接进循环", () => {
  /** +2 窗口，受害的 AI 座位 2；时钟拨到截止前 `left` 毫秒。模型答 null，记下每次问的 version 与预算。 */
  async function nearDeadline(left: number) {
    const s = plus2Window();
    const { room, deps } = makeRoom(s, [2]);
    room.clock = Date.parse(topWindow(s)!.deadline) - left;
    const asked: [number, number][] = [];
    await runBotTurn({ ...deps, askModel: async (v, _o, ms) => (asked.push([v.version, ms]), null) });
    return { s, room, atWindow: asked.filter(([version]) => version === s.version).map(([, ms]) => ms) };
  }

  it("截止前 3 秒：不问模型，提交的是兜底（窗口默认项）", async () => {
    const { s, room, atWindow } = await nearDeadline(3_000);
    expect(atWindow).toEqual([]);
    expect(room.attempts[0]).toBe(`${s.version}:2:${JSON.stringify(fallback(projectView(s, 2)))}`);
  });

  it("截止前 5 秒：模型拿到的预算是 5 − 2 秒落库余量 = 3 秒", async () => {
    const { atWindow } = await nearDeadline(5_000);
    expect(atWindow).toEqual([3_000]);
  });
});

describe("U6 补喊", () => {
  it("洗牌①打到剩 1 张、取消窗口挂着：回合内不喊，重分后交回合不被判虚喊", async () => {
    const sh = card(null, "shuffle");
    const s0 = table(
      [[sh, card("R", "5")], [card(null, "shuffle"), card("B", "5"), card("B", "6")], [card("Y", "5"), card("Y", "6"), card("Y", "7")]],
      { playedPile: [card("R", "7")], rulePack: "gods", drawPile: [card("G", "1"), card("G", "2"), card("G", "3"), card("G", "4")] },
    );
    const s = applyAction(
      s0, { type: "playCards", seat: 0, cardIds: [sh.id], chosenColor: "R", mode: "shuffle" }, ctx(lcg(7)),
    ).state;
    expect(topWindow(s)?.windowType).toBe("shuffleCancel");
    expect(s.board!.hands[0]).toHaveLength(1);
    const { room, deps } = makeRoom(s, [0, 1]);
    // 座位 1 放过这次洗牌（窗口默认项，也是超时会走的那条）
    const askModel: BotTurnDeps["askModel"] = async (_v, options) =>
      (options.find((o) => o.action.type === "respond" && o.action.choice === "pass") ?? options[0]).action;
    await runBotTurn({ ...deps, askModel });
    expect(topWindow(room.state)?.windowType).not.toBe("shuffleCancel");
    expect(room.attempts.some((a) => a.includes('"callUno","seat":0') && a.startsWith(`${s.version}:`))).toBe(false);
    expect(room.violations).toEqual([]);
  });
});

describe("被拒之后", () => {
  it("反射层的抓漏喊被引擎拒（400）：换一条走下去，同一版本的同一条不再提交第二次", async () => {
    // 座位 1 是真人，1 张没喊；AI 座位 0 不欠动作、AI 座位 2 欠回合——两个 AI 的反射都是抓
    const s = table(
      [[card("R", "3"), card("R", "4")], [card("R", "5")], [card("R", "6"), card("R", "8"), card("B", "2")]],
      { playedPile: [card("R", "7")], currentSeat: 2 },
    );
    const { room, deps } = makeRoom(s, [0, 2]);
    expect(nextBotSeat(botViews(s, [0, 2]), NOW)?.view.legalActions).toContainEqual({ type: "catchUno", seat: 0, target: 1 });
    // 模拟「legalActions 给了、引擎却拒」（牌堆枯竭时的 deck_empty 就是这一类）
    const commit: BotTurnDeps["commit"] = async (req) =>
      req.action.type === "catchUno"
        ? (room.attempts.push(`${req.version}:${req.seat}:${JSON.stringify(req.action)}`), { ok: false, status: 400, reason: "deck_empty" })
        : deps.commit(req);
    const r = await runBotTurn({ ...deps, commit });
    expect(r.acted).toBeGreaterThan(0);
    expect(room.state.version).toBeGreaterThan(s.version);
    expect(new Set(room.attempts).size).toBe(room.attempts.length);
  });

  it("兜底给的那条被拒（400）：同一版本不再提交第二次，换一条走下去", async () => {
    const s = needsModel();
    const seat = s.board!.currentSeat;
    const view = projectView(s, seat);
    // 剔掉一条之后还剩 ≥2 条，才轮得到兜底再挑一次（只剩 1 条会被反射层直接拿走）
    expect(buildOptions(view).length).toBeGreaterThanOrEqual(3);
    const refuse = JSON.stringify(fallback(view));
    const { room, deps } = makeRoom(s, [seat]);
    const commit: BotTurnDeps["commit"] = async (req) =>
      JSON.stringify(req.action) === refuse
        ? (room.attempts.push(`${req.version}:${req.seat}:${refuse}`), { ok: false, status: 400, reason: "x" })
        : deps.commit(req);
    const r = await runBotTurn({ ...deps, commit, maxCallsPerRoom: 0 });
    expect(room.attempts[0]).toBe(`${s.version}:${seat}:${refuse}`);
    expect(r.acted).toBeGreaterThan(0);
    expect(new Set(room.attempts).size).toBe(room.attempts.length);
  });

  it("模型选的那条被拒（400）：同一版本不再问第二次模型（认领只计了一次），改走兜底", async () => {
    const s = needsModel();
    const seat = s.board!.currentSeat;
    const { room, deps } = makeRoom(s, [seat]);
    const askedAt: number[] = [];
    let refuseOnce = true;
    const askModel: BotTurnDeps["askModel"] = async (v, options) => (askedAt.push(v.version), options[0].action);
    const commit: BotTurnDeps["commit"] = async (req) => {
      if (refuseOnce && req.version === s.version) {
        refuseOnce = false;
        return { ok: false, status: 400, reason: "x" };
      }
      return deps.commit(req);
    };
    const r = await runBotTurn({ ...deps, askModel, commit });
    expect(askedAt.filter((v) => v === s.version)).toHaveLength(1);
    expect(r.acted).toBeGreaterThan(0);
    expect(room.state.version).toBeGreaterThan(s.version);
  });

  it("反射层给的唯一一条被拒：只提交一次就收手", async () => {
    // 座位 0 无牌可出、还没摸：清单只有「摸一张」；人人 2 张，没有 UNO 那两条
    const s = table(
      [[card("B", "9"), card("G", "5")], [card("Y", "3"), card("Y", "5")], [card("Y", "4"), card("Y", "6")]],
      { playedPile: [card("R", "7")] },
    );
    expect(reflex(projectView(s, 0), NOW)).toEqual({ type: "drawCard", seat: 0 });
    const { deps } = makeRoom(s, [0]);
    const commit = vi.fn(async (): Promise<CommitOutcome> => ({ ok: false, status: 400, reason: "x" }));
    const r = await runBotTurn({ ...deps, commit });
    expect(r.acted).toBe(0);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("409：别人抢先推进了，收手", async () => {
    const s = started(3, "gods", 7);
    const { deps } = makeRoom(s, [0, 1, 2]);
    const commit = vi.fn(async (): Promise<CommitOutcome> => ({ ok: false, status: 409 }));
    const r = await runBotTurn({ ...deps, commit });
    expect(r.acted).toBe(0);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

describe("MAX_CHAIN", () => {
  it("补喊不占链长：第 MAX_CHAIN 步把 AI 打到 1 张，同一次唤醒里照样补喊", async () => {
    // 4 个 AI 全是能跟的红色数字牌，模型总是出牌：座位 3 在第 4、8、12 步各出一张，第 12 步剩 1 张
    const reds = (n: number) => Array.from({ length: n }, (_, i) => card("R", String((i % 9) + 1) as "1"));
    const s = table([reds(10), reds(10), reds(10), reds(4)], { playedPile: [card("R", "7")] });
    const { room, deps } = makeRoom(s, [0, 1, 2, 3]);
    const askModel: BotTurnDeps["askModel"] = async (_v, options) =>
      options.find((o) => o.action.type === "playCards")!.action;
    await runBotTurn({ ...deps, askModel });
    const plays = room.attempts.filter((a) => a.includes('"playCards"'));
    expect(plays).toHaveLength(MAX_CHAIN);
    expect(room.state.board!.hands[3]).toHaveLength(1);
    expect(room.state.board!.saidUno[3]).toBe(true);
    // 补喊之后链已走满，不再替座位 0 出牌
    expect(room.attempts.at(-1)).toContain('"callUno","seat":3');
  });
});
