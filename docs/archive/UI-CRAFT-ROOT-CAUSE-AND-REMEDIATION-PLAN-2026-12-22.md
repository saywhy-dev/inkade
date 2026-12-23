# UI Craft 根因诊断与全量修复执行计划

- **日期**：2026-12-22
- **基准提交**：`c5efaf37`（`dev` 分支）
- **状态**：计划已定稿，待前置对抗式 Spec Review 后按 Wave 1 → Wave 3 全量执行
- **涉及包**：`packages/ui`、`packages/editor`、`packages/i18n`、`apps/web`（同步核验 `packages/editor-host` / `apps/mobile` WebView 产物与 `apps/clipper` 共享 CSS 闭包）
- **关联门禁**：`AGENTS.md` 非协商约束 #2/#7/#8/#10、跨 ≥3 包改动前置只读对抗式 Spec Review

---

## 0. 核心结论

10 张验收截图暴露的不是零散的局部样式失误，而是 **5 类底层通病** 的集中爆发：

1. **契约只收口了裸原语，中间封装层与无层 CSS 发生逃逸**（甚至存在 unlayered CSS 覆盖 Tailwind `@layer utilities` 的级联漏洞）；
2. **选择器统一只做了一半**——动态实体（Space/Project/Document/Member）已收敛，但固定枚举（Priority/Schedule/Status）和 Tag 仍分裂为 3–5 套，甚至已有新调用方绕开了现成组件；
3. **Surface 语义重量失真**——重灰底 `variant="secondary"` 被当作“低调默认”，带四边描边阴影的默认 `<Card surface="standalone">` 被当作普通布局 `<div>`；
4. **固定魔数与容器预算/信息密度脱节**——前 4 行强展、长标题复用进窄侧栏、短标签未缩短且无横滑提示、680px 宽弹窗隐藏高频动作、单行任务套用多行顶对齐；
5. **自动化门禁只验源码字符串与单组件，不验组合后的真实渲染几何**。

本计划覆盖 **全部 10 处截图问题、全部 5 类根本原因、全部 5 个分裂选择器家族、以及真渲染几何门禁补齐**。按 `AGENTS.md` 节奏纪律拆为 3 个可独立验证、独立提交的小波次（每波控制改动半径、保持 `WIP=1`）。

---

## 1. 逐图根因与根本原因定位矩阵

| 截图 | 现象 | 直接原因（代码与实测像素账本） | 根本原因 | 关键代码位置 | 既有测试 / 注释冲突 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **图 1** | 文档标题下 `0/0` 胶囊灰灰的、很突兀 | `DocumentTasksPopover` 渲染 `Button variant="secondary" size="xs"`；在默认皮肤下 `secondary` 为实心灰底 `color-mix(in oklab, var(--secondary) 92%, var(--foreground) 8%)`，与左侧 `SpacePicker`（`bg-muted/45 border-transparent`）及右侧 `添加标签` / `+ 属性 (8)`（`variant="ghost"`）重量失衡。 | **R3**（Surface 重量失真） | `apps/web/src/features/docs/DocumentTasksPopover.tsx:298,313-321,332`<br>`packages/ui/src/control-ui/control-ui-base.css:255-259` | `DocumentTasksPopover.test.tsx:107-140` 明确要求可编辑态保留 `0/0` 入口（仅只读态返回 `null`）；**是 JSDoc 第 332 行注释过时 + `variant="secondary"` 过重**，不能删掉 `0/0` 可编辑入口。 |
| **图 2** | 悬浮预览卡 `文章` 灰、徽标文字不居中、Tag 变小且与图 1 配色不一致 | ① `文章` 硬编码 `<Badge variant="secondary">`，映射 `--badge-neutral: oklch(from var(--foreground) l c h / 0.08)` 实心灰底 + 灰边；② `TagPill` 硬编码 `size="sm"`（`h-5` / `20px`），图 1 用 `size="md"`（`h-6` / `24px`）；③ `DocumentHoverPreviewCard` **完全未查询/传入 `workspaceTags` 配色**，退化为 hash 配色（所以同标签在两处颜色可能不同）；④ `Badge` 底层 `inline-flex items-center justify-center` **缺少 `leading-none`**，`sm` 高 `18px`（含 2px 边框仅剩 `16px` 内高），塞入 `14px` 的 `DocumentKindIcon` + `11px` CJK 文字时极易出现基线偏移。 | **R1**（封装/跨包契约逃逸）<br>**R3**（灰底滥用） | `packages/editor/src/render/DocumentHoverPreviewCard.tsx:141-150,193-199`<br>`apps/web/src/features/docs/InlineTagPillEditor.tsx:50,66`<br>`packages/ui/src/control-ui/control-ui-base.css:71-92`<br>`packages/ui/src/primitives/domain-badges.tsx:64-65`<br>`@ctrl-ui/react/dist/ui/badge.js:34`<br>`@ctrl-ui/react/dist/styles/theme.css:194-196` | `skin.test.tsx:1060-1114` 锁死了 `control-ui-base.css` 不得写 `[data-skin="inkade"] ... [data-control-family="badge"]`、不得在 `[data-variant="default"]` 覆盖 `--cui-badge-background`；`DocumentHoverPreviewCard.tsx` 有 9 处引用，且被 `@inkade/editor` 拥有（不得直接 import `@inkade/sdk`）。 |
| **图 3** | `status / priority / owner / progress` 前 4 项直接展开，未与 `+ 属性 (8)` 一起收起 | 写死常量 `DIRECT_VISIBLE_PROPERTY_LIMIT = 4`，只要有值就无条件展开前 4 行（`missingRequired` 排最前）；`custom` 行以 `font-mono text-[11px]` 裸文本平铺在正文上方，与 Hero 区的 `常青` 胶囊视觉割裂，且与顶部 `+ 属性 (8)` 开关形成心智双轨。 | **R4**（拍脑袋魔数 + 默认策略过重） | `apps/web/src/features/docs/DocumentPropertiesGrid.tsx:30,47,347-351,381-409` | `document-inspector.test.tsx:782,800` 断言了 `doc-props-overflow-toggle` 存在，需随新折叠契约同步更新断言。 |
| **图 4** | 侧栏底部设置按钮上下左右边距不一致 | 外层 `SidebarFooterBar` 高 `h-9`（`36px` 含 `1px` `border-t`，净高 **`35px`**）、`px-2.5`（左右各 **`10px`**），内部按钮 `size="icon-sm"` 桌面端 **`28×28px`** → 上下留白 **`3.5px`**（亚像素奇数）vs 左留白 **`10px`**，接近 `1:3` 比例失调。 | **R1**（容器尺寸与按钮档位未配对） | `apps/web/src/components/WorkspaceSidebar.tsx:107-112`<br>`packages/ui/src/control-ui/control-ui-base.css:146-149` | `SidebarZeroClsAndFooter.test.tsx:400-412` 锁死了 3 个底栏按钮必须为 `data-inkade-size="icon-sm"`（28px），因此应调容器高度/内边距，而非缩按钮。 |
| **图 5** | 设置侧栏 `语义检索与索引（工作区...` 被硬截断 | `zh-CN` 文案 `sectionRagLabel: "语义检索与索引（工作区内置智能）"`（15 字）同时充当详情页大标题与 `w-[236px]` 窄侧栏（扣 padding/图标/gap 后文字区仅约 `170px`）导航名，尾部必然省略；而详情页 `IntelligenceSettings.tsx:50-54` 标题旁**已渲染** `builtinCapabilityBadge`（“工作区内置”）且下方有 `sectionRagDesc`，括号内容 100% 重复。 | **R4**（单文案双用未区分容器预算） | `packages/i18n/src/locales/zh-CN/settings.ts:338`<br>`packages/i18n/src/locales/en-US/settings.ts:342`<br>`apps/web/src/pages/settings/registry.ts:169`<br>`apps/web/src/pages/settings/SettingsLayout.tsx:112`<br>`apps/web/src/pages/settings/SettingsNavAction.tsx:48`<br>`apps/web/src/pages/settings/IntelligenceSettings.tsx:50-54` | 需同步修改 `en-US` 对称短标题并通过 `bun run check:i18n`。 |
| **图 6** | Daily 待办卡片单行 `TSK-36 ?` 偏上、上下不视觉居中 | `DailyFocusTaskRow` 使用 `items-start` + `py-2.5`（`10px`）；右侧按钮 `size="xs"` 桌面高 `24px` 撑起行高（`44px`），左侧复选框壳 `h-5`（`20px`）与 `text-sm leading-snug`（`19.25px`）紧贴顶部 `10px`，底部剩 **`14.75px`**（比顶部多约 **50%**）。 | **R4**（为多行兼容牺牲了单行常态对齐） | `apps/web/src/features/daily/DailyFocusTasksList.tsx:142-151,200-238` | 若保持 `items-start` 服务多行，至少应将左侧 `Checkbox` 容器与标题首行盒高同步对齐右侧 `h-6`（`24px`）；无副行/单行态应光学居中。 |
| **图 7** | Quick Add 弹窗头部到 `落点：…` 之间出现约 `34px` 大空隙 | **三层叠加**：① 头部 `div` `pb-1.5`（`6px`）；② **`control-ui-base.css:440-446`（位于 `@layer components` 之外的 unlayered 全局规则！）** 对 `dialog[data-slot="content"] > form` 无条件注入 `gap: 1rem`（`16px`），因无层优先级高于 Tailwind `@layer utilities`，连 `gap-0` 也覆盖不了；③ `DialogPanel` `py-3`（`12px`）。总计 **`6 + 16 + 12 = 34px`**（底部同样叠加 `12 + 16 + 8 = 36px`）。 | **R1**（全局 unlayered CSS 泄漏覆盖工具类） | `apps/web/src/components/quick-capture/quick-capture-surface.tsx:481-494`<br>`packages/ui/src/control-ui/control-ui-base.css:438-454` | 全仓有 **10+ 个弹窗**（`CreateSpaceDialog`、`CreateWorkspaceDialog`、`DigitalGardenDialog`、`SavedViewCreateDialog`、`BriefingJobDialog`、`CreateProjectDialog`、`ScopeRuleFormDialog`、`TemplateFormDialog`、`CreateTokenDialog`、`WorkflowStateDialogs`）依赖 `> form` 默认 `gap`，**不能直接删规则**，必须降级进 `@layer components` 让局部工具类可正常覆盖。 |
| **图 8** | ① 左侧空间选择器比右侧高一截；② 高频 `标签/项目/链接` 被藏进 `+ 更多属性`；③ 优先级选择器存在多种形态 | ① `SpacePicker` → `PickerSelectTrigger` 硬编码 `size === "xs" && "h-7 px-2 text-xs sm:h-7"`（`28px`），击穿全局 `Button size="xs"`（`24px`）；② `QuickCaptureChipBar` 在 `680px` 宽弹窗下照搬行内极简折叠，把 `task` 模式的 `ProjectChip`、`标签`、`链接` 全收进 `moreOpen`（且 `note` 模式标签在外、`task` 模式标签在内，口径还不一致）；③ `PriorityChip` 走默认 `searchMode="always"` 的 `EntityPickerPopover`（强出搜索框、无色点、快捷键 `1-5`），与任务区 `TaskPriorityPickerPopover`（`1-4/0`、有色点、无搜索）等多套实现并存。 | **R1**（封装层尺寸覆写逃逸）<br>**R2**（枚举选择器未统一）<br>**R4**（宽弹窗误用极简折叠）<br>**R5**（门禁盲区） | `apps/web/src/features/shell/pickers/picker-shared.tsx:53-57`<br>`apps/web/src/components/quick-capture/composer-controls.tsx:206-277`<br>`apps/web/src/components/quick-capture/composer-chips.tsx:47-53,167-273`<br>`apps/web/src/features/tasks/components/TaskPriorityPickerPopover.tsx:21-145`<br>`packages/ui/src/primitives/micro-pill.contract.test.ts:22-26` | `QuickCaptureDrawer.test.tsx:159,228,890,985,1247,1626,2060` 与 `composer-controls-wave2.test.tsx:67` 依赖 `+ 更多属性` 折叠行为；需保留低频项（`ADE`、`模板`、`文档类型`、`转为待办`）在折叠行内，只将高频 `标签 / 项目 / 链接` 提至外层，并同步更新相关测试。 |
| **图 9** | Inbox 左侧分桶 tab `已暂` 被硬截断 | ① `zh-CN/workspace.ts:408,412` 里 `tabSnoozedShort` 仍为 3 字 `"已暂缓"`（其余 4 个为 2 字）；② `SegmentedControl` 加了 `overflow-x-auto [scrollbar-width:none]`，无滚动条也无边缘渐隐提示（未接入 `useOverflowFadeX`）；③ `SegmentedControlItem` 同时写 `min-w-fit flex-1 shrink basis-0`，`min-w-fit` 禁止收缩，在默认 `360px`（最低可拖至 `272px`）面板内 5 项+数字角标必然溢出。 | **R4**（短文案未缩短 + 溢出无降级/提示） | `apps/web/src/features/inbox/InboxQueuePane.tsx:81-87,101-125,396-409`<br>`packages/i18n/src/locales/zh-CN/workspace.ts:404-412`<br>`packages/i18n/src/locales/en-US/workspace.ts:409-417` | 检查 `en-US` `tabSnoozedShort`（现 `"Snoozed"`）在 `272px–360px` 下是否同样溢出；保留 `fullLabel` 作 `aria-label` 与 `title`。 |
| **图 10** | Inbox 右侧审批详情一屏堆了 4 个边框卡片盒子 | `@inkade/ui` 的 `Card` 默认 `surface="standalone"`（完整 4 边描边 + `--shadow-sm` + `rounded-panel`）。`InboxBlockingQuestionView` 连用 4 个独立 `Card`（`ApprovalCard`、单行 `lastSummary`、仅含 2 个按钮的 `InboxBlockingActionCard`、`InboxBindingContextList`）；同一问题扩散在 `InboxBindingOutcomeView`、`InboxBriefingFailedView`、`InboxDigestDetailView`（`features/inbox/` 内共 **12 处 `<Card>`**）。 | **R3**（standalone Card 当布局 div 滥用） | `packages/ui/src/control-ui/adapters/inkade-card.tsx:24-40`<br>`apps/web/src/features/inbox/InboxBlockingQuestionView.tsx:55,225,233,250`<br>`apps/web/src/features/inbox/InboxBindingContextList.tsx:94`<br>`apps/web/src/features/inbox/InboxBindingOutcomeView.tsx:318,462,501`<br>`apps/web/src/features/inbox/InboxBriefingFailedView.tsx:162`<br>`apps/web/src/features/inbox/InboxDigestDetailView.tsx:118,193` | 仅需保留顶部主交互卡 `ApprovalCard` / 关键状态卡的容器感，其余摘要、按钮条、键值表全部去框（改为留白 + 细分割线 `border-t border-[var(--inkade-divider)]` 或 `Card surface="embedded"`）。 |

---

## 2. 五大根本原因（通病归纳）

### R1 · 契约止于裸原语，封装层与无层 CSS 发生逃逸
- `micro-pill.contract.test.ts` 锁住了 `<Button size="xs">`（24px）和 `<Badge size="sm">`（18px）自身不带硬编码高度 class，但**业务封装层**（`PickerSelectTrigger` 的 `h-7`）、**局部补偿层**（`InlineDocumentMetaStrip` 压回 `h-6`、`TaskDetailPropertyStrip` 全员抬高 `h-7`）和**全局无层 CSS**（`control-ui-base.css:440` unlayered `> form { gap: 1rem }`）各自击穿了单源契约。
- `Badge` 缺少显式 `line-height: 1`，在 `18px` 固定高 + `padding-block: 0` + `14px` 图标混排下放大了 CJK 基线偏移。

### R2 · 选择器统一只做了一半（动态实体已收口，固定枚举与标签仍分裂）

| 概念 | 现有套数 | 实际分叉点 | 缺失的统一层 |
| :--- | :---: | :--- | :--- |
| **优先级 Priority** | **5 套** | ① `composer-chips.tsx:249` `PriorityChip`（`EntityPickerPopover` 默认 `searchMode="always"` 强出搜索框、无圆点、快捷键 **`1–5`**、本地 `PRIORITY_LABEL_KEYS`、`none` 显示 `common.none`）<br>② `TaskPriorityPickerPopover.tsx`（自绘 `Popover+SelectPopoverList`、无搜索、有 `StatusDot`、快捷键 **`1–4, 0`**、支持 `j/k`）<br>③ `TaskAttributeFields.tsx` `TaskPriorityButtonsList`（`grid` 5 列双行 / `list` 竖排，均无快捷键）<br>④ `AgendaTaskQuickEditor.tsx`（`SegmentedControl` 5 等分，自建 `PRIORITY_CHOICES` 含 `null`）<br>⑤ 右键 `EntityContextMenus.tsx:274`（无圆点、`common.none`）与批量 `TasksBulkMoreMenu.tsx:111`（有圆点、`getTaskPriorityLabelKey`） | 统一的 **`TaskPriorityPicker`** + 单一 `TASK_PRIORITY_META`（色点、labelKey、shortLabelKey、快捷键 `1/2/3/4/0`） |
| **项目 Project** | **3 套** | ① 统一 `ProjectPicker`（含 `SpaceColorBadge`、`keyPrefix` Badge、`searchMode="auto"`）<br>② `composer-chips.tsx:167` `ProjectChip` **绕开复用**自包 `EntityPickerPopover`（缺色标、缺 `keyPrefix`、强出搜索框）<br>③ `TasksBulkMoreMenu.tsx:91` 手写 `MenuSub` | `ProjectChip` 直接复用 `ProjectPicker` |
| **排期/日期 Schedule** | **4 套** | ① `composer-chips.tsx:215` `ScheduleChip`（纯文字 `EntityPickerPopover`、强出搜索、无日历）<br>② `TaskSchedulePopover.tsx`（富交互弹窗含时段/优先级/截止/重复）<br>③ `TaskDetailPropertyStrip.tsx:68` `SchedulePropertyPill`（另一份自定义 Popover）<br>④ `TaskComposer.tsx:86` `TaskComposerSchedulePill`（`Menu` 下拉） | **`SchedulePresetPicker`**（统一轻/重两档，共享预设、图标与日期解析） |
| **标签 Tag** | **3 套** | ① `TagChipsInput`（输入框式，用于 Quick Capture / 批量 / 对话框）<br>② `DocumentTagComboPicker.tsx`（手写 `Popover+SelectPopoverList`，未走 `EntityPickerPopover`）<br>③ `DocumentHoverPreviewCard.tsx`（未接入 `workspaceTags` 配色查询） | 统一 `resolveTagSemanticHue` 配色解析源 + `TagPill` 尺寸档位规范 + `DocumentTagComboPicker` 收敛 |
| **状态 Status** | **4 套** | ① `TaskPrimaryPropertySelects.tsx`（`Select`）<br>② `DocumentHeroIdentityControls.tsx`（手写 `Popover + <button>`）<br>③ `SchemaTypedFieldControl.tsx`（`OptionalSelect`）<br>④ `TasksBulkMoreMenu.tsx`（`MenuSub`） | **`EnumOptionPicker`**（统一固定枚举单选渲染、高亮、键盘与 `0` 清除口径） |

### R3 · Surface 语义重量失真
- `Button[variant="secondary"]` 与 `Badge[variant="secondary"]` 在 Inkade 默认皮肤下都是**带可见灰底与边框的中等强调层**，却被误当成“空态/次要元数据”的默认样式，导致图 1 `0/0` 与图 2 `文章` 脏灰抢戏。
- `Card` 默认 `surface="standalone"`（四边描边 + 阴影 + 大圆角）适合画布独立实体，却被当作布局 `<div>` 在侧栏详情页连续堆叠（图 10）。

### R4 · 拍脑袋魔数与容器预算/信息密度脱节
- `DIRECT_VISIBLE_PROPERTY_LIMIT = 4` 无视用户已有 `+ 属性 (8)` 开关；
- 单一 `labelKey` 同时承担窄侧栏导航与宽详情页标题；
- `tabSnoozedShort` 名为 short 却没缩短，容器藏起滚动条却无渐隐；
- `QuickCapture` `680px` 宽弹窗照搬行内极简折叠，隐藏高频 `标签 / 项目 / 链接`；
- `DailyFocusTaskRow` 用 `items-start` 适配多行，却未保证单行常态中线对齐。

### R5 · 门禁只守静态源码字符串，不守组合后的真实渲染几何
- 缺乏针对**同排兄弟高度差（`<= 1px`）**、**弹窗头/正文/底间距上限**、**窄容器/Tab 零意外截断**、**单行列表光学居中差（`<= 2px`）**以及**详情视图连续 `standalone Card` 嵌套数**的 Playwright/DOM 几何断言。

---

## 3. 跨层架构契约设计（开工前须通过 Spec Review 钉死）

### 契约 A：CSS Layer 与控件尺寸单源
1. **`control-ui-base.css` 弹窗 `<form>` 间距降层**：将 `control-ui-base.css:440-454`（`dialog`/`alert-dialog`/`drawer` 的 `> form` flex 与 `gap`）整体移入 `@layer components`，保持既有 10+ 表单弹窗默认 `gap-4`/`gap-3` 零回退，同时允许特定表面（如 `QuickCaptureSurface`）用 Tailwind `gap-0` 正常覆盖。
2. **`Badge` 光学垂直居中（兼容 `skin.test.tsx`）**：
   - 在现有**未加 `[data-skin="inkade"]` 前缀**的 3 档 `:where([data-control-family="badge"][data-slot="root"][data-inkade-size="..."])` 规则内补充 `line-height: 1;`（严格满足 `skin.test.tsx:1060-1114`）。
   - `DocumentKindIcon` 新增或约定在 `Badge size="sm"` 内渲染时使用 `size-3`（`12px`），在 `18px` 边框盒内上下各留 `2px` 呼吸空间。
3. **`PickerSelectTrigger` 禁写死高度**：删除 `picker-shared.tsx:55` 的 `size === "xs" && "h-7 px-2 text-xs sm:h-7"`；`size="xs"` 严格交由 `Button` 契约输出 `24px`（桌面）/ `28px`（触屏），`size="sm"` 输出 `28px` / `32px`。**任何调用方若需 `28px` 高度，必须显式传 `size="sm"` 并在同排兄弟上对齐同一档位，禁止 `size="xs" + h-7`。**
4. **Sidebar Footer 比例对称**：保留 `icon-sm`（`28×28px`，不破坏 `SidebarZeroClsAndFooter.test.tsx`），将 `SidebarFooterBar` 改为 `h-11`（`44px`、净高 `43px`、`7.5px` 上下）+ `px-2`（`8px` 左右）并复核与上方导航图标左边缘视觉对齐。

### 契约 B：Calm UI Surface 重量梯度（单一约定）
- **无操作/弱引导次要元数据**（如 `0/0` 空任务入口、悬浮卡文档类型 `文章`）：使用 `ghost` 或纯图标 + `text-muted-foreground` / `Badge variant="outline"`（透明底细边），禁用实心灰底 `variant="secondary"`。
- **有实质内容/已激活的状态或计数**（如 `1/3` 已关联任务、已筛选中的 chip）：允许使用 `variant="secondary"` 或语义色调（`info`/`success`/`warning`）。
- **右侧详情面板区块（Inbox / Inspector）**：
  - 仅**核心决策载体**（如未处理的 `ApprovalCard`、告警 `InlineCallout`）保留独立边框容器；
  - 附属摘要、操作栏、会话属性键值表严禁使用 `Card surface="standalone"`，统一改为**无外框区块 + `border-t border-[var(--inkade-divider)]` 分割线 + 留白**，或仅在确需底色区分时使用 `Card surface="embedded"`（零边框零阴影）。

### 契约 C：统一选择器家族分层与依赖方向
- **动态实体（既有，补齐复用）**：`SpacePicker`、`ProjectPicker`、`DocumentPicker`、`MemberPicker`（底层统一 `EntityPickerPopover`，`searchMode="auto"`，`<=5` 项走 type-to-filter）。
- **固定枚举（新增统一层，归 `apps/web/src/features/shell/pickers/`）**：
  - `TASK_PRIORITY_META`（单源：在 `apps/web/src/features/shared/task-presenters.ts` 汇总 `priority`、`dotClass`、`pillClass`、`iconClass`、`labelKey`、`shortLabelKey`、`shortcut` 统一 **`1/2/3/4/0`**、`none` 统一 `tasks.priorityNone` / `tasks.priorityShortNone`）；
  - `EnumOptionPicker<T>`：轻量化固定枚举选择器原语（**默认无搜索框** `searchMode="auto"`、`searchThreshold=7`，自带彩色圆点/图标插槽、快捷键 badge 与 `j/k` + 数字键直选）；
  - `TaskPriorityPicker`：基于 `EnumOptionPicker` + `TASK_PRIORITY_META`，提供 `mode="popover" | "inline-buttons" | "segmented" | "menu-items"` 四种呈现，**所有 5 处入口共用同一事实源**；
  - `SchedulePresetPicker`：收敛 `ScheduleChip`、`TaskComposerSchedulePill`、`SchedulePropertyPill` 与 `TaskSchedulePopover` 的预设列表与图标解析，区分为 `preset`（轻量预设菜单）与 `full`（完整日历+时段+重复）两档；
  - `DocumentStatusPicker`：复用 `EnumOptionPicker`，替换 `DocumentHeroIdentityControls` 手写 `Popover + <button>`。
- **标签 Tag（依赖倒置，守住包边界）**：
  - `@inkade/editor` **严禁** import `@inkade/sdk`；在 `DocumentHoverPreviewCardProps` 增加可选 `resolveTagColor?: (tag: string) => SemanticHue | undefined`（或 `tagColors?: Readonly<Record<string, SemanticHue>>`），由 `apps/web` 上层包装或经 `MarkdownComponents` / `WikilinkNodeView` / `OutlineHoverPreviewCard` 等宿主流透传，同时统一 `TagPill` 预览卡尺寸与字号（`md` 或经统一令牌对齐，详见 Wave 2）。
  - `DocumentTagComboPicker` 评估复用 `EntityPickerPopover` 的 `onCreateOption` + `multiple` 能力，保留多标签逗号/粘贴拆分解析。

### 契约 D：信息密度、短/长文案分离与溢出策略
1. **`DocumentPropertiesGrid` 收敛**：
   - 默认折叠所有非必填的已填属性（即常态只自动露出的行 = **`missingRequired`**；无缺失必填时默认收起），顶部 `InlineDocumentMetaStrip` 的 `+ 属性 (N)` 按钮作为**唯一展开/新增入口**（点击展开全部属性 + 新增表单，并同步切换 `aria-expanded`）；
   - 只读态或存在已填属性但未展开时，若设计确认需要“一键预览前排摘要”，也应由 `+ 属性 (N)` 唯一控制，取消 `DIRECT_VISIBLE_PROPERTY_LIMIT = 4` 双轨魔数。
   - **待 Spec Review 确认的唯一产品微调点**：若担心纯文档浏览者不知道文档有 `status/priority/owner/progress` 等关键值，可在 `+ 属性 (N)` 展开按钮旁用轻文案显示已填计数（如 `属性 8`），严禁裸文本平铺侵占正文首屏。
2. **i18n 短/长标题分离**：
   - `zh-CN` `sectionRagLabel` → `"语义检索与索引"`（7 字），`en-US` → `"Semantic Search & Indexing"`；详情页已有 `builtinCapabilityBadge` 和 `sectionRagDesc` 承载“工作区内置智能”解释。
   - `zh-CN` `tabSnoozedShort` → `"暂缓"`（2 字，与 `异常 / 动态 / 捕获 / 系统` 严格等长）；`en-US` `tabSnoozedShort` → `"Later"` 或 `"Snooze"`（确认 `272px` 宽度不截断，保留 `fullLabel: "已暂缓" / "Snoozed"` 作 `aria-label` 与 `title`）。
3. **可横滑 `SegmentedControl` 契约**：`InboxQueuePillTabs` 去除 `min-w-fit` 与 `flex-1 shrink basis-0` 的冲突，统一使用 `shrink-0`（溢出时启用 `useOverflowFadeX` + `inkade-scroll-fade-x`），确保任何拖动宽度（`272px–480px`）下既不硬砍半个汉字，又在真溢出时有明确渐隐线索。
4. **`DailyFocusTaskRow` 对齐契约**：保留多行兼容性（`items-start`），将左侧 `Checkbox` 外壳与标题首行容器对齐右侧 `size="xs"` 按钮行高（`min-h-6 flex items-center`），消除单行任务下 `10px vs 14.75px` 的上下偏移。
5. **`QuickCapture` 高频外露策略**：
   - 保持 `note` 与 `task` 两模式下高频归属动作**均在外层直接可见**：
     - `note` 模式外层：`目标`、`空间`（space 目标时）、`标签`、`链接`；
     - `task` 模式外层：`空间`、`排期`、`优先级`、`项目`、`标签`、`链接`；
   - 低频扩展项留在 `+ 更多属性` 折叠行：`发送至外部 AI`、`文档类型`、`模板`、`转为待办`；
   - 若外层在移动端窄屏（`<640px`）放不下，自然 `flex-wrap`（单行最多折到 2 行且保持 `24px` 统一高度），绝不为了凑一行把高频动作藏进二级折叠。

### 契约 E：真渲染几何门禁（补齐 R5）
在 `e2e/layout-craft-gates.spec.ts` 新增 **“UI Craft Geometry & Consistency Gates”** 用例组，基于 `page.evaluate(() => getBoundingClientRect())` 断言：
1. Quick Capture 弹窗：所有外层可见 chip/trigger 高度差 `<= 1px`（锁死 `SpacePicker` 不再比 `排期/优先级` 高 `4px`）；头部到 `destination` 间距 `<= 18px`（锁死不再叠加 `34px`）；
2. 文档 Hero 栏与悬浮预览卡：`Badge` 内文字与图标垂直中心差 `<= 2px`；`0/0` 空任务入口非实心重灰底；
3. Sidebar Footer：按钮上下留白与左留白比值在 `[0.7, 1.3]` 内；
4. Settings 侧栏（`1440px` 桌面）：所有导航项 `scrollWidth <= clientWidth`（零意外省略号截断）；
5. Daily 单行待办卡：标题文字中心与行容器中心垂直偏移 `<= 2px`；
6. Inbox 左侧分桶 tab（默认 `360px` 宽度）：5 个 tab 全部完整可见（`scrollWidth <= clientWidth + 1`）；在 `272px` 最小宽度下验证启用渐隐提示；
7. Inbox 审批详情页：单屏顶层 `data-control-family="card"`（`surface="standalone"`）数量 `<= 1`（彻底阻断边框卡片套娃）。

---

## 4. 分波次详细执行计划（全量覆盖，WIP=1 顺序推进）

### Wave 1：底层契约与视觉重量止血（对应图 1、图 2 居中/灰底、图 7、图 8a、图 10）

> **目标**：先修最底层的 CSS Cascade、原语高度、Surface 重量与 `<Card>` 滥用，零新抽象，最快消除视觉“脏、乱、高矮不一、套娃边框”。
> **预计修改**：~14 生产文件 + 3–4 测试文件。

1. **CSS Layer 与 `Badge` 垂直居中**（`packages/ui`）
   - `packages/ui/src/control-ui/control-ui-base.css`：
     - 第 71–92 行：在 `:where([data-control-family="badge"][data-slot="root"][data-inkade-size="sm|default|lg"])` 内补 `line-height: 1;`（不加 `[data-skin="inkade"]` 前缀、不动 `--cui-badge-background`，确保 `skin.test.tsx` 全绿）。
     - 第 438–454 行：将 `> form` flex/gap 规则包入 `@layer components`（保持 10+ 既有 `<form>` 弹窗间距不变，允许 Tailwind `@layer utilities` `gap-0` 覆盖）。
   - `packages/ui/src/primitives/domain-badges.tsx`：校验 `DocumentKindIcon size="xs"` 在 `Badge size="sm"` 内的比例（建议给 `Badge size="sm"` 增加图标 `size-3` 约束或引入 `DocumentKindIcon` `xs` = `size-3` 并核验所有调用处）。
   - 核验 `apps/clipper` 共享的 `control-ui-clipper.css`（它同样 import `control-ui-base.css`）。
2. **`PickerSelectTrigger` 回收私写高度**（`apps/web`）
   - `apps/web/src/features/shell/pickers/picker-shared.tsx:53-57`：移除 `size === "xs" && "h-7 px-2 text-xs sm:h-7"`。
   - **全量排查调用方（共 6 文件 + `SpacePicker`/`ProjectPicker` 间接调用方）**：
     - `apps/web/src/features/docs/InlineDocumentMetaStrip.tsx:48`：移除多余的 `sm:h-6` 补丁，自然与 `xs` = `24px` 对齐；
     - `apps/web/src/features/tasks/components/TaskPrimaryPropertySelects.tsx:49,69`、`TaskDetailPropertyStrip.tsx:96`、`TaskPropertyMoreGroup.tsx:51,111,182,230`：统一决定整条详情属性栏走 `size="sm"`（`28px`）或 `size="xs"`（`24px`），移除混杂的 `size="xs" + h-7`；
     - `apps/web/src/pages/connect-ai/ContextPackScopeFields.tsx:255-268`：核验 `DocumentPicker`/`ProjectPicker`/`PickerSelectTrigger` 三者等高。
     - `apps/web/src/components/quick-capture/composer-chips.tsx`：`SpaceChip` 自动回到 `24px`，与右侧 `排期`、`优先级` 严格齐平。
3. **Quick Capture 弹窗顶部/底部幽灵间距清零**（`apps/web`）
   - `apps/web/src/components/quick-capture/quick-capture-surface.tsx:443,485`：给 `<form>` 显式加 `gap-0`（依赖步骤 1 的 `@layer components` 修复），头部 `px-4 pt-3 pb-2`、`DialogPanel` 改为 `px-4 pt-1 pb-3`（总间隙由 `34px` 降至 `12px`），`DialogFooter` 同步检查底部间隙（由 `36px` 降至 `8–12px`）。
   - 核验 `quick-capture-toolbar-clearance.test.tsx` 与移动端 `Drawer` 版本（`line 443`）同步受益且无选区工具栏裁切。
4. **`DocumentTasksPopover` 空态 `0/0` 降重**（`apps/web`）
   - `apps/web/src/features/docs/DocumentTasksPopover.tsx:313-321,332`：`variant={totalCount > 0 ? "secondary" : "ghost"}`，`0/0` 时文本退为 `text-muted-foreground hover:text-foreground`；同步修正第 332 行过时 JSDoc（说明可编辑态保留 `0/0` 快捷添加入口，只读态返回 `null`）。
5. **`DocumentHoverPreviewCard` 去灰底**（`packages/editor`）
   - `packages/editor/src/render/DocumentHoverPreviewCard.tsx:142`：文档类型 `Badge` 由 `variant="secondary"` 改为无灰底 `variant="outline"`（或纯 `DocumentKindIcon` + `text-muted-foreground` 无框元数据标签，推荐后者更接近右侧 `Design System` 平静节奏，与状态徽标 `进行中` 形成主次层次）。
6. **Inbox 详情视图 `<Card>` 去套娃**（`apps/web`）
   - `apps/web/src/features/inbox/InboxBlockingQuestionView.tsx`：保留 `ApprovalCard`（唯一主 `standalone Card`）；`lastSummary` 改普通排版段落；`InboxBlockingActionCard` 改无边框操作行（`border-t border-[var(--inkade-divider)] pt-3` 或 `flex-row items-center gap-2`）。
   - `apps/web/src/features/inbox/InboxBindingContextList.tsx`：去除外层 `<Card>` 描边，改为 `border-t border-[var(--inkade-divider)] pt-4` 的无框键值列表（与 `InboxConflictView` 视觉统一）。
   - 同类收口：`InboxBindingOutcomeView.tsx:318,462`、`InboxBriefingFailedView.tsx:162`、`InboxDigestDetailView.tsx:118,193`（仅主状态/摘要保留一个容器或用 `Card surface="embedded"`，操作条与元数据全去框）。

**Wave 1 验收**：
- `bun test packages/ui/src/control-ui/skin.test.tsx packages/ui/src/primitives/micro-pill.contract.test.ts`
- `bun test apps/web/src/features/docs/DocumentTasksPopover.test.tsx apps/web/src/components/quick-capture/quick-capture-toolbar-clearance.test.tsx apps/web/src/features/shell/pickers/domain-pickers.test.tsx`
- `bun run check:css-tokens && bun run lint:changed && bun run typecheck`
- 同步核验 `packages/editor-host` 构建影响（若 bundle 命中 `DocumentHoverPreviewCard`，执行 `bun run prepare:mobile-editor && bun run verify:mobile-editor`）。

---

### Wave 2：信息密度、光学对齐、截断与高频动作外露（对应图 2 尺寸/配色、图 3、图 4、图 5、图 6、图 8c、图 9）

> **目标**：修正所有文案截断、对齐偏移、魔法数字折叠与高频动作埋藏问题，补齐 `DocumentHoverPreviewCard` 的 Tag 配色与尺寸一致。
> **预计修改**：~16 生产文件 + 5–6 测试文件。

1. **图 2 Tag 尺寸与工作区配色一致**（`packages/editor` + `apps/web`）
   - `packages/editor/src/render/DocumentHoverPreviewCard.tsx:193-199`：新增可选 prop `resolveTagColor?: ((tag: string) => SemanticHue | undefined) | undefined`，透传给 `TagPill color={resolveTagColor?.(tag)}`；与图 1（`InlineTagPillEditor`）对齐 `TagPill` 视觉档位（`size="sm"` 在预览卡内若保持紧凑需有文档约定，或统一升至 `size="md"`——本计划默认升为与 `Badge`/`Button` 协调的 `size="sm"`→`h-5` 但补齐配色，或与图 1 统一 `md`，由 Spec Review 拍板唯一档位）。
   - 为 `apps/web` 全部 `DocumentHoverPreviewCard` / `DocumentHoverPreviewPopup` 宿主（`CommandPreviewPane.tsx`、`BacklinksPanel.tsx`、`UnlinkedMentionsSection.tsx`）以及 `packages/editor` 内部调用（`TriggerCommandMenu`、`WikilinkNodeView`、`ComposerTriggerMenu`、`OutlineHoverPreviewCard`、`OutlineTriggerPopover`、`MarkdownComponents`）透传 `resolveTagColor`。
2. **图 3 `DocumentPropertiesGrid` 单轨收敛**（`apps/web`）
   - `apps/web/src/features/docs/DocumentPropertiesGrid.tsx`：移除硬编码 `DIRECT_VISIBLE_PROPERTY_LIMIT = 4`；常态（`addComposerOpen === false`）下只自动展开 `missingRequired` 行，已填常规属性由顶部 `+ 属性 (N)` 统一展开/收起（或由 Spec Review 确认保留轻量只读摘要行但绝不双轨）；若 `DocumentHeaderBar` 未传 `onTogglePropsComposer`（如分享只读视图）则回退显示紧凑折叠条 `展开属性 (N)`。
   - 同步更新 `apps/web/src/features/docs/document-inspector.test.tsx:782,800`。
3. **图 4 `SidebarFooterBar` 边距对称**（`apps/web`）
   - `apps/web/src/components/WorkspaceSidebar.tsx:107-112`：`h-9 px-2.5` → `h-11 px-2`（净高 `43px`，`icon-sm` `28px` → 上下 `7.5px` / 左 `8px`，保留 `icon-sm` 不破测试）；顺带校验 `SidebarPrimaryNavSection` 图标左中心线视觉协调度。
4. **图 5 设置导航短/长标题分离**（`packages/i18n`）
   - `packages/i18n/src/locales/zh-CN/settings.ts:338`：`sectionRagLabel: "语义检索与索引"`（删去与 `builtinCapabilityBadge` / `sectionRagDesc` 重复的 `（工作区内置智能）`）。
   - `packages/i18n/src/locales/en-US/settings.ts:342`：`sectionRagLabel: "Semantic Search & Indexing"`。
   - 校验 `SettingsLayout.tsx` `w-[236px]` 下全部 11 条工作区导航 + 4 条个人偏好导航无截断。
5. **图 6 `DailyFocusTaskRow` 单行光学居中**（`apps/web`）
   - `apps/web/src/features/daily/DailyFocusTasksList.tsx:142-151`：左侧复选框容器 `h-5` → `h-6`（`24px` 与右侧按钮等高），标题 `<p>` 加 `min-h-6 flex items-center`（或仅在单行首元素上用 `flex min-h-6 items-center` 包裹标题 `<button>`），确保单行卡片文字与右侧操作图标共处同一 `24px` 水平中轴线，多行/带副信息时复选框仍自然锚定第一行。
6. **图 8c `QuickCapture` 高频动作外露**（`apps/web`）
   - `apps/web/src/components/quick-capture/composer-controls.tsx:206-277`：
     - 将 **`标签`**（`task` 模式）与 **`项目`**（`task` 模式）及 **`链接`**（`note` & `task` 双模式）从 `moreOpen` 移至外层常驻 Chip 栏；
     - `countActiveSecondaryProps` 同步扣除已外露项，角标只计数真正折叠在 `+ 更多属性` 内的低频项（`markForAde`、`docKind === "outline"`、`captureAsTodo`）；
     - 同步更新 `QuickCaptureDrawer.test.tsx:159,228,890,985,1247,1626,2060` 与 `composer-controls-wave2.test.tsx:67`。
7. **图 9 Inbox 左侧分桶 Tab 完整显示与渐隐**（`packages/i18n` + `apps/web`）
   - `packages/i18n/src/locales/zh-CN/workspace.ts:412`：`tabSnoozedShort: "暂缓"`（保持 `tabSnoozed: "已暂缓"` 作 `fullLabel`）。
   - `packages/i18n/src/locales/en-US/workspace.ts:417`：评估 `"Snoozed"` → `"Later"` 或确认 `360px` 完整无裁切。
   - `apps/web/src/features/inbox/InboxQueuePane.tsx:101-125`：接入 `useOverflowFadeX` + `inkade-scroll-fade-x`；移除冲突的 `min-w-fit flex-1 shrink basis-0`，改为 `shrink-0`（宽时自然居中/均分或 `flex-1 min-w-0` 不截断汉字），保证 `360px` 零溢出、`272px` 有明显横滑渐隐提示。

**Wave 2 验收**：
- `bun run check:i18n`
- `bun test apps/web/src/components/QuickCaptureDrawer.test.tsx apps/web/src/components/quick-capture/composer-controls-wave2.test.tsx apps/web/src/features/docs/document-inspector.test.tsx apps/web/src/components/workspace-sidebar/SidebarZeroClsAndFooter.test.tsx packages/editor/src/render/DocumentHoverPreviewCard.test.tsx`
- 若 `packages/editor` 变更进入 `editor-host` 构建闭包，执行 `bun run prepare:mobile-editor && bun run verify:mobile-editor`
- `bun run lint:changed && bun run typecheck`

---

### Wave 3：全家族枚举/标签选择器统一 + 渲染几何 E2E 门禁（根治 R2 & R5）

> **目标**：彻底终结 Priority 5 套、Project 3 套、Schedule 4 套、Tag 3 套、Status 4 套的分裂状态，并用真实的 Playwright 几何断言和封装层静态守卫把这 5 类通病焊死，杜绝复发。
> **预计修改**：~18–22 生产文件 + 4–6 测试/E2E 文件。

1. **新增统一枚举原语 `EnumOptionPicker` + 单源元数据**（`apps/web`）
   - `apps/web/src/features/shell/pickers/EnumOptionPicker.tsx`：基于 `EntityPickerPopover`（固定默认 `searchMode="auto"`、`searchThreshold=7`，短枚举绝不强出搜索框），统一支持 `leading` 圆点/图标、数字快捷键（支持自定义，不再盲目 `1..N`）、`j/k` 导航与清除语义。
   - `apps/web/src/features/shared/task-presenters.ts`：补全 `TASK_PRIORITY_META` 单源数组（`priority`, `shortcut: "1"|"2"|"3"|"4"|"0"`, `dotClass`, `pillClass`, `iconClass`, `labelKey`, `shortLabelKey`, `semanticKey`），统一 `none` 快捷键为 **`0`**、文案为 `tasks.priorityNone` / `tasks.priorityShortNone`，删除 `composer-chips.tsx:47` 的本地 `PRIORITY_LABEL_KEYS` 与 `AgendaTaskQuickEditor.tsx:40` 的 `PRIORITY_CHOICES`。
2. **收敛 5 大分裂选择器家族**（`apps/web`）
   - **Priority（5 → 1）**：新建 `apps/web/src/features/shell/pickers/TaskPriorityPicker.tsx`，统一替换 `PriorityChip`、`TaskPriorityPickerPopover`、`TaskPriorityButtonsList`（`grid`/`list` 变体）、`AgendaTaskQuickEditor`（`segmented` 变体）以及 `EntityContextMenus` / `TasksBulkMoreMenu` 的优先级菜单项数据源。
   - **Project（3 → 1）**：删除 `composer-chips.tsx:167-213` 自包的 `EntityPickerPopover`，`ProjectChip` 直接复用 `ProjectPicker`（自动获得 `SpaceColorBadge`、`keyPrefix` Badge、`searchMode="auto"`）；`TasksBulkMoreMenu` 同步对齐项目文案/色标来源。
   - **Schedule（4 → 1）**：抽离 `apps/web/src/features/shell/pickers/schedule-presets-shared.ts` + 统一轻量 `SchedulePresetPicker`（供 `ScheduleChip` 与 `TaskComposerSchedulePill` 共用，关闭短列表搜索框），并让 `TaskSchedulePopover` 与 `SchedulePropertyPill` 共用同一份预设、日期/时段子表单（避免两套重复弹出层）。
   - **Status（4 → 1）**：新建 `DocumentStatusPicker` 复用 `EnumOptionPicker` 替换 `DocumentHeroIdentityControls.tsx` 的手写 `Popover + <button>`；统一任务工作流状态圆点/选项数据映射（`Select`、`OptionalSelect`、`MenuSub` 共用同一 presenter）。
   - **Tag（3 → 1）**：评估 `DocumentTagComboPicker.tsx` 复用 `EntityPickerPopover`（保留多标签逗号/粘贴拆分与创建新标签能力）并统一与 `TagChipsInput` 的 `resolveTagSemanticHue` 配色解析 helper（避免多处复制）。
3. **加固静态守卫与真实渲染几何 E2E 门禁**（`packages/ui` + `e2e/`）
   - 扩展 `packages/ui/src/primitives/micro-pill.contract.test.ts` 或新增 `apps/web/src/features/shell/pickers/picker-size-contract.test.ts`：**扫描 `apps/web/src/features/shell/pickers/**`，禁止出现 `h-7` / `sm:h-7` / `h-6` 硬编码覆写 `Button size="xs"`**，彻底堵死 R1 封装层逃逸。
   - 扩展 `e2e/layout-craft-gates.spec.ts`：落地契约 E 定义的 7 条真实 `getBoundingClientRect()` / `scrollWidth` 几何断言（覆盖 Quick Capture 高度对齐与头间距、Badge 垂直居中、Sidebar Footer 留白比、Settings 侧栏零截断、Daily 单行垂直居中、Inbox Tab `360px` 零截断与 `272px` 渐隐、Inbox 详情单屏顶层 `standalone Card <= 1`）。
   - 更新受影响视觉基线截图（`docs/ui-baseline/`，遵循 `AGENTS.md` 要求）。

**Wave 3 验收**：
- `bun run lint && bun run typecheck && bun run test`
- `bun run test:e2e -- e2e/layout-craft-gates.spec.ts`
- `bun run check:static`（含 `check:i18n`、`check:css-tokens`、`check:icons`、`check:deps`、`check:knip`、`check:health:strict`、`check:ratchet-lock`、`check:privacy-hygiene`）

---

## 5. 前置对抗式 Spec Review 检查清单（写代码前必过）

因本计划跨越 `packages/ui`、`packages/editor`、`packages/i18n`、`apps/web` 共 4 个 workspace 包且触及全局 CSS 桥与共享原语，按 `AGENTS.md` 规则先安排独立只读 Spec Review，重点拷问以下边界：

1. **`control-ui-base.css:440-454` 降层安全**：移入 `@layer components` 后，排查 `CreateSpaceDialog`、`CreateWorkspaceDialog`、`DigitalGardenDialog`、`SavedViewCreateDialog`、`BriefingJobDialog`、`CreateProjectDialog`、`ScopeRuleFormDialog`、`TemplateFormDialog`、`CreateTokenDialog`、`WorkflowStateDialogs` 以及 `apps/clipper` 弹窗是否均无 `gap` 退化。
2. **`skin.test.tsx` 与全皮肤矩阵**：`Badge` 补充 `line-height: 1;` 是否影响 `xp`、`windows-98`、`linear`、`rig`、`cuicui` 等非默认皮肤的 `16px/18px/20px` 徽标裁切。
3. **`DocumentPropertiesGrid` 默认全收起的产品边界**：核验必填缺失（`missingRequired`）是否仍自动展开、只读分享页（无 `onTogglePropsComposer`）如何触发展开。
4. **`DocumentHoverPreviewCard` 的 Tag 尺寸与依赖方向**：确认 `@inkade/editor` 不反向依赖 `@inkade/sdk`；确认 `TagPill` 在预览卡内采用 `sm` 还是 `md`，并确保与 `packages/editor-host` / `apps/mobile` 兼容。
5. **`QuickCapture` 外层 Chip 换行预算**：在 `375px` 移动端 Drawer 与 `680px` 桌面 Dialog 两种宽度下，外露 `标签 / 项目 / 链接` 后是否发生拥挤或遮挡输入区。
6. **`EnumOptionPicker` 快捷键冲突**：`TaskPriorityPickerPopover` 原支持 `1–4, 0` + `j/k`；`EntityPickerPopover` 原为 `1–9` 顺序键 + 输入过滤。统一后须明确：当存在搜索框且输入非空时数字键输入文本；无搜索框或空查询时 `1–4` 选中 `P1–P4`、**`0` 清除为 `无`**（`5` 不再误选 `无`）。
7. **既有文件体积棘轮与 `check:knip`**：拆分新 Picker 时守住逻辑文件 `<= 1000` 行软墙、CC `<= 35` 软墙与零死导出棘轮。
8. **`check:i18n` 对称与短文案语义**：确认 `en-US` 下 `tabSnoozedShort` 与 `sectionRagLabel` 在窄栏宽度下的实际像素宽度。

---

## 6. 全量验证命令速查

```bash
# 迭代定点验证
bun run lint:changed
bun run check:css-tokens
bun run check:i18n
bun run check:privacy-hygiene

# 关联包与单测
bun test packages/ui/src/control-ui/skin.test.tsx packages/ui/src/primitives/micro-pill.contract.test.ts
bun test packages/editor/src/render/DocumentHoverPreviewCard.test.tsx
bun test apps/web/src/features/docs/DocumentTasksPopover.test.tsx apps/web/src/features/docs/document-inspector.test.tsx
bun test apps/web/src/components/QuickCaptureDrawer.test.tsx apps/web/src/components/quick-capture/composer-controls-wave2.test.tsx apps/web/src/components/quick-capture/quick-capture-toolbar-clearance.test.tsx
bun test apps/web/src/features/shell/pickers/domain-pickers.test.tsx apps/web/src/components/workspace-sidebar/SidebarZeroClsAndFooter.test.tsx

# Editor Host ↔ Mobile WebView 产物一致性（当 packages/editor 进入产物闭包时必跑）
bun run prepare:mobile-editor
bun run verify:mobile-editor

# 里程碑收口门禁
bun run check:static
bun run lint
bun run typecheck
bun run test
bun run test:e2e -- e2e/layout-craft-gates.spec.ts
```

---

## 7. 风险、回滚与明确不做的事（Non-Goals）

### 风险与缓解
- **风险**：全仓 `Badge` 加 `line-height: 1` 可能影响多行折行徽标。**缓解**：`Badge` 本身已声明 `whitespace-nowrap`（单行契约），仍需在 `e2e/layout-craft-gates.spec.ts` 与多皮肤测试中核验。
- **风险**：统一 `QuickCapture` / `Tasks` 选择器改变快捷键习惯（`5` → `0`）影响现有测试。**缓解**：`TaskPriorityPickerPopover` 本就用 `0` 清除为 `none`，本计划是向既定产品习惯收敛，并在 Wave 3 单测中显式覆盖。
- **回滚**：Wave 1 / 2 / 3 各自独立可编译可验证提交，任一波次异常可单commit回滚，互不缠绕。

### 明确不做的事（Non-Goals）
- 不更改后端 API、SQLite Schema、Drizzle 迁移或 Sync V4 协议；
- 不移除可编辑文档下 `0/0` 的快捷创建任务入口（已有单测保护，仅降级其视觉重量）；
- 不重构 `control-ui` 上游 vendor CSS 文件或放宽 `HEALTH_RATCHET_CEILINGS` / `skin.test.tsx` 既有保护规则；
- 不把 `apps/web` 的业务领域元数据硬塞进零核心依赖的 `packages/ui`（`@inkade/ui` 继续保持无 `@inkade/core` 依赖）。
