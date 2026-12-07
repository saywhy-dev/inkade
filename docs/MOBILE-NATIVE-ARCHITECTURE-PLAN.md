# Inkade 移动端原生化（Native-First）UX/交互设计与分层架构落地计划

> **状态**：待审阅确认（设计方案，尚未修改仓库代码）
> **基线提交**：`inkade @ main (51b7c9b9)` · `Expo ~58.0.26` / `React Native 0.88.1 (Fabric)` / `React 19.3.1`
> **对齐上游规范**：[PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md](file:///Users/euanguo/Documents/projects/personal/inkade/docs/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md) · [UNIVERSAL-PRIMITIVES-UX-SPEC.md](file:///Users/euanguo/Documents/projects/personal/inkade/docs/UNIVERSAL-PRIMITIVES-UX-SPEC.md) · [UX-DESIGN-SYSTEM.md](file:///Users/euanguo/Documents/projects/personal/inkade/docs/UX-DESIGN-SYSTEM.md) · [AGENTS.md](file:///Users/euanguo/Documents/projects/personal/inkade/AGENTS.md)

---

## 0. 执行摘要与北极星定位

### 0.1 问题根因：桌面工作台 ≠ 移动伴侣
当前 `apps/mobile` 本质是「RN 极薄外壳 + 整站桌面 Web 缩进 WebView」（`app/web.tsx`）。即便功能闭环与离线同步已跑通，在真实手机上依然暴露出系统性体验撕裂：
1. **排版失调**：桌面 Linear 高密字号（`11–14px`）直接裸跑在 `390px` 手机屏，比 iOS HIG（`17pt`）和 Material 3（`16sp`）整整小 `2–4px`，且不响应系统字体缩放。
2. **交互范式错位**：鼠标 `hover` 操作、顶栏拥挤按钮、桌面悬浮 `Popover`、无跟手转场动画、WebView 内软键盘遮挡与选区漂移，导致单手操作别扭。
3. **双端互相掣肘**：放大移动端触控热区会撑爆桌面大纲密度，收紧桌面布局又会把移动端压回不可读。

### 0.2 北极星架构原则：**“底层 100% 同源，外围 80% 真原生，重型编辑器剥壳复用”**
- **数据与业务逻辑 100% 跨端同源**：直接复用 Inkade 已经具备的零 DOM 基座（`@inkade/core`、`@inkade/i18n`、`@inkade/sdk/react`、`@inkade/sync-engine/sqlite-adapter`），绝不重写同步引擎与 API 层。
- **UI 组件仓坚决不强行同构**：不碰 `@inkade/ui`（`@base-ui/react` + `@ctrl-ui/react` + Tailwind v4 + 10 套纯 CSS 皮肤），仅通过 `@inkade/core` 共享**纯 TS 语义 Token 与零 DOM 解析器**，零破坏 Web/Desktop/Clipper。
- **富文本按 4 级分层处理**：行内只读（原生 `<Text>`）→ 块级只读（`react-native-enriched-markdown`）→ 快捷捕获/轻编辑（原生输入 + 键盘工具栏）→ 重型文档/大纲编辑（剥壳 `Editor-Only` WebView 预热单例 + 原生键盘格式条）。
- **严守仓库红线**：全部新增依赖必须为 MIT/Apache-2.0/BSD/ISC；100% `@inkade/i18n` 键对称；零违反 `.dependency-cruiser.cjs` 依赖方向。

---

## 1. 企业级知识/文档移动端 UX 对标提炼（6 条不可妥协的铁律）

综合调研 **飞书文档（Lark Docs）、语雀（Yuque）、Notion Mobile、Confluence Mobile、Linear Mobile、Craft/Bear、WorkFlowy/Tana** 以及 **iOS 26 HIG（Liquid Glass / Dynamic Type / Sheet Detents）& Android 16 Material 3（Edge-to-Edge / Predictive Back / 16sp）**，提炼出 Inkade 移动端必须内化的 6 条交互铁律：

| # | 行业标杆来源 | 核心交互铁律 | 在 Inkade 移动端的具体落点 |
| :--- | :--- | :--- | :--- |
| **1** | 飞书文档 / 语雀 / Confluence | **默认进入阅读态，显式切换编辑态** | 点开长文默认进入 `Read Mode`：滑动正文自动隐藏顶底栏，轻点文字弹出高亮/批注/复制/问 AI 菜单而**绝不误弹软键盘**；点击右下角悬浮铅笔或双击段落才显式进入 `Edit Mode`。 |
| **2** | Linear / Craft / iOS 26 HIG | **单手拇指区法则（Thumb-Zone First）** | 主导航 Tab、全局 `+` 捕获、文档目录/批注/排版/编辑触发器全部落在屏幕下半区或底部 Sheet；**手机端彻底消灭悬浮 Popover 与 Hover 按钮**，统一由原生多档 `BottomSheet` 承接。 |
| **3** | 飞书文档 / Notion / WorkFlowy / Dynalist | **键盘上方工具栏是移动编辑的灵魂** | 使用 `react-native-keyboard-controller` 原生线程 `KeyboardToolbar` 紧贴软键盘上方；大纲模式在右侧拇指区**常驻显式 `缩进 ▶ / 反缩进 ◀ / 上移 ↑ / 下移 ↓ / 聚焦`**（不把核心缩进藏在易与系统返回冲突的横滑手势里），最右侧常驻一键收起键盘。 |
| **4** | 飞书知识库 / 语雀 / Notion | **浅层靠搜索与最近，深层靠原生 Sheet/Drawer** | 绝不在手机硬塞 240px 树状侧栏。首页直达最近/今日/焦点；全局 `0ms` 本地 FTS5 搜索前置；空间切换与文章 TOC 目录走多档 Detent 原生 Sheet。 |
| **5** | Notion / Linear / Things 3 | **复杂视图降级 + 列表密度红线** | 桌面多列宽表/看板在手机自动降级为单列卡片/列表，严守 `UNIVERSAL-PRIMITIVES-UX-SPEC.md` 的 **Things 3 密度红线（每行 `≤ 3` 个元信息信号）**，点击整行开原生 Detail Sheet。 |
| **6** | 飞书文档 / Confluence / Inkade `G1`–`G6` | **批注、AI 与属性编辑走 40–75% BottomSheet** | 批注串（`G1`）、静默回涌（`G4`）、AI QuickView 摘要、文档元信息与分享全部从底部 40%–75% 多档 Sheet 滑出，**保留正文上下文可见**，绝不打断阅读位置；所有破坏性操作配 5s Undo Toast 与 Haptics 触感确认。 |

---

## 2. 移动端信息架构（IA）与 6 大核心表面交互设计

### 2.1 一级导航架构（`expo-router` `NativeTabs` + 原生 Stack）

严格对齐 `docs/UNIVERSAL-PRIMITIVES-UX-SPEC.md` 的「4 主入口 + 2 秒速记」原则，并利用你们已安装的 `expo-router ~58` 原生 `NativeTabs`（iOS 自动获得系统级 Liquid Glass 液态玻璃底栏，Android 自动适配 Material 3 导航栏）：

```mermaid
flowchart TB
  ROOT["Root Stack (Expo Router · 原生转场 + Predictive Back)"]
  TABS["NativeTabs（4 主 Tab）"]
  T1["今日 Daily\n今日焦点 + 记录流 + 回涌"]
  T2["收件箱 Inbox\n剪藏/异常左滑 Triage"]
  T3["资料库 Library\n空间 + 列表 + 高亮流 + 任务"]
  T4["协同 Threads\nADE 线程 + Diff 审查"]
  FAB["全局拇指区 + 速记\n短按 <150ms 弹 Capture Sheet\n长按直进 G3 语音捕获"]

  ROOT --> TABS
  TABS --> T1
  TABS --> T2
  TABS --> T3
  TABS --> T4
  TABS -.-> FAB

  ROOT --> DOC["doc/[docId]\n原生顶/底壳 + 剥壳 Editor-Only WebView"]
  ROOT --> CAP["capture (formSheet)\n2秒捕获 + 语音 + 拍照 + Share Intent"]
  ROOT --> SEARCH["search (modal)\n0ms SQLite FTS5 全文检索"]
  ROOT --> SETTINGS["settings/* (Stack)\n连接 / 同步诊断 / 冲突解决 / 外观与字号"]
```

> [!NOTE]
> **导航极简纪律**：单层顶栏（`≤ 4` 个常驻槽位），不放桌面端面包屑/多级筛选栏；所有二级筛选、排序、空间切换、视图切换（文档列表 / 全局高亮流 `G2` / 待办 `Tasks` / 回收站）全部收敛进原生 `true-sheet`。

### 2.2 六大核心页面精细交互剧本

#### 1. 今日工作台 `Daily`（原生 RN）
- **定位**：打开 App 的第一落点（零配置瞬开，直接从本地 SQLite Replica 水合，0 白屏）。
- **结构与交互**：
  - **顶部日期带**：横向轻滑切换前/后日，点击日期弹原生月历 `true-sheet`（带已记录小圆点）；右侧仅放「搜索」与「离线/同步小圆点（点击弹同步状态 Sheet）」。
  - **折叠式「今日焦点任务」卡**：最多展示 3–5 条高优待办，使用 `NativeInlineMarkdown` 渲染标题（可点 `[[wikilink]]`）；**轻点勾选框**带 Haptics 震动直接走 `useLocalFirstMarkdownTaskPatch` 乐观更新；**左滑**一键「顺延到明天 / 设日期 / 进详情 Sheet」。
  - **今日记录流（Daily Stream）**：展示当天大纲节点（原生渲染，点击节点圆点可聚焦缩放），底部常驻轻便的「追加一条记录…」伪输入框（点击即拉起键盘 + `KeyboardToolbar` 直接走 `useLocalFirstDailyAppend`，无需冷启 WebView！）；若需深度多级拖拽编辑整篇 Daily 大纲，点击右上角「完整编辑」秒切 `Editor-Only` 视图。
  - **静默关联回涌（`G4`）**：位于底部折叠区，仅在存在高相关笔记时低调显示 `≤ 3` 条，零红点弹窗。

#### 2. 收件箱 `Inbox`（Linear 级左滑 Triage · 原生 RN）
- **结构与交互**：
  - 顶部原生分段控件：`待处理 / 剪藏 / 同步与冲突`。
  - 列表采用 `@legendapp/list`（120fps 变高列表），每行严格 `≤ 3` 信号（来源图标+标题、单行摘要、时间/空间小标）。
  - **手势分拣（Swipe Triage）**：
    - **右滑过阈值（带触觉临界点震动）**：标为已处理/归档 + 底部 5s Undo Toast；
    - **左滑**：露出「移入空间（弹空间 Sheet）/ 转任务 / 移入回收站」三个高对比操作块。
  - **零冷启阅读剪藏**：点进单条剪藏默认先用 **`react-native-enriched-markdown` 原生秒开正文**（支持原生选字高亮/添加 `G1` 批注/查看原链接），需要深度改稿时再点「编辑」切入 `Editor-Only` WebView。

#### 3. 资料库 `Library`（知识空间 + 全局高亮流 `G2` + 待办 `Tasks` · 原生 RN）
- **结构与交互**：
  - **搜索前置**：顶部常驻原生搜索栏（点击进入 `0ms` SQLite FTS5 搜索页，支持按空间/类型/标签筛选胶囊）。
  - **横向空间切换胶囊**：`全部` + 各 Space 彩色胶囊（点击右上角「视图」图标弹 `true-sheet` 切换：`文档列表` / `全局高亮流 G2` / `任务清单 Tasks` / `回收站`；切换排序与类型过滤也在同一 Sheet 完成）。
  - **Things 3 列表密度**：行高 `>= 68pt`（标题 `16pt` 最多两行 + 单行 `13.5pt` 摘要 + 底部单行元信息：空间点 + 更新时间 + 最多 2 个标签，超出折叠 `+N`）。
  - **全局高亮流 `G2`**：原生卡片流直接用 `react-native-enriched-markdown` 渲染引用高亮与个人批注，点击卡片直接跳回原文对应锚点。
  - **任务清单 `Tasks`**：原生分组列表（今日 / 即将到期 / 无日期 / 已完成），点击任务行滑出 65% `TaskDetailSheet`（原生改截止日期、优先级、状态、子任务、并用 Tier 3 轻编辑器写任务备注）。

#### 4. 协同中心 `Threads`（ADE 线程与变更审查 · 原生 RN）
- **结构与交互**：
  - 顶部筛选胶囊：`待我决策 (waiting_input)` / `运行中` / `已完成`。
  - 每张卡片清晰展示绑定文档、宿主标识、ADE 语义状态点（复用 `packages/core` 规范色）、最新摘要（`NativeInlineMarkdown`）。
  - **原生 Diff 审查**：点进待审变更直接用抽离到 `@inkade/core` 的零 DOM `diff-model.ts` 在 RN 原生渲染增删高亮块，底部原生拇指区双按钮「应用更改 / 回退批次 (`rollbackBatch`)」。

#### 5. 极速捕获 `Quick Capture`（2 秒捕获法 + 语音融合 `G3` · 原生 `formSheet`）
- **性能硬指标**：点击全局 `+` 或接收系统 Share Intent，**`< 150ms` 内弹出并自动拉起软键盘**；零必填字段（默认直落当前 Daily/Inbox，顶部可选轻量 Space/Tag 胶囊）。
- **交互设计**：
  - 输入区采用 **Tier 3 轻编辑引擎**（Wave 0 实机 CJK IME 探针拍板：`react-native-live-markdown` / `react-native-enriched` / 原生 `TextInput` + 触发器）；
  - 紧贴键盘上方挂载原生 `KeyboardToolbar`：**🎙 语音录入（`G3` 边说边记 + 原始转写自动折进 `<Toggle>`）· 📷 拍照/选图 · `[[` 链文档（弹原生 `true-sheet` FTS5 检索）· `#` 标签 · `☑` 待办 · 发送**；
  - 离线时通过你们现有的 `captureOfflineNoteToSharedOutbox` 乐观落盘，`< 100ms` 关闭并提示「已本地保存，联网后自动同步」。

#### 6. 文档详情 `doc/[docId]`（企业级阅读/编辑双态 · 原生外壳 + 剥壳 `Editor-Only` WebView）
这是整个移动端体验的**核心战场**，彻底抛弃全页 WebView 壳：

- **① 默认进入「沉浸阅读态（Read Mode）」**：
  - **顶栏（原生 RN，下滑自动透明收起，轻点正文唤出）**：`← 返回` · `文档标题 + 同步状态微点` · `••• 更多（弹原生 Sheet：属性/标签/导出/分享/移入回收站）`。
  - **正文画布**：由根部**隐藏预热的离线单例 `Editor-Only` WebView** 承接（切换文档 `< 50ms` 无白屏），强制套用移动端阅读字号（默认 `16.5–17px`、行高 `1.65`、左右留白 `18–20px`、代码块横向丝滑滚动、Mermaid/KaTeX 居中自适应）。
  - **阅读态增强**：长文顶部提供折叠式 **AI QuickView / 摘要触发条**（按需拉取，不主动打扰）；长按正文选区呼出轻量浮层：**高亮并记批注（`G1`）· 复制 · 问 AI（滑出 60% Sheet）**。
  - **底栏浮条（原生 RN，下滑自动隐藏）**：仅 4 个大热区图标——`目录 TOC（弹 Sheet 快速跳锚点）` · `批注与反链（弹 Sheet，整合 G1 批量批注 + Backlinks + G4 回涌）` · `Aa 排版与皮肤（弹 Sheet 实时调字号/纸张/主题）` · **`✎ 编辑`（主按钮）**。
- **② 显式切换「专注编辑态（Edit Mode）」**：
  - 顶栏切换为 `完成 ✓`（显式收键盘并落盘，同时切后台/`blur` 自动 `flush_now` 零丢稿）+ `撤销 / 重做`；
  - **原生键盘上方 `KeyboardToolbar`（`react-native-keyboard-controller` 驱动，按文档类型自动切换）**：
    - **Article 长文模式**：`+ 块菜单（弹 Sheet：标题/引用/代码块/表格/分割线/Callout）` · `B` · `I` · `☑ 清单` · `[[ 链文档（弹原生 FTS5 Sheet）` · `# 标签` · `📷 图片` · `⌨↓ 收键盘`。
    - **Outline 大纲模式（对齐 WorkFlowy/Dynalist 最佳实践）**：右侧拇指区常驻 **`◀ 反缩进` · `▶ 缩进` · `↑ 上移` · `↓ 下移` · `◎ 聚焦缩放`**，左侧辅助 `☑` · `[[` · `#` · `⌨↓`；节点圆点热区放大至 `44×44pt`，点圆点聚焦子树并在顶栏显示原生可点击面包屑（`今日 > 项目X > 子节点`），每次缩进/移动附带轻柔 Haptics。

---

## 3. 移动端视觉、排版与跨端外观同步规范

### 3.1 移动端专属排版阶梯（彻底告别桌面 11–14px）

| 语义角色 | 移动端基准字号 / 行高 | 字重 | 动态字体保护 (`maxFontSizeMultiplier`) | 对比旧 WebView 现状 |
| :--- | :---: | :---: | :---: | :--- |
| 页面大标题 (`pageTitle`) | **`28pt / 34pt`** | 700 | `1.25` | 原 `20–22px` |
| 区块标题 (`sectionTitle`) | **`20pt / 26pt`** | 600 | `1.3` | 原 `15–16px` |
| 列表/卡片主标题 (`rowTitle`) | **`16pt / 22pt`** | 600 | `1.35` | 原 `14px (text-sm)` |
| 文档正文/阅读 (`proseBody`) | **`16.5–17pt / 27–28pt`** (`1.65`) | 400 | 遵循用户阅读设置 (`15–22pt`) | 原 `14–15px` |
| 次要摘要/描述 (`bodySecondary`) | **`14.5pt / 20pt`** | 400 | `1.35` | 原 `12px (text-xs)` |
| 元信息/时间/胶囊 (`caption`) | **`13pt / 18pt`** | 500 | `1.25` | 原 `10–11px` |
| 底部原生 Tab 标签 | **系统托管 (`11–12pt`)** | 系统默认 | 系统托管 | 原自定义 `11px` |

> **硬性底线**：移动端任何正文、摘要、按钮、胶囊标签**禁止低于 `13pt`**；主交互与大纲圆点热区 `>= 44×44pt (iOS) / 48×48dp (Android)`；单行列表最小高度 `52pt`，双行列表 `>= 68–72pt`。

### 3.2 跨端外观与 10 皮肤一致性治理
- **修复现有色板漂移**：代码审计发现 `apps/mobile/src/theme/tokens.ts` 当前存在字面量漂移（如 `light.ground` 为 `#f5f5f5` 而 Web `tokens-surfaces.css` 为暖纸灰 `#f6f5f2`；`light.card` 为 `#ffffff` 而 Web 为 `#faf9f6`）。
- **单一真相源方案**：在 `packages/core/src/theme/appearance-tokens.ts` 建立零 DOM 的权威语义色板与圆角表（覆盖 `4 Surface × 4 Accent × 10 Skin` 核心变量），新增静态单测断言其与 `packages/ui/src/theme/tokens-surfaces.css` 及皮肤定义 100% 数值一致。
- **移动端外观同步**：`apps/mobile` 接入 `useInkadePreferences` 双向同步 `surfaceTheme`、`accentPreset`、`uiSkinId`、`readerFontSize`、`readerPaper`；原生壳体使用语义色板（暗色采用 Inkade 暖炭黑 `#18181b` 而非纯黑 `#000`），并随 `theme_change` 同步注入 `Editor-Only` WebView，保证切肤/暗黑零白闪、零色差。

---

## 4. 技术分层架构与零违规改造蓝图

### 4.1 依赖方向与包边界（100% 遵守 `.dependency-cruiser.cjs` & `AGENTS.md`）

```mermaid
flowchart LR
  subgraph L0["零内部依赖层（纯 TS · 零 DOM）"]
    CORE["packages/core\n• Domain/Zod/Scope (已有)\n• mobile-bridge v2 (扩展)\n• markdown/inline-tokenizer (新抽)\n• markdown/syntax-wikilink & block-specs (新抽)\n• triggers/trigger-detection (新抽)\n• outline/outline-helpers (新抽)\n• track-changes/diff-model (新抽)\n• theme/appearance-tokens (新抽)"]
    I18N["packages/i18n\n• zh-CN & en-US 100% 对称"]
  end

  subgraph L1["跨平台业务逻辑层（零 DOM · 已验证）"]
    SYNC["packages/sync-engine\n• core + sqlite-adapter"]
    SDK["packages/sdk/react\n• ES2023 零 DOM Hooks\n• SyncEngineProvider\n• useLocalFirst* Mutations"]
  end

  subgraph L2W["Web / Desktop / Clipper DOM 层"]
    UI["packages/ui (保持原样 · 不强行同构)"]
    ED["packages/editor (改为引用 @inkade/core 纯逻辑)"]
    WEB["apps/web\n• 桌面工作台\n• 新增 /mobile-editor/$docId 无壳裸路由"]
  end

  subgraph L2M["Native-First Mobile 层"]
    MOB["apps/mobile (Expo 58 · RN 0.88 Fabric)\n• NativeTabs + 原生 Stack/Screens\n• Unistyles v3 / Uniwind (待定)\n• LegendList + TrueSheet + KeyboardController\n• Tier 1: NativeInlineMarkdown\n• Tier 2: react-native-enriched-markdown\n• Tier 3: PoC 选定轻编辑器\n• Tier 4: 离线预热 Editor-Only WebView 单例"]
  end

  CORE --> SYNC
  CORE --> SDK
  SYNC --> SDK
  CORE --> ED
  I18N --> UI
  UI --> ED
  ED --> WEB
  SDK --> WEB

  CORE --> MOB
  I18N --> MOB
  SYNC --> MOB
  SDK --> MOB
  WEB -. "仅打包离线 web-dist 静态产物供 /mobile-editor 加载" .-> MOB
```

> [!IMPORTANT]
> **关键边界校验**：
> - `packages/core` 绝不导入 `@inkade/i18n` 或 `react`/`react-dom`（满足 `core-zero-cross-package-i18n`）。
> - `apps/mobile` 绝不导入 `packages/ui`、`packages/editor` 或 `apps/web`（满足 `no-cross-app-imports`）。
> - `packages/editor` 抽出上述 6 个纯零 DOM 模块后，直接 re-export / 消费 `@inkade/core`，**杜绝双份解析逻辑漂移**。

### 4.2 扩展 `Editor-Only` Canvas Bridge Protocol v2（`packages/core/src/mobile-bridge.ts`）

在现有 `mobileHostToCanvasMessageSchema` 与 `mobileCanvasToHostMessageSchema` 基础上，做最小、强类型 Zod 扩展（零历史 shim）：

- **Host (RN) → Canvas (WebView)**：
  - 既有：`init`、`theme_change`（补齐 `uiSkinId` 与 `fontScale`）、`document_update`（切换预热单例内的目标文档，含 `docKind: "article" | "outline"`）、`set_mode`（`"read" | "edit"`）。
  - 新增：`exec_command`（`bold | italic | code | heading | bulletList | taskList | blockquote | indent | outdent | moveUp | moveDown | zoomIn | zoomOut | undo | redo | blur`）、`insert_at_trigger`（原生补全 Sheet 选中 `[[wikilink]]` / `#tag` / `@doc` / 块模板后精确替换触发区间）、`scroll_to_heading`（点击原生 TOC 项平滑滚至锚点）、`flush_now`（切后台/切路由前同步吐出未刷盘内容）。
- **Canvas (WebView) → Host (RN)**：
  - 既有：`ready`、`save_markdown`、`navigate_wikilink`、`open_ade_binding`、`copy_text`、`scroll_progress`、`dispatch_selection`、`open_external_url`。
  - 新增：`selection_state`（当前激活 marks/block、大纲缩进可用性、`canUndo`/`canRedo`、`zoomBreadcrumb`，驱动原生 `KeyboardToolbar` 高亮与禁用态）、`trigger_open` / `trigger_close`（输入 `/`, `[[`, `#`, `@` 时拉起原生 `true-sheet` 补全）、`toc_updated`（文档标题大纲树）、`outline_ops`（直走原生 `useLocalFirstOutlineBatch` 保持 `nodeId` 稳定）、`scroll_direction`（`"up" | "down"`，驱动阅读态原生顶/底栏自动显隐）、`dirty_state`。
- **单实例 WebView 预热池（消灭冷启白屏）**：
  - `apps/mobile` 登录并启动后，在根部后台挂载 1 个隐藏的离线 `Editor-Only` WebView（指向打包在 APK/IPA 内的 `https://appassets.androidplatform.net/mobile-editor/__preload__` / `inkade-app://localhost/mobile-editor/__preload__`）。
  - 进入 `doc/[docId]` 时直接复用该实例，通过 `document_update` 注入本地 SQLite Replica 文档内容，实现 **`< 50ms` 瞬开**且 100% 离线可用。

### 4.3 2026 MIT 依赖选型清单（全部通过 `check:licenses`）

| 包名 | 许可 | 职责 | 备选 / 降级策略 |
| :--- | :---: | :--- | :--- |
| `expo-router` (`NativeTabs` / `formSheet`) | MIT | 已安装（`~58.0.32`），原生 Tab 与 Sheet 转场 | 零新增依赖 |
| `react-native-keyboard-controller` | MIT | 原生线程键盘动画 + `KeyboardToolbar` + 彻底替代手写 `keyboard-inset.ts` | 无须降级，行业事实标准 |
| `@lodev09/react-native-true-sheet` (v4) | MIT | 原生多档 Detent BottomSheet（替代所有 Web Popover） | Expo Router `formSheet` |
| `@legendapp/list` | MIT | 120fps 变高虚拟长列表（零白屏闪烁） | `@shopify/flash-list` v2 (MIT) |
| `react-native-enriched-markdown` | MIT | Tier 2 原生块级 Markdown 只读渲染（C++ `md4c` + RaTeX + Tree-sitter） | 自绘增强 `<Text>` 分块渲染 |
| `@expensify/react-native-live-markdown` 或 `react-native-enriched` | MIT | Tier 3 快捷捕获/轻编辑原生输入（**需通过 Wave 0 中文 IME 探针**） | 原生 `<TextInput>` + `KeyboardToolbar` + 预览切换 |
| `react-native-unistyles` (v3) 或 `uniwind` + `rn-primitives` | MIT | 原生样式与多主题引擎（见第 6 节决策确认） | 原生 `StyleSheet` + Theme Context |

---

## 5. 分期垂直切片落地计划（Wave 0 – Wave 4）

严格遵循「每 Wave 端到端可编译、可实机运行、可门禁验收」原则，不搞大爆炸式重写：

### Wave 0 · 地基抽离 + 中文 IME 技术探针闸门（2–3 天）
- **目标**：先用真机 PoC 消灭最大技术不确定性（CJK IME & Fabric 依赖兼容），同时完成零 DOM 共享层解耦。
- **核心交付**：
  1. **1 天真机 PoC（隔离分支，Android 15 `g1scan` Gboard 中文拼音 + 物理/模拟器验证）**：
     - 实测 `react-native-enriched-markdown` 渲染含中文、代码、数学公式、链接胶囊的性能与零崩溃；
     - 对比实测 `react-native-live-markdown` vs `react-native-enriched` 在中文连续输入、退格、光标移动、`[[` 触发时的 IME 稳定性，拍板 Tier 3 最终引擎（任何中文吞字/跳光标即果断回退原生 `<TextInput>` + `KeyboardToolbar`）；
     - 验证 `react-native-keyboard-controller`、`true-sheet`、`@legendapp/list`、选定样式引擎在 `assembleRelease`（含 R8 混淆）下的构建与冷启动。
  2. **零 DOM 抽离至 `@inkade/core`**：迁移 `inline-tokenizer.ts`、`block-specs.ts`、`syntax-wikilink.ts`、`trigger-detection.ts`、`outline-helpers.ts`、`diff-model.ts`、`appearance-tokens.ts`；改造 `packages/editor` 直接消费 `@inkade/core`；新增 Token 数值对称性单测。
  3. **SDK & SyncEngine 原生挂载**：在 `apps/mobile/app/_layout.tsx` 挂载 `InkadeSdkProvider` + `SyncEngineProvider`（绑定现有 `expo-sqlite` 适配器与 `MobileNativeSyncTransport`）。
- **退出门禁**：`bun run check:static`（含 `licenses`/`deps`/`i18n`）、`typecheck`、`lint`、PoC Android Release APK 实机启动 + 中文输入验证通过。

### Wave 1 · 原生导航骨架、17pt 设计系统与高频只读/列表闭环（1–1.5 周）
- **目标**：用户一打开手机 App 立刻摆脱网页感——导航、搜索、资料库、收件箱、待办全部进入 120Hz 原生 RN。
- **核心交付**：
  1. 落地移动端 `16–17pt` 设计系统基础组件（`MobileRow`, `MobileSection`, `MobileSheet`, `MobileChip`, `NativeInlineMarkdown` [Tier 1], `NativeRichText` [Tier 2]）与 `useInkadePreferences` 主题同步。
  2. 落地 `NativeTabs`（4 主 Tab）+ 全局拇指区 `+` 入口 + 原生 `0ms` FTS5 搜索页（升级现有 `useOfflineSearch`）。
  3. 落地原生 **`Library`**（空间胶囊、筛选 Sheet、全局高亮流 `G2`、待办 `Tasks` + `TaskDetailSheet`、回收站）与原生 **`Inbox`**（Linear 左滑/右滑 Triage + Haptics + 5s Undo Toast + 原生秒开剪藏阅读）。
  4. 过渡期点击「编辑文档」暂走现有 WebView 路由，确保随时可发布可用。
- **退出门禁**：全套 `@inkade/i18n` 对称测试 + Android 15 Release APK 实机 120fps 列表、左滑分拣、离线搜索与视觉 QA 通过。

### Wave 2 · 剥壳 `Editor-Only` 文档页 & 原生阅读/编辑双态（1–1.5 周）
- **目标**：彻底解决移动端阅读与写作的核心体验，实现企业级 Read/Edit 分离与原生键盘工具栏。
- **核心交付**：
  1. `apps/web` 新增 `/mobile-editor/$docId` 裸路由（绕过 `AppShell`，零顶栏/底栏/侧栏，套用 `16.5–17px` 移动端舒适排版），接入 `mobile-bridge.ts` v2 协议。
  2. `apps/mobile` 落地根部隐藏预热单例 WebView 池 + 原生 `doc/[docId]` 页面：
     - 默认 **Read Mode**：下滑自动隐栏、原生 TOC Sheet、批注/反链 Sheet（`G1`/`G4`）、Aa 排版/皮肤 Sheet、AI QuickView 折叠条；
     - 显式 **Edit Mode**：`KeyboardToolbar`（Article / Outline 双模式，大纲右侧拇指区常驻缩进/移动/聚焦按钮 + 顶栏原生缩放面包屑）+ 原生 `true-sheet` 驱动的 `[[` / `#` / `/` 补全 + 离线 `flush_now` 零丢稿保证。
- **退出门禁**：双引擎文章/大纲编辑 + 中文 IME + Mermaid/KaTeX + 飞行模式冷启编辑回刷 + Revert Proof 回归测试全绿。

### Wave 3 · 原生 `Daily`、`Quick Capture (G3)`、`Threads` 与 `Settings` 闭环（1 周）
- **目标**：将剩余核心表面全部原生化，完成全路径无网页壳闭环。
- **核心交付**：
  1. 原生 **`Daily`**（日期轻滑 + 今日焦点任务 + 今日大纲记录流 + 底部轻追加入口 + `G4` 静默回涌）。
  2. 升级原生 **`Quick Capture`** `formSheet`（`< 150ms` 弹出 + Wave 0 选定的 Tier 3 轻编辑器 + `KeyboardToolbar` + `G3` 语音转写融合 + Share Intent）。
  3. 原生 **`Threads`**（ADE 状态流 + 原生 Diff 审查 + 一键应用/回退）与原生 **`Settings`**（外观/皮肤/阅读字号 + 离线同步诊断 + 原生 `ConflictResolutionSheet`）。
- **退出门禁**：覆盖 `G1–G6` 移动端主链路集成测试 + 跨账号切换隔离测试（复用 `purgeAllMobileSyncStores` + `clearWebViewStorage`）。

### Wave 4 · 减法清理与 Gate 5 全量实机验收（3–5 天）
- **目标**：清理旧全页 WebView 胶水（零 legacy shim），确保纯 Web 手机浏览器 PWA 也同步受益。
- **核心交付**：
  1. 清理 `apps/mobile/app/web.tsx` 全页套壳逻辑与废弃胶水（`apps/web` 的纯浏览器响应式 PWA 保持完好，并同步加上一套舒适的移动端字号变量让手机浏览器访问也同样易读）。
  2. 执行完整 Gate 5 验收：Android 15 Release APK（`g1scan -gpu host`）全表面功能 + 中文 IME + 飞行模式 + 48dp 触控 + `>= 16pt` 正文字号核验 + 独立视觉 QA（`0 P0 / 0 P1 / 0 P2`），以及全仓 `check:static` / `lint` / `typecheck` / `test` / `test:e2e` 全绿，更新 `docs/z2o/VERIFICATION.md` 与 `z2o-state.yaml`。

---

## 6. 动工前需你拍板的 3 个关键决策

1. **底部一级 Tab 编排**：
   - **方案 A（推荐，对齐现有 `UNIVERSAL-PRIMITIVES-UX-SPEC.md`）**：4 Tab（`今日 / 收件箱 / 资料库 / 协同`）+ 全局悬浮 `+` 速记；「任务」内嵌于「今日」焦点卡及「资料库」视图切换，搜索置于顶栏前置入口。
   - **方案 B（强任务导向）**：将「任务 `Tasks`」或「搜索 `Search`」提升为一级 Tab，把「协同 `Threads`」收纳至收件箱分段或首页入口。
2. **移动端样式引擎**：
   - **方案 A（推荐）：`react-native-unistyles` v3**（C++/Nitro 零重渲染切换主题与皮肤、强类型 TS StyleSheet、原生集成 insets/breakpoints，最贴合 Inkade 的多表面多皮肤架构）。
   - **方案 B：`Uniwind`（Tailwind v4 for RN）+ `rn-primitives`**（沿用 Web 端 Tailwind `className` 写法习惯，开发上手更快）。
3. **10 套皮肤在原生壳上的呈现深度**：
   - **方案 A（推荐）：「壳体克制原生 + 正文画布完整同步」**——原生导航与列表同步 4 Surface × 4 Accent（及各皮肤核心背景/前景/边框语义色与圆角系数），保留 iOS Liquid Glass / Android M3 系统原生手感；点进 `Editor-Only` 正文画布时完整呈现用户选择的全部 10 套皮肤。
   - **方案 B**：原生壳体也逐套精细复刻 `windows-98`/`xp`/`sketch` 等强拟物边框与阴影（工作量显著增大，且容易破坏手机原生质感）。
