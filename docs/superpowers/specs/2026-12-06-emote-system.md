# 牌桌表情系统设计规范（Emote System Spec）

- **日期**：2026-12-06
- **适用范围**：`packages/design-tokens`、`packages/protocol`、`apps/server`、`packages/client-core`、`apps/web`、微信小程序（Taro 4）、`design/cartoon/`
- **设计目标**：房间开局后（对局全周期），任意玩家可随时零阻塞发送预设的 **4 个统一画风表情**；遵循卡牌游戏行业最佳实践，做到 **状态机零耦合、数据库零写入、服务端权威防刷、跨端 60fps 渲染、免版权商用合规**。

---

## 1. 行业做法与最佳实践对标

| 代表作品 | 交互入口与展示 | 防刷与反骚扰 | 架构特征 |
|---|---|---|---|
| **炉石传说 (Hearthstone)** | 头像旁固定 6 格轮盘，气泡锚定头像外侧 | 发言频率节流 + 单局「屏蔽表情 (Squelch)」 | 纯瞬态广播，不进入战局日志与回放 |
| **皇室战争 (Clash Royale)** | 4 格大图标快捷栏 + 短标志音效，无文字门槛 | 冷却 CD + 全局一键静音开关（Mute）；同人连发替换旧气泡 | 客户端本地预加载静态/骨骼资源，仅传 `emoteId` |
| **漫威终极逆转 (Marvel Snap)** | 点击头像展开精简浮层，1–2 次点击极速发送 | 固定时间冷却，不遮挡牌桌主操作区 | 与出牌/结算通道完全隔离，回合内外随时可发 |
| **UNO! Mobile** | 右下角拇指热区气泡按钮，围绕 `+4 / 反杀 / 吃瘪` 派对情绪 | 服务端限频（2–3s CD）+ 滑动窗口上限 | 仅传轻量事件包，不锁房间状态机 |

### 本项目提炼的 6 条硬约束

1. **瞬态侧信道原则（Ephemeral Side-Channel）**：表情绝对不进入 `@roft/engine`（不改 `GameState`、不涨 `version`、不入 `resolutionStack`、不写 `room_events` / `RoomPersistQueue`），零 DB 写放大、零回放污染。
2. **随时零阻塞（Anytime & Non-Blocking）**：开局进入 `playing` 后，无论是否轮到自己、无论对手或 AI 是否正在行动、无论是否处于响应等待态，均可直接发送；气泡设置 `pointer-events: none` 绝不拦截出牌/抓 UNO 点击。
3. **单座单泡替换（No Stack Spam）**：同一座位同一时刻最多展示 1 个表情气泡；该座位连发新表情时，旧气泡立即替换并重置 2.4s 计时，永不堆叠糊屏。
4. **服务端权威防刷（Authoritative Rate Limiting）**：客户端展示冷却仅作 UX 提示，真正限频在 `RoomActor` 内存执行（单次冷却 `2.5s` + 30s 滑动窗口最多 6 次），防脚本刷屏与带宽放大。
5. **反打扰可静音（Mute Toggle）**：提供全局「屏蔽表情」开关（持久化在本地 `localStorage` / 微信 Storage），开启后静音且隐藏他人表情气泡。
6. **单一真相源注册表（Registry-Driven）**：所有表情元数据集中在 `@roft/design-tokens` 的 `EMOTE_REGISTRY`，协议层、服务端白名单、前端 UI、音效规划器统一读取，新增/替换表情改一处全端生效。

---

## 2. 预设 4 个表情规划（四象限派对情绪）

结合 **UNO + 诸神降临** 的高频情绪节点（叠 `+4/+8`、强袭掷 2 点、血棘封印、劫营打断、吃大罚、结盟换牌、喊 UNO），4 个预设覆盖 **4 个完全正交、低毒性（Party-Friendly）的情绪象限**：

| 槽位 | `id` | 简称 | 情绪象限 | 视觉意象 | 典型牌桌使用场景 | 配套音效语义 |
|---|---|---|---|---|---|---|
| 1 | `nice` | **赞！** | 友好 / 称赞 | 闪亮点赞 / 星星眼鼓掌 | 开局打招呼、赞美神操作、合纵连横结盟致意 | 清脆叮咚上扬短音（`emote_nice`） |
| 2 | `smug` | **得意** | 进攻 / 爽感 | 墨镜酷笑 | 甩出 `+4/+8`、强袭掷 2、劫营反杀、喊出 `UNO!` | 俏皮滑哨/轻拨弦（`emote_smug`） |
| 3 | `shock` | **啊这** | 戏剧 / 吃瓜 | 蓝汗震惊 / 炸裂惊讶 | 被叠到 `+12`、血棘突然封印、伤逝掷满点、被抓 UNO | 卡通弹跳惊叹音（`emote_shock`） |
| 4 | `boo` | **嘘！** | 喝倒彩 / 调侃 | 卡通倒竖大拇指 + 红粉动势弧线 | 对手叠牌赖皮、神抽抢胡、被血棘针对时起哄喝倒彩 | 诙谐长号滑降倒彩音（`emote_boo`） |

> 选型原则：围绕派对手牌的「点赞 / 得意 / 吃瓜 / 喝倒彩」四象限设计，用轻松诙谐的卡通语气替代恶意催促；4 枚图形在 34–44px 小尺寸下配色与轮廓辨识度极高。

---

## 3. 免版权现有图库选型与风格统一方案

### 3.1 候选免版权图库横向对比

| 图库 | 开源协议 | 风格特征 | 与 ROFT-DLC 风格契合度 | 跨端与工程成本 |
|---|---|---|---|---|
| **Microsoft Fluent Emoji — `Color` SVG（主推 ⭐）** | **MIT**（商业最宽松，仅需保留 LICENSE 声明） | 圆润饱满、明快糖果色、柔和渐变高光 | ⭐⭐⭐⭐⭐ 与 `cartoon.css` 暖紫/金边糖果风及麻薯技能原画高度融合 | GitHub `microsoft/fluentui-emoji` 原生 SVG，单张 3–10KB，本地打包零外链依赖 |
| **Google Noto Emoji Animation（进阶动效备选 ⭐）** | **Apache 2.0**（免费商用） | Google 官方动态表情，支持动态 WebP / Lottie JSON | ⭐⭐⭐⭐☆ 动态张力极强，适合派对氛围 | 4 张 128px 动态 WebP 合计 ~80KB，Web 与小程序均原生支持 WebP |
| **OpenMoji** | **CC BY-SA 4.0**（需署名且修改同协议开源） | 统一 2px 粗黑圆头描边 + 扁平色块 | ⭐⭐⭐⭐☆ 描边契合但色彩略素，SA 条款商业衍生约束略强 | 原生 SVG，体积极小 |
| **Blobmoji（社区版）** | **Apache 2.0** | 圆润布丁造型，神似麻薯吉祥物 | ⭐⭐⭐⭐☆ 造型贴合但质感偏旧，部分表情细节较少 | SVG / PNG 本地托管 |
| **Twemoji** | **MIT / CC BY 4.0** | 极简平涂几何矢量 | ⭐⭐⭐☆☆ 偏社媒图标感，缺少游戏饱满度 | SVG 极小 |

### 3.2 推荐落地方案与「画风统一」包装

- **推荐资产来源**：**Microsoft Fluent Emoji `Color`（MIT）** 对应 4 枚官方 SVG：
  - `nice` → `Star-Struck`（星星眼大笑）或 `Thumbs Up`（闪亮大拇指）
  - `smug` → `Smiling Face with Sunglasses`（墨镜酷笑）
  - `shock` → `Face Screaming in Fear` / `Astonished Face`（蓝额震惊）
  - `boo` → `Thumbs Down`（倒竖大拇指 · 喝倒彩）
- **跨端矢量托管**：将精选的 4 份 Fluent-Color 风格 SVG 以跨端 `data:image/svg+xml` URI 收敛到 `packages/design-tokens/src/emotes.ts`（与 `ENV_HORIZON_SVG_URI` / `ARENA_ORBIT_SVG_URI` 一致），**Web `<img>` 与 Taro 4 `<Image>` 零外链、零额外请求直接渲染**，彻底规避微信小程序域名白名单与网络抖动。
- **统一卡通气泡容器包装**：所有表情统一装在 **奶油白底 `#fffaf0` + 深紫 3px 粗描边 `#241338` + 暖金内光 + 指向发射者的三角气泡尖角** 内，并叠加统一的果冻弹入/悬浮轻摆动效（`@keyframes emote-pop` + `emote-wobble`），从而与游戏内 `UNO` 牌、技能卡、玩家名牌形成 100% 统一视觉语言。

---

## 4. 卡牌游戏最佳全链路架构设计

### 4.1 架构分层与数据流

```mermaid
flowchart LR
  UI["ArenaView / EmoteTray"] -->|"room.emote { emoteId }"| WS["WebSocket Gateway"]
  WS -->|"handleEmote(conn, emoteId)"| Actor["RoomActor (内存直通, 不进动作锁/落库队列)"]
  Actor -->|"1. 校验 playing & 在座 & 白名单\n2. 限频 2.5s CD / 30s 最多 6 次"| Broadcast["广播 room.emote\n{ seat, emoteId, sentAt }"]
  Broadcast --> Store["GameStore.activeEmotes\n(每座位单槽覆盖, 非阻塞)"]
  Store --> Bubble["OpponentPlate / SelfProfileDock\n(气泡展示 2.4s + 轻音效)"]
```

### 4.2 注册表设计（`packages/design-tokens/src/emotes.ts`）

```ts
export const EMOTE_IDS = ["nice", "smug", "shock", "boo"] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];

export interface EmoteDef {
  readonly id: EmoteId;
  readonly label: string;
  readonly sfxId: `emote_${EmoteId}`;
  readonly accent: string;
  readonly iconUri: string;
}

export const EMOTE_CONFIG = {
  cooldownMs: 2500,
  burstWindowMs: 30_000,
  burstMaxCount: 6,
  displayDurationMs: 2400,
} as const;

export const EMOTE_REGISTRY: readonly EmoteDef[] = [
  { id: "nice",  label: "赞！", sfxId: "emote_nice",  accent: "#ffd24d", iconUri: "..." },
  { id: "smug",  label: "得意", sfxId: "emote_smug",  accent: "#ff9b3d", iconUri: "..." },
  { id: "shock", label: "啊这", sfxId: "emote_shock", accent: "#7cc0ff", iconUri: "..." },
  { id: "boo",   label: "嘘！", sfxId: "emote_boo",   accent: "#ff6685", iconUri: "..." },
] as const;
```

### 4.3 协议扩展（`packages/protocol/src/types.ts` & `codec.ts`）

- **Client → Server**（追加至 `ClientMessage`）：
  ```ts
  | { type: "room.emote"; emoteId: string }
  ```
- **Server → Client**（追加至 `ServerMessage`）：
  ```ts
  | { type: "room.emote"; roomId: string; seat: number; emoteId: string; sentAt: number }
  ```
- **编解码校验**：`parseClientMessage` 验证 `emoteId` 为非空短字符串（≤ 32 字符）；服务端 `RoomActor` 进一步对照白名单 `EMOTE_IDS` 校验。
- **不发 `action.ack`**：表情采用 Fire-and-Forget 语义（发送成功客户端即刻收到自己的 `room.emote` 广播回显，零冗余确认包）；若被限频则静默丢弃（客户端本地也同步显示冷却倒计时）。

### 4.4 服务端权威广播与限频（`apps/server/src/room-actor.ts` & `gateway.ts`）

- 在 `RoomActor` 中新增独立内存态 `private readonly emoteHistory = new Map<number, number[]>()`（按 `seat` 存最近 30s 内的发送时间戳，**不落库、不进 `this.queue`、不碰 `RoomPersistQueue`**）。
- `sendEmote(userId: string, emoteId: string): boolean` 逻辑：
  1. 校验 `this.record.info.status === "playing"`（未开局大厅不可发；若开启结算页允许发，可扩展为 `status !== "lobby"`）；
  2. 校验 `emoteId` 在 `EMOTE_IDS` 白名单内；
  3. 查找发送者在 `members` 中的 `seat`（观战者或非本房成员直接拒绝）；
  4. 读取 `now = this.nowMs()`，裁剪 `emoteHistory[seat]` 中超过 `30_000ms` 的旧时间戳；
  5. 若距上次发送 `< 2500ms` 或窗口内次数 `>= 6`，返回 `false` 静默丢弃；
  6. 记录时间戳，直接向本房所有在线 `conns` 广播 `{ type: "room.emote", roomId, seat, emoteId, sentAt: now }`。
- **可选拓展（Bot 拟真反应，默认关闭或低频）**：后续若需要，AI 仅在吃下 ≥ +4 惩罚或喊 UNO 时以低概率（如 25%）走同一 `sendEmote` 管道发一个表情，复用全套限频与展示。

### 4.5 客户端状态与渲染层级（`packages/client-core` & `apps/web`）

- **`GameStore` 瞬态槽**：
  - `activeEmotes: Readonly<Record<number, ActiveEmote>>`（`{ seat, emoteId, seq, expiresAt }`）
  - `emoteCooldownUntil: number`（己方按钮冷却截止时间戳）
  - 收到 `room.emote` 时：若未开启 `emotesMuted`（或发送者是自己），写入 `activeEmotes[seat]` 覆盖旧值，并启动 `2400ms` 自动清理计时器；同步播放轻量音效（`gain: seat === youSeat ? 0.7 : 0.55`）。
- **z-index 层级纪律（遵守 `Z_INDEX` 单一真源）**：
  - `.emote-bubble`：`z-index: 11`（高于对手名牌 `3` / 行动中 `8` / 底部 `dock: 8`，**低于 `focus-scrim: 15` 与 `burst-stage: 22`**，保证惩罚叠链、选色轮、骰子弹窗弹出时绝对不被表情遮挡！）
  - `.emote-tray`（快捷选择盘）：`z-index: 14`（低于 `focus-scrim: 15`，点击牌桌任意空白处或按 `Esc` 自动收起）。
- **CSS 跨端安全（WXSS 子集）**：不使用 `backdrop-filter`、`:has()`、`inset`、`svh`、`margin-inline`，所有动画仅用 `transform` + `opacity`，并加入 `@media (prefers-reduced-motion: reduce)` 降级。

---

## 5. UI / UX 布局与交互细节

### 5.1 触发入口与 4 格快捷盘
- **入口位置**：位于底部三栏右侧 `.uno-col` 内，**`UNO!` 红金大圆钮正上方**（42×42px 圆形深紫金边图标钮，手机端右手拇指一步可达，桌面端视线贴近主操作区）。
- **随时可用**：即使在「等待他人回合（`.dock--dim`）」时，表情触发钮依然保持全亮与可点击（不受回合置灰限制）。
- **展开盘（`.emote-tray`）**：点击触发钮后向左上方弹出一行 **4 格大图标胶囊条**（每格 `50×54px`，上图标下 2 字短标签）+ 最右侧 **纯矢量图标静音开关**（沿用顶栏声音控制的单色 SVG 喇叭/静音图标，零系统 emoji）；点选任意表情即发射、关闭快捷盘并给触发钮启动 `2.5s` 冷却视觉提示。

### 5.3 配套牌桌操作引导强化
- **轮到己方底部渐变呼吸光晕（`.turn-bottom-glow` + `.self-col.is-my-turn`）**：等待己方操作时，牌桌底缘升起柔和的暖金径向渐变光带与底边光条缓慢呼吸（无文字遮挡，余光一眼可辨），己方 Profile 卡片保持稳态、仅头像外圈展示正圆旋转 `.turn-ring`（`.plate-avatar` / `.self-avatar-wrap` 显式设为 `inline-flex` + `line-height: 0` 杜绝行内基线撑出椭圆变形）。
- **摸牌堆可复用可摸牌动画（`.draw-pile-btn.is-drawable`）**：只要当前存在合法摸牌动作即启用可复用 `.is-drawable` 动效（金边呼吸浮起 + 柔和外圈波纹 `.draw-ring--soft` + 与右侧 `弃牌` 徽标对称的 `摸牌` 金色标签）；无牌可出时继续升级叠加 `.is-urgent` 强引导。

### 5.2 各方位气泡定位策略（零裁切、零遮挡）

| 座位方位 | 气泡锚点 | 尖角方向 | 设计考量 |
|---|---|---|---|
| **北座（`opp--north`）** | 名牌正下方（`top: calc(100% + 8px)`） | 朝上 | 避开顶部 `hud-bar` 与刘海屏安全区 |
| **西座 / 西北座（`opp--west` / `opp--nw`）** | 名牌正右侧（`left: calc(100% + 10px)`） | 朝左 | 防止向左溢出手机屏幕边缘 |
| **东座 / 东北座（`opp--east` / `opp--ne`）** | 名牌正左侧（`right: calc(100% + 10px)`） | 朝右 | 防止向右溢出手机屏幕边缘 |
| **己方（`self`）** | `self-plate` 正上方（`bottom: calc(100% + 10px)`） | 朝下 | 避开底部手牌区与 `float-cta` 居中按钮 |

---

## 6. 交互式设计稿验收点（已同步更新至 `design/cartoon/game.html`）

打开 `design/cartoon/game.html` 可直接交互体验：
1. 点击右下 `UNO!` 上方的 **表情按钮**，展开 4 格快捷盘（`赞！ / 得意 / 啊这 / 嘘！` + 纯矢量图标静音开关）。
2. 发送任意表情：己方头像正上方弹出卡通厚描边表情气泡并触发对应表情短音效，2.4s 后自动淡出；同时表情按钮进入 2.5s 冷却倒计时，连发可观察冷却态。
3. 在「我的回合」场景下可直观观察 **己方铭牌呼吸金光 + 旋转回合环 + 摸牌堆 `.is-drawable` 复用动画**；切到 `等待阿柴` 场景则收起呼吸提示，但仍可随时点击发表情。
4. 在 `场景 ▾` 演示面板点击「对手随机发表情 / 全员齐发表情」，可验证北/西/东三座的自适应方位气泡、单座替换与静音屏蔽效果。
