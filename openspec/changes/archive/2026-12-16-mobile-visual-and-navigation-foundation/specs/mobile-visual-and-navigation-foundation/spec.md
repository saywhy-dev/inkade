# Spec Delta — mobile-visual-and-navigation-foundation

## Purpose

建立原生移动端现代视觉底座（4 阶暖炭灰暗色层级、Inset Grouped 亮色分组、默认克制墨黑主调）、统一并减噪全局主 Tab 导航与单层底栏、重构设置中心为分组下钻 Hub（补齐字体/语言/死信与缓存管理），并按零兼容策略彻底退役 `/shell` 遗留弹窗。

## ADDED Requirements

### Requirement: MVF-1 4 阶暖炭灰暗色层级、Inset Grouped 表面与克制墨黑默认主调
移动端主题系统 SHALL 在 `MobileBorderlessTokens` 上提供 `groupedCanvas` 语义表面令牌、4 阶亮度严格递增的暖炭灰暗色层级（默认 dark `canvas` 为 `#141518` 而非 `#0B0C0E`）、Light 分组底色 `#F4F5F7` 与默认 `mono` 克制墨黑强调色（Light `#1F2937` / Dark `#F3F4F6`），并与 `packages/editor-host/src/mobile-editor-canvas.css` 保持暗色画布 0-Delta-E 一致；`DailySevenDayStrip` 今日选中胶囊 MUST 跟随主题克制主调而非刺眼红点。

#### Scenario: 默认 mono 主题在亮暗双模式下满足对比度与 4 阶亮度梯次
- **WHEN** `buildMobileTheme` 以默认 `accentPreset: "mono"` 分别解析 `light`、`light-dimmed`、`dark`、`dark-dimmed` 四种表面
- **THEN** `dark` 模式满足 `groupedCanvas (#111215) < canvas (#141518) < subtleSurface (#1C1E24) < elevatedSurface (#252830)` 亮度单调递增；`light` 模式 `groupedCanvas` 为 `#F4F5F7`、`canvas` 为 `#FFFFFF`；`mono` 的 `actionTint` 为 `#1F2937`（亮色）与 `#F3F4F6`（暗色）且满足 WCAG AA/AAA 对比度；`DailySevenDayStrip` 今日选中胶囊不再使用红蓝撞色

#### Scenario: 嵌入式编辑器画布与原生暗色壳层无色差
- **WHEN** `packages/editor-host/src/mobile-editor-canvas.css` 构建并经 `prepare:mobile-editor` 同步至 `apps/mobile/assets/web-dist`
- **THEN** 暗色默认画布背景为 `#141518`、`dark-dimmed` 为 `#191b1f`、暗色代码块背景为 `#1c1e24`，且 `verify:mobile-editor` 通过离线闭包与 SHA-256 parity 校验

### Requirement: MVF-2 统一 4 主 Tab 顶栏、撤销 5 处冗余常驻搜索条与移除 Library 重复任务视图
系统 SHALL 在 4 个主 Tab（`Daily`、`Tasks`、`Inbox`、`Library`）与 `Threads` 页移除常驻全宽 `MobileSearchTrigger`，统一在顶栏右上角提供一致的 `[搜索, 设置]` 双槽动作入口，并彻底移除 `Library` 中重复的 `tasks` 子视图与 `MobileSearchTrigger` 死代码。

#### Scenario: 从任意主 Tab 一键可达全局搜索与设置且首屏无冗余搜索条
- **WHEN** 用户依次切换至 `Daily`、`Tasks`、`Inbox`、`Library` 四个主 Tab 或进入 `Threads` 页
- **THEN** 每个页面顶栏右上角均提供可点击的搜索按钮（跳转 `/search`）与设置按钮（跳转 `/settings`），页面内容区不再渲染常驻全宽搜索输入条，同时保留各页原有的分段筛选与 toggle-deselect 复位能力

#### Scenario: Library 收敛为 4 视图并优雅重定向遗留任务视图链接
- **WHEN** 用户打开 `Library` 的视图分段或筛选抽屉，或通过遗留路由 `/(tabs)/library?view=tasks` 访问
- **THEN** `Library` 仅展示 `documents`、`projects`、`highlights`、`trash` 四个视图且不再挂载 `NativeTasksList`；遗留 `view=tasks` 参数自动重定向至独立主 Tab `/(tabs)/tasks`

### Requirement: MVF-3 Daily 单层悬浮底栏与内联快速追加体验
系统 SHALL 在 `Daily` Tab 常态下隐藏常驻 `DailyQuickAppendDock` 并展示统一的 `FloatingCapsuleTabBar` + 圆形玻璃 `+` 捕获按钮，彻底消除底部双栏叠压；点击 `+` 可立即呼出贴合软键盘的轻量快速追加输入栏完成单条追加或展开全屏捕获。

#### Scenario: Daily 常态单层底栏与一键呼出内联快速追加
- **WHEN** 用户停留在 `Daily` Tab 浏览今日任务与流记录，随后点击底栏圆形 `+` 按钮输入内容并发送
- **THEN** 常态下屏幕底部仅存在单层 `FloatingCapsuleTabBar` 与 `+` 按钮，无第二层输入栏叠压；点击 `+` 后唤起软键盘并展示紧贴键盘顶部的快速追加输入栏，提交追加后自动写入今日流并支持无缝退回单层底栏

### Requirement: MVF-4 分组圆角 Settings Hub、阅读字体/语言补齐与统一同步健康中心
系统 SHALL 将 `apps/mobile/app/settings.tsx`（严守 `<= 220` 行）重构为基于 `groupedCanvas` 的 Inset Grouped 导航 Hub（顶部工作区身份卡 + 外观与主题、阅读排版、同步与离线健康、通用与体验、服务器与危险区），右侧展示实时状态摘要并通过串行下钻抽屉承载具体配置，补齐 `readerFont`（无衬线/衬线/等宽）与界面语言（`zh-CN`/`en-US`）切换，并将死信队列管理与长按清缓存统一收口到同步健康子视图。

#### Scenario: 设置首页一屏总览并下钻修改外观、字体与语言
- **WHEN** 用户打开 `/settings` 并分别进入「外观与主题」「阅读排版」或切换「界面语言」
- **THEN** 设置首页以分组圆角卡片展示各域实时摘要；外观子抽屉提供可视化表面微缩预览卡、强调色圆点与皮肤入口；阅读排版子抽屉支持切换字号、`readerFont`（`sans`/`serif`/`mono`）与纸张模式并实时更新样张预览；语言切换立即更新 UI 文案并持久化至 `MOBILE_KV_KEYS.locale`

#### Scenario: 统一同步与离线健康子视图管理冲突、死信与本地缓存
- **WHEN** 用户从设置首页或通过 `/settings?section=sync`、`/settings?section=deadletter`、`/settings?section=conflicts` 进入同步健康管理
- **THEN** 系统自动串行打开对应子抽屉（绝不同时挂载两个 RN Modal），可在同一同步健康中心内查看同步遥测、一键同步、进入冲突解决抽屉、操作 `DeadLetterQueueSection`（重试/复制/丢弃）以及长按确认清空本地缓存与搜索索引

### Requirement: MVF-5 彻底退役 `/shell` 幽灵遗留页（零兼容策略）
系统 SHALL 删除 `apps/mobile/app/shell.tsx`、`apps/mobile/src/features/shell-modal/**` 与 `apps/mobile/src/components/MobileShellPrimitives.tsx`，并将全部既有入口与 `inkade://shell` 深链迁移至 `/settings?section=sync` 或 `/settings?section=deadletter`，保持零死路由与 `check:knip` 零死导出。

#### Scenario: 遗留入口与深链全部收敛至统一设置中心
- **WHEN** 用户点击 `InboxSyncPanel` 死信行、`TabsStatusBanners` 死信管理按钮或触发系统深链 `inkade://shell`
- **THEN** 应用路由至 `/settings?section=deadletter` 或 `/settings?section=sync` 打开统一同步健康视图，代码库中不存在 `/shell` 路由文件、`shell-modal` 目录或孤立的 `MobileShellPrimitives` 导出
