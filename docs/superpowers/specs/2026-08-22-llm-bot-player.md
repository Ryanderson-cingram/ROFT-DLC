# 大模型玩家（LLM Bot Player）

> 2026-08-22。让大模型坐进空座位当玩家。
>
> **核心结论：这件事比看上去便宜得多，因为规则不用进提示词。**
> 引擎已经替每个座位算好了 `legalActions`（`packages/engine/src/index.ts:239`），
> 也已经把「这个座位该看见什么」投影成了 `ClientSnapshot`。
> 所以 AI 玩家不是一个「懂 UNO 规则的智能体」，而是**一个无头客户端**：
> 它拿到跟人类一模一样的快照，从一张已经算好的合法动作清单里挑一条。
>
> 因此：
> - 提示词里**不放规则书**（52KB 的 04-skills-catalog 一个字都不进），只放**打法要点**；
> - **只有一个工具，且没有任何「读牌桌」的工具**——状态是推过去的，不是查出来的；
> - 一半以上的回合**根本不调模型**（唯一合法动作 / 抓漏喊 / 补喊都是代码反射）；
> - 静态前缀（工具 + 系统提示）逐字节冻结，吃 DeepSeek 自动的上下文硬盘缓存；动态快照只进 user 消息。
>
> 模型：**DeepSeek `deepseek-flash`**（V4.1-Flash），`/beta` 端点 + strict 函数调用，**非思考模式**。
> 估算：三个 bot 陪打一局 ≈ **$0.007**（高峰价、缓存暖机后；闲时减半，§6）。
>
> 2026-09-13 起由 Anthropic 迁到 DeepSeek，并按 AI 玩家审计修了一轮，逐条见 §15。

---

## 1. 真相已经在快照里：不用新增任何投影

三条既有事实决定了整个设计：

```ts
// packages/engine/src/types.ts — ClientSnapshot
yourHand: Card[];            // 只有自己的手牌
players: SnapshotPlayer[];   // 别人只剩 handCount / marks / statuses / 已亮技能
legalActions: Action[];      // 引擎算好的、此刻**全部**合法动作
```

1. **隐私已经是结构性保证**。`projectView` 是唯一入口，`test/edge/snapshot-privacy.test.ts` 已经守着。
   → **铁律：bot 模块的公开 API 只接受 `ClientSnapshot`，永不接受 `GameState`。**
   做到这一条，「AI 偷看别人手牌」在类型层面就不可能，不需要为 bot 再写一遍隐私测试。
2. **合法性已经是服务端算好的**。客户端「零规则」这条约束（spec §4.4）对 bot 同样成立——
   bot 不判规则，它只在 `legalActions` 里挑。
3. **能力位已经投影**。`canPlayMultiple` / `wildColorLock` / `marksCap` 这些
   「`legalActions` 表达不了」的东西快照里都有，渲染清单时直接读。

一句话：**规则归引擎，提示词只负责「怎么打得好」。** 这是全篇最大的省钱杠杆。

---

## 2. 工具面设计（tool use）

### 2.1 不给读工具，一个都不给

直觉上会想给 AI 一组 `get_hand()` / `get_discard_pile()` / `get_skill(id)`。**不要。**

每一次 tool call 是一次**完整的额外请求**：整个前缀重新计费一遍，再加一轮网络延迟。
而牌桌的全部公开信息压缩成文本只有 **300–400 token**。
「查一次手牌」的成本 > 「每回合都把手牌带上」的成本。

技能说明同理：一局最多 4 个技能在场，每个玩家版一句话（`apps/web/lib/skills.ts` 的 `l0`，约 30 字），
四条加起来 ~200 token，每回合跟着牌桌带上就是了（放在各人那一行后面，不进系统提示，§14）。
给一个 `lookup_skill` 工具反而更贵。

> 行业惯例一致：TextArena / GTBench / Game Reasoning Arena / 多人 UNO 那篇论文，
> 无一例外是「把状态和合法动作一起塞进提示词，模型只输出一个选择」。
> 没有一个主流游戏 agent 框架给模型「查询牌桌」的工具。

### 2.2 唯一的工具：`play`

以 `packages/bot/src/llm.ts::TOOL` 为准（DeepSeek Chat Completions 的函数格式）：

```jsonc
{
  "type": "function",
  "function": {
    "name": "play",
    "description": "从「你此刻能做的」清单里选一条执行。每次决策必须且只能调用一次。",
    "strict": true,
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "required": ["option", "why"],
      "properties": {
        "option": { "type": "integer", "minimum": 1, "description": "清单里那一条的编号。" },
        "why":    { "type": "string", "description": "不超过 20 字的理由，给日志看。" }
      }
    }
  }
}
```

两个字段，就这些。请求里 `tool_choice` 指定 `play`、`thinking: { type: "disabled" }`（§5）。

- **`option` 是整数，不是 enum，也不带 `maximum`**——理由见 §2.3，这是缓存决定的，不是随手写的。
- **`why`** 不是给玩家看的（先不做「AI 碎碎念」UI），是**给日志的**：
  调不好棋的时候，没有这一行就只能靠猜。strict 不支持 string 的 `maxLength`，「20 字」在代码里截。
- 原设计还有 `cards` / `declared` 两个条件字段（摸 N 弃 N、近卫交牌、影歌宣言……），落地时删了，
  改由 `table.ts` 确定性代填（§14）。DeepSeek 的 strict 本来也表达不了「选中某条时才给」：
  它要求**每个属性都进 `required`**。

### 2.3 为什么 `option` 必须是整数：`tools` 一变，缓存前缀就可能作废

最诱人的写法是把清单做成 enum（或每回合换一个 `maximum`）：

```jsonc
"option": { "enum": ["打出红3", "打出红9", "摸一张牌"] }   // ❌ 别这么写
```

这样做**非法动作在采样层就不可达**（constrained decoding），听起来完美。代价是缓存：

DeepSeek 的上下文硬盘缓存要求后续请求**完整匹配某个已落盘的前缀单元**；`tools` 在它提示模板里的位置
文档没写，保守起见当作前缀的一部分。enum 每回合都变 ⇒ `tools` 每回合都变 ⇒ 前缀每回合全价重算。

所以：**`tools` 与 `system` 逐字节冻结，清单放进 user 消息**。
合法性用三道便宜的闸补回来：

1. `strict: true` 保证参数形状一定对（不会缺字段、不会是字符串）——但文档原话是 `arguments`
   「不一定是合法 JSON」，所以代码照样 `JSON.parse` 兜着；
2. 代码做范围检查 `1 <= option <= list.length`；
3. 越界 → 直接走 §4.3 的确定性兜底并打日志（原设计的「带上拒因重试一次」没做，§14）；
   引擎拒绝 → 本次调用里记下这条、换一条（§7.4）。

清单最长也就二三十条，编号选择是平凡任务，越界应当接近 0。
如果日志里越界超过 1%，那说明清单渲染有歧义，改渲染，不要改回 enum。

### 2.4 展开 vs. 传参：边界画在「扇出是否有界」

| 情况 | 做法 | 理由 |
|---|---|---|
| 无色牌定色 | **展开成 4 条**（`wildColorLock` 非空时只 1 条） | 扇出 ≤4，展开后模型只剩一个决策，不用懂「什么时候要定色」 |
| 洗牌牌卡面三选一 | **展开成 2 条**（③是响应，本来就不在这里） | 扇出 =2 |
| 精英 `useSkill` / 强袭 `useAssault` | 引擎**本来就已经是独立条目** | `legalActions` 已经给成两条不同动作 |
| 摸 N 弃 N、近卫交牌、并列♥4、恒心代价 | 走 **`cards` 字段** | C(12,8) 级别的组合，展开即爆炸 |
| 影歌①宣言（色 + 数） | 走 **`declared` 字段** | 4×10 = 40 条，展开太吵 |

规则一句话：**扇出有界就展开进清单，无界就开一个字段。**
展开的好处是「模型只需要做一个决定」；开字段的代价是「模型要理解那一条的语义」——只在必要时付。

---

## 3. 行业惯例对照

查了当前（2025–2026）的游戏 agent 文献与框架，本设计与惯例的关系：

| 惯例 | 出处 | 本设计 |
|---|---|---|
| 把合法动作标成 A/B/C 让模型选一个字母 | 多人 UNO 论文、GTBench 的 cloze prompting | ✅ 采用（用编号，不用字母——编号能到两位数） |
| 观测结构 / 合法动作掩码 / 上下文管理 三件套 | Game Reasoning Arena、lmgame-bench | ✅ 三件都做，掩码由引擎天然提供 |
| 牌面用自然语言展开（"red 5" 而不是 "r-5"） | 多人 UNO 论文的消融 | ✅ 用中文全称「红 5」，复用 `cardLabel` |
| 非法动作 → 重试循环 | 各家 harness 的默认 | ⚠️ 采用但加了确定性兜底：**牌桌永不因为 bot 卡住** |
| 结构化输出 / strict schema 消灭解析失败 | 通用共识 | ✅ `strict: true`（DeepSeek `/beta`） |
| 选项顺序偏置（模型偏爱靠前的选项），用轮换排列 + 概率聚合缓解 | 多人 UNO 论文 | ❌ **不做**。那要 N 倍调用，与省 token 直接冲突。改用固定的**领域序**（见 §9 渲染示例）——偏置仍在，但至少稳定、可解释、可缓存 |
| 静态系统提示进缓存，动态状态放尾巴 | DeepSeek 上下文硬盘缓存文档 + "Don't Break the Cache" | ✅ 见 §5 |

**这一条是本项目独有的优势**：多数论文要费大力气做「合法动作枚举」和「非法动作检测」，
因为它们的环境（RLCard 等）与 LLM 之间隔着一层。这里引擎本来就是权威、本来就导出 `legalActions`，
这层活儿是零成本白拿的。

来源：
[多人 UNO 中的 LLM 协作玩家](https://arxiv.org/html/2509.09867v1) ·
[GTBench](https://arxiv.org/pdf/2402.12348) ·
[Game Reasoning Arena](https://arxiv.org/html/2508.03368v2) ·
[TextArena](https://github.com/LeonGuertler/TextArena) ·
[lmgame GamingAgent](https://github.com/lmgame-org/GamingAgent) ·
[PTCG-Bench](https://arxiv.org/html/2605.29653v1) ·
[Don't Break the Cache](https://arxiv.org/pdf/2601.06007) ·
[DeepSeek 上下文硬盘缓存](https://api-docs.deepseek.com/zh-cn/guides/kv_cache) ·
[DeepSeek Tool Calls（strict）](https://api-docs.deepseek.com/zh-cn/guides/tool_calls)

---

## 4. 三层决策：反射 → 模型 → 兜底

**省 token 的头号杠杆不是压缩提示词，是「根本不调模型」。**

### 4.1 反射层（0 token）

按顺序判，命中即返回，不进模型（`packages/bot/src/policy.ts::reflex`）：

| 条件 | 动作 | 理由 |
|---|---|---|
| **回合外**（`currentSeat` 不是自己）、手上恰 1 张、还没喊 | `callUno` | U6：自己回合内持 1 张本来就抓不到（`catchable` 排除当前座位），喊早了反而要在交回合那一刻结算——手牌不是恰 1 张就罚摸 2（洗牌①重分、被劫营打断……）。回合一交出去就喊，靠 U7b 那 1 秒宽限赶在别人抓之前 |
| `legalActions` 里有 `catchUno`，且目标不在 U7b 宽限里（快照的 `unoGrace`） | 立刻抓 | 白送对方摸 2，**没有任何代价**，不是决策。宽限内去抓会被引擎 `uno_grace` 拒，白跑一趟 |
| 此刻欠动作，去掉 UNO 两条之后只剩 1 条 | 直接做 | 惩罚链里「手上没得叠只能吃」、`drawnPlayable` 之后、抽 3 选 1 只剩一个候选…… |
| 此刻不欠动作 | 什么都不做 | 「欠」与引擎同口径：**有窗口时只有窗口里的 actor 欠**，没有窗口才看 `currentSeat`（`owesAction`） |

前两条**不看欠不欠**（U6/U7 的动作随时合法），所以它们也是驱动循环的继续条件：
打到 1 张之后回合已经交出去了，不靠这里就轮不到自己补喊。同桌几个 AI 时，补喊排在最前
（`nextBotSeat`），否则扫描顺序靠前的 AI 会抢先把刚打到 1 张的队友抓了。

UNO 那两条不能进模型清单：它们**每个回合都合法**（`legalActions` 无条件拼上），
交给模型只会让它每回合分神一次，还多烧 token。

粗估：叠链轮、摸到即打、强制吃下、单一候选加起来能吃掉 **40–60%** 的调用。

### 4.2 模型层

反射层没命中 → 渲染清单 → 一次 API 调用 → 一次 `play` 工具调用。
**无对话历史、无多轮**（理由见 §5.3）。

### 4.3 兜底层（0 token，永不失败）

以下任一情况走确定性策略（`policy.ts::fallback`）：没配 `DEEPSEEK_API_KEY`、HTTP 报错、超过单步预算、
`finish_reason` 是 `length` / `content_filter` / `insufficient_system_resource` / `aborted`、
没调工具 / 参数不是 JSON / 编号越界、本局模型调用超过 `BOT_MAX_CALLS_PER_ROOM`（§6.3）、剩下的时间不够问一次。

```
优先级：窗口里 → 按 pendingWindow.defaultChoice（正是超时判定会走的那一条）
       否则   → playCards > respond > activateSkill > stealSwap > revealSkill > endTurn > drawCard > 清单第一条
```

结束回合排在摸牌**前面**：两条同时合法只有「可以不摸直接结束」（神授）这一种局面，这时结束严格更好；
摸到可打的牌之后清单里是「打它 / 结束」，出牌照样优先。

**单步预算**（`policy.ts::thinkBudgetMs`，传给 `AbortSignal.timeout`，连读响应体一起限时，**不重试**）：

| 局面 | 给模型多久 |
|---|---|
| 普通回合 | `STEP_CAP_MS` = 6 秒 |
| 反应窗口里 | min(6 秒, `deadline` − 现在 − 2 秒)——2 秒留给落库，也避开真人客户端到点发 `claimTimeout` 的竞速 |
| 算出来不足 1.5 秒 | **不问模型**，直接兜底 |

6 秒必须小于看门狗（`game-channel.ts::BOT_WATCHDOG_MS`）减去几次查库：想得比看门狗久，
每个开着页面的真人都会补一枪。链总长不另设预算：`MAX_CHAIN`(12) × 6 秒 + 查库 ≈ 80 秒，低于 Edge 免费档 150 秒墙钟。
不重试是有意的：失败走兜底又便宜又正确，看门狗还会再来。

蠢，但**牌桌永不卡住**。这不是「更差的 AI」，这是可用性底线：
普通回合**没有截止时间**（只有反应窗口有 `deadline` + `claimTimeout`），
bot 一旦沉默，整桌人只能干等。

---

## 5. 提示词布局与缓存

### 5.1 分层

```
┌ tools ─────────── 冻结。§2.2 那一个函数，逐字节不变。
├ system ────────── 冻结。人格 + 目标 + 打法要点。**不含**本局技能、名字、时间。
└ user ──────────── 每回合重写：牌桌快照（技能说明挂在各人那一行后面）+ 编号清单。
```

请求的其余字段（`model`、`thinking: disabled`、`tool_choice`、`max_tokens: 200`、`stream: false`）同样整局不变。

**没有 `cache_control`，也没有断点**：DeepSeek 的上下文硬盘缓存对所有请求默认开启，自己识别公共前缀、自己落盘。
规则与 Anthropic 那套不一样，要记住的是这几条：

- **完整匹配已落盘的单元才算命中**，不是「任意公共前缀按块命中」。第 1、2 次请求都不命中，
  系统发现公共前缀之后才把它单独落盘，第 3 次起命中——冷启动大约两次全价预热，落盘还要几秒。
- **不传 `user_id`**：文档写明它做 KVCache 隔离，按房间或座位传等于把缓存切碎。
- **`system` / `tools` / 模式开关里绝不放会变的东西**（时间戳、版本号、房间 id、技能、座位名）。
  放一个就每回合全价。技能说明因此不在系统提示里——有人中途亮技能，系统提示就变了（§14）。
- 尽力而为，不保证命中；不再使用后几小时到几天清空。

验证：`llm.ts` 每次调用都打 `usage.prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`。
暖机后连续几十次 `hit` 都是 0，就去查字节有没有漂移（模板尾部换行、工具对象键序、谁传了 `user_id`）。

### 5.2 系统提示写什么（**不写规则书**）

原文以 `packages/bot/src/llm.ts::SYSTEM` 为准，这里只记它的边界：

- **有**：一句身份、目标（最后一张必须是数字牌）、「规则不用你判，只从清单里挑编号」、
  六条打法要点（压手牌少的人、变色与 +4 是硬通货、维持最多的色、叠链能接就接、技能该亮就亮、主动技能省着用）。
- **没有**：规则书、本局技能、座位名、「和几位真人一起打」（同桌可能全是 AI，K9）、
  「数字牌优先出大数」（理由站不住，K9）。只和某个技能有关的要点放在 `renderTable` 那个技能的行上。

**04-skills-catalog.md 与 01-decided-rules.md 一个字都不进。**
它们是给人和引擎看的；模型不需要，因为它没有判规则的机会。

### 5.3 为什么不做多轮对话

UNO 的状态**几乎是马尔可夫的**：牌顶、跟色、跟面、每个人的张数、弃牌堆与出牌堆
（`ClientSnapshot` 里 `playedPile` / `discardPile` 都是**完整**给的）——
「历史」能提供的边际信息极少，而对话历史会随回合线性膨胀、每回合重新计费。

所以每回合是一次**独立的、无状态的请求**，共享同一个缓存前缀。
这既是最省的，也是最好调试的（任何一个回合都能单独复现）。

> 想要跨回合记忆时（比如「阿力一直在存 +4」），最便宜的加法是让模型每回合写一行
> ≤50 字的 `note`，下一回合原样带回去。**先不做**——先看看它到底打得怎么样。

### 5.4 为什么非思考模式

`deepseek-flash` **默认开思考**（effort high），漏传 `thinking` 字段就会以高档思考——这是最大的延迟陷阱，
所以请求里显式写 `thinking: { type: "disabled" }`。不开的理由：

- 合法性已由引擎算好，模型只在一张短清单里按打法要点挑一条，是短决策；
- 思考模式下 `tool_choice` 指定函数直接 400，只能退到 JSON Output（官方承认偶发空 content）或 `auto`（可能不调工具）；
- 思考 token 按输出价计，每 1000 个约等于 7 次非思考调用的钱，而且没有按 token 控制思考预算的参数。

实测棋力不够时再试 `reasoning_effort: "low"` + JSON Output，p95 压在单步预算内再切。

---

## 6. 成本

价格按 2026-09-13 的 DeepSeek 价格页（每 1M token，USD，高峰 / 闲时）：缓存命中 $0.006 / $0.003，
未命中 $0.30 / $0.15，输出 $1.20 / $0.60。高峰是北京时间工作日 9–12 点、14–18 点，其余时间减半。
DeepSeek 两个月里调了三次价，上线前复查。

### 6.1 单次调用

| | 数量（估） | 高峰单价 | 小计 |
|---|---|---|---|
| 缓存命中前缀（工具 + 系统提示 + 模板） | ~1,000 tok | $0.006 / M | $0.000006 |
| 每回合状态（未命中） | ~400 tok | $0.30 / M | $0.00012 |
| 输出（只有一次函数调用，`max_tokens: 200` 只防跑飞） | ~40 tok | $1.20 / M | $0.000048 |
| **合计** | | | **≈ $0.00017**（全未命中 ≈ $0.00047） |

token 数是估算，以日志里的 `hit` / `miss` / `out` 为准；前缀短一些、状态长一些，量级也不变。

### 6.2 一局的量级

4 人一局约 60–100 个回合 ⇒ 每个 bot 约 20–25 次「该我动了」，
反射层砍掉一半 ⇒ **约 12–15 次模型调用 / bot / 局**。

| 模型 | 单次 | 单 bot 一局 | 三个 bot 一局 |
|---|---|---|---|
| `deepseek-flash`（默认） | ~$0.00017 | ~$0.0025 | **~$0.007**（闲时 ~$0.004） |

不用 `deepseek-v4-pro`：贵约 4.4 倍、并发上限低 5 倍，官方对它 9-14 之后的去留说法自相矛盾。
难度分档（「难度 = 模型档位」）没做，只留 `BOT_MODEL` 一个环境变量（§14）。

### 6.3 硬预算闸

`claim_bot_step` 每认领一次就给 `room_state_private.bot_calls` +1，并把累计数还给 `bot-turn`（§7.4）。
超过 `BOT_MAX_CALLS_PER_ROOM`（默认 300）之后，这一局**所有 bot 只走 §4.3 的兜底**——牌照打，只是打得笨。

- **按局计**：`restart_room` 把计数归零。按房间终身计会让反复重开的长寿房间永久降级，也挡不住另开一间。
- 它管的是「病态长局」的总量，不是滥用：同一版只放一次模型调用（§7.4），狂 POST 造不出新版本。
- 最坏一局：300 × 全未命中 $0.00047 ≈ **$0.14**。

---

## 7. 跑在哪、怎么被触发

### 7.1 Edge Function `bot-turn`

```
supabase/functions/bot-turn/index.ts      ← 只做接线
packages/bot/src/drive.ts::runBotTurn     ← 驱动循环（纯 TS，依赖全部注入，vitest 拿真引擎 + 内存库测）
```

输入 `{ roomId }`。做的事：

1. `serveAuthed` + **在座校验**：这一枪会花钱，不让房间外的人打；
2. 读一次 `room_seats` + `profiles`（座位在局中不会变），得到 `isBot` / `nameOf`；
3. **立刻回 202**，链交给 `EdgeRuntime.waitUntil` 在响应之后跑（没有这个全局时 await 跑完再回）——
   唤醒方（尤其是 `room-action` 自己的 isolate）不陪着等 AI 想完；
4. 每一轮：service client 读 `room_state_private.state` → `nextBotSeat` 找出此刻欠动作（或欠补喊/抓漏喊）的 AI
   → 反射层 → （要问模型时）`claim_bot_step` 认领这一版 → `askDeepSeek`（`DEEPSEEK_API_KEY`、`BOT_MODEL`，单步预算见 §4.3）
   → 答不上来走兜底 → §7.2 的共享落库，幂等键 `botKey`；
5. 循环回 4，最多 `MAX_CHAIN`（12）步——连着几个 bot 的回合在**同一次调用里**跑完，
   省掉冷启动，也省掉互相唤醒的往返。补喊 / 抓漏喊不计步数：补喊卡在链尾会掉进看门狗，远过 1 秒宽限。

### 7.2 **不复制** `room-action`，把它的中段抽出来

`room-action/index.ts` 里从「幂等预检查」到「调 `apply_room_action` RPC」那一段，
抽成 `supabase/functions/_shared/apply.ts`：

```ts
export async function applyAndCommit(svc, req: {
  roomId: string; actor: string; expectedVersion: number;
  idempotencyKey: string; action: Action;
}): Promise<
  | { ok: true; version: number; idempotent?: true }
  | { ok: false; status: number; body: Record<string, unknown> }   // 400 时 body.reason 是引擎拒因
>
```

`room-action` 的 handler 与 `bot-turn` 都调它（`bot-turn` 把结果映射成 `runBotTurn` 要的 `{ ok, status, idempotent, reason }`）。

这样**bot 与人类走的是同一条代码路径**——bot 在物理上不可能做出人类做不到的事，
也不可能绕过引擎、绕过 CAS、绕过统计结算。这不是洁癖，这是把「AI 作弊」这个类别整个删掉。

（不给 bot 发 JWT 去打自己的 HTTP 端点：多一跳网络、多一次鉴权、多一处会话缓存，换不到任何东西。）

### 7.3 触发

| 触发点 | 时机 | 说明 |
|---|---|---|
| `room-action` 尾部 | 一次成功落库之后，且 `rooms.config.bots` 为真 | 拿调用者自己的 JWT fire-and-forget 调 `bot-turn`，`waitUntil` 保住这一枪。`bot-turn` 立刻回 202，所以这里只陪到响应头 |
| `bot-turn` 自循环 | 连续多个 bot 回合 | §7.1 的 `MAX_CHAIN` |
| 客户端看门狗 | `hasBots && snapshot && phase !== "finished"`，且距上次看到 `version` 变化 ≥ `game-channel.ts::BOT_WATCHDOG_MS` | 调一次 `bot-turn`（先记账再发，不连发）。**零新基建**，而且只在有人在看的时候跑——正是唯一需要它的时候 |

看门狗**不在客户端判「该谁动」**（审计 K7）：「我的回合但 AI 欠窗口响应」、抽 3 选 1 时我在 0 号座，
拿 `currentSeat` 猜都会漏；该不该动是 `bot-turn` 的事（「客户端零规则」）。
`hasBots` 读自 `rooms.config.bots`，轮询回调挂载时先跑一次——以前只在 `setInterval` 里写，铃铛一通就是 30 秒一格，
这期间看门狗不知道这桌有 AI。`config.bots` 开局后不会变（`add-bot` 只在大厅落座），所以计时器整局不重建。

代价：真人自己思考时，每个真人客户端也会每一两格补一枪空跑（鉴权 + 在座 + 座位 + profiles + state，约 4 次查询）。
可以接受；同一版几个人一起补也只放一条去问模型（§7.4）。

> 不上 pg_cron 看门狗。pg_cron 这个项目里已经有了（`0005_retention.sql:190`），
> 真需要 bot 对 bot 无人观战地跑完时再加，一行 `cron.schedule` 的事。YAGNI。

### 7.4 并发

触发方不止一处（尾巴、每个真人的看门狗、任何在座玩家直接 POST），撞上同一步是**常态**，不是罕见情况：
审计 K4 在真实代码上复现过，4 路并发唤醒 = 每一步 4 次模型调用，一路跟到链尾。收口靠三层：

1. **按步单飞：`claim_bot_step(p_room, p_version)`**（0010）。`runBotTurn` 只在**要问模型之前**认领（反射层、兜底不花钱，不必认领）：
   - 同一版只有第一个认领得到（返回本局累计调用次数，喂给 §6.3 的上限），其余返回 NULL → 直接收手；
   - 新版本（有人刚提交过）永远认领得到——**不会丢唤醒，也没有什么要释放**；
   - 认领者崩了（isolate 被回收、撞墙钟）：超过 60 秒同版本可被抢占，最多卡一步；
   - 认领查不了（RPC 报错）：`bot-turn` 当作预算耗尽，只走兜底——不花钱也不卡桌。

   为什么不是房间租约：抢不到就返回会丢唤醒（持有者刚判完「没人欠动作」、真人紧接着提交），租约时长也估不准。
   为什么不是 `pg_try_advisory_lock`：PostgREST 走连接池，会话级锁不可靠，事务级锁又跨不过模型调用。
2. **幂等键 `botKey(roomId, version, seat)` = `bot:{roomId}:{version}:{seat}`**：同一步被提交两次，
   第二次在 `apply.ts` 的幂等预检查原样收口，**状态绝不会被写两次**。
   - **撞上 `idempotent` 就收手，不计步**：说明别人已经推进了这一步，接着跑只会两条链步调一致地重复问模型。
   - **`bot:` 前缀归服务端**（审计 N6）：键算得出来，客户端要是也能用这个前缀，就能预占 AI 将来某一步的键，
     AI 在那一版被当成「已经做过」，牌桌冻结。`room-action` 对**不是字符串或带这个前缀**的键回
     `400 { reason: "bad_idempotency_key" }`（`_shared/idempotency.ts::isClientKey`，前缀从 `botKey` 本身取）。
     不强制 UUID：`scripts/e2e-stats.mjs` 用具名键。
3. **被拒集合**：本次调用里被引擎 400 拒掉的动作按「`version` + 动作 JSON」记下，反射层、清单、兜底都剔掉它，换一条再走
   （审计 K6：以前 400 直接收手，下一次唤醒又重选同一条注定被拒的动作）。
   `409` / `404` / `500` 收手，留给下一次唤醒。`stale_window` / `no_window`（真人到点 `claimTimeout` 抢先）不单开分支：
   这两个拒因只在版本已经变了时才出，被拒集合的键带着旧版本，重读之后对不上，效果就是重读接着走。

---

## 8. 机器人的身份与大厅

### 8.1 身份：就是普通账号

`profiles.id references auth.users(id)`，`room_seats.user_id references profiles(id)`。
所以 bot **必须**有真的 `auth.users` 行。

`scripts/seed-bots.mjs`：用 service key 以**固定 UUID**（`b07b07b0-0000-4000-8000-00000000000{1,2,3}`）建 小赤 / 小青 / 小墨，
建号时写 `app_metadata.bot = true`（只有 service role 写得了，注册接口带的 data 只进 `user_metadata`），再写 `profiles.is_bot`。
邮箱已存在时只接受「同一个固定 id 且带着这个标记」的号，否则报错退出——注册接口开着，
`botN@roft.local` 谁都能在脚本跑之前抢注（审计 N5）。库里还有触发器 `profiles_bot_guard` 兜底：
`is_bot = true` 必须对应 `auth.users.raw_app_meta_data->>'bot' = 'true'`，谁来写（包括 service role）都查。

座位、RLS、命盘照旧——bot 是一个不会自己点按钮的玩家。**但统计不是零改动**：有 AI 的局整局不结算（§11.1），
`leaderboards()` 另过滤 `is_bot` 兜底。

### 8.2 一个新列

```sql
-- supabase/migrations/0010_bots.sql
alter table public.profiles add column if not exists is_bot boolean not null default false;
```

UI 需要它画「AI」角标；结算需要它决定这一局算不算（§11.1）。就这一列，不做 `bots` 表。

`is_bot` 是权限位，本人不能改：`profiles` 换成列级 grant，玩家只插得了 `(id, username)`、只改得了 `username`。
客户端建档因此只能用 insert 或 `upsert(..., { ignoreDuplicates: true })`——默认的 merge upsert 会生成
`DO UPDATE SET id = ...`，Postgres 按列查 UPDATE 权限，新用户直接 42501（审计 K1）。

### 8.3 大厅

座位的每一次变更都收进 SQL 函数，一个事务里「锁 `rooms` 行 → 改座位 → 推进 `version` → 从 `room_seats` 重建 `state.seats`」
（审计 N3：以前是 Edge 里无锁的读改写，与开局交错会多出幽灵座位或把整桌打坏）：

- **请 AI 入座** `add-bot { roomId }`：挑一个还不在这桌的 AI → `take_seat(p_ready: true, p_actor: 调用者)` → 写 `rooms.config.bots = true`。
  任何在座玩家都能请（同「再来一局」的口径）；「请人的得在座」、只在大厅、满座都在锁里判。`join-room` 走同一个 `take_seat`。
- **房主请 AI 离座** `leave-room { roomId, userId }` → `leave_seat(p_target)`：只有房主、只在大厅、只能请 AI（真人要自己退，审计 N7）。
- **有人离开**：房主不在剩下的**真人**里就交给座位号最小的真人；一个真人都不剩直接删房——AI 不会点开始（审计 N4）。
- **重开** `restart_room`：**AI 座位保持已准备**（AI 不会自己点准备，以前一律清成未准备，重开后开不了桌，审计 K2）；
  座位号在锁内压缩、从 `room_seats` 重建 `state.seats`（不信 Edge 传来的 `p_state.seats`）；AI 认领计数归零。
- 难度选择没做（§14）。

**产品上最大的收获在这里**：`startGame` 要 3–4 人（`actions/start-game.ts:17`）。
补 bot 之后**一个人也能开局**——现在是三个真人凑不齐就打不了。

---

## 9. 落地清单

| 文件 | 动作 |
|---|---|
| `packages/engine/src/label.ts` | **新增**。把 `apps/web/lib/cards.ts` 里的 `colorLabel` / `faceLabel` / `cardLabel` 挪过来（纯函数、零依赖）；`lib/cards.ts` 改成 re-export。让 bot 提示词与行动记录**永远说同一个牌名** |
| `supabase/functions/_shared/apply.ts` | **新增**。从 `room-action` 抽出的落库中段（§7.2） |
| `supabase/functions/room-action/index.ts` | 改调 `applyAndCommit`；尾部 fire-and-forget 唤醒 `bot-turn`；拒收 `bot:` 前缀的幂等键 |
| `supabase/functions/_shared/idempotency.ts` | **新增**。`BOT_KEY_PREFIX` / `isClientKey`（§7.4），不引 supabase 客户端，`deno test` 直接跑 |
| `supabase/functions/bot-turn/index.ts` | **新增**。§7.1 的接线：库、模型、时钟注入 `runBotTurn` |
| `packages/bot/src/policy.ts` | **新增**。反射层 + 兜底层 + `nextBotSeat` + 单步预算（§4.1 / §4.3），**纯函数，入参 `ClientSnapshot`** |
| `packages/bot/src/table.ts` | **新增**。`ClientSnapshot` → 牌桌文本 + 编号清单 + 「编号 → `Action`」映射表。**纯函数** |
| `packages/bot/src/llm.ts` | **新增**。DeepSeek `/beta` 原生 `fetch`（不引 SDK），一个 strict 工具、非思考、`AbortSignal.timeout`、不重试 |
| `packages/bot/src/drive.ts` | **新增**。`runBotTurn(deps)` 驱动循环与 `botKey`（§7.1 / §7.4） |
| `supabase/functions/add-bot/index.ts` | **新增**。§8.3 |
| `supabase/migrations/0010_bots.sql` | **新增**。`is_bot` + 列级 grant + 触发器、`take_seat` / `leave_seat`、`claim_bot_step`、重写 `restart_room` / `leaderboards` |
| `scripts/seed-bots.mjs` | **新增**。以固定 UUID + `app_metadata.bot` 建 3 个 bot 账号 |
| `apps/web/app/room/[code]/page.tsx` | 加「请一个 AI 入座」按钮；座位卡画 AI 角标；房主可请 AI 离座 |
| `apps/web/lib/game-channel.ts` | 看门狗：有 AI、没打完、`version` 超过 `BOT_WATCHDOG_MS` 没动 → 调一次 `bot-turn`（§7.3） |

密钥：`supabase secrets set DEEPSEEK_API_KEY=...`；`BOT_MODEL`（缺席 = `deepseek-flash`）、`BOT_MAX_CALLS_PER_ROOM`（缺席 = 300）同法。

### 渲染示例（`table.ts::renderTable` 的输出）

```
你是座位 3「小满」。

牌顶：红 7　跟色：红　跟面：7
方向：顺时针　摸牌堆：31 张　弃牌堆：8 张

座位：
  1 老白　4 张　标记：盗 1　技能：血棘（已亮） — …
  2 阿力　1 张　★已喊 UNO
  3 小满（你）　7 张　技能：精英（未亮） — …
  4 小圆　6 张　技能：吟游（已亮） — …

你的手牌：红 3　红 9　蓝 7　黄 停　绿 2　无色 变色　无色 +4

你此刻能做的（只能选其中一条）：
   1. 打出 红 3
   2. 打出 红 9
   3. 打出 黄 停
   4. 打出 变色，定色为 红
   5. 打出 变色，定色为 蓝
   6. 打出 变色，定色为 黄
   7. 打出 变色，定色为 绿
   8. 打出 +4，定色为 红
   …
  12. 亮出技能：精英
  13. 摸一张牌
```

约 350 token。

**清单顺序原样跟着 `legalActions`**：那本来就是引擎里写死的领域序（亮出 → 发动 → 出牌 → 摸牌 → 结束回合），
稳定、可复现，`table.ts::buildOptions` 不再排一次。座位号从 1 起（与牌桌 UI 一致）；没有惩罚链、没有骰子时那两行不出现。
选项顺序偏置消不掉（见 §3），但至少让它**稳定、可解释、可复现**。

---

## 10. 测试

引擎的 `test/fuzz.test.ts` 已经能跑随机对局。搭在它上面，加**两条**：

```ts
// 1. 兜底策略永远给得出一条合法动作 —— 牌桌永不卡住
//    随机对局的每一步：expect(legalActions).toContainEqual(fallbackPick(view))

// 2. 清单与动作一一对应 —— 编号选回来的东西引擎认得
//    对每一步：buildOptions(view).every(o => applyAction(state, o.action) 不返回 rejected)
```

第二条顺带把「展开定色/洗牌选项」的正确性一起守了。

隐私**不再单独测**：`table.ts` 与 `policy.ts` 的入参类型是 `ClientSnapshot`，
`snapshot-privacy.test.ts` 已经守住了它。类型系统就是那条测试。

驱动循环（`drive.test.ts`）用真引擎 + 仿 `apply.ts` 语义的内存库（幂等预检查 → 引擎 → 400 → CAS 409）跑整局与并发：
两条交错的 `runBotTurn` 模型调用数 ≤ 提交数、撞上 idempotent 即停、认领不到不问模型、超预算只走兜底、被拒换一条。
模型层（`llm.test.ts`）用假 `fetch` 钉请求体与每一种失败；两次请求的 system / tools / 模式开关逐字节相同。

LLM 本身不写单测（不确定性 + 花钱）。要看棋力就跑 `scripts/bot-arena.ts`：
三个 bot 对打 50 局，统计胜率、非法选择率、平均调用数、平均 token。
**先不做**——等 MVP 真跑起来再说。

---

## 11. 开放问题（要产品拍板）

1. **有 bot 的局算不算进榜单 / 成就？** ✅ 2026-09-13 拍板（AI 玩家审计 K3）：**整局不结算**。
   座位上只要有一个 AI，这一局**谁的**累计量、成就、近况都不写——人类那一行也不写。
   - 为什么连人类也不写：1 真人 + 3 个兜底 AI 就能刷胜场、连胜和榜单。
   - 顺带收掉一个竞态：AI 是全服共用的几个账号，`player_stats` 又是整份覆盖写，
     同一个 AI 在两个房间同时终局会后写覆盖先写。不写 AI 的行，这条就没了。
   - 落点：`_shared/stats.ts::countsForStats`，挂在 `tallyFinishedGame` 开头
     （room-action 与 bot-turn 共用的终局路径，一处挡住）。查不到 profile 的座位按「不能确认是真人」处理，同样不结算。
   - 兜底：`leaderboards()` 的 `s` 子查询加 `where not p.is_bot`；`0010_bots.sql` 清掉 AI 账号已有的统计行。
   - 原倾向「统计但打标（`games_with_bots`）」作废：`player_stats.stats` 是一份合并好的 jsonb，
     只加一个计数列减不掉 AI 局里混进来的胜场与连胜。
2. **bot 太快了会不会难受？** 1 秒内出牌，人会跟不上牌河。倾向加一个 800ms 的最小停顿——
   等真人试过再定，别提前拧。
3. **要不要让 bot 说话？**（`why` 直接进行动记录）成本已经付过了（20 字在输出里）。
   倾向做，很好玩，但排在 MVP 之后。
4. **中途接管**：真人掉线 → 转 bot 托管？技术上是免费的（座位不用动，只要 `bot-turn` 认这个座位）。
   排 MVP 之后。

---

## 12. 不做的事（明确 YAGNI）

- ❌ 读工具（`get_hand` / `lookup_skill` / `get_history`）——§2.1
- ❌ 多轮对话与跨回合记忆——§5.3
- ❌ 选项轮换排列 + 概率聚合去偏——§3，与省 token 直接冲突
- ❌ RAG 检索规则库——规则不进提示词，无从检索起
- ❌ 蒙特卡洛 / 搜索 / 自我对弈训练——这是个休闲牌桌，不是 benchmark
- ❌ 独立的 bot 服务 / 队列 / worker——Edge Function 够了
- ❌ `bots` 表 / bot 配置界面——一列 + `rooms.config` 够了
- ❌ pg_cron 看门狗——客户端看门狗够了，需要无人观战时再加

---

## 13. 分期

**MVP（一天）**：`label.ts` 抽取 → `_shared/apply.ts` 抽取 → 反射层 + 兜底层 + 渲染器
（**先不接模型**，纯代码 bot 就能让「一个人开局」跑通并全程可玩）→ `add-bot` + 大厅按钮。

这一步交付的东西已经有独立价值，而且它是模型层的**兜底层**——不是白写的脚手架。

**第二步**：接上 `llm.ts` + 缓存 + 难度档 + 预算闸。
**第三步**：`why` 进行动记录、掉线托管、arena 评测。

---

## 14. 实施记录（2026-08-22 落地）

全绿：`pnpm test` 1545 条、`pnpm typecheck`、`deno check supabase/functions/*/index.ts`。

### 与上面设计不一样的地方，以及为什么

| 处 | 设计 | 落地 | 为什么 |
|---|---|---|---|
| 工具字段 | `option` / `why` / `cards` / `declared` 四个 | **只留 `option` + `why`** | `cards` / `declared` 是**条件字段**——「选中那条写着挑 N 张时才给」。条件语义要模型理解、要服务端逐条校验、要一条错了怎么办的退路。全删掉，改由 `table.ts` 确定性代填（`keepScore` 挑最该丢的几张），工具面于是没有任何特例：一个整数，一句话 |
| 技能说明 | 放系统提示 | **放每回合的消息里** | 有人中途亮出技能 → 系统提示变 → **整个缓存前缀作废**。系统提示现在是逐字节冻结的常量，任何会变的东西一律在 `renderTable` 里。顺带位置也更好：技能说明就写在它主人那一行后面 |
| 牌名下沉 | 只搬 `cardLabel` 等三个 | **`CHOICE_LABEL` 一起搬进 `engine/src/label.ts`** | 窗口选项的人话表 `apps/web/lib/hud-copy.ts` 里早就有了，还有一条覆盖率测试（`dock.test.tsx`）守着。bot 再写一份就是第二份真相。`hud-copy.ts` 原样再导出，那条测试照旧 |
| 入座 | 只提 `add-bot` | **抽出 `db.ts::seatPlayer`，`join-room` 一起改用** | 两条路要做的事逐字相同（挑位 → 抢位 → 重建 `GameState.seats`），最后那步最容易漏。（2026-09-13 起由 SQL 函数 `take_seat` 取代，`seatPlayer` 已删，§8.3 / §15 N3） |
| 唤醒 | 「fire-and-forget 调 bot-turn」 | **用调用者自己的 JWT 转发** | 设计没说这一枪怎么鉴权。用调用者的 JWT 就不必引 service key、不必引共享密钥，`bot-turn` 照旧 `serveAuthed` + 在座校验 |
| 唤醒范围 | 每次动作都放一枪 | **只有 `rooms.config.bots` 为真才放** | 纯真人局每个动作后面白挂一次函数调用。`add-bot` 落座时写这一位；`room-action` 与客户端看门狗**本来就在读** `rooms`，零额外查询 |
| 同桌两个 AI | 没考虑 | **补喊排在抓漏喊前面** | 否则扫描顺序靠前的 AI 会抢在队友补喊之前把他抓了，看上去就是 bug |

### 明确没做（§12 之外新增）

- **难度分档 / 模型档位**：只留 `BOT_MODEL` 一个环境变量，默认 `deepseek-flash`（2026-09-13 前是 `claude-opus-5`）。分档要配 UI、配存储、配座位属性，而现在连它打得好不好都还没测过。
- ~~**每房间调用预算闸**：`MAX_CHAIN`（12）已经封死了单次调用的上限。~~ 这个理由不成立：`MAX_CHAIN` 只限一次调用走几步，
  限不住调用次数。2026-09-13 恢复，按局计数（§6.3，审计 K4）。
- **模型答错编号后重试一次**：`strict` 管住形状、清单最长也就二三十条，越界应该趋近于零。现在越界直接走确定性兜底并打日志——日志里真出现了再加。
- **pg_cron 看门狗**：客户端那道（`game-channel.ts::BOT_WATCHDOG_MS`）够了。要 AI 对 AI 无人观战地跑完时再加，一行 `cron.schedule`。

### 落地清单（对照 §9）

新增 `packages/bot/`（`table.ts` 清单与牌桌文本、`policy.ts` 反射与兜底、一条属性测试）、
`packages/engine/src/label.ts`、`supabase/functions/_shared/apply.ts`（唤醒没有单独的模块，就写在 `room-action` 的尾巴里）、
`supabase/functions/bot-turn/` / `add-bot/`、`supabase/migrations/0010_bots.sql`、`scripts/seed-bots.mjs`。
改动 `room-action`（**-96 行**，写路径整段挪进 `_shared/apply.ts`）、`join-room`（**-26 行**）、
`_shared/db.ts` / `http.ts`、`lib/cards.ts` / `hud-copy.ts` / `api.ts` / `game-channel.ts`、等候室页。

那条属性测试（`packages/bot/test/bot.test.ts`）**用 bot 自己的清单跑完 24 局**（基础/诸神 × 3/4 人），
每一步断言清单里的每一条都被引擎接受——代填错了（定色、弃 N 张、交 N 张、宣言、代价牌）会当场红。

### 怎么启用（2026-09-13 版，顺序不能乱）

```bash
# 1. 先推迁移，再部署函数。stats.ts 要读 is_bot，join-room / add-bot / leave-room 依赖 take_seat / leave_seat，
#    bot-turn 依赖 claim_bot_step——顺序反了，入座 500、终局统计静默丢失、AI 每一步只走兜底。
supabase db push
# 2. 建 小赤 / 小青 / 小墨（固定 UUID + app_metadata.bot，幂等，跑一次）
API=https://<project>.supabase.co SVC=<service_role_key> node scripts/seed-bots.mjs
# 3. 密钥：DEEPSEEK_API_KEY 取代 ANTHROPIC_API_KEY。BOT_MODEL 缺席 = deepseek-flash；
#    要设就设 deepseek-flash，不能再是 claude-*（DeepSeek 的 model 只有 deepseek-flash / deepseek-v4-pro）
supabase secrets set DEEPSEEK_API_KEY=sk-...
supabase secrets unset BOT_MODEL ANTHROPIC_API_KEY
supabase secrets set BOT_MAX_CALLS_PER_ROOM=300   # 可选，缺席就是 300
# 4. _shared 改过，函数全部重发
supabase functions deploy
# 5. 最后发 web（登录页 upsert、等候室请 AI 离座、看门狗）
```

- 1 到 5 之间，**旧登录页**的新用户起名会 42501（0010 收了 `profiles` 的整表写权限，审计 K1），这几步连着做。
- 远端要是已经用旧脚本建过 AI 号（随机 id、没有 `app_metadata.bot`），新脚本会因为 id 对不上而报错退出：
  先核实后删掉旧号（`room_seats` 外键不级联，打过局的号可能删不掉），或手工补 `app_metadata` 并统一 id。

没配 `DEEPSEEK_API_KEY` 也不会坏：`askDeepSeek` 不发请求，AI 全程走确定性兜底——
能把牌打完，只是打得笨。等候室里那颗「请一个 AI 入座」因此在接模型**之前**就可用，
一个人也开得了局。

---

## 15. 2026-09-13 审计修复与 DeepSeek 迁移记录

AI 玩家落地后做了一轮审计（K = 原报告核实，N = 审计中新发现），每条有两名复核人尝试证伪。
下面逐条记处理与理由；实现分三条线：SQL 与座位（0010、join/add/leave、seed、登录页）、`packages/bot`、
Edge 接线与看门狗（`bot-turn`、`room-action`、`_shared/idempotency.ts`、`game-channel.ts`）。

### 15.1 DeepSeek 迁移

| 决定 | 理由 |
|---|---|
| 模型 `deepseek-flash`，走 `https://api.deepseek.com/beta/chat/completions` | strict 函数调用是 Beta，必须走 `/beta`。flash 比 `deepseek-v4-pro` 便宜约 4.4 倍、并发上限高 5 倍 |
| **原生 `fetch`，不引 SDK**（删掉 `npm:@anthropic-ai/sdk` 及其在 `deno.lock` 里的依赖） | SDK 会按 429 的 `retry-after` 睡满，调用方的 signal 打断不了（审计 K5 实测：signal 500ms，实际 3005ms）。一次请求、一个 `AbortSignal.timeout`，失败交给兜底 |
| `tool_choice` 指定 `play` + `strict` + `thinking: disabled` | 强制调用，不会回一段话却没选；strict 在采样层管形状。思考模式下指定函数直接 400，而 flash **默认开思考**，所以必须显式关（§5.4） |
| 不走 DeepSeek 的 Anthropic 兼容端点（改个 baseURL 旧代码就能跑） | 兼容表里没有 strict、`cache_control` 被忽略，`claude-*` 名字还会被映射到更贵的 v4-pro |
| 不用 JSON Output | 官方承认偶发空 content；只有将来要开思考时才是唯一的强制结构化手段 |
| 缓存：不传 `user_id`，前缀逐字节冻结，日志打 hit / miss | 硬盘缓存自动生效、没有断点；`user_id` 做 KVCache 隔离（§5.1） |
| `finish_reason` 只排除 `length` / `content_filter` / `insufficient_system_resource` / `aborted` | 文档没说指定函数时收尾是 `tool_calls` 还是 `stop`，以「`tool_calls` 里有合法的 `play`」为准 |
| `max_tokens: 200` | 一次只输出一个函数调用，通常不到 60 token，上限只防跑飞 |
| 环境变量 `DEEPSEEK_API_KEY`、`BOT_MODEL`（缺席 = `deepseek-flash`）、`BOT_MAX_CALLS_PER_ROOM`（缺席 = 300） | base URL 写死成常量——它不会变 |
| 成本按 DeepSeek 价格页重估（§6） | 三个 bot 一局约 $0.007（高峰），每局上限约 $0.14 |

### 15.2 审计条目

| # | 问题 | 处理 | 理由 |
|---|---|---|---|
| **K1** critical | 0010 只给 `username` 列 UPDATE 权限，登录页默认 upsert 生成 `ON CONFLICT DO UPDATE SET id = ...`，新用户建不了档 | 列级 grant 维持只放 `(id, username)` 插入、`username` 更新；登录页改成 `upsert(..., { ignoreDuplicates: true })`（ON CONFLICT DO NOTHING） | `is_bot` 是权限位，不能为了一个写法把 `id` 的 UPDATE 放出去。本地用真实 supabase-js + PostgREST 验过两种写法；pgTAP 钉住「merge 形状必拒」这条约定 |
| **K2** high | `restart_room` 把 AI 也清成未准备，带 AI 的房间重开后开不了桌 | `restart_room` 里 `ready = 该座位 is_bot`；rematch spec 四处注明 AI 例外 | 「AI 永远已准备」是 `is_bot` 的属性，放在权威写入点表达，不靠入座时写一次 |
| **K3** medium | 统计与榜单不区分 AI；共享 AI 账号在多房间同时终局会覆写丢更新 | 有 AI 的局整局不结算（§11.1）；`leaderboards()` 过滤 `is_bot`；0010 清掉 AI 已有的统计行 | 防刷榜；不写 AI 的行，覆写竞态也一起没了 |
| **K4** high | `bot-turn` 没有单飞，撞上幂等还当成功继续跑，并发几路就放大几倍模型调用；预算闸被砍 | `claim_bot_step` 按步认领 + 撞上 idempotent 即停 + 恢复按局的调用上限（§6.3 / §7.4） | 按步认领不丢唤醒、不用释放、不用估租约；房间租约写 `rooms` 还会给每个订阅了它的客户端推一条消息；advisory lock 过不了 PostgREST 连接池 |
| **K5** medium | 单次模型调用最坏 20s×2 再加退避，一条链可能撞穿 Edge 墙钟；`room-action` 的 isolate 陪着等整条链 | 单步 6 秒、窗口里 min(6 秒, 剩余 − 2 秒)、不足 1.5 秒不问、不重试（§4.3）；`bot-turn` 立刻回 202，链在 `waitUntil` 里跑 | 单步上限必须小于看门狗，否则慢接口下每个真人都补一枪。链总长不另设预算：12 × 6 秒 + 查库 ≈ 80 秒 < 150 秒 |
| **K6** medium | 引擎 400 后直接收手，下次唤醒又重选同一条注定被拒的动作；牌堆洗不回来时 `legalActions` 仍给 `catchUno`（必拒 `deck_empty`） | 引擎：`legalActions` 只给抓得到牌的 `catchUno`（`uno.ts::catchLands`，01-U8 补充）。bot：本次调用的被拒集合，换一条再走（§7.4） | 根因在「合法清单里有必拒的动作」，两边都修：清单不给，万一再有漏网的，驱动循环也不原地打转 |
| **K7** low | 看门狗用 `currentSeat !== youSeat` 判谁该动，漏掉「我的回合但 AI 欠窗口响应」与抽 3 选 1；`hasBots` 挂上铃铛后前 30 秒是 false | 条件改成 `hasBots && snapshot && phase !== "finished"` + `version` 超时；轮询回调抽成 `tick` 挂载时先跑一次（§7.3） | 客户端零规则：该谁动是服务端的事。代价是真人思考时的空跑，有单飞兜着 |
| **K8** low | 文档与注释漂移：§14 列了不存在的 `wake-bots.ts`；注释写 10 秒看门狗、代码 8 秒；§4.3 写超过 8 秒兜底、代码 20 秒 | 本文 §4.3 / §7.3 / §7.4 / §9 / §14 按代码重写；注释里提看门狗一律写 `game-channel.ts::BOT_WATCHDOG_MS`，不写数字 | 数值只留一个出处。倒挂的根子（超时 > 看门狗）由 K5 的单步预算修掉，不是把倒挂写进文档 |
| **K9** low | 系统提示说「和另外几位真人一起打牌」（可能全是 AI）、「数字牌优先出大数」理由站不住 | 两句都删，一次改完 | 改系统提示会让缓存前缀整体作废一次，所以攒在同一次改 |
| **N1** high | `owesAction` 把「当前回合但被窗口挂起」的 AI 当成欠动作，挡住了窗口里真正该响应的 AI | 与引擎同口径：有窗口时只有窗口 actor 欠；`nextBotSeat` 挪进 `packages/bot`，选人条件是「欠动作或有反射」 | 不按「清单非空」选人：回合外可亮的技能会让清单常年非空，等于逼 AI 亮技能 |
| **N2** medium | 反射层在自己回合内也补喊，喊了反而要承担交回合时手牌≠1 的罚摸 | 只在回合外补喊；补喊 / 抓漏喊不计 `MAX_CHAIN`（§4.1） | 依赖引擎把 U7b 宽限给「刚交出回合的那个座位」（`index.ts::settleUnoGrace`），AI 在那 1 秒里喊上 |
| **N3** medium | 入座是 Edge 里无锁的读改写，与开局交错会把整桌打坏或多出幽灵座位 | `take_seat` / `leave_seat` / `lobby_resync`：一个事务里锁 `rooms` 行、改座位、推进 `version`、重建 `state.seats`；`restart_room` 同样在锁内重建，Edge 不再 `compactSeats`（已删） | 推进 `version` 让在途的旧 `startGame` CAS 必然 409。先 `select ... for update` 再改：被拒的请求零副作用，不白白撞掉别人的开局 |
| **N4** medium | 房主离开时交给座位上第一个人，可能是 AI；只剩 AI 的房间开不了也不回收 | 交给座位号最小的真人；一个真人都不剩直接删房 | AI 不会点开始。「AI 不算占用者」只在 `leave_seat` 一处表达 |
| **N5** medium·安全 | 种子脚本遇到邮箱已存在就按邮箱认领并打上 `is_bot`，抢注 `botN@roft.local` 的人会变成全局 AI | 固定 UUID + `app_metadata.bot`，已存在时校验 id 与标记；触发器 `profiles_bot_guard` 兜底（§8.1） | `app_metadata` 只有 service role 写得了；不变量钉在库里，以后别的写入方也绕不过 |
| **N6** low | AI 的幂等键与客户端键同一命名空间，在座玩家能预占 AI 下一步的键，牌桌冻结 | `room-action` 对非字符串或带 `bot:` 前缀的键回 `400 bad_idempotency_key`（`_shared/idempotency.ts::isClientKey`，前缀取自 `botKey`）；`runBotTurn` 撞上 idempotent 即停 | 前缀黑名单而不是强制 UUID：web 全是 UUID，但 `scripts/e2e-stats.mjs` 用具名键。「不是字符串就拒」而不是「是字符串才查」，数组 `["bot:x"]` 绕不过去。放在 `room-action` 而不是 `applyAndCommit`：后者 bot 自己也要走 |
| **N7** low | 任何在座成员都能请 AI，而且没有移除 AI 的路径 | 房主可在大厅请 AI 离座（`leave-room { userId }` → `leave_seat`）；请 AI 仍对所有在座玩家开放 | 与「再来一局」同口径。塞满 AI 的问题有了出口，不必再收紧入口 |
| **N8** low | 对局页不标 AI | **已做（2026-09-14）** | AI 秒喊秒出，不标会被当成真人掉线或开挂。对局页与昵称一起读 `profiles.is_bot`，`GameTable → TurnDial` 传可选 `isBot(seat)`，名字后画描边的「AI」小徽（与「你」同款，不与 UNO 的实心徽混），读屏读「由 AI 操作」；不传 prop 时无角标。测试见 `components/game/table.test.tsx` |

### 15.3 仍然没做

- 并发语义（行锁、`claim_bot_step` 的重检）只用 pgTAP 单会话「先后调用 + version 断言」表达，没有真并发测试。
- CI 不跑 pgTAP：权限位、锁、CAS 这些不变量在 `supabase/tests/bots_test.sql`，需要本地 `supabase start && supabase test db`。
- 端到端冒烟 `scripts/e2e-bots.mjs`（1 真人 + 3 AI 整局、再来一局、请 AI 离座、并发唤醒、幂等键与权限位）同样只在本地跑，不进 CI。


### 15.4 最终审查修正（2026-09-14）

| 问题 | 处理 |
|---|---|
| add-bot 先入座、再单独写 `rooms.config.bots`，后一步失败 = AI 坐下却永远没人唤醒（普通回合没有截止时间，整桌永久卡住） | 收进 `take_seat` 的锁：`ready = is_bot`、`config.bots = true` 与入座同一事务；删掉 `p_ready` 参数与 Edge 里的读改写 |
| 同一版本被引擎拒过之后仍会重问模型，不计认领次数 | `runBotTurn`：同版本重选只走兜底（`drive.test.ts` 钉住「同一版本只问一次」） |
| 认领过期 60 秒偏长 | 20 秒（长于 `STEP_CAP_MS` 6 秒 + 查库）；注释里过时的「20s × 1 次重试」更正 |
| 看门狗周期等于阈值，实际延迟 8–16 秒 | 每秒看一眼，阈值仍是 `BOT_WATCHDOG_MS` |
| SQL 函数只 `revoke from public` | 显式 `revoke ... from public, anon, authenticated`（远端若是旧版默认权限也挡得住），pgTAP 断言 |
| `BOT_MAX_CALLS_PER_ROOM` 配错静默失效 | `Number(...) || 300` |
| 触发器 `update of is_bot` 可被改 id 绕过 | 去掉 `of is_bot`，pgTAP 断言 |
| `restart_room` 在座校验在锁外 | 先锁 `rooms` 行再查在座 |
| 劫营窗口放弃 / 超时不发事件，RPC 拒收零事件提交 → 500，整桌卡死（端到端冒烟查出，HEAD 就有） | 发 `raidPassed`；fuzz 加「被接受的动作至少一条事件」不变式 |
| 补喊 / 抓漏喊把牌桌上的骰子清掉 | `recordDice` 跳过 UNO 两个动作；骰子带 `rolledAt`，UI 按它重播动画 |
