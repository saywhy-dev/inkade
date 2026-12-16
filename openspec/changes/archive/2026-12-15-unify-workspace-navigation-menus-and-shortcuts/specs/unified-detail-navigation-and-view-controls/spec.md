# Spec Delta — unified-detail-navigation-and-view-controls

## Purpose

统一 Web 工作区的实体详情打开/返回恢复契约、列表搜索栏交互、唯一 `ViewDisplayPopover` 排序显示面板以及 SavedView 创建体验，消除同功能多入口分裂。

## ADDED Requirements

### Requirement: 3B-1 详情打开容器收敛与 URL 返回恢复
1. 文档预览 SHALL 收敛至 Split master-detail 或全页路由，移除整页替换式的 `LibraryStudioPreviewShell` 第三容器态；
2. Drawer 与 Split 详情的选中项（含 Tasks、Library、Inbox、Threads、Graph）SHALL 同步至 URL，Projects 列表筛选条件 SHALL 持久化至 URL；
3. 关闭或返回详情时 SHALL 统一恢复原筛选/排序条件、滚动位置与触发行焦点。

#### Scenario: 从 Library 网格/看板或 Projects 列表打开详情后返回
- **WHEN** 用户在已筛选的 Library 网格/看板或 Projects 列表中打开条目详情再关闭/返回
- **THEN** 不出现整页替换式第三壳，返回后原有筛选条件、列表滚动位置与焦点保持完整

### Requirement: 3B-2 统一列表搜索栏、唯一显示排序面板与 SavedView 创建
1. 所有列表工作区（Library、Inbox、Highlights、Projects、Graph、Threads、Audit）的搜索框 SHALL 统一支持 `/` 聚焦、`Esc` 清空、独立清除按钮、远程搜索 250ms 防抖与 `q` 同步 URL；
2. 排序、分组与显示选项 SHALL 统一收敛至 `ViewDisplayPopover`（淘汰 `LibraryDisplayOptionsPopover`、`LibrarySortControls`、`LibraryBoardToolbar` 外置 Select；Table 表头点击回写同一排序状态）；
3. SavedView 创建 SHALL 统一为允许用户命名的单一弹窗（可选展开高级筛选配置），移除 Library Board 无命名一键静默创建。

#### Scenario: 在不同列表视图使用搜索、排序与保存视图
- **WHEN** 用户在 Library、Tasks、Projects 或 Highlights 按 `/` 搜索后按 `Esc`，或在 Library 看板切换分组并保存视图
- **THEN** 搜索栏聚焦/清空/URL 同步行为在各视图一致，分组与排序均通过 `ViewDisplayPopover` 读写同一视图状态，保存视图始终允许用户输入自定义名称
