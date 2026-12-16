# Inkade 全站 UI/UX 重构分 Wave 改造计划

> **配套设计规格**：`docs/LINEAR-BENCHMARK-UX-REBUILD-SPEC.md`  
> **参考调研底座**：`.local-research/linear-exhaustive-ux/INDEX.md`（14 模块 / 642 状态 / 649 张验真截图）  
> **执行原则**：**不碰基础原子组件样式（`@inkade/ui/primitives` 与 Control UI 皮肤/色板保持不变）**；仅重构业务组件、页面组件与编辑器交互层；每 Wave 独立提交、独立通过静态/类型/单测/E2E 门禁；严格遵守 Web ↔ `@inkade/i18n` ↔ Mobile 双向检查铁律。

---

## 0. 显式 Cut List（明确不做什么，防止范围失控）

| 明确不做项 | 原因 |
| :--- | :--- |
| **不改 `@inkade/ui/primitives` 样式、色板、LCH 皮肤与 5 套图标包** | 本轮核心矛盾在布局、信息架构、业务组件交互与设置体系，原子视觉基建已经稳定 |
| **不改后端 REST / MCP / Sync Engine 协议与数据库 Schema** | 全部重构基于现有 SDK 与 Query/Mutation Hooks，零后端破坏性变更 |
| **不删现有业务功能**（如 RSS、Webhook、Markdown 镜像、RAG 诊断、数字花园、图谱、分屏、多标签） | 做的是**收敛归位与渐进披露**，不是阉割功能——所有能力保留完整入口与路由兼容 |
| **不照搬 Linear 的 5 个已知反直觉缺陷** | 保留 `Esc` 逐层关弹层（不误退页）、回收站 Undo / 彻底删除确认、可配置 `⌘+Enter` 发送防中文 IME 误触、严格 WCAG ARIA、禁用态显式原因提示 |

---

## 1. Wave 总览与依赖拓扑

```text
Wave 0：共享业务原语地基（Picker / FilterBuilder / ContextMenu / ShortcutsDrawer）
   │
   ├──▶ Wave 1：全局壳层、导航减负 & 统一创建组合器（Sidebar / TopHeader / UnifiedCreationComposer / Cmd+K v2）
   │
   ├──▶ Wave 2：设置体系彻底双轨重构（PreferencesModal 4 分区 + Workspace Settings 10 分区 + 控件行为铁律）
   │
   ├──▶ Wave 3：高频业务页去铺陈（Daily / Tasks / Library / Inbox / Threads）
   │
   └──▶ Wave 4：统一富文本活画布与编辑器精简（Document Detail / Article Live Canvas / Slash / Bubble / Table / BlockMenu）
          │
          ▼
        Wave 5：全端门禁、E2E 回归适配、前后视觉对照验收 & Mobile 同步核查
```

> 注：Wave 1 与 Wave 2 相互独立，在 Wave 0 完成后可并行推进；Wave 3 与 Wave 4 依赖 Wave 0/1 提供的业务原语与统一创建入口。

---

## 2. 分 Wave 详细改造清单

### Wave 0：跨站共享业务交互原语地基（零破坏上线）

**目标**：先在 `apps/web/src/features/shell/` 沉淀 4 个全站复用的业务组件，为后续所有页面去铺陈提供统一“收纳容器”。

- **新增 / 重构文件**：
  - `apps/web/src/features/shell/EntityPickerPopover.tsx`（统一带顶部 `Filter…` 搜索框与键盘导航的属性选择器，适配 Space / Tag / Priority / Schedule / Status / Document / Template）
  - `apps/web/src/features/shell/UnifiedFilterBuilder.tsx`（统一筛选触发器 + 两级筛选菜单 + 激活态 Chips 行 + 操作符 `is / is not / is any of` + `保存为视图` + URL 序列化 Hook）
  - `apps/web/src/features/shell/EntityContextMenu.tsx`（统一右键上下文菜单外壳与 `DocumentContextMenu` / `TaskContextMenu` / `InboxItemContextMenu` 实现，支持二级子菜单与快捷键提示）
  - `apps/web/src/components/GlobalShortcutsDrawer.tsx`（由原 `GlobalShortcutsDialog.tsx` 改造为 360px 右侧非阻断可搜索抽屉，支持 `?` 与 `⌘/` 呼出）
  - `packages/i18n/src/locales/{zh-CN,en-US}.ts`（补充对应键并保持 100% 对称）
- **Goal-Backward 验收标准**：
  - 4 个业务组件均有完整单元/交互测试（键盘 `↑/↓/Enter/Esc`、多选升格 `is any of`、URL 往返还原、右键二级菜单无焦点泄漏）。
  - `bun run check:i18n` + `bun run lint:changed` + `bun run typecheck` + 对应 `bun test` 全绿。

---

### Wave 1：全局壳层、导航减负 & 统一创建组合器（`C` + `Cmd+K v2`）

**目标**：消灭 3 处重复新建入口、侧栏 8 项平铺、底栏 3 处重复按钮、常态双绿点与无故常显的 32px 多标签条。

- **重点改造文件**：
  - `apps/web/src/features/shell/workspace-commands.ts` & `packages/core/src/types/preferences.ts`：
    - 主导航默认显隐策略升级为三态（`always` / `badged` / `hidden`）：`Daily` / `Tasks` / `Inbox` / `Library` 默认 `always`；`Threads` 默认 `badged`（有运行或待审批线程自动显出）；`Graph` / `Ask` 默认收进 `More`；移除 `connect` 出主侧栏（重定向至 `/settings/integrations`）。
    - `enableWorkspaceTabs` 默认值调整为 `false`（彻底默认关闭顶部多标签栏，需用户在「个人偏好 → 通用」中手动开启）。
  - `apps/web/src/components/WorkspaceSidebar.tsx` & `workspace-sidebar/{SidebarWorkspaceMenu,SidebarPrimaryNavSection,SidebarSpacesAndPinnedSection,SidebarTagTree,SidebarCustomizePopover}.tsx`：
    - 左上角 `Workspace Menu` 拆出独立 `个人偏好… (⌘,)` 与 `工作区设置 (G then K)`；收进 `自定义侧栏…`。
    - 侧栏顶部合并搜索（`⌘K`）+ 单一新建按钮（`+ C`，取消分体小箭头下拉）。
    - `Saved Views` 空时不占区、`Tags` 默认折叠、`Pinned` 默认最多显 5 条。
    - 清理 `SidebarFooterBar` 中与顶栏菜单重复的主题/设置/自定义按钮和常态连接绿点，仅保留 `Trash` + `Help & Shortcuts (?)`。
  - `apps/web/src/components/TopHeaderBar.tsx`：
    - 移除 `+ Quick Capture` 冗余新建按钮。
    - `ConnectedSyncStatusPill` 改为常态静默（`online && idle && no conflict` 返回 `null`，异常/离线/冲突/长时同步时才浮出）。
  - `apps/web/src/components/UnifiedCreationComposer.tsx`（重构替换 `QuickCaptureDrawer.tsx` + `QuickCaptureFormFields.tsx`）：
    - 顶部 4 模式 Tab（`文档 Note` / `待办 Task` / `今日 Daily` / `链接 Clip`），根据当前路由自动预选，切换 Tab 保留草稿。
    - 底部紧凑行内 Chip 即 Picker（空间 / 标签 / 排期 / 优先级 / 模板 / 语音 / 附件 / 更多）+ `创建后继续` + Split-Button（`创建 ⌘⏎` / `创建并打开` / `创建并派发 ADE` / `展开整页草稿`）。
  - `apps/web/src/components/command-palette/{CommandPalette,CommandSearchHeader,CommandPreviewPane,useCommandPaletteActions}.tsx`：
    - 空查询与命令态默认紧凑单栏，聚焦文档命中时按需展开预览；注入当前页面上下文动词与二级子面板（切换主题/移动空间/跳转设置项）；去除头部常驻胶囊堆砌。
- **Goal-Backward 验收标准**：
  - 首屏新建入口全站唯一（侧栏 `+` / `C`）；侧栏常态仅 4 个一级入口 + 干净底栏；正常联网态顶栏与侧栏零冗余状态文字。
  - `C` 键在 Daily/Tasks/Library 均正确预选对应 Tab 且可完成真实创建并刷新列表。

---

### Wave 2：设置体系彻底双轨重构（个人偏好轻弹窗 vs 工作区全屏设置）

**目标**：终结弹窗/整页骑墙、按后端技术模块分组、重复配置项、表单内假即时 Switch 和页底二次下拉删除。

- **架构拆分**：
  - `apps/web/src/components/PreferencesModal.tsx`（重构自 `SettingsModal.tsx`）：
    - 仅承载 **轨 A：4 个个人偏好分区**（`general` / `appearance` / `behavior` / `account`），彻底移除“打开完整页面”骑墙按钮。
  - `apps/web/src/pages/SettingsPage.tsx` & `apps/web/src/pages/settings/{SettingsLayout,registry,descriptors,types,search-view-model}.ts`：
    - 仅承载 **轨 B：4 分组 × 10 个工作区全屏设置页**（`workspace`、`spaces`、`tags-templates`、`publishing`、`ai`、`integrations`、`tokens-scope`、`sync`、`storage-data`、`security-audit`）。
    - 旧设置 slug 与 `/connect` 在 `router.tsx` 与 `resolveSettingsSection` 中做无损重定向映射。
    - 扩展 `SETTINGS_ITEM_CATALOG` 覆盖全部 10 页 + 4 个人分区的子项锚点搜索（支持点击直达 + 滚入高亮）。
- **逐页改造与控件行为纠偏**：
  - **`AppearanceSettings` → 拆为 `PersonalGeneralSettings` + 瘦身版 `PersonalAppearanceSettings` + `PersonalBehaviorSettings`**：
    - `language`、`enableWorkspaceTabs`、默认首页、周起始日、默认发送键迁入 `General`；
    - 合并 `surface-theme` + `follow-system` 为单个紧凑 `Select`；取消大尺寸视觉预览卡片堆叠与 `paper-mode` 巨型预览卡；3+ 项单选统一改右对齐紧凑 `Select`；
    - **删除 `ShortcutsSettings.tsx`**，并彻底消除 `motionProfile` 双处重复（唯一归属 `Behavior`）；把开源许可迁入帮助菜单“关于”。
  - **`AccountSettings.tsx`**：将 5 行只读 `AccountEffectivePermissionsGroup` 默认折叠进 `Details/Collapsible`（“查看当前生效权限”）。
  - **`SpacesSettings.tsx`**：每行空间增加 `⋯` 行内菜单（编辑 / Schema / 归档 / 取消归档）；**彻底删除底部 `ArchiveSpaceDangerZone` 下拉归档区**。
  - **`TemplatesSettings.tsx` + 原 `Storage` 标签区 → 合并为 `TagsTemplatesSettings.tsx`**。
  - **`IntelligenceSettings.tsx` (`AiGatewaySection.tsx`)**：
    - **`启用 AI 网关` Switch 拆出 react-hook-form，改为独立即时生效 Mutation**！
    - 凭证表单（Provider / BaseURL / Model / API Key / Temperature）增加显式脏状态保存条；顶部 `Copy diagnostics` 与 RAG Chunk/Bucket 运维指标收纳进可折叠“索引与诊断”抽屉。
  - **`ConnectAiPage.tsx` + `TokensClipperBanner` + `BackupIngestTab` → 收编为 `IntegrationsSettings.tsx`**（MCP 接入 / Bridge 诊断 / Context Pack / Clipper 配对 / RSS / Webhook / 音频转写统一归位）。
  - **`TokensSettings.tsx` + `ScopeRulesSettings.tsx` → 合并为 `TokensAndScopeSettings.tsx`**：
    - 消除双份 `AutonomyDial` 重复，每条 Token 行内展示自治度与 `⋯` 菜单（编辑作用域 / 吊销）；每条 Scope Rule 行内编辑/删除；MatchTester 折叠按需展开；**彻底删除底部下拉删除 DangerZone 与不一致的 `HoldConfirmButton`**，统一采用标准 `ConfirmActionDialog`。
  - **`OfflineSyncSettings.tsx` + `MarkdownMirrorPanel` → `SyncAndMirrorSettings.tsx`**。
  - **`StorageSettings.tsx`（去 Tags）+ `BackupExportTab` + `BackupImportTab` + `LocalToRemoteMigrationWizard` → `StorageAndDataSettings.tsx`**。
  - **`SecuritySettings.tsx` + `AuditLogsSettings.tsx` → `SecurityAndAuditSettings.tsx`**；**`ShareLinksSettings.tsx` → `PublishingSettings.tsx`**。
- **Goal-Backward 验收标准**：
  - 全部 14 个新旧路由无 404（旧路径正确重定向）；
  - 全站零重复配置项（`motionProfile`、`AutonomyDial`、快捷键清单均唯一）；
  - 所有独立 `Switch` 拨动即发请求落盘且刷新不丢；列表对象均支持行内删除/吊销且确认弹窗风格 100% 统一。

---

### Wave 3：五大高频业务页去铺陈重构（Daily / Tasks / Library / Inbox / Threads）

**目标**：落实全站 Chrome 预算守恒——每页仅 1 条主栏 + 按需 Filter Chips，把 85%+ 屏幕还给内容，并全量接入右键菜单与键盘单键操作。

- **Daily (`apps/web/src/features/daily/`)**：
  - 移除 `DailyInlineWeekStrip` 常驻条（合并进 `DailyDateNavPopover` 周历+月历+复盘开关）。
  - 移除 `DailyTodayTodosStrip` 重复待办卡。
  - 移除 `DailyHeaderBar` 重复的 `Focus Rail` 按钮与 `Agent Composer` 按钮；收敛 `DailyQuietTriageStrip` 仅在有阻塞审批或昨日待滚存时出现单条轻提示。
  - 为大纲节点接入统一右键菜单与快捷键。
- **Tasks (`apps/web/src/features/tasks/`)**：
  - 移除常驻整行 `TasksFilterBar`（删搜索输入框、`TasksSavedViewsBar`、右侧重复 `[All | Open | Completed]` 分段器），接入 `UnifiedFilterBuilder`；“显示已完成”单一归口 `Display` 弹层。
  - 将 `TasksHeaderBar` 下划线 KPI Tabs 改为统一轻量胶囊 Pill Tabs；移除推开画布的 `TasksQuickAddBar`（由 `C` 统一创建组合器 + 分组内轻 `+` 替代）。
  - 为 `TaskItemCard` / `TasksBoardView` 接入 `TaskContextMenu` + 单键改排期(`S`)/优先级(`P`)/勾选(`Space`)/多选(`X`)；收敛 `TasksBulkActionBar` 为 `完成 / 改排期 / ⌘ 更多动作`。
- **Library (`apps/web/src/features/library/`)**：
  - 默认 List 布局改为**全宽单栏高密度列表**（在 `LibraryDisplayOptionsPopover` 提供 `分栏预览` 开关，需要时一键开启 Master-Detail）。
  - 移除 `LibrarySplitMasterDetail` 左侧自建的搜索框 + 排序按钮 + `[All | Article | Clip | Outline]` 四段开关 + `LibrarySplitPaneBanners`，统一接入 `UnifiedFilterBuilder`（类型/标签/空间/置顶/未读）与 `Display` 排序。
  - 瘦身 `LibraryListRowItem` 为紧凑高信噪比行，移除行内常驻下拉与浮出按钮组，全量接入 `DocumentContextMenu`（右键改空间/标签/置顶/分屏/复制/导出/删除）+ 收敛 `LibraryBulkActionBar`。
- **Inbox (`apps/web/src/features/inbox/`) & Threads (`apps/web/src/features/threads/`)**：
  - Inbox 接入轻量 Pill Tab + `仅看未读` 按钮 + `UnifiedFilterBuilder` + `Display` + `InboxItemContextMenu`（含 Snooze 5 档子菜单）；保留右侧一键审批条。
  - Threads 精简顶栏（将 `Briefings` 收进 `⋯` 或设置），优化左右列表与会话详情职责，统一 `Ask` 入口边界。
- **Goal-Backward 验收标准**：
  - 1440×900 视口下，Daily / Tasks / Library / Inbox 首屏内容区占比大幅提升（无筛选时正文上方仅 1 层主栏，0 冗余横条）。
  - List / Board / Inbox 均支持右键完成核心属性变更，不进详情页即可完成 80% 日常整理。

---

### Wave 4：统一富文本活画布与文档编辑器业务组件重构

**目标**：让写文章与看文章无缝合流，编辑器交互达到 Linear 级克制与顺手，同时保留 Inkade 独有的大纲双向绑定、高亮批注、动态视图与 Artifact 能力。

- **Document 详情页去冗余 (`apps/web/src/features/docs/`)**：
  - `DocumentDetailView.tsx`：默认 `article` 进入直接可编辑活画布（`editing = true` 默认态，静默自动保存）；`clip` 默认保护态提供单按钮“解锁编辑”；
  - 移除底部常驻 `DocumentStatusFooter`（字数/阅读时间/版本迁入 Inspector 与 `⋯` 菜单底部；`ContextualRelatedBadge` 迁入 Inspector `关联` Tab）；
  - 移除右下角 `DocumentContextualAiButton` AI 悬浮球；
  - 将正文末尾默认展开的 `EmbeddedDocumentBacklinks` 收敛为极轻 1 行折叠计数条（无反链时不渲染，点击展开或跳 Inspector `关联`）；
  - 精简 `DocumentHeaderActionRow` 为极简 3 槽：`分享` + `检查器 (⌘.)` + `⋯`（将只读锁定、源码模式、排版 `Aa`、查找、Diff、演示、分屏、导出、派发 ADE、删除全部有序分组进 `⋯` 菜单）；
  - 静默化 `InlineDocumentMetaStrip`（空元数据态仅悬停标题下方浮现 `+ 添加标签/属性`）。
- **编辑器业务组件精简 (`packages/editor/src/`)**：
  - `packages/editor/src/article/article-editor/slash-commands.tsx`：合并 5 个 Callout 为 1 项（在 `CalloutNodeView.tsx` 头部图标支持点击原地切换 5 种类型），精简至 16 项 / 4 分组。
  - `packages/editor/src/article/menus/EditorBubbleMenu.tsx`：从 13+ 按钮瘦身至 9 个核心槽位，合并“高亮 + 批注”为单复合入口，合并“问 ADE + AI 改写”为 `AI ▾` 下拉，低频项收进 `⋯`。
  - `packages/editor/src/article/menus/TableFloatingToolbar.tsx` + `EditorContextMenu.tsx`：移除悬在表格顶部的 16 按钮巨型浮动条，改为**表格边缘轻量行列句柄 + 单元格右键结构化菜单**（保留全部排序/对齐/统计/复制 CSV-MD/表头/删除能力）。
  - `packages/editor/src/article/menus/DragHandleActionMenu.tsx`：清理“下方插入 Callout/Toggle”两个噪声项。
  - `packages/editor/src/article/article-editor/ArticleEditorChrome.tsx`：文档页默认隐藏二次顶栏 Chrome。
  - `packages/editor/src/composer/{ComposerSelectionToolbar,ComposerTriggerMenu}.tsx`：与 `ArticleEditor` 对齐统一触发与选区交互规范。
- **Web ↔ Mobile 同步检查（强遵守 `AGENTS.md` §Web ↔ Native-First Mobile Parity）**：
  - 凡触及 `packages/editor` 共享块视图（`CalloutNodeView`、`Table`、Slash 菜单）与 `packages/i18n`，必须同步核查 `apps/web/src/features/mobile-editor` 与 `apps/mobile`，确保移动端裸画布与 Bridge v2 零语义漂移，并执行 `sync:web-dist` 检查。

---

### Wave 5：全量回归验证、E2E 更新与前后对比视觉验收

**目标**：确保全仓零回潮、零断链、零可访问性退化，并用真实浏览器前后对比截图验证减负效果。

1. **静态与代码健康门禁**：
   - `bun run check:static`（全部 11 项：licenses / i18n / motion / css-tokens / icons / test-hygiene / mcp-ssot / knip / deps / health:strict / artifacts）
   - `bun run lint`（无缓存全量 ESLint）
   - `bun run typecheck`
2. **测试套件更新与全量通过**：
   - 更新受布局与路由重组影响的组件单测（`SettingsModal` / `SettingsLayout` / `Daily` / `Tasks` / `Library` / `DocumentDetail` / `QuickCapture` → `UnifiedCreationComposer`）与 Playwright E2E（含 `layout-craft-gates.spec.ts` 与 `a11y-contrast-gates.spec.ts`）。
   - 全量运行 `bun run test` + `bun run test:e2e` + `bun run test:e2e:a11y`。
3. **真实浏览器视觉前后对比验收**：
   - 在 1440×900（桌面）、1280×800（笔记本）与 390×844（移动端）三个视口下，对 Daily / Tasks / Library / Document / Inbox / Preferences Modal / Workspace Settings 拍摄改造后截图，与改造前逐屏对照确认：首屏干净度、零遮挡、零溢出、WCAG AA 达标。

---

## 3. 已拍板核心决策（Approved）

以下 5 项核心交互决策已由产品负责人确认锁定：

1. **Library List 默认布局**：✅ **全宽单栏列表**（点开进文档，通过 `Display → 开启分栏预览` 切回双栏 Master-Detail）。
2. **Document 文章默认态**：✅ **打开即直接可编辑活画布 + 静默自动保存**（仅 `clip` 默认锁定防误改，阅读锁退居 `⋯` 菜单）。
3. **主侧栏默认露出 4 项（Daily / Tasks / Inbox / Library）**：✅ `Threads` 设为“有运行/待审动态时自动显出”，`Graph` 收入 `More`，`Connect AI` 迁入 `Workspace Settings → 集成与采集`。
4. **设置双轨拆分**：✅ 废除弹窗右上角“打开完整页面”按钮，明确 `⌘,` 打开 **4 分区个人偏好轻弹窗**、`G then K` 打开 **10 分区工作区全屏设置**，`快捷键` 改为 `? / ⌘/` 全局右侧抽屉。
5. **多标签栏（`WorkspaceTabStrip`）**：✅ **彻底默认关闭**（`enableWorkspaceTabs: false`，需在「个人偏好 → 通用」手动开启）。
