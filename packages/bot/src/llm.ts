import type { Action, ClientSnapshot } from "../../engine/src/index.ts";
import { renderTable, type BotOption } from "./table.ts";

/**
 * 模型层：DeepSeek Chat Completions，原生 `fetch`，不引 SDK。
 *
 * 为什么不用 SDK：SDK 自带的重试会按 429 的 `retry-after` 睡满、调用方的 signal 打断不了，
 * 一步棋能拖过看门狗好几轮。这里一次请求、一个 `AbortSignal.timeout`，失败就交给兜底。
 *
 * **不在这里判规则**：合法性由引擎算好（`legalActions` → `buildOptions`），模型只回一个编号。
 */

/** strict 函数调用是 Beta，必须走 `/beta`。 */
export const DEEPSEEK_URL = "https://api.deepseek.com/beta/chat/completions";
const DEFAULT_MODEL = "deepseek-flash";

/**
 * 系统提示。**逐字节冻结**——它是 KV 缓存的前缀，掺进任何会变的东西
 * （时间戳、房间号、场上技能、座位名）就等于每回合全价重算一次。会变的一律进 `renderTable`。
 *
 * 注意这里**没有规则书**：模型只从清单里挑，挑不出清单之外的东西。
 * 所以 04-skills-catalog 与 01-decided-rules 一个字都不必进上下文，这里只讲「怎么打得好」。
 * 只和某个技能有关的要点也不进这里（放在 `renderTable` 那个技能的行上）。
 */
const SYSTEM = `你是 UNO「诸神降临 4.1」牌桌上的一名玩家。

目标：先把手上的牌打完。最后一张必须是数字牌——功能牌打完不算赢。

规则不用你判。服务器已经把「你此刻能做的」逐条列好了，你只能从里面挑一条，
清单之外的任何事都做不到，也不必去想「这样合不合法」。清单里每一条都已经是完整动作
（该定的颜色、该挑的牌都替你定好了），你只需要回答编号。

打法要点：
- 谁手牌少谁危险。只剩 1～2 张的人优先用 +2 / +4 / 停 / 转 压住他，别去压手牌最多的人。
- 变色牌和 +4 是硬通货，前期不要为了跟色就随手丢掉；但也别攥到死——手上打不出去才是真的输。
- 手上哪个色最多，就尽量把跟色维持在那个色上：定色时优先选自己张数最多的那个色。
- 被 +2/+4 叠住时：手上接得住就接（把总张数推给下家），接不住就吃，别指望别人替你挡。
- 技能亮出来就全场都知道了，会被针对；但不亮它完全不生效。有用武之地就亮，别留到牌打完。
- 发动主动技能每回合只有一次机会，用掉就没了。只在这一手确实吃紧时用，顺风局不必动它。

每次只调用一次 play 工具。why 写不超过 20 字的理由，给日志看的。`;

/**
 * 唯一的工具，同样**逐字节冻结**（它在模板里的位置文档没写，保守起见当作前缀的一部分）。
 *
 * 所以 `option` 是 `minimum: 1` 的整数，**不带 maximum、不做成清单的 enum**：那意味着每回合
 * 换一份 schema、前缀每回合作废。合法性改用三道便宜的闸：strict 保证形状、代码查范围、
 * 越界就走确定性兜底。strict 不支持 string 的 maxLength，「20 字」在代码里截。
 */
const TOOL = {
  type: "function",
  function: {
    name: "play",
    description: "从「你此刻能做的」清单里选一条执行。每次决策必须且只能调用一次。",
    strict: true,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["option", "why"],
      properties: {
        option: { type: "integer", minimum: 1, description: "清单里那一条的编号。" },
        why: { type: "string", description: "不超过 20 字的理由，给日志看。" },
      },
    },
  },
} as const;

/** 这四种收尾说明回答不完整或没回答（`tool_calls` / `stop` 都可能是正常收尾，不认它们）。 */
const FAILED_FINISH = ["length", "content_filter", "insufficient_system_resource", "aborted"];

export interface DeepSeekConfig {
  /** 缺席 = 不发请求，直接兜底（本地开发、没配钥匙）。 */
  apiKey?: string;
  /** 环境变量 `BOT_MODEL`；缺席用 deepseek-flash。 */
  model?: string;
  nameOf: (seat: number) => string;
  /** 测试注入用。 */
  fetch?: typeof fetch;
}

/** 选中了哪条；或者为什么没选出来（进日志，调用方据此走兜底）。 */
export type ModelPick = { action: Action; why: string } | { action: null; reason: string };

/** 问模型选哪一条。**任何一种答不上来都不抛**，返回带原因的 `action: null`。 */
export async function askDeepSeek(
  view: ClientSnapshot,
  options: BotOption[],
  budgetMs: number,
  cfg: DeepSeekConfig,
): Promise<ModelPick> {
  const fail = (reason: string): ModelPick => {
    console.error(`bot 座位 ${view.youSeat + 1}：模型没选出来，走兜底（${reason}）`);
    return { action: null, reason };
  };
  // 没得选、没钥匙、没时间：都别空跑一趟
  if (!options.length) return { action: null, reason: "no_options" };
  if (!cfg.apiKey) return { action: null, reason: "no_key" };
  if (budgetMs <= 0) return { action: null, reason: "no_budget" };

  const t0 = Date.now();
  try {
    const res = await (cfg.fetch ?? fetch)(DEEPSEEK_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      // 连读响应体一起限时；超时就兜底，不重试（看门狗会再来）
      signal: AbortSignal.timeout(budgetMs),
      body: JSON.stringify({
        model: cfg.model || DEFAULT_MODEL,
        // 必须显式关：deepseek-flash 默认开思考，而思考模式下指定函数会 400
        thinking: { type: "disabled" },
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: renderTable(view, cfg.nameOf, options) },
        ],
        tools: [TOOL],
        tool_choice: { type: "function", function: { name: "play" } },
        max_tokens: 200,
        stream: false,
        // 不传 user_id：它按 id 隔离 KV 缓存，按房间/座位传等于把缓存切碎
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let message = text.slice(0, 200);
      try {
        message = JSON.parse(text)?.error?.message ?? message;
      } catch { /* 不是 JSON 就记原文 */ }
      return fail(`http ${res.status}: ${message}`);
    }
    const data = await res.json();
    const choice = data?.choices?.[0];
    const u = data?.usage;
    console.log("bot: deepseek", {
      ms: Date.now() - t0,
      hit: u?.prompt_cache_hit_tokens,
      miss: u?.prompt_cache_miss_tokens,
      out: u?.completion_tokens,
      finish: choice?.finish_reason,
    });
    if (FAILED_FINISH.includes(choice?.finish_reason)) return fail(`finish_reason ${choice.finish_reason}`);
    const call = (choice?.message?.tool_calls ?? []).find(
      (c: { function?: { name?: string } }) => c?.function?.name === "play",
    );
    if (!call) return fail("no_tool_call");
    // 文档原话：arguments 不一定是合法 JSON，也可能带 schema 外的参数
    let args: { option?: unknown; why?: unknown };
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      return fail("bad_json");
    }
    const option = args?.option;
    if (typeof option !== "number" || !Number.isInteger(option) || option < 1 || option > options.length)
      return fail(`bad_option ${JSON.stringify(option)} / ${options.length}`);
    const why = Array.from(String(args.why ?? "")).slice(0, 20).join("");
    const picked = options[option - 1];
    console.log(`bot 座位 ${view.youSeat + 1}：${picked.label}`, why);
    return { action: picked.action, why };
  } catch (e) {
    // 超时（TimeoutError）、网络错误、响应体不是 JSON
    return fail(`${(e as Error)?.name ?? "error"}: ${(e as Error)?.message ?? e}`);
  }
}
