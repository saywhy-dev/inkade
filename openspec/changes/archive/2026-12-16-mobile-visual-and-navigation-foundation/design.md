# Design — Pkg A · mobile-visual-and-navigation-foundation

## 1. 视觉底座 Token 架构（Theme Tokens + 0-Delta-E Editor Host）

### 1.1 `MobileBorderlessTokens` 语义扩展
受 `inkade-arch/no-raw-mobile-palette-tokens` ESLint 规则约束，`apps/mobile/{src/{features,components,editor},app}/**` 禁止读取兼容键（`colors.background`/`card`/`ground`/`primary` 等），所有新表面色必须扩展在 `MobileBorderlessTokens`（`apps/mobile/src/theme/token-types.ts`）并在 `apps/mobile/src/theme/token-palettes.ts` 解析：

- 新增 `groupedCanvas: string`（分组页面背景，如 Settings Hub 与 Inset Grouped 视图）：
  - `light`: `canvas: "#FFFFFF"`, `groupedCanvas: "#F4F5F7"`, `subtleSurface: "#F4F5F7"`, `elevatedSurface: "#FFFFFF"`, `hairline: "#E8EAEF"`, `surfaceRim: "rgba(15, 23, 42, 0.08)"`
  - `light-dimmed`: `canvas: "#FBFAF7"`, `groupedCanvas: "#F2EFE8"`, `subtleSurface: "#F1EFEA"`, `elevatedSurface: "#FFFFFF"`
  - `dark`: `groupedCanvas: "#111215"`, `canvas: "#141518"`, `subtleSurface: "#1C1E24"`, `elevatedSurface: "#252830"`, `hairline: "rgba(255, 255, 255, 0.08)"`, `surfaceRim: "rgba(255, 255, 255, 0.10)"`
  - `dark-dimmed`: `groupedCanvas: "#141518"`, `canvas: "#191B1F"`, `subtleSurface: "#21242B"`, `elevatedSurface: "#2A2E37"`
- 暗色 4 阶亮度梯次严格单调递增：`relativeLuminance(groupedCanvas) < relativeLuminance(canvas) < relativeLuminance(subtleSurface) < relativeLuminance(elevatedSurface)`。
- 自定义 Control UI skin（`hasCustomSkinBackground`）下：`groupedCanvas` 跟随 `palette.ground`，其余沿用既有 skin 覆盖规则。

### 1.2 默认 `mono` 克制墨黑主调（Editorial Ink）
- `STYLE1_MONO_ACTION_LIGHT`:
  - `actionTint: "#1F2937"`（深墨灰，对 `#FFFFFF` 对比度 ~14.6:1）
  - `actionTintOnSolid: "#FFFFFF"`
  - `actionTintSubtle: "rgba(31, 41, 55, 0.08)"`
- `STYLE1_MONO_ACTION_DARK`:
  - `actionTint: "#F3F4F6"`（暖白墨色，对 `#141518` 对比度 ~16.4:1）
  - `actionTintOnSolid: "#141518"`
  - `actionTintSubtle: "rgba(243, 244, 246, 0.12)"`
- `indigo` / `sage` / `terracotta` 三个可选强调色保持各自语义调色板，不改变 `packages/core` 公共常量。
- `DailySevenDayStrip.tsx`：移除今日选中态的 `#CE4035` (`todayFlag`) 红色药丸，改用 `actionTint` 背景 + `actionTintOnSolid` 文字；今日未选中态仅使用高对比 `foreground` 字重 + `actionTint` 存在圆点。`todayFlag` 保留专供超期任务语义提示，避免破坏既有任务测试。

### 1.3 `packages/editor-host` 0-Delta-E 暗色同步
同步更新 `packages/editor-host/src/mobile-editor-canvas.css` 中移动端默认暗色与代码块表面变量，使 WebView 画布与 RN 原生壳零接缝色差：
- `dark` 默认背景：`#0b0c0e` → `#141518`
- `dark-dimmed` 背景：`#111318` → `#191b1f`
- Light 代码块/Mermaid 表面：`#f5f6f8` → `#f4f5f7`
- Dark 代码块/Mermaid 表面及渐隐遮罩：`#14161b` → `#1c1e24`
- 变更后必须运行 `bun run prepare:mobile-editor` 与 `bun run verify:mobile-editor` 保证 `apps/mobile/assets/web-dist` 离线闭包与 SHA-256 parity。

---

## 2. 全局导航减噪与 4 主 Tab 布局收敛

### 2.1 撤销 5 处常驻全宽搜索框 + 清理死导出
- 从 `DailyControlsBar`、`MobileTasksTabScreen`、`InboxFilterBar`、`LibraryFilterBar`、`ThreadsFilterBar` 移除 `<MobileSearchTrigger />`。
- 删除 `apps/mobile/src/components/native/MobileSearchTrigger.tsx` 并从 `apps/mobile/src/components/native/index.ts` 移除导出，避免触发 `check:knip` `deadExports=0` 红线。

### 2.2 统一顶栏双槽规范（Search + Settings 一致可达）
| 页面 | 顶栏右侧双槽 | 上下文快捷控制 |
| :--- | :--- | :--- |
| `Daily` (`app/(tabs)/daily.tsx`) | `[搜索 (daily-search-btn), 设置 (daily-settings-btn)]` | 点击顶栏日期副标题或 7 日条日历微入口（`daily-calendar-btn`）呼出 `DailyDatePickerSheet`；`MobileHeader` 可选支持 `onPressSubtitle` 或在 7 日条右侧紧凑日历按钮，保留 100% 日历可达性 |
| `Tasks` (`app/(tabs)/tasks.tsx` / `MobileTasksTabScreen.tsx`) | `[搜索 (tasks-search-btn), 设置 (tasks-settings-btn)]` | 顶栏下方合并为单行 40dp 紧凑控制带：左侧 `MobileTasksViewSwitch` (`列表 \| 日程`) + 右侧紧凑 `+ 新建` 胶囊按钮（`tasks-create-btn`）与项目入口；下方保留 `NativeTasksList` 项目筛选条 |
| `Inbox` (`app/(tabs)/inbox.tsx`) | `[搜索 (inbox-search-btn), 设置 (inbox-settings-btn)]` | 顶栏下方仅 1 行 `InboxFilterBar` 分段芯片 |
| `Library` (`app/(tabs)/library.tsx`) | `[搜索 (library-search-btn), 设置 (library-settings-btn)]` | 顶栏下方第 1 行：`4 视图分段 (文档/项目/高亮/废纸篓)` + 右侧紧凑筛选按钮（`library-view-filter-btn`）；第 2 行（文档/项目/高亮态）：水平空间筛选芯片 |
| `Threads` (`app/threads.tsx`) | `< 返回` + 右侧 `[搜索 (threads-search-btn), 设置 (threads-settings-btn)]` | 顶栏下方仅 1 行 `ThreadsFilterBar` 状态芯片 |

### 2.3 移除 Library 重复 `tasks` 视图
- `LibraryViewMode` 收敛为 `"documents" | "projects" | "highlights" | "trash"`（`apps/mobile/src/features/library/library-helpers.ts`）。
- `parseLibraryViewParam("tasks")` 返回 `null`，同时在 `app/(tabs)/library.tsx`（或 `useLibraryTabState.ts`）中若接收到遗留参数 `?view=tasks`，通过 `router.replace(buildMobileTasksTabRoutePath())` 无缝转至独立主 Tab `/(tabs)/tasks`，不再在 Library 中渲染第二套 `NativeTasksList`。
- 从 `LibraryViewSheet.tsx` 与 `useLibraryTabState.ts` 中移除 `tasks` 选项及 `NativeTasksList` 导入。

### 2.4 消除 Daily 底部双栏叠压（单层底栏 + 内联快速追加）
- 修改 `apps/mobile/src/shell/tab-fab-visibility.ts`：`shouldShowTabsFloatingFab` 在 `daily` Tab（且软键盘未弹出时）返回 `true`，让 `Daily` 与其他主 Tab 保持完全一致的单层悬浮胶囊底栏 + 右侧圆形玻璃 `+` 捕获按钮。
- `app/(tabs)/_layout.tsx`：当 `activeTab === "daily"` 时，点击底栏 `+` 触发 Daily 快速追加通道（可通过轻量 store 信号或路由参数/事件在 `Daily` 屏展开贴合软键盘的 `DailyQuickAppendDock`）；长按 `+` 或在快速追加栏内点击展开图标直接进入 `/capture?target=daily`。
- `Daily` 常态（`quickAppendOpen === false` 且 `keyboardHeight === 0`）不渲染 `DailyQuickAppendDock`，列表 `scrollBottomPadding` 回落至标准 `computeFloatingDockClearance(insets.bottom)`，释放 ~74dp 纵向阅读视口；「回到今天」悬浮胶囊定位在单层底栏上方（`FLOATING_DOCK_HEIGHT + Math.max(insets.bottom, 10) + 18`）。
- 当用户唤起快速追加输入时，软键盘弹起自动隐藏 `FloatingCapsuleTabBar`，`DailyQuickAppendDock` 紧贴软键盘顶部展示（绝不出现两层底栏叠压）；发送完成或点空白收起键盘后自动归位回单层底栏。

---

## 3. 设置中心重构与彻底退役 `/shell`

### 3.1 Grouped Inset Settings Hub（`apps/mobile/app/settings.tsx` <= 220 行）
将原 3 屏平铺长卷重构为 Craft / Bear 风格的分组圆角导航 Hub（底色 `theme.colors.groupedCanvas`，分组卡片 `theme.colors.elevatedSurface` + 1px `surfaceRim`）：
1. **顶部工作区与身份卡 (`SettingsWorkspaceHeaderCard`)**：显示当前工作区名、角色与连接状态圆点、服务器主机名，右侧带切换箭头；点击打开 `WorkspaceSwitcherSheet`（复用现有工作区列表切换与 `CreateWorkspaceSheet`）。
2. **外观与阅读分组卡**：
   - `外观与主题`：右侧实时显示当前表面名 + 皮肤名（如 `深色 · Inkade`），点击打开 `AppearanceSettingsSheet`（升级为 Craft 风格 5 表面微缩设备预览卡 + 4 圆形强调色圆点 + 皮肤入口跳 `SkinPickerSheet`）。
   - `阅读排版`：右侧实时显示当前字体族 + 字号（如 `无衬线 · 标准`），点击打开 `ReadingTypographySettingsSheet`（字号分段 + **新增 `readerFont` 无衬线/衬线/等宽分段，调用 `setReaderFont`** + 纸张模式 + 实时样张预览卡）。
3. **同步与离线健康分组卡**：
   - `同步、冲突与离线队列`：右侧实时显示状态圆点与摘要（正常展示相对同步时间；有待同步/冲突/死信/协议失配时高亮语义数标），点击打开 `SyncHealthSheet`：
     - 完整状态遥测卡（网络、同步阶段、上次同步、待同步、死信数、协议失配状态）
     - 冲突解决入口行（打开 `ConflictResolutionSheet`，遵守 `useSerialSheetTransition` 避免双 Modal 重叠）
     - 内嵌 `DeadLetterQueueSection`（完整支持重试、复制 Markdown、丢弃，直接挂载 `useDeadLetterController`）
     - 操作区：立即同步、协议兼容重试/重置（受阻时）、**长按确认清空本地缓存与搜索索引（从原 `/shell` 迁移）**
4. **通用与体验分组卡**：
   - `触觉反馈`：行内 `Switch` 直接切换（统一 `theme.colors.actionTint` 轨道色）
   - `界面语言`：右侧显示当前语言（`简体中文` / `English`），点击切换或打开紧凑选择项，调用 `setInkadeLocale(next)` 并写入 `MOBILE_KV_KEYS.locale` 持久化（与 `app/_layout.tsx` 启动读取完全闭环）。
5. **服务器连接与危险区分组卡**：
   - `服务器与连接信息`：展示服务器 URL、账号主体、Workspace ID、可见空间数、架构说明（吸收原 `/shell` 诊断信息）
   - 独立底部危险区：`HoldConfirmButton`（长按切换服务器 / 登出）。

### 3.2 深链与参数直达语义
`app/settings.tsx` 支持 `section` / `page` 查询参数在挂载时自动打开对应子抽屉（并使用 `useSerialSheetTransition` 保证单次只挂载一个活跃 `MobileBottomSheet`）：
- `section=appearance` → `AppearanceSettingsSheet`
- `section=reading` → `ReadingTypographySettingsSheet`
- `section=workspace` → `WorkspaceSwitcherSheet`
- `section=sync` / `section=deadletter` → `SyncHealthSheet`
- `section=conflicts` → `ConflictResolutionSheet`

### 3.3 彻底删除 `/shell`（零兼容策略）
- 删除文件：
  - `apps/mobile/app/shell.tsx`
  - `apps/mobile/src/features/shell-modal/ShellInfoCard.tsx`
  - `apps/mobile/src/features/shell-modal/ShellOfflineSearchCard.tsx`
  - `apps/mobile/src/features/shell-modal/ShellSyncAndHapticsCards.tsx`
  - `apps/mobile/src/components/MobileShellPrimitives.tsx`
- 路由与调用方迁移：
  - `apps/mobile/app/_layout.tsx`：移除 `<Stack.Screen name="shell" ... />`。
  - `apps/mobile/src/features/inbox/InboxSyncPanel.tsx` 与 `apps/mobile/src/features/inbox/TabsStatusBanners.tsx`：原 `router.push("/shell")` 全部改为 `router.push("/settings?section=deadletter")`。
  - `apps/mobile/src/shell/deep-link-mapper.ts` 与 `apps/mobile/app/+native-intent.tsx`：移除 `DeepLinkShellAction` 的 `{ kind: "shell" }` 判别分支，将 `inkade://shell` 直接映射为 `{ kind: "native_route", path: "/settings?section=sync" }`。
  - `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`：新增 Settings Hub、阅读字体、语言选择、同步健康分组文案（100% 双语 key 对称），并清理仅由已删除 `/shell` 页面引用的孤立文案键（保留 `SearchResultsBody.tsx` 与 `i18n-keys.ts` 仍在使用的 `offlineSearch*` / `clearSearchAria` 键）。

---

## 4. 风险与护栏

1. **Modal 串行切换防卡死**：Settings Hub 内 `SyncHealthSheet` → `ConflictResolutionSheet`、`AppearanceSettingsSheet` → `SkinPickerSheet`、`WorkspaceSwitcherSheet` → `CreateWorkspaceSheet` 均可能发生抽屉跳抽屉，必须统一通过 `useSerialSheetTransition` 管理活跃抽屉，严禁同时渲染两个 RN `<Modal>`。
2. **文件行数与圈复杂度硬红线**：`apps/mobile/app/settings.tsx`、`app/(tabs)/daily.tsx`、`app/(tabs)/library.tsx` 等全部路由壳必须严守 `<= 220` 行；所有新建子抽屉组件放在 `apps/mobile/src/features/settings/` 下，保持模块清晰高内聚且单文件远低于 `1000` 行。
3. **测试与门禁覆盖率**：更新受影响的测试（`tokens.test.ts`、`mobile-filter-search-parity.test.tsx`、`modal-and-detail-screens.test.tsx`、`tabs-capture-fab.test.tsx`、`mobile-core.test.ts`、`mobile-native-screens-w3.test.ts`、`wave3d-primitives.test.tsx`）并补充新能力的单元测试与渲染测试，确保 `apps/mobile/app/`（`>= 85%`）、`apps/mobile/src/theme/`（`>= 90%`）、`apps/mobile/src/`（`>= 70%`）覆盖率棘轮以及 `check:static`、`lint`、`typecheck`、`verify:mobile-editor` 全绿。
