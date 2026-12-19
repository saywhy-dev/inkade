# unified-detail-navigation-and-view-controls Specification

## Purpose

统一 Web 工作区的实体详情打开/返回恢复契约、列表搜索栏交互、唯一 `ViewDisplayPopover` 排序显示面板以及 SavedView 创建体验，消除同功能多入口分裂。

## Requirements

### Requirement: 3B-1 详情打开容器收敛与 URL 返回恢复
1. 第二文档辅助打开（列表与反链 `Cmd/Ctrl+Click`）SHALL 默认进入 SidePeek（`?peek=`），SidePeek 顶栏在 `>=1440px` 视口提供一键「并排展开」（升格前先保存或确认未保存草稿、移交 `docId` 至只读 SplitPane 并清空 `?peek=` 栈；`<1440px` 隐藏/禁用以守住与右侧栏互斥），同时保留显式分屏按钮与桌面既有 `enableWorkspaceTabs` 契约；
2. Drawer、SidePeek 与 Split 详情选中项 SHALL 同步至 URL，Projects 列表筛选条件 SHALL 持久化至 URL；
3. 关闭或返回详情时 SHALL 统一恢复原筛选/排序条件、滚动位置与触发行焦点。

#### Scenario: 从 Library 网格/看板或 Projects 列表打开详情后返回
- **WHEN** 用户在已筛选的 Library 网格/看板或 Projects 列表中打开条目详情再关闭/返回
- **THEN** 不出现整页替换式第三壳，返回后原有筛选条件、列表滚动位置与焦点保持完整

#### Scenario: 默认通过 SidePeek 打开第二文档并一键展开为并排对比
- **WHEN** 用户在 `>=1440px` 视口通过 `Cmd/Ctrl+Click` 打开第二篇文档，再点击 SidePeek 顶栏「并排展开」，或在 `<1440px` 视口查看 SidePeek 顶栏
- **THEN** 辅助打开默认进入 SidePeek；点击「并排展开」先保存或确认 `peek-doc` 未保存草稿，再将 `docId` 移交至 SplitPane 并清空 `?peek=` 栈；`<1440px` 视口隐藏或禁用该按钮以保持右侧栏互斥，关闭后原有筛选与滚动位置完整恢复

### Requirement: 3B-2 统一列表搜索栏、唯一显示排序面板与 SavedView 创建
1. 所有列表工作区（Library、Inbox、Highlights、Projects、Graph、Threads、Audit）的搜索框 SHALL 统一支持 `/` 聚焦、`Esc` 清空、独立清除按钮、远程搜索 250ms 防抖与 `q` 同步 URL；
2. 排序、分组与显示选项 SHALL 统一收敛至 `ViewDisplayPopover`（淘汰 `LibraryDisplayOptionsPopover`、`LibrarySortControls`、`LibraryBoardToolbar` 外置 Select；Table 表头点击回写同一排序状态）；
3. SavedView 创建 SHALL 统一为允许用户命名的单一弹窗（可选展开高级筛选配置），移除 Library Board 无命名一键静默创建。

#### Scenario: 在不同列表视图使用搜索、排序与保存视图
- **WHEN** 用户在 Library、Tasks、Projects 或 Highlights 按 `/` 搜索后按 `Esc`，或在 Library 看板切换分组并保存视图
- **THEN** 搜索栏聚焦/清空/URL 同步行为在各视图一致，分组与排序均通过 `ViewDisplayPopover` 读写同一视图状态，保存视图始终允许用户输入自定义名称

### Requirement: Adaptive Empty-Hidden/Populated-Shown Document Hero and Multi-Slot Command Bridge
`DocumentHeaderBar` SHALL hide empty identity and custom-property tracks (rendering 2 clean layers on plain notes) while displaying populated icon/status inline and populated custom properties expanded up to 4 items (including read-only SidePeek); `DocumentHeaderMenu` SHALL keep 9–10 high-frequency items while relocating 4 low-frequency actions to `Cmd+K` via multi-slot `activeDocumentCommandsStore`.

#### Scenario: Plain notes stay minimal, populated properties stay visible, and Cmd+K works across full-page and SidePeek
- **WHEN** a user opens an empty note vs a note with filled properties, or opens SidePeek over `/library` and closes it back to a full-page document while invoking commands from `Cmd+K`
- **THEN** plain notes show only title and single-line meta strip, populated properties render directly (up to 4 compact rows) in both editable and read-only views, `⋯` menu presents the 9–10 user-focused items (with unified AI submenu and zero History Review duplication), and closing SidePeek restores full-page document commands in `Cmd+K` without dropping registration
