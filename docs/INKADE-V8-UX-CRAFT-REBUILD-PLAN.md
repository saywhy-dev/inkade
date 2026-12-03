# Inkade V8 UX 工艺与壳层重构工程执行计划（Phase A–D）

> **文档性质**：可执行、可验收、防上下文压缩跑偏的工程施工总契约。  
> **阅读前提**：任何承接后续 Phase 的 Agent / 开发者，在动手前**只需通读 `AGENTS.md` + 本文档对应章节**即可零偏差施工；禁止依赖过往会话口头上下文或未写入本文的口头约定。

---

## 第 0 章：执行宪法、上下文压缩防跑偏协议与总控追踪表

### 0.1 七条不可违背的架构与产品硬红线

1. **宽松开源许可红线（`AGENTS.md` #1）**：严禁引入任何 AGPL / GPL / BSL 代码或依赖；所有视觉、交互与架构模式均须以干净室方式在 Inkade 现有 `@base-ui/react` + Tailwind v4 + TanStack Router / Query 栈上原生实现，每次新增依赖后必跑 `bun run check:licenses`。
2. **后端与双引擎零退化红线（`AGENTS.md` #3–#5）**：严禁推翻或绕过 `@inkade/core` 域校验与权限规则、`@inkade/db` 十端口仓储与 SQL Scope Pushdown、大纲稳定 `nodeId` 局部变更（不可整篇纯文本覆写）、文档修订快照以及 `/mcp` / `/events` / `/sync/:docId` 协议。
3. **开放宿主嵌入兼容红线（`AGENTS.md` #6 + `docs/INTEGRATION-GUIDE.md`）**：重构顶栏与右栏必须通过 [`InkadeHostActions`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/context.tsx#L80-L112) / [`InkadeViewsEnvironment`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/context.tsx#L124-L134) 进行槽位注册与降级兼容——当 `@inkade/views` 被外部宿主（Mode B/C、`data-embed="true"` 或无 `AppShell` 独立渲染）挂载且未注入宿主顶部栏槽位时，视图必须优雅回退渲染精简单行内嵌头，不能丢失操作入口。
4. **完整保留并升华既有 Wheelhouse 人机协同能力（`0fb475b` 保护条款）**：
   - Inbox **「需要你（exceptions / Need you）」** 单一优先队列、左侧队列快捷键 **`1–6` / `a`（approve） / `d`（deny）** 原地回答能力；
   - 严格区分 **Agent 自称完成（Self-reported）** 与 **Audit 审计批次「有据完成（Backed by revision batch）」** 及一键批次归滚（Undo Batch）；
   - Threads 控制台 **按文档分组**、并发冲突雷达、Approval Card 悬停暂停倒计时、以及 Inspector **`Activity` 合并时间线** 与 **`ScopeSentence`** 权限自然语言；
   - 以上行为**只许优化视觉承载与层级，严禁功能删减或回退**。
5. **强制国际化红线（`AGENTS.md` #7）**：`packages/ui`、`packages/views`、`apps/web`、`apps/clipper`、`apps/mobile` 中所有新增或改写的用户可见文案、占位符、`aria-label`、`title`、Toast 必须使用 `@inkade/i18n`（`useInkadeTranslation` / `t(...)`），并保持 `packages/i18n/src/locales/zh-CN.ts` 与 `en-US.ts` 100% 键对称与插值一致。
6. **业务实体与统计口径单源事实（SSOT）**：全站未处理/收件箱角标、注意态线程数必须由单一权威口径产出并驱动 Sidebar / Topbar / Mobile Nav / Inbox，严禁各组件独立拉全库文档重算或传入不同参数。
7. **文档同步义务**：凡修改 `packages/core/preferences.ts` 默认外观结构、`InkadeHostActions` 协议或主壳层布局规范，必须在 Phase D 同步更新 `docs/UX-DESIGN-SYSTEM.md` 与 `docs/ARCHITECTURE.md`。

---

### 0.2 八条绝对禁止回潮的反模式（Anti-Regression Blacklist）

> 以下 8 项在历次迭代中曾反复回潮破坏高级感，**任何 Phase 的 PR 中一旦重新出现，一律判为验收失败**：

1. **禁止卡片左侧彩色优先级竖条**：严禁任何 `border-l-[2px..4px]` 彩边或卡内贴边 `barClass` 色条。
2. **禁止默认亮色主题白底贴白底坍缩**：默认亮色必须保持 L0（Sidebar）与 L1（Canvas）与 L2（Card）的温润灰阶梯差；普通内容卡禁止默认携带 `--shadow-card` 悬浮阴影。
3. **禁止全局圆角膨胀**：`--radius-scale` 锁定 `1.0`；禁止对 `<= 28px` 的 Badge、TagPill、按钮、Kbd 施加放大比例或强 `superellipse` 膨胀。
4. **禁止工具栏同行高度参差与折行叠层**：同一水平工具栏内所有可见按钮/输入框/触发器高度差不得超过 `2px`（桌面标准 `28px / h-7`）；主路由顶部累计 Chrome 高度（`TopHeaderBar + 页面子工具条`）在 `1440×900` 下不得超过 `88px`（默认理想态 `44px`）。
5. **禁止纯黑 `#171717` / 纯白 `#eeeeef` 激活大砖块**：筛选条、周历条、视图切换禁用 `bg-foreground text-background` 大实心砖块；严禁把数字方块嵌套进实心黑胶囊内。
6. **禁止列表行「贴纸汤（Sticker Soup）」**：待办行与文档列表元数据默认用「轻量图标 + 裸文本 + 中圆点 `·`」呈现；同一条目内禁止同时出现空间名与源文档标题的重复带框徽章；所有常规静态 Badge 去掉默认 `1px` 实线边框。
7. **禁止窄栏与空列表出现巨型三卡扇形 `EmptyMedia`**：`InspectorPanel`（`320–340px`）、`InboxQueuePane`、`InboxDetailPane`、`ThreadsView` 列表与 `DailyFocusTasksList` 的空状态禁止使用旋转三卡背板插画与 `20px` 粗体大标题。
8. **禁止盲抄桌面 Git IDE 28px 全宽底部状态栏**：Web/PWA/嵌入中枢严禁在桌面端新增占满底部全宽的状态栏条；实时/同步/设置锚点收敛在左栏最底部静默一行，或仅在断线重连时顶部轻提示。

---

### 0.3 上下文压缩 / 跨线程接力恢复协议（Post-Compaction SOP）

当任务经历上下文摘要压缩或拆分子线程分 Phase 推进时，执行 Agent **必须**按以下 5 步恢复现场：

1. **核对施工锚点**：读取本计划第 `0.4` 节追踪表，结合 `git log -n 10 --oneline` 与 `git status --short`，明确当前刚合入的最后一个小节编号（例如已完成 `A3` 则从 `A4` 起步，严禁跨 Phase 跳步将未收敛壳层上的局部页面改歪）。
2. **严守原子 Commit 粒度**：每个里程碑（建议按 `A1–A2`、`A3–A4`、`A5–A6`、`B1–B3`、`B4–B6`、`C1–C2`、`C3–C4`、`C5–C7`、`D1–D3`）完成后立即跑验证门禁并独立 Commit，严禁积攒数百文件大杂烩提交。
3. **每次修改必跑仓内 6+1 门禁**：
   ```bash
   bun run check:licenses
   bun run check:i18n
   bun run check:motion
   bun run lint
   bun run typecheck
   bun test
   bun run build:web
   ```
4. **同步迁改旧测试，但不篡改业务底线**：当有意移除旧廉价挂件（如 `NumberTicker`、`workspace-width-toggle`、`data-shell="inset"` 默认值、常驻 `onboarding-guide-card`）时，**必须按每个 Phase 末尾指定的「旧测试迁移清单」同步更新对应 `.spec.ts` / `.test.ts`**，绝不允许为了迁就旧测试而把已删除的廉价挂件加回产品代码。
5. **禁止凭记忆臆测文件路径或样式值**：动手编辑任何文件前，先用 `read_file` 核实该文件当前实际行号与 Props 签名。

---

### 0.4 Phase A–D 全量任务追踪总表

| 编号 | 阶段 | 核心交付物与范围 | 前置依赖 | 建议 Commit 切分 | 核心量化验收门禁 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A1** | Phase A | 亮色 4 阶暖纸灰度 + `flush` 默认壳 + 默认降噪列表偏好 | 无 | `commit-A1` | `--background !== --card` 或 `surface-subtle`，`DEFAULT_APPEARANCE_PREFERENCES.shellStyle === "flush"` |
| **A2** | Phase A | `--radius-scale: 1.0` + 4/6/8/10px 圆角分档 + 剥离小元件 `superellipse` | A1 | `commit-A1` | Badge/TagPill 计算圆角 `<= 5px`，按钮/输入 `<= 7px` |
| **A3** | Phase A | 删除 `barClass` 与全仓 6 处左侧彩条，改为行内优先级图标 | 无 | `commit-A2` | 全仓 JSX/CSS 中优先级相关 `border-l-[2..4]px` 与 `barClass` 匹配数为 `0` |
| **A4** | Phase A | `Badge`/`TagPill`/`Card`/`SegmentedControl`/`Button` 原语工艺重塑 | A1, A2 | `commit-A2` | 静态 `Badge` 无描边，`Card` 默认无 `box-shadow` |
| **A5** | Phase A | `EmptyMedia` 增加 `compact` 变体并在全部窄栏/空列表替换 3 卡扇形 | 无 | `commit-A3` | Inspector / Inbox / Threads 空态无 `.rotate-10` 背板且高度 `<= 140px` |
| **A6** | Phase A | 删除 `NumberTicker` / SVG 圆环 / `#171717` 黑砖 / 常驻 `OnboardingGuideCard`，`TaskItemCard` 裸排化 | A3, A4 | `commit-A3` | `/tasks` 单屏带框胶囊较基线削减 `>= 65%`，`TasksHeaderBar` 含 0 个 odometer |
| **A7** | Phase A | 更新 `preferences.test.ts` 与相关 E2E 测试，跑通 Phase A 全量门禁 | A1–A6 | `commit-A4` | 6 项仓内校验 + `build:web` + Playwright 亮/暗全通过 |
| **B1** | Phase B | `InkadeHostActions` 新增 `PageHeaderSlot` + `activeRightRail` 协议（含 Embed 降级） | A7 | `commit-B1` | `@inkade/views` 无宿主挂载时仍自动渲染紧凑头，0 TS 错误 |
| **B2** | Phase B | `TopHeaderBar` 升级唯一 `44px` 工具栏（`28px` 控件高度宪法 + 去冗余橙块） | B1 | `commit-B1` | 顶栏内全部可见控件高度极差 `<= 2px` |
| **B3** | Phase B | 拆解 `AppShell`（`1372L`），落地 `activeRightRail` 全局互斥状态机 | B1, B2 | `commit-B2` | 任何路由下同时可见右侧栏数严格 `<= 1`，`AppShell.tsx` 瘦身 `< 650L` |
| **B4** | Phase B | `WorkspaceSidebar` 缩至 `228px` 四段式，移除底部文档模式切页与冗余一级项 | B3 | `commit-B2` | 左侧栏可见一级导航块大幅精简，无底部突变分段器 |
| **B5** | Phase B | `WorkspaceSummary` 与 `useUnifiedWorkspaceBadges` 统一全站 Inbox / Threads 角标源 | B4 | `commit-B3` | Sidebar / Topbar / Mobile Nav / Inbox 计数严格 `===`，移除冗余 `limit: 300` 拉取 |
| **B6** | Phase B | 新建 `ViewDisplayPopover`，统一收敛宽窄/密度/排序，删除全站 `workspace-width-toggle` | B1, B2 | `commit-B3` | 全仓 `[data-testid="workspace-width-toggle"]` 匹配数为 `0` |
| **B7** | Phase B | 更新 `v56` / `v35` / `embed` E2E 测试并跑通 Phase B 全量门禁 | B1–B6 | `commit-B4` | 全主路由主区占视口比例 `>= 68%`（开右栏 `>= 58%`） |
| **C1** | Phase C | `/daily` 专注画布重构（删 7 日周历黑条、空页隐藏 Composer 盒、Focus Rail 去框化） | B7 | `commit-C1` | `/daily` 顶部总 Chrome `<= 52px`，日期仅显示 1 处（无 7 列黑条） |
| **C2** | Phase C | `/tasks` Things 3 裸排清单 + Linear `Display` + 看板 `min-w-[268px]` 非空列优先 | B7 | `commit-C1` | `/tasks` 顶部 Chrome `<= 84px`（含可选搜索条），看板无 170px 挤压竖词 |
| **C3** | Phase C | `/docs/:id` 删双行粘性 77px 栏、Notion 悬浮属性行、去 4 次重复、`68–72ch` 阅读聚焦 | B7 | `commit-C2` | 文档首屏正文可用宽度在开 Inspector 时仍 `>= 60%` 视口，无粘性二排折行 |
| **C4** | Phase C | `/library` Bear/Linear 列表去卡框、Table 隐藏全空列、统一进 `Display` 菜单 | B7 | `commit-C2` | Table 默认无 100% 为 `—` 的死列，列表单行 `<= 1` 轻量标 |
| **C5** | Phase C | `/inbox` 保护 `0fb475b`「需要你」+ `1–6/a/d` + 有据完成，重塑右栏 `72ch` 审阅聚焦卡 | B7 | `commit-C3` | 快捷键分拣与 Undo Batch 全通过，空白态无大扇形 |
| **C6** | Phase C | `/threads` Zed+Linear 级执行与证据控制台（无框列表 + 连续 3 段详情 + Diff 证据直达） | B7 | `commit-C3` | 1 条数据时右区非“2 张漂浮白盒+60%空白”，可直接预览/跳转 Audit Diff |
| **C7** | Phase C | `CommandPalette (⌘K)` 精确 Raycast 级 3 列无彩噪对齐与 `Kbd` 微圆角打磨 | A2, B4 | `commit-C3` | 结果行零多余彩标，输入框至底栏键帽对齐误差 `<= 1px` |
| **C8** | Phase C | 三断点（1440 / 1280 / 390）与亮/暗双主题全回归验收 + `0fb475b` 回归套件 | C1–C7 | `commit-C4` | 全部 E2E + 视觉抽检通过，无横向溢出或遮挡 |
| **D1** | Phase D | 扩展 `scripts/eslint-plugin-inkade-architecture.mjs` 新增两项编译期硬门禁 | C8 | `commit-D1` | 故意插入左彩条或 `NumberTicker` 时 `bun run lint` 稳定报错拦截 |
| **D2** | Phase D | 新增 Playwright 视觉与布局预算门禁套件 `e2e/v8-ux-craft-gates.spec.ts` | C8 | `commit-D1` | 全路由视口占比、顶栏高、高度极差、角标一致、亮色明度步进 CI 自动断言绿灯 |
| **D3** | Phase D | 更新 `docs/UX-DESIGN-SYSTEM.md` 与 `docs/ARCHITECTURE.md` 契约说明 | D1, D2 | `commit-D2` | 文档描述与实际代码 100% 同步 |
| **D4** | Phase D | 定义远期可插拔扩展接口边界（复合 Filter & 可选 Local Vault Sync，不含本期实施） | D3 | `commit-D2` | 核心仓储与 SQL Scope 保持零侵入 |
| **D5** | Phase D | 终极全量验收与亮/暗最终态归档 | D1–D4 | `commit-D2` | 6 项脚本 + `build:web` + `test:e2e` 100% 绿灯，零警告零跳过 |

---

## 第 1 章：Phase A —— 材质、圆角与微组件“去廉价化”

> **阶段目标**：不动页面路由与壳层大骨架，先把“近看廉价”的材质对比、气泡圆角、左彩条、贴纸汤、炫技动画挂件和重框容器全部清理干净。本阶段完成后，界面在视觉质感上应直接脱离“AI 模版 / 后台拼装感”。

### 1.1 任务 A1：重建亮色 4 阶暖纸表面阶梯 & 修改默认外观偏好

- **目标文件**：
  - [`packages/ui/src/theme/tokens.css`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/theme/tokens.css)（L144–212, L382–432）
  - [`packages/core/src/preferences.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/preferences.ts)（L125–136, L237–244, L284–291）
- **现状缺陷**：默认 `surfaceTheme: "light"` 将 `--background`、`--card`、`--popover` 全设为 `#ffffff`；默认 `shellStyle: "inset"` 给主工作区套上圆角边框并把内容缩进灰托盘；默认 `libraryDisplayOptions` 全部为 `true`。
- **具体改动规格**：
  1. 在 [`tokens.css`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/theme/tokens.css#L144-L197) 中将默认 `:root`（及 `:root[data-surface="light"]`）的亮色阶梯重构为温润清晰的 4 阶梯度（保留 `light-dimmed` 稍暖偏米色作为可选深化档位，避免两者完全同值）：
     - `--studio-ground`: `#F6F5F2`
     - `--sidebar`: `#F6F5F2`
     - `--background`: `#FFFFFF`（主写作/阅读画布维持纯净纸白）
     - `--card`: `#FAF9F6`（内嵌分组面板/悬浮副卡微沉 1 阶暖灰，无需浓黑外框也能与 `#FFFFFF` 纸面分离；若需亮白卡面则新增局部工具语义或保持 `--surface-subtle: #F7F6F3`）
     - `--popover`: `#FFFFFF`（搭配 `--border-overlay: rgba(28, 25, 20, 0.11)` 与 `--elevation-overlay` 形成真正浮起层）
     - `--border`: `rgba(28, 25, 20, 0.08)`、`--sidebar-border`: `rgba(28, 25, 20, 0.07)`、`--input`: `rgba(28, 25, 20, 0.12)`
     - `--primary`: 维持碳墨主色但**禁用在普通激活态 Tab 上**（仅用于确认提交型主按钮），柔和选中高亮改用 `--surface-active: rgba(28, 25, 20, 0.055)`，暗色下 `--surface-active: rgba(255, 255, 255, 0.075)`。
  2. 在 [`packages/core/src/preferences.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/preferences.ts#L125-L136) 中更新默认值：
     - `DEFAULT_APPEARANCE_PREFERENCES.shellStyle`: `"inset"` → **`"flush"`**（让桌面全屏无缝贴边，减少外层边框线框感；Settings 中依然保留 `inset` 可切换选项以兼容偏好迁移）。
     - 在 `libraryDisplayOptionsPrefSchema` 与 `libraryPreferencesSchema.displayOptions` 默认工厂（L237–244, L284–291）中，将 `showTags` 与 `showProperties` 默认改为 **`false`**（在 List / Grid 静息默认态降噪；用户打开 `Display` 菜单或切换到 Table 视图时按需展现；`mergeUserPreferences` 仍完整兼容用户显式开启过 `true` 的历史偏好）。

### 1.2 任务 A2：手术刀式微圆角纪律（废除发泡膨胀）

- **目标文件**：[`packages/ui/src/theme/tokens.css`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/theme/tokens.css)（L65–103, L734–759）
- **具体改动规格**：
  1. 将 `@theme inline` 与 `:root` 中的 `--radius-scale` 从 `1.2` 修改为 **`1.0`**。
  2. 锁定精确分档计算 Token（当 `--radius-scale: 1`）：
     - `--radius-xs`: `4px`（供 `Kbd`、`Badge`、`TagPill`、微计数芯片使用——`20px` 高组件圆角比率从 `48%` 降至 `20%`，呈锐利矩形微倒角）；
     - `--radius-sm`: `5px`；
     - `--radius-md` / `--radius-control`: **`6px`**（供 `28px` 标准按钮、输入框、`SidebarNavLink` 使用）；
     - `--radius-lg` / `--radius-card` / `--radius-menu`: **`8px`**（供卡片、Popover、Menu 面板使用）；
     - `--radius-xl` / `--radius-dialog`: **`10px`**（供 Dialog / Command Palette 使用）。
  3. 缩小 [`tokens.css` L734–747](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/theme/tokens.css#L734-L747) 中 `corner-shape: var(--corner-shape, superellipse(1.5))` 的作用范围：**移出 `button, input, select, kbd` 与小标签节点**，将 `[data-slot="badge"], [data-slot="tag-pill"], [data-slot="kbd"], button[data-size="xs"], button[data-size="sm"], button[data-size="icon-xs"], button[data-size="icon-sm"]` 显式纳入 `corner-shape: round;` 列表（避免超椭圆在小高度元件边缘视觉上进一步显钝显胖）。

### 1.3 任务 A3：编译期彻底铲除全部 6 处卡片左侧彩色竖条

- **目标文件（按依赖下游顺序修改）**：
  1. [`packages/ui/src/patterns/kanban/task-styles.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/kanban/task-styles.ts)（L10–46）
  2. [`packages/ui/src/patterns/kanban/KanbanCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/kanban/KanbanCard.tsx)（L89–122）
  3. [`packages/views/src/components/TaskItemCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/components/TaskItemCard.tsx)（L436–446）
  4. [`packages/views/src/views/daily/DailyFocusRail.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyFocusRail.tsx)（L158–174）
  5. [`packages/views/src/views/daily/DailyFocusTasksList.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyFocusTasksList.tsx)（L92–110）
  6. [`packages/views/src/views/TasksAgendaView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/TasksAgendaView.tsx)（L254–259, L298）
  7. [`apps/web/src/index.css`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/index.css)（L67–83）
- **具体改动规格**：
  1. 在 `task-styles.ts` 的 `TaskPriorityStyleSpec` 接口与 `TASK_PRIORITY_STYLES` 中**彻底删除 `barClass` 属性**，新增语义轻量字段 `iconClass`（仅 P1 红 `text-red-500 dark:text-red-400`、P2 琥珀 `text-amber-600 dark:text-amber-400`、P3 蓝 `text-sky-600 dark:text-sky-400`、P4 灰 `text-muted-foreground`、none 隐藏）。**利用 TypeScript 编译器报错确保不漏掉任何调用点！**
  2. 清理 `KanbanCard.tsx`、`TaskItemCard.tsx`、`DailyFocusRail.tsx`、`DailyFocusTasksList.tsx` 中 `absolute inset-y-* left-0 w-[2.5px|3px]` 竖条元素，在标题旁（或右侧元数据首部）改用 `13px` 语义小旗标 / `AlertCircle` / 四格优先级点（`P1–P3` 显示，`none`/`P4` 默认克制不吵闹）。
  3. 删除 `TasksAgendaView.tsx` 中的 `priorityBorderClass` 函数及其调用，改为同样式行内小优先级点/旗标；清理 `apps/web/src/index.css` 中 `.inkade-fc-task-event` 与 `.inkade-fc-external-event` 的 `border-left-width: 3px;`，日历块改用均匀 `1px` 低对比细框 + `color-mix` 柔和粉彩底色 + 前置小圆点。

### 1.4 任务 A4：核心基础原语工艺重构（`Badge` / `TagPill` / `Card` / `SegmentedControl` / `Button`）

- **目标文件**：
  - [`packages/ui/src/primitives/badge.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/badge.tsx)
  - [`packages/ui/src/primitives/tag-pill.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/tag-pill.tsx)
  - [`packages/ui/src/primitives/card.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/card.tsx)
  - [`packages/ui/src/primitives/segmented-control.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/segmented-control.tsx)
  - [`packages/ui/src/primitives/button.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/button.tsx)
- **具体改动规格**：
  1. **`Badge` (`badge.tsx`)**：
     - 全尺寸圆角改为 **`rounded-[4px]`**（不再用 `rounded-md`）；高度收紧：`sm: "h-4.5 px-1.5 text-[11px]"`（18px）、`default: "h-5 px-1.5 text-xs"`（20px）；
     - **去掉常规静态胶囊的实线描边**：`default` / `secondary` / `info` / `success` / `warning` / `error` 默认设置 `border-transparent`（仅靠 `8%–11%` 低饱和柔和背景区分）；仅当确实作为**交互按钮/可点击边框胶囊（`variant="outline"`）**时才带 `border-border/80`。
  2. **`TagPill` (`tag-pill.tsx` L156–192)**：
     - 改为 `rounded-[4px] border-transparent` 默认态：`neutral` 态底色 `bg-muted/75`（无边框！），只有鼠标悬停交互可点击标签或激活筛选态 (`active=true`) 才呈现轻微底色加深或极细描边；`tinted` 态去除 `.inkade-tinted-tag` 强制 `border-color`，改用纯色柔底 tint（`8%–10%` 混色）。
  3. **`Card` (`card.tsx` L8–26)**：
     - 新增 `elevation?: "flat" | "raised"`，**默认 `"flat"`**：`"relative flex flex-col rounded-lg border border-border bg-card text-card-foreground"`（**移除默认 `shadow-[var(--shadow-card)]`！**）；仅弹窗确认卡或显式需要脱离平面的区块传 `elevation="raised"`。
  4. **`SegmentedControl` (`segmented-control.tsx` L23, L45, L78–86)**：
     - 取消外槽重型 `shadow-[var(--elevation-inset-field)]` 和内块高对比描边阴影，改为扁平 `border-border/55 bg-muted/65 p-0.5 rounded-[6px]`，激活滑块使用 `bg-background/95 shadow-2xs rounded-[4px]`，**子项字号统一 `text-[13px]`**（禁止出现外槽 `16px` / 子项 `14px` / 邻近按钮 `12px` 三档乱跳），同时定位退居表单内部两态选择，逐步退出各页顶栏主模式切换（Phase B/C 替换成极轻底线 Tab 或 `Display` 菜单）。
  5. **`Button` (`button.tsx` L19–31)**：
     - 强化桌面标准工具栏统一 `sm`（`h-7 / 28px`，`text-[13px]`，`[&_svg]:size-3.5`）和紧凑图标 `icon-sm`（`size-7 / 28px`）作为页头与工具栏唯一基准；明确在 JSDoc 中注释禁止在同一工具栏混用 `xs (24px)` 与 `sm (28px)`。

### 1.5 任务 A5：`EmptyMedia` 紧凑变体与窄栏空状态去扇形化

- **目标文件**：
  - [`packages/ui/src/primitives/empty.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/primitives/empty.tsx)（L5–118）
  - 调用点更新清单：
    - [`apps/web/src/components/InspectorPanel.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/InspectorPanel.tsx#L365-L378)
    - [`apps/web/src/components/inspector/InspectorThreadsTab.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorThreadsTab.tsx#L65-L76)
    - [`apps/web/src/components/inspector/InspectorRevisionsTab.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorRevisionsTab.tsx#L78-L87)
    - [`packages/views/src/views/inbox/InboxQueuePane.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/inbox/InboxQueuePane.tsx#L216-L230)
    - [`packages/views/src/views/inbox/InboxDetailPane.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/inbox/InboxDetailPane.tsx#L65-L75)
    - [`packages/views/src/views/ThreadsView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/ThreadsView.tsx#L335-L347)
    - [`packages/views/src/views/daily/DailyFocusTasksList.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyFocusTasksList.tsx#L58-L70)
- **具体改动规格**：
  1. 在 `empty.tsx` 中为 `Empty`、`EmptyMedia`、`EmptyTitle` 新增 `density?: "default" | "compact"`（或 `Empty` 通过 Context 下传 `density="compact"`）：
     - `compact` 模式下：**彻底不渲染左右 `-rotate-10` / `+rotate-10` 两张影子卡片**，`EmptyMedia` 降为单枚 `size-7` 无边框浅灰图标（`text-muted-foreground/75`、`mb-2`）；
     - `EmptyTitle` 在 `compact` 下改为 `text-[13px] font-medium text-foreground/85`（取代原本巨大的 `text-xl font-bold` `20px`）；
     - `Empty` 容器 padding 降至 `py-6 px-4 gap-2`，禁止强塞垂直大空洞。
  2. 上述 7 个窄栏与面板队列空态全部切为 `<Empty density="compact">`（其中 Inspector 空白 Tab 默认紧贴顶部分隔线排版，让出下方空间给紧邻区域或直接自然留白，不再卡在 312px 正中间吊着发灰残影）。

### 1.6 任务 A6：清理廉价炫技挂件 & `TaskItemCard` 裸排化（Things 3 + Linear 工艺）

- **目标文件**：
  - [`packages/views/src/views/tasks/TasksHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksHeaderBar.tsx)（L68–159）
  - [`packages/views/src/views/daily/DailyHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyHeaderBar.tsx)（L328–372 选日高亮样式预清理，整条 Ribbon 将在 Phase C1 拆除或替换）
  - [`apps/web/src/components/WorkspaceSidebar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/WorkspaceSidebar.tsx)（L649–665）
  - [`packages/views/src/components/TaskItemCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/components/TaskItemCard.tsx)（L181–367, L415–592）
- **具体改动规格**：
  1. **`TasksHeaderBar.tsx`**：
     - 移除 `NumberTicker` 导入与调用（L97, L156），所有分组计数与统计数字使用原生 `<span className="font-mono text-[11px] tabular-nums">{grp.count}</span>`；
     - 删除 L125–158 整个带阴影描边的 `60%` SVG 进度圆环迷你卡片；
     - 将分组按钮激活态 `bg-foreground text-background shadow-xs`（纯黑 `#171717` / 纯白砖块）替换为温和的 `bg-accent text-foreground` + 底部柔细指示，内嵌计数去掉黑框子，直接用柔和灰字数字 `({grp.count})` 或空格后 `tabular-nums` 数字。
  2. **`DailyHeaderBar.tsx`**：先消除 `daily-week-ribbon` L341 的 `bg-foreground text-background shadow-xs` 黑/白大砖块，改用柔和选中框 `bg-accent text-foreground font-semibold` 并把孤立活动圆点放到日期正下方居中小微点（直到 Phase C1 将周历条整体收进日历 Popover）。
  3. **`WorkspaceSidebar.tsx`**：移除 L649–665 常驻底部的 `<OnboardingGuideCard variant="sidebar" />`。将新手指南收编进两条静默入口：① 当工作区真实文档数 `=== 0 && isAdminPrincipal` 时在空画布中心引导区提供；② 在左侧导航设置弹窗 / 帮助 `?` 菜单内保留 `t("nav.onboardingGuideTrigger")` 可按需重开。
  4. **`TaskItemCard.tsx` 重塑（从“19 个贴纸盒子”转为 Things 3 裸排清单行）**：
     - **容器去框化**：List 模式下外容器从 `rounded-lg border border-border bg-card p-3` 改为 **无边框裸排清单行**（`border-b border-border/50 px-2.5 py-2 rounded-[6px] hover:bg-accent/55`；仅 Board 卡片模式下保留轻量 `border border-border/80 bg-card rounded-lg` 且无阴影）；
     - **元数据降级为 Tier 0 纯文本流（L181–367）**：
       - **禁止**对 `scheduledDate`、`scheduledStartMin`、`scheduledSlot`、`durationMin`、`recurrenceRule`、`dueDate`、`subtasks`、`space`、`source document`、`rollover` 使用 `<Badge>` 或 `border` 边框盒！全部改写为统一 `text-xs text-muted-foreground` + `12px` 图标 + `·`（`opacity-45`）连接（例如：`🚩 P2 · 📅 2026-11-25 · ☑ 2/5 · Daily`）；
       - **消除 `Daily` 三重复**：当任务归属是今日/某天 Daily 大纲且标题包含日期时，源上下文只显示简短可点击文本链路 `Daily · 11-25`（去掉多余的嵌套小灰标 `大纲` 和重复 Space 胶囊）；非 Daily 文档且处于非当前过滤 Space 时，只显示 `文档标题` 灰链 + 前置 12px `DocumentKindIcon`；
       - **唯一颜色提示约束**：仅 `isOverdue` 日期字色转柔和琥珀/红 (`text-warning-foreground` / `text-destructive-foreground`)；标签在 List 行最多呈现 1 个无框极浅底微标（或折叠 `+N` 仅文本），`AdeThreadChip` 在行尾仅以紧凑无框状态点+缩写形式停靠。

### 1.7 任务 A7：Phase A 旧测试迁移清单与验收门禁

- **必须同步更新的现有测试（严格核对后列出，禁止留坏或回退产品改造）**：
  1. [`packages/core/src/preferences.test.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/preferences.test.ts)（L75 等）：因 `shellStyle` 默认变为 `"flush"`、`showTags`/`showProperties` 默认变为 `false`，更新对应默认快照断言（仍保留用户覆盖写入为 `"inset"` / `true` 时的深合并持久化校验）。
  2. [`e2e/settings-chrome-mobile.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/settings-chrome-mobile.spec.ts#L35)：将初始 `data-shell` 断言从 `"inset"` 改为 `"flush"`（测试切换到 `"inset"` 依然通过）。
  3. [`e2e/v3-studio-upgrade.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v3-studio-upgrade.spec.ts#L88-L137) & L384–404：更新默认 `data-shell` 断言为 `"flush"`；将常驻侧栏 `onboarding-guide-card` 测试迁移为“空工作区或帮助入口打开新手引导清单”验证。
  4. [`e2e/v35-agent-motion.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v35-agent-motion.spec.ts#L607-L625) 与 [`e2e/v6-enterprise-evolution.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v6-enterprise-evolution.spec.ts#L180-L190)：将 `[data-slot="number-ticker"]` 存在性断言替换为纯静态数字 `tabular-nums` 洁净文本断言（保持无 `"0123456789"` 脏序列与 Tasks Inbox 隔离断言不变）。
- **Phase A 量化验收标准（全部满足才允许进入 Phase B）**：
  - [ ] 默认亮色 `html` 计算样式：`--radius-scale === "1"`、`Badge` 实测 `borderRadius <= 5px`、Sidebar(`--sidebar`) 与画布(`--background`)与卡片(`--card`) 存在明显可见明度差，默认 `Card` `boxShadow === "none"`；
  - [ ] 全仓检索 `barClass`、`border-l-[3px]`（优先级相关）与 `NumberTicker`（在页头/统计条中）均为 `0` 处；
  - [ ] `/tasks?view=list` 首屏（2–5 条任务）可见带边框胶囊数量相比基线（19 个）下降 `>= 65%`；
  - [ ] 通过 `bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun test && bun run build:web` 及迁移后的 E2E 测试。

---

## 第 2 章：Phase B —— 44px Single-Chrome 顶栏槽位、4 段左栏、互斥右栏与统一角标源

> **阶段目标**：彻底解决顶栏多层堆叠（`133px–215px`）、左栏 11 块膨胀（35 控件）、右栏四处并开挤压中心（最低 `27%`）以及 Topbar/Sidebar/Server 三方角标数值冲突。同时不破坏外部 Embed 宿主的无壳层独立挂载能力。

### 2.1 任务 B1：设计 `InkadeHostActions` 顶栏槽位协议与 `activeRightRail` 宿主接口

- **目标文件**：
  - [`packages/views/src/context.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/context.tsx)（L80–149）
  - 新增文件：`packages/views/src/components/PageHeaderSlot.tsx` `[NEW]`
- **具体改动规格**：
  1. 在 `packages/core` 或 `packages/views/src/context.tsx` 中定义唯一右侧栏互斥标识：
     ```ts
     export type WorkspaceRightRailKind = "focus" | "inspector" | "toc" | "comments" | "ask";
     ```
  2. 在 `InkadeHostActions`（`context.tsx:80`）增加槽位管理与互斥调度回调（全部保持可选以保证 `@inkade/views` 向后兼容）：
     - `registerPageHeaderActions?: (node: React.ReactNode | null) => void`（或通过挂载目标 DOM/Portal `headerSlotTarget` 注入渲染到全局 `TopHeaderBar` 右侧槽位）；
     - `setActiveRightRail?: (rail: WorkspaceRightRailKind | null) => void`；
     - `toggleRightRail?: (rail: WorkspaceRightRailKind, payload?: { readonly inspectorTab?: InspectorTab }) => void`；
     - `activeRightRail?: WorkspaceRightRailKind | null` 同步到 `InkadeViewsEnvironment`。
  3. **Mode B/C Embed 降级规则**：编写 Hook `usePageHeaderIntegration(renderActions: () => React.ReactNode)`。当 `hostActions.registerPageHeaderActions` 存在（运行在 Inkade Web AppShell 内）时，视图把页面动作注入顶栏右侧唯一槽位，**自身不再向下多出一整排重复页头**；当运行在外部 Embed 宿主且未提供槽位（`!hostActions.registerPageHeaderActions`）时，仅渲染一层极简 `h-10 (40px)` 单行本地顶栏作为降级兜底，绝不出现双层顶栏。

### 2.2 任务 B2：`TopHeaderBar.tsx` 收口为唯一 `44px` 工具栏（`28px` 控件高度宪法）

- **目标文件**：
  - [`apps/web/src/components/TopHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/TopHeaderBar.tsx)（L207–532）
  - [`apps/web/src/components/top-header/TopHeaderBreadcrumb.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/top-header/TopHeaderBreadcrumb.tsx)
- **具体改动规格**：
  1. **严格视觉分区（`h-11 / 44px`，单行禁止折行 `flex-nowrap`）**：
     - **左区**：折叠栏触发器（仅折叠态显示）+ 面包屑 / 当前页标题（点击可跳 Space / Daily 日历选择）；
     - **中区**：留白呼吸（若页面需要极轻主视图底线 Tab，如 Tasks 的分桶词，在 `>=1024px` 才允许轻量居中或紧邻标题，高度严格锁在 44px 顶栏内，禁止撑高折行）；
     - **右区（槽位总上限硬约束）**：
       - 页面槽位注入区：**最多 2 个高频主操作 + 1 个 `Display / …` 菜单触发器**；
       - 运行中 Agent 工具活跃点：仅当 `activeAgentTools.length > 0` 时展示 1 个低调 `18px` 纯文本呼吸微标（无绿边框大药丸）；
       - 全局动作：仅保留 **1 枚统一右栏切换触发器**（在当前页面对应 Focus/Inspector/TOC 状态，按 `⌘.` 触发）；
       - **彻底移除**：取消亮/暗主题按钮长期占据顶栏（移入左栏底部锚点与 `⌘K`），取消与 Sidebar 重复的橙色 `topbar-quiet-activity-pill` 文本按钮，取消顶栏右侧冗余绿点（连线状态移至左栏最底部）。
  2. **控件对齐强制规定**：`TopHeaderBar` 内所有交互按钮全部使用 `size="sm"` 或 `size="icon-sm"`（**唯一高度 `h-7 / 28px`**、`text-[13px]`、`size-3.5` 图标），彻底消除 `20px / 24px / 28px / 30px` 参差。

### 2.3 任务 B3：拆解 `AppShell.tsx` 并落地 `activeRightRail` 全局互斥状态机

- **目标文件**：
  - [`apps/web/src/components/AppShell.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/AppShell.tsx)（当前 `1372L`）
  - 新增模块建议（`apps/web/src/components/shell/`）：
    - `apps/web/src/components/shell/RightRailManager.tsx` `[NEW]`
    - `apps/web/src/components/shell/ShellShortcutsBridge.tsx` `[NEW]`
    - `apps/web/src/components/shell/ShellDialogsRegistry.tsx` `[NEW]`
- **具体改动规格**：
  1. 将 `AppShell.tsx` 拆解为聚焦的壳层组合容器（拆分后 `AppShell.tsx` 控制在 `<= 650L` 之内）。
  2. **全局唯一互斥右栏状态机 (`RightRailManager`)**：
     - 同一时间只能存在 **0 或 1 个** 右侧栏面板（宽度统一受控在 `320px–340px`，左缘单像素 `border-l border-border/80`，去内部外框阴影）：
       - `"inspector"`：`InspectorPanel`（Threads / Backlinks / Activity，替代原独立 `Revisions` 冗繁分支）；
       - `"focus"`：原 `DailyFocusRail` 作为标准右栏内容挂载在此槽位，**禁止它在 `<main>` 内另行站出一列与 `InspectorPanel` 同时打开**；
       - `"toc"` / `"comments"`：长文目录或边缘批注抽屉打开时自动互斥替换 `inspector` / `focus`；
       - `"ask"`：`AskInkadeDrawer` 打开时关闭其他右栏。
     - **与分屏 Split 联动护栏**：在 `< 1440px` 视口下，开启文档双栏 Split (`WorkspaceSplitPane`) 时自动将 `activeRightRail` 设为 `null`；打开任意 `activeRightRail` 时若总宽不足，优先折叠收窄辅助列，保证主区有效宽度始终 `>= 58%`。
  3. 同步兼容保留 `preferences.daily.focusRailOpen`：开启 Daily 时若用户上次打开 Focus，直接映射到 `activeRightRail = "focus"`；切换出 `/daily` 时自动还原或切为该页默认。

### 2.4 任务 B4：`WorkspaceSidebar.tsx` 收紧至 `228px` 极简四段式

- **目标文件**：
  - [`apps/web/src/components/WorkspaceSidebar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/WorkspaceSidebar.tsx)（757L）
  - [`apps/web/src/components/workspace-sidebar/SidebarNavLink.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/workspace-sidebar/SidebarNavLink.tsx)
- **具体改动规格**：
  1. **宽度与零重排折叠**：默认 `fixedWidth = 228`（拖拽范围 `204px–320px`）；内部包裹层固定宽度确保收起动效时左侧图标纹丝不动、零抖动。
  2. **从 11 区压缩为严格 4 段**：
     - **第 1 段（顶区）**：工作区菜单 + `+` 快捷新建钮 + 纯净 `⌘K` 搜索触发框（去掉杂乱阴影，固定 `h-7`）；
     - **第 2 段（核心工作流 5 项，保持清晰焦点）**：
       1. `Inbox`（显示唯一权威未处理计数）；
       2. `Today`（Daily 今日入口）；
       3. `Tasks`（全局待办，**取消常驻数字徽标造成日常焦虑**，仅作为纯粹列表入口，或仅当存在今日逾期时极低调灰色数字）；
       4. `Library`（含 `知识图谱` 作为 Library 内部一个视图入口，不再单独占据 1 级侧栏槽位）；
       5. `Threads`（`Agent 控制台`：**彻底移除侧栏独立的 `Ask Inkade` 与 `连接 AI · MCP` 一级链接**——`Ask Inkade` 走 `⌘K` / 右栏触发，`连接 AI · MCP` 收进 `Settings > AI 与 MCP` 并在首次无绑定时在 `/threads` 空态提供直达按钮；平时零数字噪声，仅存在 `waiting_input` 或 `running` 时在行尾亮一颗 6px 状态圆点）。
     - **第 3 段（知识组织）**：`置顶`（上限显示 5 条 + 折叠更多）、`Spaces` 目录树、`精选视图 / 标签`（Tags 默认保持折叠状态 `tagsExpanded = false`）。
     - **第 4 段（安静底部状态锚点，取代错误的 28px 全宽底栏）**：高 `36px` 贴底一行（`border-t border-sidebar-border`）：左侧 **连接状态微点 + 文字**（`已同步` / `离线重连中`），右侧 **亮/暗切换微图标 + 废纸篓图标 + 设置齿轮**。
  3. **彻底拆除底部突变的文档切页器（`WorkspaceSidebar.tsx:667-705`）**：打开文章时，左侧边栏**永远稳定显示全局导航与 Spaces 树**，不再突然在底部冒出一个 `空间树 | 文档大纲` 重型凹槽分段器（文档大纲统一归位于右侧互斥槽 `activeRightRail = "toc"`）。

### 2.5 任务 B5：终结三方角标漂移 —— 统一 `WorkspaceSummary` 与 `useUnifiedWorkspaceBadges`

- **目标文件**：
  - [`packages/core/src/types/search.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/types/search.ts#L40-L60)
  - [`packages/core/src/inbox.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/inbox.ts#L575-L588)
  - [`apps/server/src/services/workspace-service.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/services/workspace-service.ts#L122-L236)
  - 新增 Hook：`packages/sdk/src/react/use-unified-badges.ts` `[NEW]`（或放进 `packages/views/src/lib/use-unified-badges.ts`，若依赖 `useInboxLocalState` 则**应置于 `packages/views/src/lib/`** 并严守 `AGENTS.md` 包依赖方向！）
  - 消费点同步替换：
    - [`apps/web/src/components/WorkspaceSidebar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/WorkspaceSidebar.tsx#L210-L232)
    - [`apps/web/src/components/TopHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/TopHeaderBar.tsx#L168-L178)
    - [`apps/web/src/components/top-header/MobileNavChrome.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/top-header/MobileNavChrome.tsx#L79-L98)
- **具体改动规格**：
  1. 在 `WorkspaceSummary`（`packages/core/src/types/search.ts:40`）与 `WorkspaceService.getSummary()`（`workspace-service.ts:122`）补全权威服务端摘要字段：
     - `runningThreadsCount: number`（正在运行的绑定数）；
     - `failedThreadsCount: number`（失败数）；
     - `waitingThreadsCount: number`（含待确认问询）；
     - `attentionThreadsCount: number`（权威合并 `waiting_input || failed || unreadResult` 口径，确保不再遗漏 `failed` 线程）；
     - `unreadDigestDocsCount: number`（未读 Agent 改动文档数）与 `failedBriefingsCount: number`。
  2. 在 [`packages/views/src/lib/use-unified-badges.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/lib/) 抽离**全局唯一的前端 Badge 计算 Hook**：
     - 统一读取 `useInboxLocalState`（snooze/unread map）与共享 query cache 中的 `docs` / `bindings` / `briefingRuns` / `spaces`，输出 `{ inboxExceptionCount, inboxTotalActiveCount, runningThreadsCount, attentionThreadsCount, hasRunningAgent }`；
     - `WorkspaceSidebar`、`TopHeaderBar`、`MobileNavChrome` 与 `InboxView` **必须全部调用这同一个 Hook / Selector**，彻底消除 `TopHeaderBar` 漏传 `bindingSnoozeMap` / `bindingUnreadMap` 引起的数字不一致，并删除 `TopHeaderBar` 上冗余未用的 `useInkadeAuditBatches` 查询。

### 2.6 任务 B6：新建通用 `<ViewDisplayPopover />` 并全站清除 `workspace-width-toggle`

- **目标文件**：
  - 新增组件：[`packages/views/src/components/ViewDisplayPopover.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/components/) `[NEW]`
  - 删除 `workspace-width-toggle` 调用点：
    - [`packages/views/src/views/daily/DailyHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyHeaderBar.tsx#L243-L280)
    - [`packages/views/src/views/tasks/TasksHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksHeaderBar.tsx#L184-L203)
    - [`packages/views/src/views/ThreadsView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/ThreadsView.tsx#L220-L235)
    - 以及 `DocumentListView` / `LibrarySharedControls` 中独立宽度或杂项按钮。
- **具体改动规格**：
  1. `<ViewDisplayPopover />` 参照 Linear `Display` 浮层设计（`w-64`, `rounded-lg`, `h-7` 统一触发按钮 `显示 / Display`）：
     - 第一区（可选 `viewModes`）：用简洁 2–4 格卡片切换列表/看板/表格/日程（替换暴露在页头的重型 `SegmentedControl`）；
     - 第二区（分组与排序）：Select 下拉；
     - 第三区（版式与密度）：单排紧凑开关：`紧凑密度`、`居中窄版 / 铺满宽度`（持久化至 `updatePreferences({ layout: { workspaceCanvasWidth } })`，供偏好持久化不丢能力但不污染顶栏）、以及按视图配置的“显示字段开关芯片”（标签、摘要、属性、ADE 状态）。

### 2.7 任务 B7：Phase B 旧测试迁移清单与验收门禁

- **必须同步更新的既有 E2E**：
  1. [`e2e/v56-width-persistence.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v56-width-persistence.spec.ts#L5-L150)：修改原测试里直接点击 `[data-testid="workspace-width-toggle"]`、点击 `[data-testid="daily-header"]` 的定位，改为点击全局顶栏 `[data-testid="view-display-trigger"]` 打开 `ViewDisplayPopover` 切换 `居中版式 / 铺满版式` 并验证持久化，且验证 `DailyFocusRail` 与 `InspectorPanel` 的严格互斥切换行为。
  2. [`e2e/v35-agent-motion.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v35-agent-motion.spec.ts#L337)：原验证顶栏 `[data-slot="topbar-agent-activity"]` 或 `topbar-quiet-activity-pill` 橙色大块者，适配为顶栏静默状态锚点 + 左栏统一 `Inbox` 角标断言。
  3. [`e2e/embed.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/embed.spec.ts)：新增验证当 `@inkade/views` 处于无 `AppShell` 嵌入态时，`usePageHeaderIntegration` 能回退渲染单行 `40px` 内嵌头，不丢按钮且不现双栏。
- **Phase B 量化验收标准**：
  - [ ] 1440×900 下 `/daily`、`/tasks`、`/library`、`/docs/:id`、`/inbox`、`/threads` 顶部累计 Chrome 高 `<= 88px`（默认态无搜索行时 `44px`），且 `TopHeaderBar` 内所有控件实测高度极差 `<= 2px`；
  - [ ] Sidebar 宽 `228px`，`[data-slot="app-inspector"]` 与 `[data-testid="daily-focus-rail"]` **绝不同时存在于 DOM 可见区**；
  - [ ] 打开 `Inbox`、`/daily`、`/tasks` 时，Sidebar Inbox 角标数字、Mobile Nav 角标与 `/inbox` `exceptions` Tab 计数完全一致。


---

## 第 3 章：Phase C —— 6 大核心页面与核心组件逐页高工艺重构

> **阶段目标**：在 Phase A 换骨材质与 Phase B 单顶栏/互斥右栏基础上，逐页把杂乱拼装界面升级为专注、节制、高信噪比的标杆级工作台，同时**100% 保护与升华 `0fb475b` 的人机协同流程**。

### 3.1 任务 C1：`/daily` 每日大纲 —— 专注流式画布（对标 Tolaria + Reflect + Linear Agents）

- **涉及文件**：
  - [`packages/views/src/views/DailyOutlineView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DailyOutlineView.tsx)
  - [`packages/views/src/views/daily/DailyHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyHeaderBar.tsx)
  - [`packages/views/src/views/daily/DailyAgentAndStreamSection.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyAgentAndStreamSection.tsx)
  - [`packages/views/src/views/daily/DailyFocusRail.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyFocusRail.tsx)
  - [`packages/views/src/views/daily/DailyWorkspaceStrips.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/daily/DailyWorkspaceStrips.tsx)
  - [`packages/ui/src/patterns/DailyReviewCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/DailyReviewCard.tsx)
- **布局与交互改造规范**：
  1. **拆除 4 层叠顶与 7 日周历黑条（`DailyHeaderBar.tsx` L328–372）**：
     - 彻底移除 `<nav data-testid="daily-week-ribbon">` 横铺 7 等分黑条；
     - 将日期选择器 `2026 年 11 月 25 日 · 星期三 ▾`、`relBadge`（`今日 / 昨日` 纯文本灰字）以及 `< 今天 >` 与 `回顾` 轻量状态钮整合进 `44px` 顶栏槽位（via `<PageHeaderSlot />`）；点击日期直接打开带 `MiniCalendarHeatmap` 与快速跳日的月历 Popover（取代原周历栏功能）；
     - 取消页面内额外的 `Outline / Kanban / Tasks` 重型凹槽分段器与 `workspace-width-toggle`，把每日 `Outline / Kanban / Tasks` 视图切页与 `Stream` 连续流开关收进 `<ViewDisplayPopover />`。
  2. **清理空白页中间的 Composer 干扰盒（`DailyAgentAndStreamSection.tsx` L102–116）**：
     - 当页面无活跃 Agent、无引用卡且今日节点为空或光标在写作中时，**不再在画布底部挂一个常驻 `AgentComposerPanel` 卡片盒**；
     - 保留完整快捷键与触发路径：在大纲内输入 `/dispatch`、按 `⌘J`、或点击顶栏 `<ViewDisplayPopover />` / `More` 菜单里的「派发给 Agent」才滑出轻量 Composer。
  3. **把 `DailyFocusRail` 迁入唯一互斥右栏，消除套框与标题重复（`DailyFocusRail.tsx` L95–604）**：
     - 取消 `FocusRail` 自带的两个圆角外框 `<section className="rounded-lg border ...">` 改为无外框 `divide-y divide-border/70` 横贯发丝线分组；
     - 完整保留 `0fb475b` 刚落地的 **行内待确认问询原地回答**能力，去掉无意义大计时器噪音，状态芯片改用 `4px` 微圆角；
     - 修复 `当日新建文档` 列表（`DailyFocusRail.tsx` 后半段）把 `Daily · 2026-11-29` 和第二行灰字 `Daily` 重复印两遍的问题，改为紧凑单行 `图标 · 标题 · 更新时间`。
  4. **收口状态重复轰炸**：同一个 `running` ADE 会话仅在：① `WorkspaceSidebar` Threads 点位亮微小脉冲点；② 绑定节点行尾渲染 1 枚轻薄 `4px` `AdeThreadChip`（非运行中不占强色）；不再在 `DailyQuietTriageStrip` + `ActiveAgentPanel` + `Topbar` 多重报警。
- **专项验收**：
  - [ ] `/daily` 在 1440×900 下顶部总 Chrome `<= 52px`，日期文本在整个主视口只出现 `1` 处，`[data-testid="daily-week-ribbon"]` 不存在；
  - [ ] 空白今日 `/daily` 打开后主区域视觉中心只有日期头与干净可聚焦大纲输入框；
  - [ ] `/daily/2026-11-25` 打开右栏 `focus` 时，`InspectorPanel` 处于关闭态且无 2.5px 左彩条。

---

### 3.2 任务 C2：`/tasks` 全局待办中心 —— Things 3 裸排 + Linear 高密度工作台

- **涉及文件**：
  - [`packages/views/src/views/TasksView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/TasksView.tsx)
  - [`packages/views/src/views/tasks/TasksHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksHeaderBar.tsx)
  - [`packages/views/src/views/tasks/TasksFilterBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksFilterBar.tsx)
  - [`packages/views/src/views/tasks/TasksVirtualList.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksVirtualList.tsx)
  - [`packages/views/src/views/TasksBoardView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/TasksBoardView.tsx)
  - [`packages/views/src/views/tasks/TasksQuickAddBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/tasks/TasksQuickAddBar.tsx)
- **布局与交互改造规范**：
  1. **顶栏与工具条收编（215px → 44px + 按需 36px 搜索筛选条）**：
     - `44px` 顶栏槽位放置：`全局待办中心` + 轻平面底线分桶 Tab（`全部 · 今日 · 逾期 · 待安排 · 已派发 ADE`，选中项仅 `border-b-2 border-foreground/85` + 普通字重变深，**0 实心黑砖、0 `NumberTicker`、0 SVG 圆环**）+ 右侧 `+ 新建`、`筛选 (F)` 与 `<ViewDisplayPopover />`（收纳 `清单 / 看板 / 日程`、`按日程 / 优先级分组`、`显示已完成`、`宽窄画布`）；
     - 快速新建栏 `TasksQuickAddBar` 默认折叠（点击 `+ 新建` 或按 `N` 就地展开 36px 快捷输入框）。
  2. **清单模式 `TasksVirtualList` + `TaskItemCard`（参照 Things 3 裸排清单）**：
     - 无外框清单流：居中或全宽画布中直接按分桶（如 `逾期` / `今日` / `随时`）小标题分组渲染裸排清单行，仅保留极其轻微的 `border-b border-border/45` 分隔；
     - 交互动作（安排日程 / 派发 ADE / 定位原文 / 删除）默认隐藏，**仅在行 hover / focus-within 时右端以 `h-7` 淡入**。
  3. **看板模式 `TasksBoardView.tsx` 窄列拥挤彻底治理**：
     - 禁止固定 6 列把宽卡挤成 `~170px` 一字排长龙：**所有非空看板列最小宽度锁定 `min-w-[268px]`（容器横向平滑滚动）**；
     - **0 条任务的空状态列**（例如未来某周或空优先级）默认折叠收进看板最右侧的紧凑垂直栏或由 `Display > 显示空列` 开关控制（需支持拖拽展开为可落区，避免默认占屏铺出 4 个大虚线空框）。
  4. **默认视图建议**：`preferences.ts` L256 确保新安装默认 `tasks.viewMode` 为 **`"list"`**（当前已是 `"list"`，需核实 Showcase seed 或本地库不要预设为 6 列 board 干扰新用户首次体验）。
- **专项验收**：
  - [ ] `/tasks?view=list` 顶栏高度唯一一致（`28px` 控件，极差 `<= 2px`），累计顶部 Chrome `<= 84px`；
  - [ ] `/tasks?view=board` 在 `1440×900` 下任何可见看板列卡片宽度 `>= 260px`，无 2 个字竖向强制折行。

---

### 3.3 任务 C3：`/docs/:id` 文档阅读与编辑 —— Notion 静谧头 + 悬浮显隐 + 68–72ch 呼吸感

- **涉及文件**：
  - [`packages/views/src/views/DocumentDetailView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentDetailView.tsx)
  - [`packages/views/src/views/document-detail/DocumentHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentHeaderBar.tsx)（629L）
  - [`packages/views/src/views/document-detail/DocumentOutlineSidebarPanel.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentOutlineSidebarPanel.tsx)
  - [`apps/web/src/components/inspector/InspectorDocumentExtras.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorDocumentExtras.tsx)
  - [`apps/web/src/components/inspector/InspectorActivityTab.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorActivityTab.tsx)
- **布局与交互改造规范**：
  1. **废除 77px 双行粘性 `DocumentHeaderBar`（解决 25 个按钮拥挤与折行）**：
     - 将 `[data-testid="document-sticky-topbar"]`（`DocumentHeaderBar.tsx:151`）上收整合进全局唯一的 **`44px TopHeaderBar`**：
       - 左区：面包屑 `Space / 文档标题`（只保留 1 处！）+ 微型保存态字样（`已保存`）；
       - 右区最多 **4 枚 `28px` 控件**：① 仅当 `unreadAgentUpdate` 时出现的 `审阅变更 Diff` 柔highlight 按钮；② `编辑 (E) / 阅读` 单态切换；③ `派发`；④ `…` 更多菜单（含 `排版 / 字体与版心`、`演示模式`、`阅读批注`、`双源分屏`、`共享视角`、`分享`、`导出 MD/HTML/Docx/PDF`、`置顶`、`移至废纸篓`）+ 唯一右栏开关（`目录 / 检视器`）。
     - **彻底消除混搭粗衬线 `Aa` 按钮**：排版开关进 `…` 或作为标准 14px Lucide `TypeIcon` `h-7` 按钮。
  2. **Notion 式正文 H1 头部与悬浮属性（4 次重复降为 1 次）**：
     - 正文顶部（`max-w-[72ch] mx-auto`）保留 **40px–48px 上留白**；
     - H1 上方仅放一行 **静息低对比纯文本**（`文章 · 更新于 11月26日`，`opacity-65`，无任何带框胶囊！）；当鼠标悬停标题头部或点击 `属性` 时，才平滑展露 `+ 添加标签`、现有无框轻底 TagPill（最多一行）及 `属性 (N)` 触发器。
     - **已置顶状态**：仅保留一个极轻小图钉图标，不在顶栏打蓝边框大徽章。
  3. **长文阅读与边缘刻度优化**：
     - 修复 `OutlineTickScrubber`（右上角无框三横条进度在特写中定位偏浮的观感）：将其与右边缘对齐并增加微妙悬停 Tooltip 或在点击时顺滑滑出 `toc` 右栏；
     - `InspectorPanel` 底部 `InspectorDocumentExtras.tsx`（L73–90 独立白底带框大白条 `只读分享链接`、`文档附件`）取消外层独立框 `rounded-lg border bg-card`，改为 Notion Calendar 式 **`border-t border-border/70 py-2.5` 无框横贯分割折叠行**。
     - 当打开批注 drawer (`comments` / `MarginaliaOverlay`) 时，参考 Notion `docs-2` 轻微柔和弱化头部与非聚焦 Chrome，让注意力聚焦划词讨论。
- **专项验收**：
  - [ ] 打开 `Architecture Refactor Deep Dive` 并在 `1440×900` 展开 Inspector 时，**无 77px 第二行粘性折行头**，正文有效显示区占比 `>= 60%`，文档标题与 Space 在同一可视屏幕内不出现 >2 次冗余堆叠（左栏选中项除外，主区仅有面包屑与 H1）；
  - [ ] 原 `DocumentHeaderBar` 内所有菜单项（排版/演示/导出 DOCX/Markdown/PDF/分屏/移入空间/删入废纸篓）仍 100% 可通过顶栏或 `…` 菜单操作，零功能丢失。

---

### 3.4 任务 C4：`/library` 知识库 —— Bear/Linear 极简扫读列表与精炼属性表

- **涉及文件**：
  - [`packages/views/src/views/DocumentListView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentListView.tsx)
  - [`packages/views/src/views/library/LibrarySharedControls.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/library/LibrarySharedControls.tsx)
  - [`packages/views/src/views/library/LibraryListMode.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/library/LibraryListMode.tsx)
  - [`packages/views/src/views/library/LibraryGridMode.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/library/LibraryGridMode.tsx)
  - [`packages/views/src/views/library/LibraryPowerTable.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/library/LibraryPowerTable.tsx)
- **布局与交互改造规范**：
  1. **顶栏与模式切换**：将 `List / Grid / Table / Board`、`排序`、`密度`、`显示字段` 与 `空 Daily 隐显` 全部整合进 `44px` 顶栏槽位 + `<ViewDisplayPopover />` + 轻量 `search` 框；保留 `知识图谱` 作为 `<ViewDisplayPopover />` 或副 Tab 入口。
  2. **列表模式 `LibraryListMode`（Bear 式无框分栏）**：
     - 取消每行套外层 `rounded-lg border` 卡盒，改为微底色选中态 (`bg-accent/70`) + 极细底分割线；
     - 每行默认只印 2–3 层净排文字：`DocumentKindIcon + 标题`、`1 行截断摘要`（可选）、`Space 文本 · 相对时间`（默认 `showTags=false` / `showProperties=false` 保持清爽）。
  3. **表格模式 `LibraryPowerTable`（消除全空 `—` 死列与图标重复）**：
     - 当某个默认/预设属性列（例如 `优先级`、`来源`）在当前筛选结果集中 **100% 为空 (`null / undefined`)** 且用户未显式固定该列时，**默认自动隐藏（可在 `列显示` Popover 中手工勾选开启）**；
     - 表格“类型”列只渲染简洁文本或 `14px` 图标+文本，去掉外层灰框 Badge。
  4. **网格模式 `LibraryGridMode`**：卡片继承 Phase A `Card elevation="flat"`（无投影），最多展示 1 个主态图标与 1 处来源灰字。

---

### 3.5 任务 C5：`/inbox` 统一收件箱 —— 保护 `0fb475b`「需要你」闭环 + Readwise 级决策卡

- **涉及文件**：
  - [`packages/views/src/views/InboxView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/InboxView.tsx)
  - [`packages/views/src/views/inbox/InboxQueuePane.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/inbox/InboxQueuePane.tsx)
  - [`packages/views/src/views/inbox/InboxThreadDetail.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/inbox/InboxThreadDetail.tsx)
  - [`packages/views/src/views/inbox/InboxDocumentDetail.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/inbox/InboxDocumentDetail.tsx)
- **布局与交互改造规范**：
  1. **严格守住 `0fb475b` 核心语义**：
     - 默认进入 **`需要你 (exceptions)`** 单队列视图（其次才是 `Agent 变更 / digest`、`快记剪藏 / clips`、`已延后 / snoozed`）；
     - 完整保留列表行点击选中后的全局安全快捷键 **`1–6`**（选选项） / **`a`**（Approve） / **`d`**（Deny）；
     - 保留并突出“**Agent 自称完成** vs **Audit 修订批次有据完成**（含批次回滚 Undo Batch）”两级信任视觉辨识（用 Tier 2 克制绿/琥珀语义图标+文本直接表明“含 N 个文档修订”）。
  2. **重塑右侧详情处理台（消除半屏空白与无主次感）**：
     - 参照 Readwise `Daily Review` 与 Notion `Suggesting`：详情区顶部展示单行统一高（`28px` 控件）上下文条（目标文档链接 + `InboxTriageMetaControls`）；正文居中限定 `max-w-[72ch]`，把问询卡 `ApprovalCard` / 异常日志 / 文档行级 Diff 直接展开在清晰聚焦纸面上；
     - **单一视觉焦距主动作坞**：底部操作栏（针对当前选中条目的批准 / 标记已阅 / 转入文章 / 归档）中**仅 1 个确认主动作使用主色填充，其余次要动作一律维持简洁细框或幽灵文本按钮+`Kbd` 提示**；
     - 当列表仅 1–2 项或 0 项时，严禁出现大扇形空插画，切换为干净 `Empty density="compact"`。

---

### 3.6 任务 C6：`/threads` ADE 会话控制台 —— Zed + Linear + Wheelhouse 级执行证据台

- **涉及文件**：
  - [`packages/views/src/views/ThreadsView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/ThreadsView.tsx)（477L）
  - [`packages/views/src/views/threads/ThreadBindingCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/threads/ThreadBindingCard.tsx)
  - [`packages/ui/src/patterns/ApprovalCard.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/ApprovalCard.tsx)
  - [`packages/ui/src/patterns/AgentStepsLog.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/AgentStepsLog.tsx)
- **布局与交互改造规范（彻底消灭 `crop-threads-console.png` 里“2 个孤立白框+60%空白荒漠”）**：
  1. **左列（`340px`，参照 Zed `Past Interactions` + 按文档分组）**：
     - 顶部过滤行收进轻量胶囊/文字 Tab（`需我处理 · 运行中 · 卡住 · 失败 · 全部`，零实心黑砖）与单一搜索条；视图模式（`按文档/状态 | 冲突雷达`）接入顶栏槽位；
     - 列表行去掉沉重分隔线，左侧展示 `6px` 状态点 + 标题（仅 `waiting_input` 才在行尾显示紧致 `4px` 圆角 `[待确认]` 微标），次行灰字裸排 `HOST · 相对时间 · lastSummary`；
     - 低数据量（例如仅有 1–3 条绑定时）在列表最后一条下方自然附带一行极轻操作指引文本（如“可在任意文档按 `/dispatch` 发起新会话，或前往 AI 接入查看配置”），不留死板大片空白框。
  2. **右主区（改造为连续 3 段高信息密度工作面，取代孤立 `ThreadBindingCard` + `BindingProperties` 两只方框）**：
     - **段① 上下文绑定头（无框横贯分隔）**：顶部直接展示会话标题、来源 `ADEHost · ExternalId`、**所属文档与大纲节点锚点摘要**（含 `Quote` 原文片段点击跳转），右侧配唯一主动作（`在宿主中打开` / `继续纠偏 Steer` / `归档`）与 `更多`；
     - **段② 执行步骤、审批与“有据完成”证据工作面**：
       - 若存在 `pendingApproval`：原生无框嵌接精修版 `ApprovalCard`（悬停暂停倒计时、风险等级小徽章、`1-6/a/d` 原地批复），去掉卡片外套卡片的嵌套边距；
       - 执行时间线：`AgentStepsLog` 默认展开最新执行步骤（按 Zed / Linear 级左对齐细线节点清单呈现，步骤来源芯片上限 3 枚，耗时 `tabular-nums` 右对齐）；
       - **纠偏输入坞（Zed Composer 式精简底坞）**：仅当线程处于 `running / waiting_input` 时贴附轻量双模式（`排队` / `立即介入`）输入条；
       - **「有据完成」关联修订展示**：当 `binding.status === "completed"` 时，自动联动查询并展示关联文档最新对应的 **Audit Revision Diff 摘要或产出文档预览链接** + 一键跳转审阅，使 Threads 控制台真正具有“看得见过程、核得清结果”的工程质感！
     - **段③ 底部无框元数据脚注（Notion Calendar `1px` 分割式）**：将原 `BindingProperties` 从一个 `rounded-lg border bg-muted/20` 方框改为页面底部极静默的 `border-t border-border/60 pt-4` 双列无边框纯净键值行。

---

### 3.7 任务 C7：`CommandPalette (⌘K)` —— Raycast 级精密对齐

- **涉及文件**：[`packages/ui/src/patterns/CommandPalette.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/patterns/CommandPalette.tsx)
- **具体改动规格**：
  - 继承 Phase A `--radius-dialog: 10px` 与行高亮 `6px`；
  - 统一检索命中列表为清晰的 **三段裸行式**（左：`14px` 类型/Space 图标；中：高亮标题 + 浅灰所属 Space / 片段；右：无框类型词如 `文章` / `命令` 或对齐 `Kbd`），消除多余彩虹小标；
  - 底栏固定精简快捷键提示（`↵ 打开` · `Tab 筛选/操作` · `Esc 关闭`），保证全面板零溢出与键盘全闭环。

---

### 3.8 任务 C8：Phase C 三断点 + 双主题 + `0fb475b` 全面验收清单

- **验收断点与环境**：`1440×900`（桌面标准）、`1280×800`（笔记本紧致态，校验无横滚动条且右栏自适应不挤碎正文）、`390×844`（Mobile PWA，校验底部 Tab + Drawer 正常且无桌面控件溢出），**亮色默认纸白四阶**与 **暗色 Obsidian 炭灰** 均需覆盖。
- **`0fb475b` 专项回归核查表**：
  - [ ] Inbox 默认打开停在「需要你」，键盘 `1–6`、`a`、`d` 与 Daily Focus Rail 原地确认全部正常工作；
  - [ ] 有据完成（Audit batch）与仅 Agent 上报完成在 Inbox / Threads 中视觉区分明确且支持 `Undo Batch`；
  - [ ] Inspector `Activity` 合并时间线与 `ScopeSentence` 在新样式下清晰易读，无截断无重叠；
  - [ ] `/library`、`DocumentDetailView`、`/daily`、`/tasks`、`/inbox`、`/threads` 主工作区占比在 `1440×900` 下全部 **`>= 68%`**（展开互斥右栏时 **`>= 58%`**）。

---

## 第 4 章：Phase D —— 自动化防退化工程门禁、文档同步与远期边界

> **阶段目标**：把审美规范、布局预算与防错经验**写死进 ESLint 与 Playwright CI**，保证半年后即便迭代到 Phase 60/70，任何人也无法悄悄加回左彩条、动画小挂件、多层折行顶栏或三方矛盾角标。

### 4.1 任务 D1：扩展 `eslint-plugin-inkade-architecture.mjs` 增加视觉工艺防退化规则

- **目标文件**：
  - [`scripts/eslint-plugin-inkade-architecture.mjs`](file:///Users/euanguo/Documents/projects/personal/inkade/scripts/eslint-plugin-inkade-architecture.mjs)
  - [`eslint.config.mjs`](file:///Users/euanguo/Documents/projects/personal/inkade/eslint.config.mjs)
- **新增 2 条编译期强制规则（挂载在 `UI_I18N_FILES` 同域的前端包 `packages/ui/src/patterns`, `packages/views/src`, `apps/web/src`）**：
  1. **`inkade-arch/no-priority-left-stripe`**：
     - 检测 JSX 字符串/模板/类名调用（如 `cn(...)`）中在非引用块 (`blockquote` / `callout`) 上下文出现 `border-l-[2px..4px]` 或 `border-l-2/4` 叠加色板类（`border-l-red|amber|blue|orange|emerald|sky-*`），以及引用废弃字段 `.barClass`；
     - 报错提示必须给出替代指路：*"Do not render colored left vertical borders on cards or list rows; use inline semantic priority icons via TASK_PRIORITY_STYLES."*
  2. **`inkade-arch/no-toolbar-odometer`**：
     - 检测 `Header` / `HeaderBar` / `FilterBar` / `Topbar` 相关命名文件或组件 JSX 内引入或渲染 `<NumberTicker` / `<RollingDigits`；
     - 报错提示：*"Do not mount odometer ticker animations inside headers or filter bars; use static tabular-nums typography."*

### 4.2 任务 D2：新增 Playwright 自动化 UX 工艺与布局预算门禁套件

- **新建文件**：`e2e/v8-ux-craft-gates.spec.ts` `[NEW]`
- **门禁硬指标清单（每次 CI `bun run test:e2e` 自动测量 `1440×900` 真渲染 DOM）**：

| 断言类别 | 覆盖路由 / 条件 | 自动化量化阈值（Fail 条件） |
| :--- | :--- | :--- |
| **1. 主工作区面积保底** | `/daily`, `/tasks`, `/library`, `/docs/:id`, `/inbox`, `/threads` | 无右栏态 **`primaryViewportSharePct >= 68%`**；展开互斥右栏态 **`>= 58%`**；任何情况不允许跌破 `55%`。 |
| **2. 顶栏与 Chrome 预算** | 上述全部 6 条路由 | 顶部累计 Chrome 高度（`[data-slot="app-topbar"]` + 页内直接顶部 Strip）默认 **`<= 88px`**（`/daily`, `/docs/:id` 理想态 `<= 52px`）。 |
| **3. 单行工具栏等高一致性** | `[data-slot="app-topbar"]` 及任意页内 `[data-testid$="-header"]` | 同一水平行内所有可见 `button` / `input` / `[role="tab"]` 的 `boundingBox().height` 极差（`max - min`）**`<= 2px`**，垂直中心线偏移 **`<= 2px`**。 |
| **4. 贴纸密度与反黑砖校验** | `/tasks?view=list`, `/daily` | `/tasks` 列表中带实线边框胶囊数均值 **`<= 2 个/行`**；`Tasks` / `Daily` 过滤条与周区不含 `rgb(23, 23, 23)` 实心黑胶囊内嵌子盒；`[data-testid="daily-week-ribbon"]` 与 `[data-testid="workspace-width-toggle"]` 匹配数为 **`0`**。 |
| **5. 亮色阶梯与圆角锁** | 根文档亮色默认态 | `--radius-scale` 计算值 === `"1"`；`[data-slot="badge"]` 计算 `borderRadius` `<= 5px`；`getComputedStyle` 下 `--sidebar` 与 `--background` 色值严格不等（拒绝白底贴白底）。 |
| **6. 右栏严格互斥与三方角标同源** | `/daily` + `/docs/:id` + `/inbox` | 点击打开右栏 `Focus` 再打开 `Inspector`（及反向）时，DOM 中可见右栏数量严格 `<= 1`；Sidebar `Inbox` 数字、Mobile Nav `Inbox` 数字与 `/inbox` `exceptions` Tab 计数 **严格全等**。 |

### 4.3 任务 D3：仓内工程规范文档同步

- **目标文件**：
  - [`docs/UX-DESIGN-SYSTEM.md`](file:///Users/euanguo/Documents/projects/personal/inkade/docs/UX-DESIGN-SYSTEM.md)
  - [`docs/ARCHITECTURE.md`](file:///Users/euanguo/Documents/projects/personal/inkade/docs/ARCHITECTURE.md)
- **更新要点**：
  - 把旧 `UX-DESIGN-SYSTEM.md` 中未落地约束（90% 灰阶与阅读呼吸带）升级为本计划确立的 **L1–L4 硬规范**：Single-Chrome `44px` Slot、`28px` 工具栏唯一高度、元数据三阶体系、圆角 `4/6/8/10px` 规格、全局 `activeRightRail` 互斥锁；
  - 在 `ARCHITECTURE.md` 记录 `InkadeHostActions` 槽位协议与扩展后的 `WorkspaceSummary` 同源模型。

### 4.4 任务 D4：远期独立可选扩展边界声明（不纳入 Phase A–C 主波次）

为防止主重构失焦膨胀，以下两项明确列为 **V8 主体合入稳定后的独立后续立项**：
1. **复合逻辑筛选构建器（`AND / OR` 嵌套过滤）**：在 `TasksFilterBar` / `Library` 使用稳定后，以按需 Popover 插件形式补充，不占据默认顶部横条；
2. **可选本地 Markdown Vault 双向同步适配器**：作为独立守护进程插件消费现有 REST + SSE + `Revision` 端口（类似独立宿主插件定位），**SQLite + Drizzle 保持全局唯一权威数据源（Canonical SoT）**，不反向污染核心仓储接口。

### 4.5 任务 D5：终极交付总验收命令清单

Phase D 收尾阶段必须在洁净环境顺序跑通以下全部命令（**零报错、零跳过、零手动放行断言**）：

```bash
bun run check:licenses
bun run check:i18n
bun run check:motion
bun run lint
bun run typecheck
bun test
bun run build:web
bun run test:e2e
```

完成后并在当前本地库上采集亮/暗双模 6 核心路由全屏截图核验视觉成品与本计划目标完全吻合，方可关闭改造总单。

---

## 第 5 章：附录 —— 定量对照表、i18n 键约定与每 Commit 自检卡

### 5.1 改造前后定量目标对照表

| 核心衡量指标 | V7 (`0fb475b`) 实测基线 | V8 改造目标（硬验收线） | 对应阶段 |
| :--- | :--- | :--- | :--- |
| 默认亮色 `background` vs `card` | `#ffffff` === `#ffffff`（0 差值） | `#FFFFFF` vs `#FAF9F6`（明度分层，`Card` 无阴影） | Phase A |
| 默认 `shellStyle` | `"inset"`（嵌套圆角框） | `"flush"`（无缝桌面感） | Phase A |
| Badge 计算圆角（20px 高） | `9.6px`（`radius-scale: 1.2`） | `<= 4.5px`（`radius-scale: 1.0` + `rounded-[4px]`） | Phase A |
| 工具栏同行控件高度集（Tasks/Daily） | `[24,28,30]` / `[23,24,28,30,36]` | 单一 **`28px` (`h-7`)**，极差 `<= 2px` | Phase A/B |
| 卡片左侧 `border-l-[2..3px]` 彩条 | `6` 处分散组件/CSS | **`0`**（ESLint + TS 编译阻断） | Phase A/D |
| `/tasks` 清单前 2 行带框盒子数 | `19` 个（`crop-task-item-card`） | **`<= 4`**（常规仅悬浮按钮与极少数标签） | Phase A/C |
| `/daily` / `/tasks` / `/docs` 顶部 Chrome | `140–215px`（20–25 控件） | 默认 **`44px`–`52px`**（含搜索条 `<= 84px`） | Phase B/C |
| `/daily` 双右栏打开时主区占视口比 | `27.0%`（4 栏并排） | **禁止双开**，单右栏下 **`>= 58%`** | Phase B/C |
| `/docs/:id` 展开 Inspector 主区占比 | `43.0%`（粘性条折行 `77px`） | **`>= 60%`**，粘性条合并至 `44px` 顶栏 | Phase C |
| Topbar / Sidebar / Mobile 角标差异 | 三方调用口不统一易漂移 | **100% 全等**（同一 `WorkspaceSummary` 口径） | Phase B/D |

---

### 5.2 `@inkade/i18n` 同步增改键位命名规范

所有因移除旧开关、新增 `ViewDisplayPopover`、精简 `Empty` 文案而变动的翻译键，统一落在 [`packages/i18n/src/locales/zh-CN.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/i18n/src/locales/zh-CN.ts) 与 [`packages/i18n/src/locales/en-US.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/i18n/src/locales/en-US.ts)（同步检查移动端词典 `mobile-zh-CN.ts` / `mobile-en-US.ts`）：
- `display.*`：`display.trigger`（“显示” / “Display”）、`display.canvasWidth`、`display.density`、`display.fieldsTitle`、`display.emptyColumns`；
- `threads.*`：`threads.emptyGuideHint`、`threads.evidenceRevisionTitle`、`threads.contextBindingLabel`；
- 删除废弃的按钮直白文案键前，务必全仓 grep 无引用后再清理（`bun run check:i18n` 与 `bun run lint` 会自动验证对称与死键）。

---

### 5.3 每个子任务 Commit 前「60 秒防跑偏自检卡」

1. **只看 1 眼这 4 条反模式**：本次改动有没有新增或残留 `barClass` / 左彩条、`NumberTicker` 在顶栏、`#171717` 实心黑胶囊、带边框的常规 `Badge`？
2. **只测 1 下高度与圆角**：新改动页的工具栏按钮是否全是 `28px` (`h-7`)？Badge/TagPill 是否保持 `4px` 锐利倒角？
3. **只查 1 次 Embed 降级**：如果改了 `PageHeaderSlot` 或 `RightRail`，独立挂载 `<DailyOutlineView />` / `<DocumentDetailView />`（无 `AppShell`）时按钮是否依然可用？
4. **只护 1 条核心底线**：`0fb475b` 的 Inbox `1–6/a/d`、Audit Batch「有据完成」区别、Threads 按文档分组是否完好无损？
5. **只跑标准门禁**：`bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun test && bun run build:web` 全绿再 Commit！
