/**
 * DeepSeek 客户端：请求长什么样、哪些回答算没答上来。`fetch` 全部是假的，不出网。
 *
 * 失败路径一律断言「给了 `action: null` 和原因」——调用方拿 null 走兜底，牌桌不等模型。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAction, projectView } from "../../engine/src/index.ts";
import { ctx, lcg, lobby } from "../../engine/test/helpers.ts";
import { DEEPSEEK_URL, askDeepSeek, buildOptions } from "../src/index.ts";

const nameOf = (seat: number) => `座位${seat + 1}`;
const KEY = "sk-test";

/** 开局后第一个有得选的座位（base 包没有抽选，回合开始至少「出牌 / 摸牌」两条）。 */
function decision() {
  const s = applyAction(lobby(3), { type: "startGame", seat: 0 }, ctx(lcg(7))).state;
  const view = projectView(s, s.board!.currentSeat);
  const options = buildOptions(view);
  expect(options.length).toBeGreaterThanOrEqual(2);
  return { view, options };
}

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const completion = (args: string, extra: { finish?: string; name?: string } = {}) =>
  reply({
    choices: [{
      finish_reason: extra.finish ?? "tool_calls",
      message: {
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: extra.name ?? "play", arguments: args } }],
      },
    }],
    usage: { prompt_cache_hit_tokens: 900, prompt_cache_miss_tokens: 300, completion_tokens: 20 },
  });

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Promise<Response> | Response) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { calls, fetch: fn as unknown as typeof fetch };
}

const ask = (f: typeof fetch, budgetMs = 5_000, apiKey?: string) => {
  const { view, options } = decision();
  return askDeepSeek(view, options, budgetMs, { apiKey, model: "deepseek-flash", nameOf, fetch: f }).then((r) => ({
    r,
    options,
  }));
};

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("成功路径", () => {
  it("按编号取回清单里的那条动作，理由截到 20 字", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 2, why: "一二三四五六七八九十一二三四五六七八九十多出来的" })));
    const { r, options } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: options[1].action, why: "一二三四五六七八九十一二三四五六七八九十" });
  });

  it("编号取到清单最后一条（option = 清单长度）也照收", async () => {
    const { options } = decision();
    const f = fakeFetch(() => completion(JSON.stringify({ option: options.length, why: "" })));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r.action).toEqual(options.at(-1)!.action);
  });

  it("日志里记下缓存命中 / 未命中 / 输出 token", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" })));
    await ask(f.fetch, 5_000, KEY);
    expect(console.log).toHaveBeenCalledWith("bot: deepseek", expect.objectContaining({ hit: 900, miss: 300, out: 20 }));
  });

  it("finish_reason 是 stop 也照收：以 tool_calls 里有没有合法的 play 为准", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "稳" }), { finish: "stop" }));
    const { r, options } = await ask(f.fetch, 5_000, KEY);
    expect(r.action).toEqual(options[0].action);
  });

  it("请求体：/beta、Bearer、关思考、指定 play、不带 user_id", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" })));
    await ask(f.fetch, 5_000, KEY);
    expect(f.calls).toHaveLength(1);
    const { url, init } = f.calls[0];
    expect(url).toBe("https://api.deepseek.com/beta/chat/completions");
    expect(url).toBe(DEEPSEEK_URL);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      tool_choice: { type: "function", function: { name: "play" } },
      max_tokens: 200,
      stream: false,
    });
    expect(body).not.toHaveProperty("user_id");
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
    // K9：不说「和真人打」、不教「优先出大数」
    expect(body.messages[0].content).not.toMatch(/真人|优先出大数/);
    expect(body.messages[1].content).toContain("你此刻能做的");
    const tool = body.tools[0];
    expect(tool).toMatchObject({ type: "function", function: { name: "play", strict: true } });
    expect(tool.function.parameters).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["option", "why"],
      properties: {
        option: { type: "integer", minimum: 1, description: expect.any(String) },
        why: { type: "string", description: expect.any(String) },
      },
    });
  });

  it("系统提示与工具逐字节冻结：换一张牌桌、换清单长度，前缀字节不变", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" })));
    const { view, options } = decision();
    await askDeepSeek(view, options, 5_000, { apiKey: "k", nameOf, fetch: f.fetch });
    const other = applyAction(lobby(4, "gods"), { type: "startGame", seat: 0 }, ctx(lcg(99))).state;
    const otherView = projectView(other, 1);
    const otherOptions = buildOptions(otherView).slice(0, 1);
    expect(otherOptions.length).not.toBe(options.length);
    await askDeepSeek(otherView, otherOptions, 5_000, { apiKey: "k", nameOf, fetch: f.fetch });

    const [a, b] = f.calls.map((c) => JSON.parse(String(c.init.body)));
    expect(a.messages[1].content).not.toBe(b.messages[1].content);
    expect(JSON.stringify(a.messages[0])).toBe(JSON.stringify(b.messages[0]));
    expect(JSON.stringify(a.tools)).toBe(JSON.stringify(b.tools));
    expect(JSON.stringify(a.tool_choice)).toBe(JSON.stringify(b.tool_choice));
    expect(JSON.stringify(a.thinking)).toBe(JSON.stringify(b.thinking));
  });

  it("没传模型名用 deepseek-flash", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" })));
    const { view, options } = decision();
    await askDeepSeek(view, options, 5_000, { apiKey: "k", nameOf, fetch: f.fetch });
    expect(JSON.parse(String(f.calls[0].init.body)).model).toBe("deepseek-flash");
  });
});

describe("不发请求", () => {
  it("没有钥匙", async () => {
    const f = fakeFetch(() => completion("{}"));
    const { r } = await ask(f.fetch, 5_000);
    expect(r).toEqual({ action: null, reason: "no_key" });
    expect(f.calls).toHaveLength(0);
  });

  it("清单是空的", async () => {
    const f = fakeFetch(() => completion("{}"));
    const { view } = decision();
    const r = await askDeepSeek(view, [], 5_000, { apiKey: KEY, nameOf, fetch: f.fetch });
    expect(r).toEqual({ action: null, reason: "no_options" });
    expect(f.calls).toHaveLength(0);
  });

  it("预算为 0", async () => {
    const f = fakeFetch(() => completion("{}"));
    const { r } = await ask(f.fetch, 0, KEY);
    expect(r).toEqual({ action: null, reason: "no_budget" });
    expect(f.calls).toHaveLength(0);
  });
});

describe("失败一律 null + 原因", () => {
  it.each([400, 401, 402, 422, 429, 500, 503])("HTTP %i：记状态码与响应里的 message", async (status) => {
    const f = fakeFetch(() => reply({ error: { message: `boom-${status}`, type: "x" } }, status));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r.action).toBeNull();
    expect(r).toHaveProperty("reason", `http ${status}: boom-${status}`);
  });

  it("响应体不是 JSON 时记原文", async () => {
    const f = fakeFetch(() => new Response("upstream sad", { status: 503 }));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: null, reason: "http 503: upstream sad" });
  });

  it("超时：按预算 abort，不等服务器", async () => {
    const f = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    );
    const t0 = Date.now();
    const { r } = await ask(f.fetch, 50, KEY);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.action).toBeNull();
    expect((r as { reason: string }).reason).toMatch(/TimeoutError/);
  });

  it("网络错误（fetch 抛 TypeError）", async () => {
    const f = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: null, reason: "TypeError: fetch failed" });
  });

  it("200 但响应体不是 JSON", async () => {
    const f = fakeFetch(() => new Response("<html>gateway</html>", { status: 200 }));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r.action).toBeNull();
    expect((r as { reason: string }).reason).toMatch(/^SyntaxError/);
  });

  it.each(["length", "content_filter", "insufficient_system_resource", "aborted"])(
    "finish_reason %s",
    async (finish) => {
      const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" }), { finish }));
      const { r } = await ask(f.fetch, 5_000, KEY);
      expect(r).toEqual({ action: null, reason: `finish_reason ${finish}` });
    },
  );

  it("没有 tool_calls", async () => {
    const f = fakeFetch(() => reply({ choices: [{ finish_reason: "stop", message: { content: "我选 1" } }] }));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: null, reason: "no_tool_call" });
  });

  it("tool_calls 里只有别的函数名", async () => {
    const f = fakeFetch(() => completion(JSON.stringify({ option: 1, why: "" }), { name: "other" }));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: null, reason: "no_tool_call" });
  });

  it("arguments 不是合法 JSON", async () => {
    const f = fakeFetch(() => completion('{"option": 1, "why": '));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r).toEqual({ action: null, reason: "bad_json" });
  });

  it.each([
    ["0", () => 0],
    ["n+1", (n: number) => n + 1],
    ["1.5", () => 1.5],
    ['字符串 "3"', () => "3"],
  ])("option 为 %s", async (_name, pick) => {
    const { options } = decision();
    const f = fakeFetch(() => completion(JSON.stringify({ option: pick(options.length), why: "" })));
    const { r } = await ask(f.fetch, 5_000, KEY);
    expect(r.action).toBeNull();
    expect((r as { reason: string }).reason).toMatch(/^bad_option/);
  });
});
