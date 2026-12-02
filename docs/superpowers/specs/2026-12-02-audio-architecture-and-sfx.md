# ROFT-DLC 音频架构与音效（SFX + BGM）整体设计 Spec

> 日期：2026-12-02。
> 适用范围：`packages/client-core`（Web + 未来 Taro 4 微信小程序共享纯逻辑）与 `apps/web`（Web Audio 引擎、BGM 回归接入、牌桌/等候室/结算音频控制）。
> **零规则改动、零引擎改动、零后端改动**：全部音频状态与事件均由既有 `ClientSnapshot`、`EventCue`、`ClientEvent[]` 派生。

---

## 1. 设计目标与行业最佳实践逐条审计

本方案严格对标商业卡牌/桌游（如 *Hearthstone*、*Marvel Snap*、*Balatro*、*UNO!* 手游）的音频工程标准，**不以「先能响」为由做技术妥协**。下表逐条列出架构决策及行业最佳实践审计结论：

| # | 架构维度 | 本方案设计 | 行业最佳实践审计结论 |
|---|---|---|---|
| 1 | **跨端逻辑隔离** | 语义 `SfxId`、事件/状态 → 音频指令规划（`planCueAudio` / `planEventAudio` / `selectBgmTrack`）、抽象接口 `AudioDriver` 全部下沉至 `@roft/client-core/audio` | ✅ **符合**。Web（Web Audio API）与未来 Taro 4 小程序（`wx.createWebAudioContext` / `wx.createInnerAudioContext`）共用同一份业务触发真相，且纯函数 100% 可单测。 |
| 2 | **SFX 播放引擎** | **Web Audio API**（单全局 `AudioContext` + `decodeAudioData` 内存缓存 + `AudioBufferSourceNode`），禁用 `<audio>` 播 SFX | ✅ **符合**。解决卡牌连摸/叠惩罚的高频重叠并发（Polyphony）、<10ms 极低延迟、iOS Safari 一次性手势解锁，以及运行时动态变调/音量调制。 |
| 3 | **母线混音与防削波** | 构建标准音频图：`Voice Gain → SFX Bus Gain → Master Gain → DynamicsCompressorNode (Limiter) → destination` | ✅ **符合**。4 人快节奏叠加事件（如同时触发技能 + 摸牌 + UNO）时由软限幅器兜底，杜绝爆音削波（Digital Clipping）。 |
| 4 | **BGM 播放与流式懒加载** | 沿用**单颗 `<audio preload="none" loop>`**，结合 350ms 音量淡入淡出（切曲）与 Ducking（重要音效闪避） | ✅ **符合**。5 首 BGM 共 ~17MB，不开音乐零流量下载；单元素确保 iOS Safari 首次手势解锁后吟游改唱永不哑火；桌面端具备平滑切曲与侧链闪避（iOS 端 `audio.volume` 只读，优雅降级不报错）。 |
| 5 | **防机械疲劳（Humanize）** | 高频物理音（出牌/摸牌/选牌/翻牌）注入随机微扰（`pitch ±6%`、`gain ±5%`）；同类音效设 40~60ms 冷却防叠爆；最大并发声部上限（16 路） | ✅ **符合**。纸牌类游戏最忌「每张牌完全同波形」的塑料感；微扰 + 冷却 + 声部上限是卡牌音频工业标配。 |
| 6 | **动态语义表现力** | 惩罚链 `+2/+4/+8...` 随累计张数递进升调；连摸/并列出多张按 55ms 交错触发并封顶 4~5 声；己方音（1.0x）略高于对手音（0.72x） | ✅ **符合**。声音直接承载局势张力与空间主次，同时避免吃 `+12` 时连响 12 声造成听觉轰炸。 |
| 7 | **双通道触发与防回声** | 通道 A（本地即时 UI 交互：选牌、按钮、开关弹窗）；通道 B（权威 `EventCue` / `ClientEvent` / 快照跃迁）。严禁同动作在两通道重复播报；`room.sync` 历史全量永不播音 | ✅ **符合**。解决联机卡牌最常见的「点击响一次 + 服务端回包再响一次」回声问题与断线重连爆音问题。 |
| 8 | **音频分级与独立控制** | **SFX 与 BGM 独立开关 + 独立音量滑杆**；`localStorage` 持久化（带 `try/catch`）；页面 `visibilitychange` 切后台自动静音/暂停 | ✅ **符合**。尊重玩家“关音乐留音效”习惯，防浏览器隐私模式白屏，切后台不扰民。 |
| 9 | **素材合规与前处理** | 100% 选用 **CC0 / 免版税商用包**（Kenney、Sonniss GDC、Freesound CC0、Pixabay/Mixkit），建立 `LICENSES.md` 台账；统一用 `ffmpeg` 裁切开头静音 + `-16 LUFS` 响度归一化 + 单声道 MP3 | ✅ **符合**。商用版权零风险；裁切开头静音消除「手感慢半拍」；响度统一保证不同素材来源混音和谐。 |
| 10 | **SSR / 测试友好** | 首帧确定性状态防 Next.js Hydration 不一致；无 `AudioContext` 环境自动退化为 `NoopAudioDriver` | ✅ **符合**。不破坏现有 Vitest / jsdom 自动化测试与服务端渲染。 |

---

## 2. 技术架构设计

### 2.1 模块分层与数据流

```mermaid
flowchart LR
  subgraph Core["@roft/client-core/audio (端无关纯逻辑)"]
    SfxTypes["types.ts\nSfxId / SoundSpec / AudioPrefs / BgmTrack"]
    BgmSel["bgm-selector.ts\nselectBgmTrack(snapshot)"]
    SfxPlan["sfx-planner.ts\nplanCueSfx / planEventSfx / planTurnSfx"]
  end

  subgraph Web["apps/web/lib/audio (Web 驱动层)"]
    Manifest["manifest.ts\nSfxId -> /sfx/*.mp3 + 混音默认值"]
    Engine["web-audio-engine.ts\nWebAudio SFX Bus + Compressor + BGM Deck + Ducking"]
    Provider["audio-context.tsx\n全局 React Provider + 首次手势解锁 + visibilitychange"]
  end

  subgraph UI["apps/web/components (消费层)"]
    Hud["AudioControl.tsx\n顶栏按钮 + SFX/BGM 独立开关与音量浮层"]
    Arena["ArenaView / DiceStage / DraftModal / BurstOverlay"]
    Room["RoomPage / ResultView"]
  end

  SfxTypes --> BgmSel
  SfxTypes --> SfxPlan
  BgmSel --> Engine
  SfxPlan --> Engine
  Manifest --> Engine
  Engine --> Provider
  Provider --> Hud
  Provider --> Arena
  Provider --> Room
```

### 2.2 音频总线拓扑（Web Audio Graph）

```
  [AudioBufferSourceNode] (per SFX voice, with playbackRate & detune)
            │
      [Voice GainNode]      ← 视角权重（己方 1.0 / 对手 0.72）× 素材基准增益 × 随机微扰
            │
      [SFX Bus GainNode]    ← 受 sfxEnabled & sfxVolume 控制
            │
   [DynamicsCompressorNode] ← threshold: -10dB, knee: 12, ratio: 6, attack: 3ms, release: 120ms
            │
      [Master GainNode]     ← 受页面前后台（visibilitychange）与总静音控制
            │
    [AudioContext.destination]

  [HTMLAudioElement (<audio preload="none" loop>)]
            │
     volume = bgmEnabled && !paused && visible ? bgmVolume * duckFactor * fadeFactor : 0
```

> **为什么 BGM 不接入 `MediaElementAudioSourceNode`？**
> iOS Safari 在 `AudioContext` 尚未解锁或切后台恢复时，`MediaElementAudioSourceNode` 存在偶发静音断流的历史坑。使用原生 `<audio>` 控制 BGM + 定时器平滑斜坡（`fadeFactor` / `duckFactor`），配合 Web Audio 管 SFX，是目前 Web 端（桌面 + iOS/Android 浏览器）兼容性最稳的黄金组合。

### 2.3 BGM 状态机（接回现有 5 首素材）

沿用并升级 [2026-08-19-bard-bgm.md](file:///Users/cingram/ROFT-DLC/docs/superpowers/specs/2026-08-19-bard-bgm.md) 的全部经验证不变量：

| 素材路径 | 曲目 | 触发条件 |
|---|---|---|
| `/bgm/lobby.mp3` | 大厅/常态牌桌曲 | 场上无吟游全局歌声，或 `chosen` 命中非歌声项（如专精定色） |
| `/bgm/huopoban.mp3` | 活泼板 | `globalPicks(snapshot)` 命中 `key === "活泼板"` |
| `/bgm/zhanzhengxu.mp3` | 战争序 | `globalPicks(snapshot)` 命中 `key === "战争序"` |
| `/bgm/yingshiyu.mp3` | 樱时雨 | `globalPicks(snapshot)` 命中 `key === "樱时雨"` |
| `/bgm/xingjinqu.mp3` | 行进曲 | `globalPicks(snapshot)` 命中 `key === "行进曲"` |

核心不变量（全部经纯函数单元测试钉死）：
1. **双闸门过滤**：`globalPicks(snapshot)`（`targeting: "global"`）+ `key in BGM_TRACKS` 白名单，不硬编码 `club-5` ID；专精定色、吟游①自身、强袭♦1② 均被拦截回落 `lobby.mp3`。
2. **封印原处暂停与续播**：唱歌座位 `statuses` 含 `"封印"` 时返回 `paused: true` 且 `src` **保持不变**，解封后从暂停时间点无缝续播。
3. **懒加载**：`bgmEnabled === false` 时绝不给 `<audio>.src` 赋值，零字节下载。
4. **切曲淡入淡出**：改唱换曲时先 180ms 淡出旧曲，换 `src` 起播后 260ms 淡入新曲（替代旧版硬切）；同曲目不变时不重设 `src`。
5. **侧链闪避（Ducking）**：播 `skill_reveal` / `uno_called` / `uno_caught` / `hands_shuffle` / `result_win` / `result_lose` 时，自动将 BGM 压低至 `35%` 持续对应时长，随后 300ms 平滑回升。
6. **iOS 首次点击即响**：在用户点击开启 BGM 的同步点击事件栈内触发 `play()` 与 `ctx.resume()`，绝不拖到异步 `useEffect` 才首次解锁。

### 2.4 混音层级与声音参数规范

| 层级 | 基准增益（相对 SFX Bus） | 典型音效 | 是否触发 BGM Ducking |
|---|---|---|---|
| **Tier 1 · 核心高光 / 情绪峰值** | `0.85 ~ 1.00` | 胜负结算、喊 UNO、抓漏喊、技能亮出、全员洗牌、异议弹反 | ✅ 是（压低 BGM 至 35%） |
| **Tier 2 · 核心对局提示** | `0.75 ~ 0.85` | 轮到自己回合、惩罚链叠加、吃下惩罚、封印/解封、骰子落地 | ❌ 否 |
| **Tier 3 · 高频物理操作** | `0.55 ~ 0.72` | 出普通牌/功能牌/王牌、摸牌、掷骰滚动、技能发动、状态变更 | ❌ 否（对手操作 × 0.72） |
| **Tier 4 · 轻 UI 反馈** | `0.28 ~ 0.42` | 手牌抬起/收回、按钮点击、定色花瓣、弹窗开合、复制房间码 | ❌ 否 |
| **BGM 底噪层** | 默认 `0.35`（可调） | 大厅曲 / 吟游四曲 | — |

---

## 3. 免费商用 / 免版税素材采购与前处理方案

### 3.1 素材来源（严格免版税可商用）
1. **Kenney Audio Packs（CC0 1.0，零署名商用）**：
   - `Casino Audio`：核心纸牌出牌、摸牌、发牌、洗牌、筹码/骰子底音。
   - `Interface Sounds` / `UI Audio`：清脆卡通按钮、勾选准备、弹窗开合、切换选卡、错误提示。
   - `RPG Audio`：奇幻金属锁链（封印）、宝箱/卷轴展开、基础魔法触发。
2. **Sonniss GDC Royalty-Free Audio Bundles（免版税商用）**：
   - 精选 3A 实录：木桌骰子翻滚与清脆落地、金属锁链崩断、雷击/重拍桌（惩罚链）、魔法冲击/反制玻璃碎裂。
3. **Freesound.org（仅筛选 `CC0` 协议）& Pixabay / Mixkit（免版权商用）**：
   - 补齐特色音：胜利号角、落幕和弦、毒药气泡、竖琴切歌、盖章封泥、倒计时滴答、契约钟声。
4. **版权审计台账**：在 `apps/web/public/sfx/LICENSES.md` 中逐条登记每个 MP3 的来源包名、原始文件名、作者、协议类型与获取日期。

### 3.2 统一前处理流水线（`scripts/process-sfx.sh`）
所有采购的原始素材必须经过统一 `ffmpeg` 规范化后才能入库 `apps/web/public/sfx/`：
- 裁切开头静音（`-50dB` 阈值），确保第 0ms 即为瞬态起音；
- EBU R128 响度归一化（`-16 LUFS`, True Peak `-1.5 dBTP`）；
- 单声道（`-ac 1`）、44.1kHz、128kbps MP3，单条控制在 4KB~20KB。

### 3.3 缺失文件零崩溃保障
在真实 MP3 尚未全部放入 `public/sfx/` 前，Web Audio 引擎支持 **优雅降级**：
- 资源加载 404 或解码失败时记为不可用，不抛未捕获异常、不重复请求；
- **待确认（见 §5 问题 3）**：在素材导入前，是否启用内置的轻量 Web Audio 程序化占位音，还是缺失文件保持静默等待真实素材放入。

---

## 4. 全项目音效清单与分阶段实施计划

### 4.1 语义 `SfxId` 全量清单（38 项）

- **P0 核心体验（15 项）**：`card_select`、`card_deselect`、`card_play`、`card_play_func`、`card_play_wild`、`card_reverse`、`card_draw`、`turn_yours`、`punish_stack`、`punish_accept`、`uno_call`、`uno_catch`、`skill_reveal`、`skill_activate`、`dice_roll`、`dice_land`、`result_win`、`result_lose`（其中选牌/取消与骰子滚/落成对计入）
- **P1 诸神特色与社交（14 项）**：`card_play_poison`、`card_play_shuffle`、`card_discard`、`uno_miscall`、`window_open`、`countdown_tick`、`draft_flip`、`draft_lock`、`seal_grant`、`seal_lift`、`status_debuff`、`status_buff`、`hands_shuffle`、`shuffle_cancel`、`dissent_reflect`、`raid_interrupt`、`alliance_form`、`hands_swap`、`bard_switch`、`result_draw`、`achievement_unlock`、`game_start`、`room_join`、`room_leave`、`room_ready`、`ui_error`、`color_pick`
- **P2 细节抛光（6 项）**：`deck_reshuffle`、`turn_end`、`marks_gain`、`marks_spend`、`ui_click`、`ui_modal`

### 4.2 分阶段实施路线

- **阶段 1（本次立即实施）：搭建完整音频技术底座 + 按新最佳实践接回 5 首 BGM**
  1. 在 `packages/client-core/src/audio/` 建立完整类型、纯函数 `selectBgmTrack`、`planCueAudio`、`planEventAudio` 及单元测试。
  2. 在 `apps/web/lib/audio/` 实现生产级 Web Audio 引擎（Master/SFX Bus + DynamicsCompressor + 冷却限流 + 随机微扰 + 多张交错 + 单元素 `<audio>` BGM 淡入淡出 + Ducking + 首次手势解锁 + `visibilitychange` 后台静音 + `localStorage` 持久化）。
  3. 在 `apps/web/components/cartoon/AudioControl.tsx` 实现符合卡通视觉规范的顶部声音按钮与 SFX/BGM 独立控制浮层，接入 [ArenaView.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/ArenaView.tsx) 与 [GamePage](file:///Users/cingram/ROFT-DLC/apps/web/app/game/%5Bcode%5D/page.tsx)。
  4. 在 [ArenaView.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/ArenaView.tsx)、[DiceStage.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/DiceStage.tsx)、[DraftModal.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/DraftModal.tsx)、[BurstOverlay.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/BurstOverlay.tsx)、[ResultView.tsx](file:///Users/cingram/ROFT-DLC/apps/web/components/cartoon/ResultView.tsx)、[RoomPage](file:///Users/cingram/ROFT-DLC/apps/web/app/room/%5Bcode%5D/page.tsx) 预埋全部标准触发钩子，并补齐完整单测。
- **阶段 2：引入免版税商用素材包（P0 + P1）与 `ffmpeg` 批量前处理**
  - 按 `LICENSES.md` 台账导入 Kenney / Sonniss / Freesound CC0 素材，经 `scripts/process-sfx.sh` 处理后落入 `apps/web/public/sfx/`，真机（桌面 Chrome + iOS Safari）听感联调。
- **阶段 3：P2 细节抛光与混音精调**
  - 补齐 P2 轻反馈音，根据实战回放微调各音效增益与 Ducking 曲线，并在后续接入 Taro 4 小程序驱动适配器。

---

## 5. 待与产品/规则确认的开放问题

1. **BGM 播放范围**：BGM 仅在牌桌页（`/game/[code]`）播放，还是希望拓展到大厅（`/`）和等候室（`/room/[code]`）也持续播放 `lobby.mp3`（跨路由不断流）？
2. **首次进入默认策略**：建议 **SFX 默认开启**（首次点击自动解锁）+ **BGM 默认静音**（手动开启才加载 17MB MP3，沿用旧 spec），是否确认？还是两者都默认开启 / 都默认静音？
3. **终局结算屏 BGM 行为**：进入结算页（`ResultView`）时，吟游的歌声是**继续循环**（旧 spec 做法），还是**切回大厅曲 / 淡出静音让位给胜负音效**？
4. **素材到位前的开发期体验**：在免版税 MP3 全部放入 `public/sfx/` 之前，缺失的 SFX 是**保持静默**，还是开启轻量 Web Audio **占位合成音**方便立刻验收触发时机？
5. **移动端 iOS 音量说明**：iOS Safari 系统限制网页脚本无法修改 `<audio>.volume`（只允许静音/播放，音量由手机侧键控制）；Web Audio 的 SFX `GainNode` 则全平台支持滑杆调音。UI 上在 iOS 端对 BGM 滑杆做隐藏或提示是否接受？
