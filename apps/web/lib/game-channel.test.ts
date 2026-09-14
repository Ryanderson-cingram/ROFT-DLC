import type { ClientSnapshot } from "@roft/engine";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSnapshot } from "@/test-support/snapshot";

/**
 * AI 看门狗（AI 玩家审计 K7）：有 AI、没打完、`version` 久久不动 → 补一枪 `bot-turn`。
 * **不看该谁动**——那是 `bot-turn` 的事；客户端用 `currentSeat` 猜，窗口与抽 3 选 1 都会漏。
 */

const callEdge = vi.fn();
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  callEdge: (...a: unknown[]) => callEdge(...a),
}));

let served: { version: number; view: ClientSnapshot };
let config: { bots?: boolean };
let bell: (msg: { payload: { roomId: string; version: number; seq: number } }) => void;
const roomsQueries = vi.fn();
vi.mock("./supabase/client", () => ({
  createClient: () => {
    const ch = {
      on: (_t: string, _f: object, cb: typeof bell) => ((bell = cb), ch),
      // 铃铛 200ms 通：轮询随即从 3 秒一格换成 30 秒一格——正是 hasBots 以前要干等的那 30 秒
      subscribe: (cb: (s: string) => void) => (setTimeout(() => cb("SUBSCRIBED"), 200), ch),
    };
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => (roomsQueries(), { data: { version: served.version, config } }),
    };
    return { channel: () => ch, removeChannel: () => {}, from: () => q };
  },
}));

import { useGameChannel } from "./game-channel";

const botTurns = () => callEdge.mock.calls.filter((c) => c[0] === "bot-turn").length;

/** 分段推进：一个大 act 会把中途的 setState（铃铛通了、首个 tick 拿到的 hasBots）压到 act 结束才生效，计时器跟着晚建。 */
async function advance(ms: number) {
  for (let t = 0; t < ms; t += 250) await act(() => vi.advanceTimersByTimeAsync(250));
}

function mount(view: ClientSnapshot) {
  served = { version: 5, view };
  renderHook(() => useGameChannel("room-1"));
}

/** 轮到 1 号座位的 AI，我在 0 号。 */
const botsTurn = () => makeSnapshot({ phase: "turnStart", currentSeat: 1, youSeat: 0, pendingWindow: undefined });

describe("AI 看门狗", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    config = { bots: true };
    callEdge.mockImplementation(async (name: string) =>
      name === "get-snapshot" ? { ok: true, data: served } : { ok: true, data: {} },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    callEdge.mockReset();
    roomsQueries.mockReset();
  });

  it("有 AI、牌桌 8 秒没动：补一枪，下一格之前不再发", async () => {
    mount(botsTurn());
    await advance(7_500);
    expect(botTurns()).toBe(0);
    await advance(1_500);
    expect(botTurns()).toBe(1);
    await advance(6_500);
    expect(botTurns()).toBe(1);
  });

  it("挂上就拿到 hasBots：不等铃铛通了之后 30 秒一格的首轮询", async () => {
    mount(botsTurn());
    await advance(250);
    expect(roomsQueries).toHaveBeenCalled();
    await advance(8_750);
    expect(botTurns()).toBe(1);
  });

  it("我的回合，但 AI 欠 +2 窗口的响应：照样补枪", async () => {
    mount(
      makeSnapshot({
        currentSeat: 0,
        youSeat: 0,
        pendingWindow: { type: "punishStack", actors: [1], deadline: "2099-01-01T00:00:00Z", defaultChoice: "accept" },
      }),
    );
    await advance(9_000);
    expect(botTurns()).toBe(1);
  });

  it("version 变了就重新计时，而且到点就补（不会因为检查周期拖到下下格：8–16 秒 → 8–9 秒）", async () => {
    mount(botsTurn());
    await advance(6_000);
    served = { version: 6, view: { ...botsTurn(), version: 6 } };
    await act(async () => bell({ payload: { roomId: "room-1", version: 6, seq: 1 } }));
    await advance(7_500);
    expect(botTurns()).toBe(0);
    await advance(1_000);
    expect(botTurns()).toBe(1);
  });

  it("纯真人桌（config 里没有 bots）：一枪都不放", async () => {
    config = {};
    mount(botsTurn());
    await advance(60_000);
    expect(botTurns()).toBe(0);
  });

  it("打完了：一枪都不放", async () => {
    mount(makeSnapshot({ phase: "finished", currentSeat: 1, youSeat: 0 }));
    await advance(60_000);
    expect(botTurns()).toBe(0);
  });
});
