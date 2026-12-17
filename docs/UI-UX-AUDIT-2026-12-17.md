# Inkade Web UI/UX 实机体验问题与底层根因记录（2026-12-17）

> 来源：实机远程体验（15 张截图 + 4 项全局/机制追问），所有结论均经当前 `main` 分支源码核实。
> 本文件作为全仓 UI/UX 审计的单一事实基线（SSOT）；与 Agent/线程大减法合流后的统一执行计划见 [`docs/UI-UX-AND-AGENT-IA-MASTER-PLAN-2026-12-17.md`](./UI-UX-AND-AGENT-IA-MASTER-PLAN-2026-12-17.md)。

---

## 一、提炼的 5 大底层系统性 UI/UX 病因

1. **组件库 / Skin / FullCalendar 三层样式边界漏衔接**（图 3、8、10、13）
   - 二级菜单、拖拽镜像、Control UI Spinner 尺寸盒模型、浅色主题 hover 叠色在跨边界处出现默认回退或反直觉视觉。
2. **视图心智模型与顶栏 / 侧栏 / 加载态脱节（信息架构错位）**（图 4、5、12）
   - 顶栏分组 Tab 对日程视图失效仍常驻；画布级图层配置被塞进窄任务池底部；列表卡片骨架屏无边距硬套日程/看板等不同布局。
3. **控件语义扁平化 & 全局设计语言尚未在业务层拉齐**（图 6、7、11、15）
   - 属性单选、即时动作、生命周期操作混用同款 `xs outline/secondary` 按钮；输入框圆角/高度/聚焦环分裂；同卡片内图标混用 `size-3 / 3.5 / 4`；hover 操作栏插入文档流造成卡片跳动与重复入口。
4. **空间边界、滚动槽与技术文案收口不足**（图 1、2、14）
   - `ScrollArea` 未给滚动条预留右侧安全槽位导致压字压按钮；悬浮卡片外层 padding 与底栏按钮间距叠加失衡；底层英文错误串（如 `signal timed out`）直接裸露给最终用户。
5. **直接操作（Direct Manipulation）反馈缺失**（日程 resize、拖拽命中指示线）
   - 日程视图虽已接入 `eventResize`，但全天栏禁用 `durationEditable`、顶部未开 `eventResizableFromStart`、定时块设了 `cursor: pointer` + `overflow: hidden` 且缺少可见 resize 抓手与光标反馈；跨模块拖拽命中指示线分裂为「两端圆点」与「纯直线」两套，待统一为**「两头尖尖（锥形/菱形）线条」**原语。

---

## 二、4 项专项机制与全局一致性核实

### 1. `@唤醒agent` 底层逻辑（图 7）
- **源码链路**：`apps/web/src/features/tasks/components/TaskDetailCommentsSection.tsx` → `apps/server/src/services/entity-comment-service.ts`（`dispatchCommentToAgent`）→ `apps/server/src/services/wake/bridges.ts`（`reason: "comment_mention"`）。
- **现状与 UX 误导**：底层**并不解析**输入框中的 `@agent` 纯文本；仅当该任务已存在处于 `running | waiting_input | queued` 的活跃 `AdeThreadBinding` 时，输入框下方才会渲染 `OptionalSelect` 选择器传入 `mentionBindingId`，提交评论后调 `POST /api/v1/comments/:id/dispatch` 向对应宿主线程发唤醒事件。当任务无活跃绑定时，选择器隐藏但输入框占位符仍固定提示「（可选 @agent 唤醒）」，导致用户手打 `@agent` 毫无效果。

### 2. 日程视图不能拖拽调整长度（Resize）原因
- `apps/web/src/features/tasks/agenda/agenda-event-projection.ts:194`：`durationEditable: mediaEditable && !timing.allDay` 显式禁用全天/待定栏跨天拖拽拉长；且跨分页投影项（`task: null`）`mediaEditable` 直接为 `false`。
- `apps/web/src/features/tasks/agenda/AgendaCalendarKernel.tsx:254-308`：未开启 `eventResizableFromStart`，顶部边缘无法拉长。
- `packages/ui/src/theme/fullcalendar.css:76-91`：`.inkade-fc-task-event` 设置 `cursor: pointer` 与 `overflow: hidden`，缺少可见的底部/顶部 resize 抓手及 `ns-resize` 光标提示。

### 3. 全局尺寸、间距、大小与设计语言一致性评估
- 底层 Token 体系（`tokens.css` / `control-ui.css`）已齐备，但业务 feature 落地存在明显拼装感：
  - 输入框圆角/尺寸混用（药丸 `rounded-full` vs 裸 `xs` 方框 vs 浅灰 `sm` 方框）。
  - 按钮变体 `outline / secondary / ghost` 在“选中态 / 动作 / 次要操作”上语义混乱。
  - 图标尺寸 `size-3 / 3.5 / 4` 无统一层级约定，行内元数据与独立按钮图标混用。
  - Popover/Card 的 padding、标题栏、分隔线与空/加载态缺乏统一布局模板。

### 4. 拖拽命中样式改造意向
- 现有两套实现：`apps/web/src/features/shared/board-drop-indicator.tsx`（两端圆点 `size-1.5 rounded-full`）与 `packages/ui/src/theme/prose.css:667`（纯 2px 直线 `.inkade-block-drop-indicator`）以及 `apps/web/src/components/workspace-sidebar/space-tree/space-tree-row.tsx`。
- **目标方向**：抽象为 `@inkade/ui` 统一的**「两头尖尖线条」**（tapered / diamond-tipped drop indicator）原语，全仓看板、侧栏树、大纲与编辑器块级拖拽统一使用。

---

## 三、15 张实机截图问题逐项台账

| # | 现象描述 | 源码坐标 | 底层 UI/UX 根因 | 建议收敛方向 |
| :-: | :--- | :--- | :--- | :--- |
| 图 1 | 今日视图右侧滚动条压住 `1h/45m` 耗时和 `+` 按钮 | `apps/web/src/features/daily/DailyMainCanvas.tsx`, `packages/ui/src/control-ui/adapters/inkade-scroll-area.tsx` | `ScrollArea` 未留右侧安全槽位，悬浮滚动条直接遮挡右侧内容与按钮 | 统一开启 `scrollbarGutter` 或给滚动内容增加稳定右侧安全留白 |
| 图 2 | 双链悬浮预览卡片底部留白失衡 | `packages/editor/src/render/DocumentHoverPreviewCard.tsx`, `apps/web/src/features/docs/BacklinksPanel.tsx` | 外层 `PreviewCardPopup p-3` 叠加底栏 ghost 按钮纵向高度与内边距，底部显空洞 | 收紧 footer 区域与外层 popup padding 比例，保持四边视觉等重 |
| 图 3 | 更多菜单「移动 >」二级子菜单向下覆盖主菜单 | `packages/ui/src/control-ui/adapters/inkade-menu.tsx:209` | `MenuSubPopup` 未显式指定 `side`，继承 `MenuPopupSurface` 默认 `side="bottom"` | `MenuSubPopup` 默认改为 `side="inline-end"` + `align="start"` |
| 图 4 | 日程视图切换顶部 5 个分组 Tab 下面无任何变化 | `apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx:243-276` | 日程视图消费 `agendaFilteredTasks` 绕过了 `groupFilter`，但顶栏仍展示可点分组 Tab | 日程视图下隐藏无效分组 Tab，或仅保留真实联动的筛选控件 |
| 图 5 | 日历图层与 ICS 订阅塞在左侧待安排池底部 | `apps/web/src/features/tasks/agenda/AgendaPlanningSidebar.tsx:211-232` | 画布级配置混入 288px 窄待排任务栏，挤占空间且报错红字截断 | 移出待安排池，迁至日程工具栏右上角独立「图层/日历」Popover |
| 图 6 | 日程快捷编辑 Popover 平铺一堆雷同选项无辨识度 | `apps/web/src/features/tasks/agenda/AgendaTaskQuickEditor.tsx:114-205` | 属性单选、专注启动、管理动作全用同款 `xs outline/secondary` 按钮，优先级缺色点 | 时长/优先级改用紧凑分组/Segmented + 优先级色点；主次动作分层 |
| 图 7 | 添加子任务简陋 + 评论 `@agent` 提示误导 | `apps/web/src/features/tasks/components/TaskDetailSubtasksSection.tsx`, `TaskDetailCommentsSection.tsx` | 子任务缺标题且用裸 `xs` 框；无活跃绑定线程时下拉隐藏但占位符仍写 `@agent 唤醒` | 统一子任务区段头与内联新增；按是否有活跃绑定动态提示或支持真 `@` 唤醒 |
| 图 8 | 日程拖拽任务块变成纯黑底黑字 | `packages/ui/src/theme/fullcalendar.css:149-164` | 拖拽镜像挂载点未命中 `body > .inkade-fc-*` 规则或脱离皮肤子树，回退成 `--primary` 黑底配 `--foreground` 黑字 | 修正镜像选择器并固定高对比度显式背景/边框/文字色 |
| 图 9 | 批注卡片 hover 出现一排按钮错位跳动 | `packages/editor/src/core/MarginaliaHighlightCard.tsx:172-201,390-395` | hover 操作行参与文档流（`md:hidden -> flex`）导致卡片高度跳动，且与下方「转为待办」重复 | 操作栏改为右上角浮层定位不占高度，合并重复「转为待办」按钮 |
| 图 10 | 顶栏蓝色圆形同步按钮图标偏右下不居中 | `apps/web/src/features/sync/SyncStatusPill.tsx:47`, `@ctrl-ui/react/ui/spinner` | 外层 `<Spinner className="size-3">` 为 12px 且缺居中，内部 SVG `data-size="sm"` 为 16px 向右下溢出 4px | 修正 `Spinner` 容器居中并让内部 SVG 严格匹配外层尺寸 |
| 图 11 | 文档「关联待办」Popover 药丸输入框风格不统一且文案错位 | `apps/web/src/features/docs/DocumentTasksPopover.tsx:166-177` | 复用 `TaskComposer(variant="popover")` 带入全圆角药丸框，且 placeholder 写死「新增今日待办」 | 统一 Popover 输入框为标准 `rounded-md`，传入专属关联待办占位文案 |
| 图 12 | 待办加载中骨架屏贴边且硬套列表样式 | `apps/web/src/features/tasks/TasksView.tsx:132`, `TasksWorkspaceContent.tsx:28-50` | 日程视图外层清零 `px-0 pt-0`，但 pending 时不分视图无脑渲染无边距列表卡片骨架 | 按 `list / board / agenda` 分别提供匹配结构与边距的轻量加载态 |
| 图 13 | 迷你月历 hover 18 号反而颜色变浅像挖洞 | `apps/web/src/features/tasks/agenda/AgendaMiniMonth.tsx:180-183` | 当前周底色 `bg-primary/10` 叠加 `hover:bg-muted/60`，浅色皮肤下 `muted/60` 更浅更白 | 周内日期 hover 改为加深色（如 `hover:bg-primary/18`），周外用 `hover:bg-accent` |
| 图 14 | 同步异常 Popover 裸露英文 `signal timed out` 且排版拥挤 | `apps/web/src/features/sync/SyncStatusPill.tsx:315-319` | 直接输出底层 `state.lastError` 原文无 i18n 解释，错误框与上方指标贴紧 | 对超时/断网/鉴权错误做中文友好文案映射并折叠原始技术详情，补足间距 |
| 图 15 | 暗色批注卡片内图标尺寸与对齐逻辑混乱 | `packages/editor/src/core/MarginaliaHighlightCard.tsx:183,323,393` | 同卡片混用 `size-3`、`size-3.5`、`size-4` 与 16px Checkbox，且图标与文字间距过紧 | 建立卡片内两档图标尺度（元数据 12–14px，操作按钮 14px）与统一 `gap-1.5` |

---

## 四、5 模块并发扩散审计汇总（已完成）

> 执行配置：5 个非重叠只读子线程并发完成（`antigravity-pro · gemini-4-hydrogen · xhigh`），已严格剔除第三节 15 项基线截图。
> 审计线程追溯：M1 `@thread:thr_je6mpgjf8v` · M2 `@thread:thr_d53gjae8ag` · M3 `@thread:thr_n243bmygqp` · M4 `@thread:thr_z6ak345e55` · M5 `@thread:thr_uuerijjn7c`。
> 原始分模块检出：**11 项 P0 / 45 项 P1 / 17 项 P2（共 73 项）**；经跨模块交叉印证，高度收敛为 **7 条“修一处解一片”的系统级底盘根因** 与 **11 项独立 P0 破损**。

| 模块 | 覆盖范围 | P0 | P1 | P2 | 关键发现摘要 |
| :--- | :--- | :-: | :-: | :-: | :--- |
| **M1 设计系统与公共壳层** | `packages/ui/src/**`, `components/{shell,workspace-sidebar}/**`, `features/shared/**` | 0 | 9 | 4 | `ScrollArea` 默认未开 `scrollbarGutter="stable"`、`Button` `outline===secondary`、`adaptSolarIcon` 漏 `"1em"` 兜底退化 24px、`Spinner` 缺居中、浮层缺 `collisionPadding`、全仓 8 处拖拽指示线盘点 |
| **M2 任务、看板与日程** | `apps/web/src/features/tasks/**`, `packages/ui/src/theme/fullcalendar.css` | 2 | 13 | 3 | FullCalendar `--fc-classic-event-contrast` 错绑 `--foreground` 致黑底黑字、`task: null` 投影块点击零响应、5 类跨视图假联动、定时块 `overflow: hidden` 裁切 Resize 热区、抽屉控件高度混档 |
| **M3 文档、编辑器与批注** | `packages/editor/src/**`, `apps/web/src/features/docs/**` | 4 | 11 | 3 | `/task` 无回调插报错卡带死按钮、历史对比假联动顶栏+固定三栏挤压、Inspector `all` 吞加载/报错、整篇讨论无 `@agent` 却硬诱导、预览卡 5 套尺寸与 Read/Edit 双标 |
| **M4 七大核心工作区** | `features/{daily,inbox,library,projects,spaces,graph,threads}/**`（含 `pages/graph/**`） | 3 | 7 | 2 | Spaces 协作角标计入线程但 Tab 硬编码 `bindings: []`、Inbox 清筛选漏清 `filterRules`、Library/Threads `max-w-[960px]` 包在滚动层外、全仓 `scrollbarGutter` 0 命中、多处错借骨架屏 |
| **M5 系统反馈与管理设置** | `features/{sync,capture,shell}/**`, `pages/**`, 其余 `components/**` | 2 | 5 | 5 | Token admin 误判为 Workspace Owner 暴露 403 入口、8+ 设置面板缺 `isError` 伪装空列表、20+ 处原始英文技术报错/枚举外溢、Spinner 偏心扩散、启动/公开页骨架失配 |

---

### 4.1 跨模块共振的 7 大系统级底盘根因（高杠杆收敛点）

1. **`Button` 适配器抹平 `outline` 与 `secondary` 语义（M1 × M2 × M5 共振）**
   - **源码根因**：`packages/ui/src/control-ui/adapters/inkade-button.tsx:43-44` 将 `outline` 与 `secondary` 同构映射到 `{ variant: "surface", tone: "neutral" }`。
   - **全仓影响**：彻底解释图 6 辨识度缺失——任务/日程/快捕中所有 `active ? "secondary" : "outline"` 的单选按钮组（`AgendaTaskQuickEditor`、`TaskScheduleFields`、`TaskDetailPropertyStrip`、`DeadlinePropertyPill`、`TaskPropertyMoreGroup`、`QuickCapturePageContent`）激活态与非激活态完全不可区分。
   - **统一收敛**：在适配器层严格区分 `outline`（透明底 + 边框）与 `secondary`（实填充 `bg-secondary`）；属性单选组统一改用 `SegmentedControl` 或显式高亮选中态。

2. **`ScrollArea` 原语默认关闭 `scrollbarGutter="stable"`，全仓 `apps/web/src` 0 命中（M1 × M2 × M3 × M4 × M5 共振）**
   - **源码根因**：`@ctrl-ui/react` 的 `scroll-area.css:12-56` 已内置两列 Grid 防压字槽位（`data-scrollbar-gutter="stable"`），但 `packages/ui/src/control-ui/adapters/inkade-scroll-area.tsx:42-76` 未设为默认。
   - **全仓影响**：除图 1 `/daily` 外，蔓延至 `WorkspaceLayout`、`RightRailManager`、`SelectPopup`、`SelectPopoverList`、`MasterListPane`、`InboxQueuePane`、`LibraryListMode`、`ThreadsMasterPane`、`DocumentInspectorPanel`、`SettingsLayout`、`TrashPage`、`PublicSiteViews`、`TasksSavedViewsControl`，以及多处绕过 `ScrollArea` 的裸 `overflow-y-auto`（`TimePicker`、`BoardLane`、`TagChipsInput`、`AgendaBacklogSection`、`DocumentHistoryReviewView`）。
   - **统一收敛**：`inkade-scroll-area.tsx` 默认开启 `scrollbarGutter = "stable"`（允许显式退回），并将 `single-column` 布局模板统一为「全宽 `ScrollArea` 在外、`max-w-[960px]` 容器在内」（同步修复 M4 P0-3）。

3. **`Spinner` 偏心 + `adaptSolarIcon` 24px 退化 + 3 套按钮图标 CSS 阶梯互冲 + `xs`/`sm` 表单高度分裂（M1 × M2 × M3 × M4 × M5 共振）**
   - **源码根因**：
     - `@ctrl-ui/react` `Spinner` 根 `<span>` 缺 `items-center justify-center`，且 SVG 仅吃 `[data-size]` 不吃外层 `size-*`（`inkade-spinner.tsx` 未兜底），扩散到 `UniversalDropzoneProvider`、`composer-attachment-tray`（`size-2.5` 塞 12px SVG 溢出）、`AppShell`（`size-5` 塞默认 16px SVG）。
     - `packages/ui/src/icons/adapters.ts:36-47` 与 `SolarCustomIcons.tsx:38-39` 唯独漏传 `"1em"` 兜底，默认 Solar 图标裸用退化为 `24px`（Lucide/Phosphor/Pixel 均为 `"1em"`）。
     - `control-ui-base.css`（`xs=13, sm=14, md=16`）、`inkade-skin.css`（`xs=12, default=14`）、`linear-controls.css`（`xs=14, sm=14, md=16`）三处按钮图标阶梯互相覆写。
     - `DatePicker size="xs"` 实际 `h-7`（28px），与 `Button/Input size="xs"`（`sm:h-6` 24px）差 4px；`TrashListViews`、`WorkspaceMembersCard`、`WorkspaceInvitationsCard`、`TaskDetailDrawer`、`DocumentShareAndTocDrawers`、`SchemaTypedFieldControl`、`LibraryStudioContentPane`、`DigitalGardenFormFields` 普遍存在同行控件高低错位。
   - **统一收敛**：在 `inkade-spinner.tsx` 强制居中与 `[&>[data-slot=indicator]]:size-full`；为 `adaptSolarIcon` 补齐 `"1em"`；锁定单一全局图标标尺（元数据 `size-3` 12px / 控件与按钮 `size-3.5` 14px / 导航 `size-4` 16px，按钮内去掉业务手写 `size-*` 覆写）；统一表单同行 `size="sm"`（28px）基准并对齐 `DatePicker`。

4. **FullCalendar v7 样式回退契约错误 + Resize 热区被裁切 + 跨分页 `task: null` 死块（M2 深化）**
   - **源码根因**：`fullcalendar.css:52-53` 将 `--fc-classic-event` 设为 `var(--primary)`，却把 `--fc-classic-event-contrast` 与 `--fc-event-contrast-color` 错设成 **`var(--foreground)`**，导致所有无 `.inkade-fc-task-event` 的元素（`selectMirror`、`Draggable.eventData` 拖入镜像、`ElementMirror`）一律黑底黑字/白底白字；`AgendaEventCard:35-38` 对空白框选镜像误渲染 `<Checkbox>`；`fullcalendar.css:87` `overflow: hidden` 截断 `bottom: -4px` 的 Resize 热区且缺可见抓手；`fullcalendar.css:103` `.inkade-fc-untimed-event` 后序覆盖 `:hover` 使全天块零 hover 反馈。
   - **统一收敛**：修正 `--fc-classic-event-contrast` 为 `var(--primary-foreground)`，补全 `Draggable.eventData` 的 `className`/`color` 与 `isMirror` 渲染分支；放开 Resize 热区并绘制居中抓手 + `ns-resize` 光标 + 开启 `eventResizableFromStart`；支持 `task: null` 投影块点击打开详情。

5. **跨视图假联动与状态失联（M2 × M3 × M4 共振，共 12 处）**
   - **顶栏/视图失联**：`TasksHeaderBar`（`groupFilter`、`showCardDetails`、`showCompletedInAll`、`AgendaViewOptionsPopover` 被顶栏 `status` 覆盖仍可拨动）；`LibraryToolbarHeader`（`highlights` Tab 仍绑定 Documents 计数与菜单、`board` 忽略 `displayOptions`/`density`、`table` 排序不回写顶栏）；`DocumentDetailView`（历史对比模式保留完整正文顶栏）；`ThreadsView`（`conflicts` 视图仍显示 bindings 计数、`askView` 空态与重置脱节）；`DailyNodeContextMenu`（`document` 模式右键大纲节点误入任务菜单）。
   - **局部态劫持与回调断链**：`Spaces` 协作角标含活跃线程但 `SpaceCollaborationTab` 硬编码 `bindings: []`；`Inbox` 空态清除筛选漏清 `filterRules`；`TasksBoardColumn` 漏传 `onClickTag` 致标签假可点；看板 `extendedBoardGroup` 劫持 SavedView 与清空；切视图不清理 `selectedBatchIds`；单条 `space`/`tag` 规则客户端过滤漏字段；`/task` 无回调插报错卡带死按钮；`InspectorActivityTimelineSection` 默认 `all` Tab 吞掉 `revisionsPending`/`revisionsError`。

6. **技术/英文错误直出 + `@agent` 虚假诱导 + Token/只读权限盲区（M2 × M3 × M4 × M5 共振）**
   - **原始英文错误外溢（20+ 处）**：同步设置/死信（`SyncEngineStatusCard`、`SyncDiagnosticsAndDeadLetters`、`SyncGuardBanners`、`banner-content-resolver`）、快速捕获与附件（`QuickCapturePageContent`、`composer-attachment-tray`）、剪藏/镜像/命令面板/AI 嵌入测试/登录票据/`ViewLoadErrorCard`、`DailyOutlineView`、3 处 Briefing 卡片、7 处编辑器/文档错误块、`DocumentHistoryReviewView` 硬编码英文 `Review apply` 落库、`ScopeRuleRowList`/`MatchTester` 直出 `repo_name`/`git_remote`/`path_glob`。
   - **`@agent` 提示误导**：`InspectorAnnotationsTab:86` 整篇讨论无任何 `@agent`/dispatch 机制却硬诱导给 Agent 写指示；`MarginaliaReplyComposer` 与 `SuggestionHunkCard` 在无 binding / `!canSendToAgent` 时仍提示发给 Agent/ADE；`TaskDetailCommentsSection` 存在失效 `mentionBindingId` 残留派发与缺失 CJK IME 防护；划词记笔记在 Reader 退化为单行 `<Input>`。
   - **Token/只读权限盲区**：`WorkspaceSettings:193-196` 将 admin API Token 误判为 `"owner"` 暴露必 403 的工作区管理与删除入口；设置页 8+ 管理面板普遍缺失 `isError` 兜底与只读/admin 能力门控，403/弱网失败伪装成“数据全空”。

7. **浮层定位/边距分裂、骨架屏错借、Hover 遮挡与反白（M1 × M2 × M3 × M4 × M5 共振）**
   - **浮层与卡片**：`MenuSubPopup` 默认 `side="bottom"` 波及 `DragHandleActionMenu`；`PreviewCardPopup`/`AutocompletePopup` 屏蔽 `side`/`collision*`，全系浮层缺默认 `collisionPadding = 12`；`TooltipContent` Portal 漏传皮肤属性；双链 `PreviewCardPopup` 裂变 5 套尺寸规格且 Read/Edit 能力双标；`PopoverPopup` padding 通道混用 + `TypographySettingsPanel` 残留 `pr-8` 幽灵留白；`Empty` `surface="dashed"` 覆盖 `density="compact"`。
   - **骨架屏硬套**：`AuthLoadingSkeleton` 对所有页面硬画缩进圆点大纲、`PublicSitePage` 脱离双栏、`DocumentDetailSkeleton` 漏传 `compact={embeddedInList}` 且假顶栏进画布、`SpaceHubView` 任务 Tab 错借 `LibraryListSkeleton`、`InboxQueuePane` 双重 `p-2` 套 `LibraryListSkeleton`、`InboxDetailPane` 错借 `TrackChangesSkeleton`、`DailyOutlineView` 任务模式用大纲骨架、`TaskDetailDrawer` 缺 Header/属性条、`ThreadsConflictList` 加载中直接显空态。
   - **Hover 遮挡与反白**：全仓除基线 `MarginaliaHighlightCard` 外，`hidden group-hover:flex` 流式跳动**已清零**；但扩散出 5 处**绝对定位 hover 按钮未预留空间直接压字**（`TaskItemRowActions`、`LibraryGridCard`、`LibraryListRowItem`、`InspectorOutboundRelationsSection`、`BacklinksPanel`）；选态 hover 反白除基线 `AgendaMiniMonth` 外，另在 `TagPill(neutral+active)` 检出 1 处（`bg-foreground/8` + `hover:bg-muted`）。

---

### 4.2 全部 11 项 P0（功能 / 可见性破损）台账

| 编号 | 模块 | 问题标题 | 精确源码坐标 | 根因归属 |
| :--- | :-: | :--- | :--- | :--- |
| **P0-1** | M2 | FullCalendar 经典主题 `--fc-classic-event-contrast` 错绑 `--foreground`，`selectMirror`/`Draggable` 镜像变黑底黑字且误渲染 Checkbox | `packages/ui/src/theme/fullcalendar.css:52-57,149-188`, `AgendaCalendarKernel.tsx:254-288`, `useAgendaDragDrop.ts:67-81`, `AgendaEventCard.tsx:35-38` | 跨层样式边界 / 直接操作 |
| **P0-2** | M2 | 跨分页日程投影任务（`task: null`）呈手型光标与勾选框，但点击完全无响应 | `agenda-event-projection.ts:99-120,185-207`, `AgendaCalendarKernel.tsx:194-196` | 假交互 / 直接操作断层 |
| **P0-3** | M3 | `/task` 无 `onQuickCreateTask` 回调时直接插入 `role="alert"` 报错卡，且附带失效的 `card/compact` 切换按钮 | `article-slash-command-groups.tsx:260-272`, `InkadeTaskBlock.tsx:115-122`, `InkadeTaskNodeView.tsx:49-75` | 双引擎块契约断裂 |
| **P0-4** | M3 | 历史对比全屏模式保留完整正文顶栏形成假联动，且固定三栏（`15rem+14rem`）在分栏/窄屏挤压 Diff | `DocumentDetailView.tsx:252-270,432-444`, `DocumentHistoryReviewView.tsx:122` | 顶栏假联动 / 响应式硬编码 |
| **P0-5** | M3 | Inspector 动态时间线默认 `all` Tab 遗漏 `revisionsPending` 与 `revisionsError`，加载与报错被吞为假空态 | `InspectorActivityTimelineSection.tsx:45-106` | 筛选与加载/错误分支失配 |
| **P0-6** | M3 | 文档整篇讨论表单无任何 `@agent`/派发机制，占位符却硬诱导用户输入 Agent 指示 | `InspectorAnnotationsTab.tsx:67-103`, `useInspectorAnnotationsData.ts:63-77`, `zh-CN/workspace.ts:221` | `@agent` 交互契约误导 |
| **P0-7** | M4 | Spaces 协作 Tab 角标统计 `activeThreadCount + openCommentCount`，但 Tab 内硬编码 `bindings: []` 诱导进空态 | `space-collaboration-groups.ts:16-21`, `SpaceCollaborationTab.tsx:203-210` | 计数与数据源假联动 |
| **P0-8** | M4 | Inbox 空态「清除筛选」按钮仅清 `filterText`/切 Tab，漏清 `filterRules` 与 `unreadOnly` 导致队列锁死 | `InboxView.tsx:465-466`, `InboxQueueRowItem.tsx:181-194` | 筛选重置断链 |
| **P0-9** | M4 | Library 全宽列表与 Threads 冲突视图将 `max-w-[960px]` 包在滚动层外部，滚动条与分隔线悬空错位 | `DocumentListView.tsx:171-185`, `LibraryListMode.tsx:166-173`, `ThreadsView.tsx:197-205` | 滚动容器层级倒置 |
| **P0-10** | M5 | Token admin 会话在 `WorkspaceSettings` 被误判为 `"owner"`，暴露必 403 的成员/邀请/删除入口且缺 `isError` 伪装空态 | `WorkspaceSettings.tsx:180-197,303-348`, `WorkspaceMembersCard.tsx:177-209`, `WorkspaceInvitationsCard.tsx:255-341` | Token 会话权限盲区 |
| **P0-11** | M5 | 设置页 8+ 管理面板普遍缺失 `isError` 兜底与只读/admin 权限门控，403 或弱网失败伪装成“空列表”且写按钮仍可点 | `TokensAndScopeSettings.tsx`, `SpacesSettings.tsx`, `ShareLinksSettings.tsx`, `PublicSitesSection.tsx`, `AuditLogsSettings.tsx`, `WorkflowStatesPanel.tsx`, `TemplatesSettings.tsx`, `RssPanel.tsx`, `WebhookPanel.tsx`, `StorageAndDataSettings.tsx` | 错态与能力门控缺失 |

---

### 4.3 全部 45 项 P1 与 17 项 P2 逐项全量台账（M1–M5 零遗漏存档）

#### M1 · 设计系统、浮层、滚动槽与通用组件（9 P1 / 4 P2）

| 编号 | 级别 | 问题与源码事实 | 精确源码坐标 | 建议收敛方案 |
| :--- | :-: | :--- | :--- | :--- |
| M1-P1-1 | P1 | `PreviewCardPopup`/`AutocompletePopup` 屏蔽 `side`/`collision*`；5 类浮层适配器未设默认 `collisionPadding`（穿透仅 `5px`） | `packages/ui/src/primitives/{preview-card,autocomplete}.tsx`, `packages/ui/src/control-ui/adapters/inkade-{menu,context-menu,popover,tooltip,select}.tsx` | 补齐属性透传；在 `overlay-scope.tsx` 统一下发 `DEFAULT_COLLISION_PADDING = 12` |
| M1-P1-2 | P1 | `TooltipContent` Portal 漏传皮肤/图标属性；无 `*Trigger` 受控弹窗（`ShellDialogsRegistry`/`ConfirmActionDialog`）`resolvedAnchor` 恒 `null` 脱离局部 Sepia/Modal 栈 | `inkade-tooltip.tsx:124`, `overlay-scope.tsx:201-224`, `ShellDialogsRegistry.tsx:83-124`, `ConfirmActionDialog.tsx:66-67` | `TooltipPrimitive.Portal` 改用标准 `portalProps`；受控弹窗补 `anchor` 或外层 `InkadePaperScopeProvider` |
| M1-P1-3 | P1 | `ScrollArea` 原语默认关闭 `scrollbarGutter="stable"`，导致 `WorkspaceLayout`、`RightRailManager`、`SelectPopup`、`SelectPopoverList` 压字 | `inkade-scroll-area.tsx:42-76`, `WorkspaceLayout.tsx:104`, `RightRailManager.tsx:96`, `inkade-select.tsx:183`, `SelectPopoverList.tsx:303` | `ScrollArea` 适配器默认 `scrollbarGutter = "stable"`（按需允许显式退回） |
| M1-P1-4 | P1 | 多处共享组件绕过 `ScrollArea` 回退裸 `overflow-y-auto`，`TimePicker` 仅 `pr-0.5` 被 `6px` 滚条遮压 | `inkade-calendar.tsx:399`, `BoardLane.tsx:107`, `TagChipsInput.tsx:472` | 迁回稳态槽位 `ScrollArea`，或至少补 `pr-2 [scrollbar-gutter:stable]` |
| M1-P1-5 | P1 | `Spinner` 根 `<span>` 缺居中且 SVG 忽略外层 `size-*`，扩散至 `UniversalDropzoneProvider`（14px 框塞 12px SVG 偏左上且与 `size-4` 图标跳变） | `inkade-spinner.tsx:14-18`, `UniversalDropzoneProvider.tsx:63-70` | `inkade-spinner.tsx` 默认加 `items-center justify-center shrink-0 [&>[data-slot=indicator]]:size-full` |
| M1-P1-6 | P1 | `adaptSolarIcon` 与 `SolarCustomIcons` 唯独漏传 `"1em"` 兜底，裸用默认 Solar 图标退化为 `24px`（其余 3 套包均为 `"1em"`） | `packages/ui/src/icons/adapters.ts:36-47`, `SolarCustomIcons.tsx:38-39` | 补齐 `size ?? "1em"` 并移除 `24px` 内联回退 |
| M1-P1-7 | P1 | `control-ui-base.css` / `inkade-skin.css` / `linear-controls.css` 三处按钮图标阶梯互冲；侧栏/共享原语混用 `size-2.5 / 3 / 3.5 / 4` | `control-ui-base.css:61-72`, `inkade-skin.css:194-205`, `linear-controls.css:5-31`, `SidebarTagTree.tsx:96-102`, `copy-button.tsx:89-105` | 锁定全局三档标尺（元数据 `size-3` / 控件 `size-3.5` / 导航 `size-4`），按钮由 `size` 自动驱动 |
| M1-P1-8 | P1 | `Button` 适配器将 `outline` 与 `secondary` 映射为完全相同样式；`DialogFooter(bare)`/`Card(embedded)`/`Empty(compact+dashed)` 样式层互冲 | `inkade-button.tsx:43-44`, `inkade-dialog.tsx:56-68,123-128`, `inkade-card.tsx:31-45`, `inkade-empty.tsx:33-36`, `EmptyState.tsx:71-75` | 真正区分 `outline` 与 `secondary`；重写 `Empty` 互斥变体；清理 `DialogPopup` 冗余定位与 `Card(embedded)` padding |
| M1-P1-9 | P1 | `SchemaFieldRow` 拖拽仅整行变色无前/后插入线；全仓分裂 5 套落点实现 | `SchemaFieldRow.tsx:42-46`, `board-drop-indicator.tsx`, `space-tree-row.tsx`, `OutlineItemNodeView.ts` | 统一收敛为 `@inkade/ui` 两头尖尖 `<DropIndicator />`（见 4.4 清单） |
| M1-P2-1 | P2 | `TagPill(neutral + active + clickable)` 静态 `bg-foreground/8` 叠加 `hover:bg-muted` 悬停反白；`tinted` 态 `active` 与 `hover` 亮度相同无递进 | `packages/ui/src/primitives/tag-pill.tsx:140-153` | 改为互斥三元态，选中态 hover 改为加深（`bg-foreground/12` / `brightness-90`） |
| M1-P2-2 | P2 | `MenuPopup` 硬覆写默认 `align="center", sideOffset=4`，与内层 `MenuPopupSurface`（`start / 6`）及 `SelectPopup` 分裂 | `inkade-menu.tsx:139-196` | 统一默认 `align="start", sideOffset=6` |
| M1-P2-3 | P2 | `InputGroup` 内层 `<CuInput>` 与外框叠加多重 `padding-inline`；`ScrubInput` 活跃时卸载 `data-inkade-field="surface"` | `inkade-input.tsx:66-85`, `scrub-input.tsx:64-72` | 清零内层重复 `padding-inline`；`ScrubInput` 保留统一表面属性 |
| M1-P2-4 | P2 | `WorkspacePaginationFooter` 仅设 `border-t px-2` 缺少垂直留白，文字紧贴顶线 | `apps/web/src/features/shared/WorkspacePaginationFooter.tsx:31` | 默认补 `py-2` 或 `pt-2.5` |

#### M2 · 任务、看板与日程视图全链路（13 P1 / 3 P2；另含 2 P0 见 4.2）

| 编号 | 级别 | 问题与源码事实 | 精确源码坐标 | 建议收敛方案 |
| :--- | :-: | :--- | :--- | :--- |
| M2-P1-3 | P1 | `ViewDisplayPopover` 中「显示来源与标签」(`showCardDetails`) 与「已完成」(`showCompletedInAll`) 在看板/日程及非 `all` 分组下常驻无效 | `TasksHeaderBar.tsx:180-185`, `TasksWorkspaceContent.tsx:117-201,254-276`, `tasks-list-rows.ts:164-198` | 按当前 `viewMode` 与 `groupFilter` 白名单按需注入开关 |
| M2-P1-4 | P1 | `TasksBoardColumn` 渲染 `<BoardTaskCardWrapper>` 漏传 `onClickTag`，但 `TaskMetaBadges` 仍固定传点击回调导致看板标签假可点 | `TasksBoardColumn.tsx:364-379`, `TaskMetaBadges.tsx:359` | 补传 `onClickTag`；`TaskMetaBadges` 直接透传 `onTagClick={onClickTag}` |
| M2-P1-5 | P1 | 看板扩展分组（`status`/`project`）存局部 `useState` 劫持 `applyTaskSavedView`/`clearAllTaskFilters`，SavedView 静默丢弃，且顶栏/看板重复出现 | `useTasksFilterAndUrlState.ts:42-83,242-287`, `tasks-workspace-data.ts:96`, `TasksBoardView.tsx:150` | 4 种分组统一走单一状态源并在切换/清空时重置；收口重复入口 |
| M2-P1-6 | P1 | 单条 `space`/`tag` 规则下 `useTasksListModel` 漏传客户端过滤字段致 `keepPreviousData` 串漏；切视图不清空 `selectedBatchIds`（日程下连 `Esc` 关不掉）；KPI 计数受活跃分组塌缩 | `useTasksListModel.ts:93-131,285-291`, `TasksView.tsx:137-153`, `useTasksWorkspace.ts:195` | 补全 `spaceFilter`/`tagFilter` 透传；离场 `list` 时清空多选；KPI 与当前分组解耦 |
| M2-P1-7 | P1 | 顶栏存在 `status` 筛选规则时，`AgendaViewOptionsPopover` 的「显示已完成」开关被 `showCompletedOverride` 接管但仍可拨动无提示；`is_not completed` 还误映射为 `"all"` | `TasksWorkspaceContent.tsx:270-272`, `AgendaViewOptionsPopover.tsx:161-168`, `tasks-filter-rules.ts:69-79` | 存在状态规则时禁用并提示“已由顶栏状态筛选接管”，修正 `is_not completed` 映射 |
| M2-P1-8 | P1 | `Button` `outline===secondary` 导致日程/排期 Popover、属性胶囊条与专注动作按钮的全部选中态彻底不可区分（基线图 6 深化） | `inkade-button.tsx:43-44`, `AgendaTaskQuickEditor.tsx:118-181`, `TaskScheduleFields.tsx:68-78,160-172`, `TaskDetailPropertyStrip.tsx:97` | 属性单选改用 `SegmentedControl` 或显式 `bg-primary/10` 激活态；动作分层 |
| M2-P1-9 | P1 | 订阅卡永久平铺 8 颗色板且 `feed.ics` 与「添加订阅」平级；子任务行常驻 4 颗 `icon-xs` 按钮挤压标题；`TaskDetailDrawer` 出现**两个同名同图标的「更多属性」**；通知权限硬塞单任务提醒上；`AgendaToolbar` Badge 数量取整周、耗时取单日口径错位 | `AgendaCalendarLayers.tsx:78-108,266-305`, `TaskDetailSubtasksSection.tsx:95-110`, `TaskDetailDrawer.tsx:311-331`, `TaskPropertyMoreGroup.tsx:171-203`, `TaskDetailTrackingSection.tsx:161-181`, `AgendaToolbar.tsx:153-155` | 色板收入 Popover；子任务改为 hover/更多菜单；合并两处「更多属性」；统一 `AgendaToolbar` 统计口径 |
| M2-P1-10 | P1 | `fullcalendar.css:87` `overflow: hidden` 裁切 `bottom: -4px` Resize 热区且缺可见抓手；`L103` `.inkade-fc-untimed-event` 后序覆盖 `:hover` 使全天块零 hover 反馈；月视图多日拖选丢弃 `end` 日期（基线 Resize 深化） | `packages/ui/src/theme/fullcalendar.css:76-110`, `agenda-kernel-support.tsx:72-101` | 释放热区并绘制居中抓手 + `ns-resize` 光标；提升 `:hover` 顺序；透传 `scheduledEndDate` |
| M2-P1-11 | P1 | `TaskDetailDrawer` 与快捷编辑内输入/选择/按钮高度混用 `xs`(24px) / `sm`(28px) / 手写 `h-7`（且 `DatePicker xs` 实际 `h-7` 差 4px） | `TaskDetailSubtasksSection.tsx:86,203-204`, `TaskDetailCommentsSection.tsx:154-158`, `TaskDetailTrackingSection.tsx:105-112,183-189`, `TaskDetailLinksAndProperties.tsx:163-185` | 抽屉表单行统一 `size="sm"`（28px）基准，对齐 `DatePicker` 阶梯 |
| M2-P1-12 | P1 | 评论 `@agent` 选中 `mentionBindingId` 后线程失活不清理仍残留派发；评论与快捷改名 `<Input>` 缺 CJK IME 防护；评论缺 `isPending`/`isError` 与已解决样式（基线图 7 深化） | `TaskDetailCommentsSection.tsx:49-160`, `AgendaTaskQuickEditor.tsx:99-105` | 校验失效 binding 自动清空；补 `isImeReactKeyEvent`；补加载/错误与已解决态 |
| M2-P1-13 | P1 | 子任务行内重命名按 `Esc` 不退出编辑态且 `onBlur` 二次提交；切进子任务抽屉无 `parentTaskId` 返回路径；子任务区缺顶分割线 | `TaskDetailSubtasksSection.tsx:62-94,175`, `TaskDetailHeader.tsx:173-234` | 增 `onCancelRename` 拦截 blur；Header 补父任务面包屑；补 `border-t` |
| M2-P1-14 | P1 | `TaskDetailDrawer` 加载骨架缺 Header 与属性条导致数据到达跳动；日程切周/月忽略 `overviewLoading` 无加载反馈 | `TaskDetailDrawer.tsx:406-412`, `useAgendaEventProjection.ts:184`, `TasksAgendaView.tsx:144-155` | 对齐三段抽屉骨架；日程工具栏消费 `overviewLoading` 轻进度条 |
| M2-P1-15 | P1 | List 视图 `TaskItemRowActions` 绝对定位悬浮，单行模式直接盖住右对齐日期/状态，多行盖住长标题 | `TaskItemRowActions.tsx:50-58`, `TaskCardBody.tsx:68-107`, `TaskMetaBadges.tsx:392-436` | 右侧日期轨与操作组做同槽无缝切换（`opacity` 互换）或固定预留槽 |
| M2-P2-16 | P2 | `AgendaMiniMonth`「今日」仅写 `aria-current` 零视觉标识；`TasksSavedViewsControl` 与 `AgendaBacklogSection` 缺 `scrollbarGutter` 压迫右侧按钮 | `AgendaMiniMonth.tsx:173-200`, `TasksSavedViewsControl.tsx:66`, `AgendaBacklogSection.tsx:254` | 为 `day.isToday` 加 `ring-1 ring-primary/60`；滚区启稳定槽位 |
| M2-P2-17 | P2 | `fullcalendar.css` 全天块 7% 混色暗色难辨；`9px`/`10px` 微字号低于 L1 11px 下限并叠加 70% 透明衰减 | `packages/ui/src/theme/fullcalendar.css:79-110,241-245,279-294` | 提高暗色混色比例；微字号收敛至 10–11px 去二次衰减 |
| M2-P2-18 | P2 | 抽屉两处折叠面板用 `hidden` 突现跳动（未用 `GridDisclosure`）；`TaskMetaBadges` 混用 `size-2.5` 与 `size-3` | `TaskDetailDrawer.tsx:327`, `TaskPropertyMoreGroup.tsx:185`, `TaskMetaBadges.tsx:194-355` | 统一用 `GridDisclosure`；元数据图标拉齐 `size-3` |

#### M3 · 文档、双引擎编辑器与页边批注（11 P1 / 3 P2；另含 4 P0 见 4.2）

| 编号 | 级别 | 问题与源码事实 | 精确源码坐标 | 建议收敛方案 |
| :--- | :-: | :--- | :--- | :--- |
| M3-P1-1 | P1 | `InspectorOutboundRelationsSection` 与 `BacklinksPanel` 绝对定位 hover 跳转箭头未留 `pr-6`，悬停盖住右侧标签/标题 | `InspectorOutboundRelationsSection.tsx:55-62`, `BacklinksPanel.tsx:324-331` | 改为 flex 内联占位或外层预留 `pr-6` |
| M3-P1-2 | P1 | `DocumentDetailSkeleton` 漏传 `compact={state.embeddedInList}` 在分栏列表渲染整页骨架；独立模式假顶栏操作钮错位画在画布首行 | `DocumentDetailView.tsx:396`, `ViewSkeletons.tsx:90-102` | 传入 `compact`；拆出匹配 `ViewHeaderBar` 的顶栏骨架插槽 |
| M3-P1-3 | P1 | 浮动 `OutlineTickScrubber` 仅 `measure==="full"` 留 `xl:pr-20`，与 `88ch`/breakout 宽块碰撞；开启边栏批注切左后与 `.inkade-drag-handle` 冲突 | `DocumentDetailView.tsx:127,160-166`, `prose.css:755-826` | 纳入 Grid 专属轨槽或统一清场安全边距 |
| M3-P1-4 | P1 | Outline 文档流模式顶层 gutter `left: -1.25rem` 被外层 `overflow-x-hidden` 在 `<1024px` 或批注态下裁切手柄 | `outline-editor.css:157-161`, `ProseMirrorOutlineEditor.tsx:296`, `DocumentDetailView.tsx:120` | 文档流模式为 `.inkade-pm-outliner` 增加 `padding-left: 1.5rem` |
| M3-P1-5 | P1 | 双链预览卡 `PreviewCardPopup` 裂变 5 套宽度/padding；`MarkdownComponents` 手工复刻导致 Read/Edit 能力双标（`docStatus`/`icon`/`onSidePeek`）；`compact` 为死参数 | `DocumentHoverPreviewCard.tsx:57`, `WikilinkNodeView.tsx:84-95`, `MarkdownComponents.tsx:367-439,490-523`, `UnlinkedMentionsSection.tsx:75-82`, `OutlineHoverPreviewCard.tsx:80-82` | `DocumentHoverPreviewCard` 单一事实源化并收口为 `DocumentHoverPreviewPopup` |
| M3-P1-6 | P1 | 划词记笔记 Read 态退化为单行 `<Input>` 无 `@agent`（Edit 已为多行 `<Textarea>` + `@agent`）；`BubbleMenuDrawers` 残留死 `"note"` 分支 | `ReaderSelectionToolbar.tsx:65-120`, `editor-bubble-highlight-panel.tsx:155-217`, `BubbleMenuDrawers.tsx:308-372` | Reader/Editor 共享 `BubbleHighlightPanel` 并删死分支 |
| M3-P1-7 | P1 | 无活跃 binding 或 `!canSendToAgent` 时，`MarginaliaReplyComposer` 与 `SuggestionHunkCard` 占位符仍提示发给 Agent / ADE | `MarginaliaReplyComposer.tsx:143,182-195`, `SuggestionHunkCard.tsx:299`, `zh-CN/editor.ts:156,177` | 按是否有活跃绑定/ADE 能力动态切换中性占位文案 |
| M3-P1-8 | P1 | 7 处编辑器/文档错误块直出英文 `err.message`/YAML/JSON 异常；`DocumentHistoryReviewView:79` 硬编码英文 `Review apply: vX → vY` 落库展示 | `DocumentHistoryReviewView.tsx:79`, `DocumentDetailView.tsx:400`, `ImageInsertDialog.tsx:104`, `AdeInlinePreviewPanel.tsx:118`, `useArtifactSandboxFrame.ts:177`, `useInkadeViewQuery.ts:93`, `InkadeViewBlock.tsx:121`, `TemplatePropertiesBuilder.tsx:87` | 修订摘要走 i18n；异常统一映射中文人话并折叠技术详情 |
| M3-P1-9 | P1 | 文档内存在 4 套任务勾选框实现；阅读态 `InkadeTaskBlock` 可勾选完成而近邻 `- [ ]` 却 `disabled`；嵌块跳转箭头仅 hover 可见 | `prose.css:247-270`, `MarkdownComponents.tsx:327-332`, `InkadeTaskBlock.tsx:165-193`, `DocumentDetailStage.tsx:382-392`, `outline-item-layout.ts:15-24` | 统一 Checkbox 视觉规范与阅读态交互策略，触屏保留轻量打开指示 |
| M3-P1-10 | P1 | `DragHandleActionMenu` 的 `turnInto` 子菜单受图 3 `MenuSubPopup` 影响向下遮挡；表格菜单在 Popover 内手写固定高度估算 + `110ms` 延迟子菜单 | `DragHandleActionMenu.tsx:157-178`, `editor-table-context-items.tsx:47-71,276-290` | 随 `MenuSubPopup` 修复并迁表格子菜单到统一 `Menu` 原语 |
| M3-P1-11 | P1 | 分享栏/附件区/Schema 日期/划词栏同行 `sm`/`xs` 混档；`TypographySettingsPanel` 冗余 `pr-8` 致重置按钮左移；`PopoverPopup` 两套 padding 通道混用 + `MarginaliaInlinePopover` 双层边距 | `DocumentShareAndTocDrawers.tsx:120-139`, `InspectorAttachmentsAndShareSection.tsx:114-126`, `SchemaTypedFieldControl.tsx:122`, `TypographyPopover.tsx:161`, `MarginaliaInlinePopover.tsx:335-355` | 同行控件对齐同阶尺寸；去冗余 `pr-8`；`PopoverPopup` 单通道密度枚举；`MarginaliaInlinePopover` 用 `density="flush"` |
| M3-P2-1 | P2 | `viewDiff` 在顶栏外露与 `⋯` 首组重复；“加入待办”混用 `ListCheckIcon`/`CheckSquareIcon`；表格边栏/Artifact/Block NodeView/Hero 混用 `size-3`/`3.5`/`4` | `DocumentHeaderActionRow.tsx:93-97`, `DocumentHeaderMenu.tsx:94-101`, `editor-bubble-menu-controls.tsx:298`, `TableEdgeRailButtons.tsx:78-100`, `InkadeArtifactBlock.tsx:92-134`, `MathBlockNodeView.tsx:132-181` | 去重入口、统一语义图标，按钮内交由 `--cui-button-icon` 接管 |
| M3-P2-2 | P2 | Article/Outline 落点样式分裂与死 CSS；`OutlineItemNodeView:273` 移动端隐藏拖拽手柄连带隐藏了**节点动作菜单**；`CalloutNodeView` 箭头仅 hover 可见 | `OutlineItemNodeView.ts:72-81,273`, `CalloutNodeView.tsx:68`, `prose.css:667-672` | 统一落点线；触屏剥离独立节点菜单入口与可见触发器 |
| M3-P2-3 | P2 | 历史对比中栏用裸 `overflow-y-auto`（内层再嵌 `ScrollArea`）；`DocumentInspectorPanel` 缺 `scrollbarGutter`；`InspectorTabBar` 未隐藏原生横向滚动条 | `DocumentHistoryReviewView.tsx:137`, `DocumentInspectorPanel.tsx:264`, `InspectorShellHeader.tsx:95` | 统一 `ScrollArea` + `scrollbarGutter` 并隐藏横向原生滚条 |

#### M4 · 今日/收件箱/知识库/项目/空间/图谱/AI 线程（7 P1 / 2 P2；另含 3 P0 见 4.2）

| 编号 | 级别 | 问题与源码事实 | 精确源码坐标 | 建议收敛方案 |
| :--- | :-: | :--- | :--- | :--- |
| M4-P1-4 | P1 | Library `highlights` Tab 顶栏计数与更多菜单仍操作隐藏态 Documents；`board` 忽略 `ViewDisplayPopover` 展示开关与密度；`table` 点击 `priority`/自定义列排序不回写顶栏 `sortControl` | `LibraryToolbarHeader.tsx:109-120,196-210,364-406`, `LibraryBoardColumn.tsx:148-203`, `useLibraryTableState.ts:102-105` | 按 `surfaceTab`/`viewMode` 裁剪顶栏与展示开关；`sortControl` 优先投影 `tableSortRules[0]` |
| M4-P1-5 | P1 | Threads `conflicts` 视图顶栏仍展示 `filteredBindings.length`；`askView==="stalled"\|"failed"` 归零误判 `"queue_clear"` 且 `resetFilters` 漏清 `askView` | `ThreadsView.tsx:108-110`, `thread-projections.ts:190-204`, `ThreadsEmptyState.tsx:25-28` | 计数随 `viewMode` 切换；统一 `resetThreadFilters` 联动 `askView` |
| M4-P1-6 | P1 | Daily `document` 模式实际仍渲染大纲编辑器，但 `DailyNodeContextMenu:32` 写死 `viewMode !== "outline"` 导致右键大纲行误入任务菜单 | `DailyMainCanvas.tsx:65-85`, `DailyNodeContextMenu.tsx:32-35,135-137` | 改为仅 `viewMode === "tasks"` 进任务分支并禁 `focusRootId` 回退 |
| M4-P1-7 | P1 | 全仓 `apps/web/src` `scrollbarGutter` 0 命中，主列表 `MasterListBody`（仅 `p-2`）及 `DailyFocusRail`、`InboxView`、`ProjectDetailView`、`SpaceCollaborationTab`、`GraphNodeDrawer` 右缘承压 | `MasterListPane.tsx:132`, `InboxQueuePane.tsx:286`, `LibraryListMode.tsx:172`, `ThreadsMasterPane.tsx:202`, `DailyFocusRail.tsx:35`, `GraphNodeDrawer.tsx:237` | 随 M1 `ScrollArea` 默认 `scrollbarGutter="stable"` 一次性收口 |
| M4-P1-8 | P1 | 跨域硬套骨架：`SpaceHubView` 任务 Tab 错借 `LibraryListSkeleton`、`DailyOutlineView` 任务模式用大纲骨架、`InboxQueuePane` 双重 `p-2` 套 `LibraryListSkeleton`、`InboxDetailPane` 错借 `TrackChangesSkeleton`、`ThreadsConflictList` 加载中直接显空态、桌面 Threads 详情用 `<Empty>` 替代骨架、`ProjectDetailView`/`GraphCanvas` 仅裸矩形 | `SpaceHubView.tsx:128,157`, `InboxQueuePane.tsx:291-293`, `InboxDetailPane.tsx:32-39`, `ThreadsConflictList.tsx:148-159`, `DailyOutlineView.tsx:62-63`, `ProjectDetailView.tsx:296-300`, `GraphCanvas.tsx:219-222` | 在 `features/shell/skeletons/` 补齐各域结构化骨架，去除重复 `p-2` 并补全 `isPending`/`isError` 守卫 |
| M4-P1-9 | P1 | `LibraryGridCard` 与 `LibraryListRowItem` 绝对定位 hover 按钮无底板且未留足够右内边距，悬停与触屏下直接压住标题与行尾时间/空间徽标 | `LibraryGridCard.tsx:111-170`, `LibraryListRowItem.tsx:198-214` | 改为 flex 占位或右侧固定同槽切换，确保触屏与桌面零遮挡 |
| M4-P1-10 | P1 | 4 处页面主体与简报卡片直接渲染原始英文 `dailyQuery.error.message` / `run.errorMessage` | `DailyOutlineView.tsx:74-76`, `InboxBriefingFailedView.tsx:153-155`, `BriefingRunHistory.tsx:59-62`, `BriefingJobCard.tsx:94-96` | 复用 `resolveUserFacingError` 并补结构化 `errorCode` 本地化 |
| M4-P2-11 | P2 | 多处工具栏按钮/图标尺寸混用；`DailyFocusTasksList:208` 派发按钮缺 `aria-label`/`title`；`InboxClipDetailView:128` 操作全塞 `headerLeft`；`GraphNodeDrawer:148` 共享单一 `linkPending` 致全部建议同时转圈 | `LibraryStudioContentPane.tsx:47-73`, `HighlightFeedCard.tsx:81-117`, `DailyFocusTasksList.tsx:208-221`, `InboxClipDetailView.tsx:128-131`, `GraphToolbar.tsx:86`, `GraphNodeDrawer.tsx:148` | 拉齐尺寸标尺、补齐无障碍标签、校正槽位、改 `pendingTargetId` 粒度 |
| M4-P2-12 | P2 | `ProjectMilestonesSection:165` 头部三子节点 `justify-between` 导致进度计数 `0/N` 漂浮在正中 | `ProjectMilestonesSection.tsx:165-180` | 用容器包裹标题与计数左对齐，仅与右侧 `<Select>` 两端对齐 |

#### M5 · 同步、设置、命令面板、快速捕获与系统反馈（5 P1 / 5 P2；另含 2 P0 见 4.2）

| 编号 | 级别 | 问题与源码事实 | 精确源码坐标 | 建议收敛方案 |
| :--- | :-: | :--- | :--- | :--- |
| M5-P1-1 | P1 | 原始英文技术错误、`err.message` 与协议枚举向同步设置/死信、全局横幅、独立快捕与附件、剪藏配对、本地镜像、命令面板降级、AI 嵌入测试（绕过 mapper）、Embed 登录票据、`ViewLoadErrorCard`（默认展开）大面积扩散 | `SyncEngineStatusCard.tsx:52-58,268`, `SyncDiagnosticsAndDeadLetters.tsx:66-82`, `banner-content-resolver.tsx:142-155`, `SyncGuardBanners.tsx:353`, `QuickCapturePageContent.tsx:207,347`, `composer-attachment-tray.tsx:108`, `ClipperPairCards.tsx:104`, `SyncAndMirrorSettings.tsx:40`, `CommandSearchHeader.tsx:213`, `EmbeddingConfigSection.tsx:143`, `SignInView.tsx:427`, `ViewLoadErrorCard.tsx:135-150` | 扩展 `resolveUserFacingError` 覆盖纯字符串与同步错误码；主 UI 仅呈人话，原始 `detail`/`lastError` 折叠进诊断区 |
| M5-P1-2 | P1 | `<Spinner>` 容器与 `data-size` 错配扩散：`composer-attachment-tray:107` 10px 框塞 12px SVG 溢出；`AppShell:121` 20px 框漏 `size="md"` 塞 16px SVG 偏左上 | `composer-attachment-tray.tsx:107`, `AppShell.tsx:121` | 随 M1 `inkade-spinner.tsx` 根修并同步对齐调用方 |
| M5-P1-3 | P1 | 同排控件高度与范式混用：`TrashListViews` 恢复 `xs` vs 彻底删除 `sm`；成员/邀请卡片 `<SelectTrigger>` 裸写 `h-8` 对 `sm:h-7` 差 4px；独立快捕用 3 按钮替 `SegmentedControl` 且提交不传 `loading`；`PublicSiteViews` 手写搜索框 | `TrashListViews.tsx:148-164`, `WorkspaceInvitationsCard.tsx:124,143`, `WorkspaceMembersCard.tsx:113`, `QuickCapturePageContent.tsx:270-280,331`, `PublicSiteViews.tsx:106-108` | 对齐同行尺寸档位、删裸 `h-8` 覆盖；快捕改用 `SegmentedControl` + `loading`；公共站复用 `Input startAddon` |
| M5-P1-4 | P1 | `AuthLoadingSkeleton` 对所有路由硬画缩进圆点大纲；`PublicSitePage` 仅 2 个大色块脱离「左导航 + 右正文」双栏 | `AuthLoadingSkeleton.tsx:126-143`, `PublicSitePage.tsx:130-139` | 按路由提供精简通栏/双栏骨架；公开站对齐双栏结构 |
| M5-P1-5 | P1 | `ScopeRuleRowList` 与 `MatchTester` 的 `<Badge>` 直出英文下划线枚举 `repo_name`/`git_remote`/`path_glob` | `ScopeRuleRowList.tsx:63`, `MatchTester.tsx:63` | 复用 `ScopeRuleFormDialog.tsx:173-177` 的 `matchTypeLabels` 翻译映射 |
| M5-P2-1 | P2 | 快捕弹窗提示条 `mx-3.5` 与主体 `px-4` 错位 2px；命令面板语义降级条无圆角紧贴输入区且单行截断 | `quick-capture-surface.tsx:282,323`, `CommandSearchHeader.tsx:213-225` | 对齐外框水平边距并留呼吸间距 |
| M5-P2-2 | P2 | `SyncStatusPill` 健康 `quiet` 态整颗 `opacity-40` 近似禁用态，hover 跳变 `opacity-100` | `SyncStatusPill.tsx:30` | 改为 `text-muted-foreground/75 hover:bg-muted/60 hover:text-foreground` |
| M5-P2-3 | P2 | `PublicSiteViews`（仅 `pr-1`）、`SettingsLayout`、`TrashPage`、`ContextPackPreviewPanel` 未配 `scrollbarGutter="stable"` | `PublicSiteViews.tsx:110`, `SettingsLayout.tsx:142,287`, `TrashPage.tsx:523`, `ContextPackPreviewPanel.tsx:73` | 随 M1 `ScrollArea` 默认 `scrollbarGutter="stable"` 统一收敛 |
| M5-P2-4 | P2 | 移动端设置页筛选框 `SettingsMobileHeader` 漏掉桌面端已有的一键清除 `endAddon` | `SettingsMobileHeader.tsx:52-60` | 补齐 `endAddon` 或直接复用 `WorkspaceSearchInput` |
| M5-P2-5 | P2 | `DigitalGardenFormFields` 上半区 `size="sm"`（28px），下半区 `Input` 回退默认 `sm:h-8`（32px） | `DigitalGardenFormFields.tsx:183-266` | 统一同表单内控件尺寸档位 |

---

### 4.4 《全仓拖拽命中指示线替换清单》（统一为“两头尖尖线条”原语）

> **统一封装方案（`@inkade/ui` 双层原语）**：
> 1. **底层 CSS 类 `.inkade-drop-indicator`**（落位 `packages/ui/src/theme/tokens-base.css`，删除 `prose.css:667` 孤儿 `.inkade-block-drop-indicator`）：`2px` 主色细线 + `::before`/`::after` 锐角菱形/锥形尖端（水平两端左尖右尖 `<——>`，支持 `data-orientation="horizontal" | "vertical"`），零子节点要求，供 ProseMirror / 命令式 DOM 直接复用。
> 2. **React 原语 `<DropIndicator />`**（`@inkade/ui` 导出）：支持 `orientation`、`placement: "before" | "after" | "standalone"`、`insetStart`/`insetEnd`（适配树形缩进 `depth`），替代全仓私有组件。

| # | 位置 / 模块 | 精确源码坐标 | 当前实现形态 | 替换目标 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | 共享看板指示线原语 | `apps/web/src/features/shared/board-drop-indicator.tsx:5-21` | 两端圆点 `size-1.5 rounded-full` + `h-0.5` 横线 | 收敛至 `@inkade/ui` `<DropIndicator />` 并下线私有组件 |
| 2 | 任务看板（卡片上下/列尾/空列） | `apps/web/src/features/tasks/components/TasksBoardColumn.tsx:344-384` | `BoardDropIndicatorLine`（圆点横线） | `<DropIndicator placement="standalone" />` |
| 3 | 资料库看板（卡片上下/列尾/空列） | `apps/web/src/features/library/components/LibraryBoardColumn.tsx:321-370` | `BoardDropIndicatorLine`（圆点横线） | `<DropIndicator placement="standalone" />` |
| 4 | 侧栏空间树同级拖拽 | `apps/web/src/components/workspace-sidebar/space-tree/space-tree-row.tsx:28-37` | 私有 `h-0.5 rounded-full bg-primary` 纯直线（按 `depth * 14 + 8` 缩进） | `<DropIndicator insetStart={depth * 14 + 8} placement={position} />` |
| 5 | 大纲编辑器节点拖拽（above / below） | `packages/editor/src/outline/outline-editor/OutlineItemNodeView.ts:72-77`, `outline-item-dnd.ts:117-125` | 命令式 `<span class="... h-0.5 rounded-full bg-primary">` 纯直线 | `dropTop`/`dropBottom` 复用 `.inkade-drop-indicator`；`dropChild` 保留虚线框并统一主色 `border-primary/65` |
| 6 | 文章编辑器（TipTap Dropcursor） | `packages/editor/src/core/extensions/create-base-extensions.ts:72` | StarterKit 默认 `.prosemirror-dropcursor-block` 平头矩形条 | 在 `prose.css` 覆写 `.prosemirror-dropcursor-block` 共用两头尖尖视觉配方 |
| 7 | 空间 Schema 字段重排 | `apps/web/src/features/shell/schema/SchemaFieldRow.tsx:42-46` | **无插槽指示线**，仅整行变色无法分辨插在前/后 | 接入 Pragmatic `closestEdge`（`top`/`bottom`）渲染 `<DropIndicator placement="before" \| "after" />` |
| 8 | 文章编辑器孤儿 CSS 规则 | `packages/ui/src/theme/prose.css:667-672` | 零引用死规则 `.inkade-block-drop-indicator` | 迁移/清理并由 `.inkade-drop-indicator` 替代 |

*(注：`BoardLane` 整列高亮、`UniversalDropzoneProvider` / `quick-capture-surface` 文件拖放虚线框、FullCalendar 选区框属于“区域热区反馈”而非线性插入指示器，保留原形态。)*

---

### 4.5 明确核查“无新增同类扩散”的干净区域（避免重复返工）

- **`hidden group-hover:flex` 流式跳动**：除基线图 9 `MarginaliaHighlightCard` 外，全仓其余模块已清零（已转用透明占位或绝对定位）。
- **`"新增今日待办"` 占位符串台 & 药丸输入框扩散**：除基线图 11 `DocumentTasksPopover` 外，M3/M4 其余域未再扩散。
- **选中态叠加 `hover:bg-muted` 变浅**：除基线图 13 `AgendaMiniMonth` 与 M1 新检出的 `TagPill(neutral+active)` 外，侧栏、MasterList、设置导航、Calendar、FilterChip 等均严格互斥干净。
- **`ContextMenuSubPopup` 方向**：右键子菜单自动派生 `inline-end`，未受图 3 `MenuSubPopup` 默认 `side="bottom"` 影响。

---

## 五、延伸高阶 UI/UX 盲区（7 项源码实证补充）

> 超出初始 15 张截图与 5 模块扩散清单，基于 Inkade 的核心定位（“人 + Agent 协同 · 双引擎 · 本地离线优先 · 跨端”）额外实读源码核实的 7 项深层产品级 UX 隐患：

1. **全仓 `@agent` 存在 4 套割裂心智（核心卖点体验断层）**
   - **源码实锤**：① 文章正文（`packages/editor/src/article/extensions/agent-mention.tsx:78-167`）支持 `@` 触发插入结构化芯片，但**点击仅跳转查看线程、不触发唤醒**；② 页边批注回复（`MarginaliaReplyComposer.tsx:143-195` + `packages/editor/src/core/agent-mention.ts:143-206`）支持真实 `@query` 补全与 Wake V2 唤醒；③ 任务评论（`TaskDetailCommentsSection.tsx:154-165`）**不解析 `@` 输入**，退化为隐藏式底部下拉框；④ 文档整篇讨论（`InspectorAnnotationsTab.tsx:67-103`）与阅读态划词笔记（`ReaderSelectionToolbar.tsx:98-110`）无任何 `@agent` 或派发链路。
   - **收敛方向**：统一以 `packages/editor/src/core/agent-mention.ts` 作为全仓唯一 `@` 触发与结构化派发原语，所有评论/讨论/批注共用同一触发交互，无活跃线程时明确引导“绑定/新建 Agent 线程”而非静默失效。

2. **今日大纲 `Agent` 溯源徽章逐行刷屏，信息信噪比腰斩（隐藏在图 1 中的 Calm UI 隐患）**
   - **源码实锤**：`packages/editor/src/outline/outline-editor/OutlineMetaPortals.tsx:67-76` 对每个 `authorType === "agent"` 节点都在正文下方独立换行渲染 `<Badge size="sm" variant="info"><BotIcon /> Agent</Badge>`。
   - **体验痛点**：当 Morning Briefing 一次写入 15 条子简报时，每条下方都多出整行不可点击的亮蓝 `[Agent]` 药丸，有效阅读密度腰斩且视觉重心被蓝色胶囊抢走。
   - **收敛方向**：父节点已标明 `authorType === "agent"` 时，子节点默认继承溯源不逐行重复刷屏（仅在人机混排的边界节点或 hover/行尾以轻量无填充图标提示，并支持点击查看来源运行记录/线程）。

3. **任务交互缺全局乐观更新 + 撤销（Undo）安全网严重不对称（远程慢感与“不敢手滑”根因）**
   - **源码实锤**：
     - `apps/web/src/features/tasks/agenda/useAgendaTaskCompletion.ts:13-19` 注释明写：`The tasks query is not patched by local-first completion, so a completed task would otherwise keep an unchecked checkbox until a refetch lands.` 仅日程网格做了本地乐观覆盖，而 `packages/sdk/src/react/mutations/mutation-helpers.ts:52-70` 与 `tasks.ts:98-212` 常规任务操作（勾选、改标题、改优先级、删除）须等请求与 `invalidate` 返回才刷新 UI，跨机远程 RTT 下明显发粘。
     - `inkadeNotifier.withUndo` 覆盖了收件箱、文库删文档、项目归档与日程改排期，但 `useTaskLifecycleMutations.ts:68,173-174` 删除任务与批量更新仅弹普通 `success` Toast 无一键撤销；列表里在“仅未完成”筛选下勾错任务直接消失也无撤销安全网。
   - **收敛方向**：将任务勾选/重命名/改状态/删除提升为 SDK 或列表级乐观补丁；为任务完成、删除与批量修改统一补齐 `inkadeNotifier.withUndo`。

4. **CJK 中文输入法（IME）敲回车误触扩散 + Web 端劫持 `Cmd+W` 且关内部 Tab 不拦脏草稿**
   - **源码实锤**：
     - 全仓 `onKeyDown` 超过 20 处，仅 7 处接入 `isImeReactKeyEvent`/`isComposing`；实锤缺防护的高频入口：`QuickCaptureFormFields.tsx:92-97`（中文选词敲 Enter 直接失焦跳去正文）、`TaskDetailCommentsSection.tsx:154`（选词回车误发半截评论）、`AgendaTaskQuickEditor.tsx:99-105`、`ScopeTreeSections.tsx:228`。
     - `ShellShortcutsBridge.tsx:52-75` 在 Web 端拦截 `Cmd+W` / `Cmd+Shift+T` / `Cmd+1..9` 与浏览器原生页签快捷键冲突；且 `workspace-tabs-store.ts:113-118` `closeTab` 直接销毁内部 Tab，不校验文档编辑器是否还有未落盘脏草稿（`beforeunload` 拦不住应用内关 Tab）。
   - **收敛方向**：全局审计所有 `Enter` 表单提交与焦点切换补 `isImeReactKeyEvent` 守卫（可加 ESLint 规则防回退）；Web 端慎用 `Cmd+W` 或区分 Desktop(Tauri) 与 Browser；`closeTab` 关闭前触发 `flushActiveSaveHandlers()` 或脏草稿确认。

5. **无悬停（触控 / 平板 / 窄屏）交互黑洞 & 触屏反向遮挡**
   - **源码实锤**：
     - 全仓 13 处 `group-hover:opacity-100` 仅 9 处配 `[@media(hover:none)]:opacity-100`；实锤在触屏失联的功能：`OutlineItemNodeView.ts:273`（隐藏拖拽手柄连带藏没整套节点动作菜单）、`InkadeTaskBlock.tsx:193`（跳转详情箭头仅 hover 可见）、`CalloutNodeView.tsx:68`（类型切换仅 hover 可见）、`HighlightsToolbar`、`cells.tsx`、`BacklinksPanel`、`InspectorOutboundRelationsSection`。
     - 反面案例：`LibraryGridCard` 与 `LibraryListRowItem` 虽然加了 `[@media(hover:none)]:opacity-100`，但因为按钮是无底板绝对定位，在触屏下变成**常驻遮盖标题和日期文字**。
   - **收敛方向**：建立触屏可达性铁律——任何核心动作不依赖纯 hover/右键，且常驻/触屏可见动作必须占据独立布局槽位而非叠加在文字之上。

6. **同步状态面板暴露工程师内部队列术语，缺少面向结果的行动引导**
   - **源码实锤**：`SyncStatusPill.tsx:61-98` 向终端用户直出「待推 Outbox」「死信」「待传 Blob」等存储内核术语；健康态还设为 `opacity-40` 像禁用图标。
   - **体验痛点**：即使将图 14 的英文报错中文化，用户面对“死信: 1 / 待推 Outbox: 3”仍无法判断“具体哪篇笔记没保存？现在关网页会不会丢数据？”。
   - **收敛方向**：主视图改为面向用户结果的状态表达（如“3 项更改待上传 / 1 项同步失败需处理”，点击直达具体条目列表与一键恢复/导出），内部计数器下沉至「诊断详情」折叠区。

7. **桌面 Web 顶栏 Chrome 堆叠过厚 + “双层标签栏”挤压正文画布（图 1 宏观结构）**
   - **源码实锤**：常规 1440×900 视口下，`/daily` 纵向叠加「浏览器 Tab/地址栏 → Inkade 内部 WorkspaceTabBar → 视图顶栏 → 今日待办区 → 昨日结转横幅 → 今日笔记工具条」，写字前已吃掉近 45% 首屏高度；Web 浏览器中出现“双层标签栏”且标题截断（`Inkade Calm UI Princip...`），与左侧 Sidebar 导航心智重叠。
   - **收敛方向**：默认仅在多 Tab（`tabs.length > 1`）或 Desktop(Tauri) 模式展示内部 TabBar，单 Tab / 纯 Web 浏览器模式自动折叠释放 36–40px 纵向画布；在今日视图允许待办区与昨日结转区一键轻量收起，回归 Calm UI 的阅读与写作主焦。

---

## 六、建议分阶段收敛路线图（4 个独立波次，已纳入 7 项盲区）

1. **Wave 1 — `@inkade/ui` 设计系统底盘一次性拉齐（杠杆最高，直接解除 ~40% 跨模块症状）**
   - 修复 `MenuSubPopup` 默认 `side="inline-end"` + 全浮层默认 `collisionPadding = 12` + `PreviewCardPopup`/`AutocompletePopup` 属性透传 + `TooltipContent` Portal 属性；
   - 修复 `inkade-button.tsx` 彻底区分 `outline` vs `secondary`；
   - 修复 `inkade-scroll-area.tsx` 默认启用 `scrollbarGutter="stable"` + 修正裸滚动容器（`TimePicker`/`BoardLane`/`TagChipsInput`）；
   - 修复 `inkade-spinner.tsx` 居中与尺寸联动 + `adaptSolarIcon` 补 `"1em"` + 清理 `inkade-skin.css` 图标阶梯冲突 + 修复 `TagPill(neutral+active)` hover 反白 + 修复 `Empty(compact+dashed)` 冲突；
   - 落地 `@inkade/ui` 双层**「两头尖尖线条」**原语（`.inkade-drop-indicator` + `<DropIndicator />`）并完成全仓 8 处统一替换。
2. **Wave 2 — 全部 11 项 P0 破损、日程直接操作与交互安全网修复**
   - **日程/任务**：修 `fullcalendar.css` 黑底黑字对比契约、`selectMirror`/`Draggable` 镜像、Resize 裁切+抓手+`eventResizableFromStart`+全天块 hover、`task: null` 投影块点击响应；移出 `AgendaCalendarLayers`、重构 `AgendaTaskQuickEditor` 与子任务区块；清理任务域 5 处假联动、补齐任务列表乐观更新与 `withUndo` 安全网、全仓 CJK IME 防误触及 `closeTab` 脏草稿冲刷；
   - **文档/编辑器**：修 `/task` 无回调死块、历史对比顶栏接管与窄屏折叠、Inspector `all` Tab 骨架/错态、统一全仓 `@agent` 触发与占位符契约、`MarginaliaHighlightCard` 浮层化与去重、`DocumentTasksPopover` 输入框、今日大纲 `Agent` 徽章父子继承降噪；
   - **工作区与设置**：修 Spaces 协作 Tab `bindings` 假计数、Inbox 清除筛选漏清 `filterRules`、Library/Threads `max-w-[960px]` 滚动层倒置、Token admin 误判 `"owner"` 与 8+ 设置页 `isError` + 权限门控。
3. **Wave 3 — 系统错误人话化、同步状态重塑、视图骨架屏与 Hover/触屏可达性收口**
   - 统一全仓 20+ 处原始英文技术报错/枚举走 `resolveUserFacingError`（人话主文案 + 折叠技术诊断详情），重构 `SyncStatusPill` 队列术语为面向结果的引导并去掉 `opacity-40`；
   - 按视图形态补齐/对齐骨架屏（Tasks 三视图、AuthLoading、PublicSite、DocumentDetail `compact`、SpaceTasks、Inbox、DailyTasks、TaskDetailDrawer、ThreadsConflicts）；
   - 消除 5 处绝对定位 hover 按钮压字与 7 处触屏/无 hover 交互黑洞（含 `OutlineItemNodeView` 移动端节点菜单）。
4. **Wave 4 — 全局尺寸标尺、双链预览、画布减负与编辑器细节抛光**
   - 统一 `DocumentHoverPreviewCard` 为单一事实源（消除 5 套尺寸与 Read/Edit 双标、修图 2 底部留白）；
   - 统一 Read/Edit 划词记笔记面板与 4 套任务复选框规则；
   - 拉齐各表单同行控件 `size="sm"` 高度与图标标尺、清理 `TypographySettingsPanel` `pr-8` / `OutlineTickScrubber` 碰撞 / `Outline` 文档流左裁切，优化单 Tab / Web 端双层标签栏画布占用。
