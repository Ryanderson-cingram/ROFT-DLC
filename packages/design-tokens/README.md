# `@roft/design-tokens`

诸神降临 4.1 跨端卡通设计令牌与共享视觉基线，供 **Web（`apps/web`）** 与 **微信小程序（`apps/miniprogram` / Taro 4）** 共同消费。

## 导出内容

- `src/tokens.ts`：强类型色板、UNO 牌色、技能花色、动效曲线、层级 `Z_INDEX`、布局常量（微信胶囊安全区 `96px`、手牌 `1/3` 折叠比例 `0.64`、顶部上浮区 `36px`）。
- `src/assets.ts`：
  - 跨端静态 SVG Data URI（`ENV_HORIZON_SVG_URI`、`ARENA_ORBIT_SVG_URI`），避免小程序不支持 HTML `<svg>` 标签。
  - 引擎池全部 **20 个可玩技能** 的 `SKILL_VISUALS` 视觉映射（8 个含精绘原画、12 个内置花色渐变与卡通纹章兜底）。
- `src/tokens.css` & `src/cartoon.css`：WXSS 安全子集样式（同步挂载 `:root, page`，禁止 `backdrop-filter`、`:has()`、`svh`、`inset`、`margin-inline`）。

## 非妥协红线

1. **UNO 牌面与技能卡彻底解耦**：UNO 变色/+4/洗牌/毒牌统一炭黑底 + 四色轮核心，牌角绝不出现扑克花色；`♠ ♥ ♦ ♣` 仅专属技能卡。
2. **手牌交互规范**：最底部三栏（左 Profile + 外露技能发动｜中 1/3 折叠横滑手牌｜右 `UNO!`），严格禁止手牌竖滑，溢出显示边缘渐隐，桌面端支持鼠标滚轮横滑。
3. **纯奇幻环境底图**：所有页面背景均使用暮色星穹 + 远景剪影，绝不拿卡牌原画当背景。
