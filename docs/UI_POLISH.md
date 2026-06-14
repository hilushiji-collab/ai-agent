# 前端交互打磨（在现有墨绿主题上增强）

> 范围：不改主题色，只在当前翡翠绿主题基础上加动画 / 渐变 / 微交互，让页面更精致、不死板。
> 涉及：聊天页（登录态 + 游客）、消息气泡、输入区、空状态。

## 一、优先项：流式 / 重新生成的"思考中"

**问题**：发消息后到第一个字返回前，助手气泡是一片空白，没有任何"正在生成"的反馈。

**方案**：新增 `TypingIndicator`（三个跳动小圆点 + 流光文案）。
- 普通对话：流式首字到达前、或点"重新生成"清空气泡后，显示"思考中"。
- 游客试用：同样接入。
- Agent：开始/步骤之间未产出内容且无运行中的工具时，气泡显示"正在思考"（运行工具时仍由 `AgentSteps` 的旋转图标接管）。

实现：`components/TypingIndicator.tsx` + global.css 的 `blink`（圆点跳动）、`shimmer`（文案流光）。
气泡内通过 `loading && !content` 判定展示。

## 二、动画与微交互（global.css）

| 类 | 效果 | 用在 |
|---|---|---|
| `.msg-in` | 进入时淡入 + 上浮（cubic-bezier 缓动） | 每条消息、空状态 |
| `.typing` / `.typing-text` | 圆点跳动 + 文字流光 | 思考中指示器 |
| `.bubble-user` / `.bubble-ai` | 渐变底（用户气泡）+ 悬浮抬升阴影 + 更柔的圆角 | 消息气泡 |
| `.avatar-ring` | 头像主色光晕 + 悬浮微放大 | 头像 |
| `.conv-item` / `.conv-active` | 会话项背景过渡 + 选中左侧色条 | 会话列表 |
| `.composer` | 输入框聚焦时主色光晕 + 边框高亮 | 输入区容器 |
| `.send-btn` | 悬浮上移放大、按下回弹 | 发送按钮 |
| `.empty-orb` | 机器人图标轻微漂浮 + 主色投影 | 空状态 |

关键帧：`msgIn` / `blink` / `shimmer` / `floaty` / `popIn`。

## 三、品牌色变量化

`global.css` 里把原先写死的品牌色（如 `#009347`）改为 `var(--brand-*)`，
变量集中定义在 `:root`（仍是当前墨绿）。好处：日后调色只改一处，气泡/登录/光晕全联动；
另派生 `--brand-glow`（主色半透明）用于聚焦/悬浮光晕。

> 注：本次**不做多主题切换**，仅做单主题的变量化与视觉增强。

## 四、改动文件
- `components/TypingIndicator.tsx`（新增）
- `theme/global.css`（动画、渐变、微交互、变量化）
- `pages/chat/MessageBubble.tsx`（思考中 / 进入动画 / 头像光晕）
- `pages/chat/index.tsx`（流式 loading 透传、Agent 思考态、输入区/发送/空状态打磨）
- `pages/chat/GuestChat.tsx`（同上，游客页一致化）
