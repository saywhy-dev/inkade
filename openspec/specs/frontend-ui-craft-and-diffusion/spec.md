# frontend-ui-craft-and-diffusion Specification

## Purpose

消除前端共享原语与高频界面中的布局留白、控件形变、误遮罩裁切、隐形占位挤压与过小热区缺陷，保持 Web、Mobile Editor Host 与 Clipper 跨端视觉一致性与工程门禁全绿。

## Requirements

### Requirement: UI-1 共享 PaneHeader、内嵌输入圆钮与条件化渐隐遮罩
`PaneHeader` 主内容槽位 SHALL 占据剩余可用宽度（`flex-1`），且仅在存在 `actions` 或 `overflow` 时渲染右侧容器；嵌套在 `Input` `endAddon` 中的清除/提交/显隐按钮（含 `WorkspaceSearchInput`、设置/标签搜索与 Clipper 搜索/密钥框）MUST 使用与圆角输入容器协调的紧凑圆钮样式，不得呈现贴边小圆角灰方块；横向滚动渐隐遮罩（检查器 Tab 条、Library Table 视口、移动端编辑器 `pre`/表格）MUST 仅在内容实际横向溢出且未滚到底时生效，未溢出时不得淡化末尾文字。

#### Scenario: 检查器 Tab 条与搜索框在常规宽度下展示
- **WHEN** 用户打开收件箱/线程搜索框或查看 4 个未溢出的检查器标签（大纲/批注/关系/动态）
- **THEN** 搜索框撑满 `PaneHeader` 可用宽度，清除按钮呈协调的紧凑圆钮；检查器「动态」标签清晰锐利不被右缘渐变淡化

### Requirement: UI-2 菜单对齐、分段控件自适应与零占位悬浮动作
菜单内存在单个布尔切换项（QuickCapture「派发 ADE」）时 SHALL 使用无空白左槽的普通 `MenuItem` 并以图标或尾部状态标示；同组混排勾选/单选与普通项的菜单（`DocumentHeaderMenu`、`WorkspaceSwitcher`）MUST 保持左缘对齐。`SegmentedControl` 在全宽容器（`InboxQueuePane`）或窄弹窗/移动端头（`AgendaViewOptionsPopover`、`QuickCaptureModeTabs`、`SettingsMobileHeader`、`SpaceEntitySchemaDialog`、`OptionsSitesSection`）中 MUST 无异常留白与溢出截断。列表行/卡片/侧栏的悬停动作（`LibraryListRowItem`、`InboxQueueRowItem`、`LibraryGridCard`、`row-cells`、`SidebarTagTree`、`SidebarNavLink` `Kbd` 等）在非悬停态 MUST 不占据常规布局宽度挤压标题。

#### Scenario: 知识库与收件箱列表行常态展示长标题
- **WHEN** 鼠标未悬停在知识库列表行、网格卡片或收件箱条目上
- **THEN** 标题充分利用行宽显示，不再被透明 `opacity-0` 动作按钮压出右侧空列或过早截断

### Requirement: UI-3 紧凑顶部防裁切、Agenda 独立滚动、侧栏底栏布局与浮层/热区精修
文档 Hero 在空态隐藏/有值直显与 `compactTop` 模式下 MUST 不被顶部滚动容器裁切，且属性网格在 `pending schema` 加载态不得被误判为空态、新增或已有属性直接展开；`AgendaPlanningSidebar` 包裹容器 MUST 使用 `flex flex-col` 使 `AgendaBacklogSection` 任务列表支持独立纵向滚动；`WorkspaceSidebar` 底栏 `[设置 / 回收站 / 快捷键]` 按钮组 SHALL 靠左对齐并提升尺寸至 `icon-sm`；高频工具栏与浮层 MUST 防视口裁切并具备舒适点击热区。

#### Scenario: 查看侧栏左下角底栏与 Agenda 待安排池
- **WHEN** 用户在桌面端查看左侧导航栏底栏与待办 Agenda 左侧栏
- **THEN** 底栏三个图标按钮清晰靠左排列且为 `icon-sm` 尺寸；Agenda 容量条间距得当且下方任务列表可独立滚动不推走日历区

#### Scenario: 空态隐藏/有值直显文档 Hero 兼容紧凑顶部防裁切与属性加载态
- **WHEN** 用户在 SidePeek 紧凑顶部或全页视图打开空白文档、已填属性文档、或等待空间属性 schema 加载
- **THEN** 标题行内身份触发器与元信息条不被顶部滚动容器裁切，schema 加载中不误闪空态，已有或新增属性直接展开（含只读 SidePeek），且保留既有 `doc-hero-attachments-pill` 与 `doc-props-overflow-toggle` 契约

### Requirement: Hover Preview Card SSOT and Dual-Engine Checkbox/Selection Parity
`DocumentHoverPreviewCard` / `DocumentHoverPreviewPopup` SHALL serve as the single source of truth across all 5 link preview callers (implementing `compact`, unifying Read/Edit status and side-peek controls, and balancing bottom padding), Reader and Editor selection notes SHALL share `BubbleHighlightPanel` (removing dead `BubbleMenuDrawers` `"note"` code), and all 4 document task checkbox styles and read-mode rules SHALL align.

#### Scenario: Hovering wikilinks or taking selection notes in Reader vs Editor
- **WHEN** a user hovers a wikilink, unlinked mention, or outline link, or opens selection notes in Read vs Edit mode
- **THEN** every link preview renders uniform dimensions, balanced bottom spacing, and consistent side-peek/status metadata, and Read/Edit selection notes share the full multiline `BubbleHighlightPanel` experience

### Requirement: Site-Wide Sm Form Tier and Popover/Outline Geometry Polish
Inline control rows across drawers, members, trash, schema, digital garden, quick-capture, and public-site views SHALL align at `size="sm"` (`28px`), collapsible drawer sections SHALL use `GridDisclosure`, and typography/popover/scrubber/outline/milestone/graph/icon polish issues SHALL resolve alongside refreshed `docs/ui-baseline/` captures.

#### Scenario: Reviewing inline settings/drawer rows, Outline flow gutter, and Milestones headers
- **WHEN** a user inspects member, trash, garden, or drawer control rows, narrow Outline flow mode, `OutlineTickScrubber`, or `ProjectMilestonesSection`
- **THEN** inline controls align at 28px height, Outline flow mode keeps left gutter space without handle clipping, Milestone progress stays left-aligned beside title, and `GraphNodeDrawer` scopes loading spinners per `pendingTargetId`
