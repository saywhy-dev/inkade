# Inkade 实机视觉、交互与跨皮肤扩散缺陷审计记录（Audit Record）

> **记录基线**：`main @ fdc31a7d`（`@thread:thr_nne5drrbaz` 合入 Wave 0–5 后真实浏览器实机走查 + 全仓同源扩散扫描）  
> **审计范围**：实机截图两轮共 13 张问题现场 + 跨 10 套 Control UI 皮肤 / 全仓列表与卡片 / 空间与待办工作流扩散排查  
> **文档用途**：作为下一轮专项视觉与交互收口修复的单一事实基准与验收清单（避免只修截图单点、遗漏同源兄弟模块）。

---

## 一、全仓系统性根因总览（为什么“单点全绿，实机依然丑/割裂”？）

1. **皮肤 × 强调色（Skin × Accent）CSS 特异性覆盖断层**：
   - `@ctrl-ui/react` 基础样式使用零特异性 `:where(...)` 定义彩色变体（`(0,0,0)`），而 `packages/ui/src/vendor/skins/{linear,cuicui,xp,windows-98}` 与 `inkade-skin.css` 使用 `[data-skin="..."] :where(...)`（特异性 `(0,1,0)`）覆写 `--cui-badge-background` / `--cui-card-border-width`。
   - **后果**：皮肤只覆写了半截变量（如 `linear` 把默认 Badge 背景改成白色却漏了 `primary` 前景色；`linear/inkade/mastra` 把 Card 边框设为 `0px`），在切换皮肤或使用 `mono` 深黑主色时成片炸出“白字隐形胶囊”“融成一片的无边卡片”“生硬黑灰框”。
2. **新容器直接“硬套旧组件”导致双倍留白与多层套框**：
   - `SettingsGroup`、`<Card>` 已自带外框、阴影与内边距，嵌入子组件（如 `MarkdownMirrorPanel`、`LibraryGridCard` 的 `<CardContent className="p-4">`、`MarginaliaHighlightCard` 内多层卡片/输入框/按钮）又自带 `p-4/p-5` 和 `border`，导致 **32–40px 双倍留白** 与 **4 层嵌套圆角边框**。
3. **只追求“门禁过测”，忽略真实空间几何与交互上下文**：
   - `computeMarginaliaLayout` 接入了 `ResizeObserver`，却对折叠态批注卡强行忽略实测高度；
   - `Tasks` 桌面端单击刻意不打开详情抽屉、组底 `+ 添加任务` 不传分组直接抢焦到顶部、QuickCapture「待办」Tab 点扩大把任务强行转成文档草稿、`SpaceHub` 嵌套两套 Header 且默认藏起“左列表右正文”。
4. **“静态默认全显”代替“静默呼吸与克制提示”**：
   - 标题头顶常驻「添加图标 / 添加状态」、行尾常驻占宽但透明的 hover 动作列（视觉右侧留一整条大白边）、工具栏孤零零的 6px 静默灰圆点与 6px Agent 绿点并排撞车。

---

## 二、第一轮 9 张实机截图定位清单

| 编号 | 现象与现场 | 源码 / CSS 精准定位 | 根因分析 | 修复方向 |
| :--- | :--- | :--- | :--- | :--- |
| **F-01** | **Token 列表白底空白胶囊**（权限标签文字隐形） | `apps/web/src/pages/settings/tokens/TokenListGroup.tsx:70`、`packages/ui/src/control-ui/adapters/inkade-badge.tsx:28`、`packages/ui/src/vendor/skins/linear/linear-surfaces.css:194-200` | `Badge variant="default"` 映射为 `color="primary"`。`linear` 皮肤以 `(0,1,0)` 特异性把 `[data-variant="default"]` 背景改成 `var(--background)`（白）和灰框，却只给 `neutral` 配了深字，漏了 `primary`，导致文字仍是 `--primary-foreground`（纯白）隐形在白底上。 | 补齐 `linear`（及 `cuicui`/`xp`/`win98`）下 `[data-color="primary"][data-variant="default"]` 的前景色，或统一规范权限 Badge 变体。 |
| **F-02** | **MARKDOWN 镜像设置卡顶部大空白、左缩进错位 20px** | `apps/web/src/pages/settings/SyncAndMirrorSettings.tsx:39`、`apps/web/src/features/desktop/MarkdownMirrorPanel.tsx:158-163` | 外层 `<SettingsGroup>`（自带 `divide-y`）包裹了 `<MarkdownMirrorPanel bare />`，而后者返回 `<div className="space-y-4 p-4 sm:p-5">` 内含两个自带 `px-5 py-3.5` 的 `<SettingRow>`。顶部=20+14=34px、左缩进=20+20=40px（下面输入框只缩进 20px 错位）、行间=44px 且失去分隔线。 | 移除 `MarkdownMirrorPanel` `bare` 模式的外层 `p-4 sm:p-5` 和 `space-y-4`，让其内部行与底部目录区直接作为 `SettingsGroup` 的扁平子行。 |
| **F-03** | **工作区下拉菜单 11 项杂糅重复 + `⌘,` 截断 + 左下角无设置图标** | `apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx:120-180`、`apps/web/src/components/WorkspaceSidebar.tsx:100-156` | 左上菜单堆 4 段 11 项，既同时放「工作区与成员设置」和「工作区设置」同义重复，又把外观/强调色/自定义侧栏全部拆出一级，连 `⌘,` 都被挤切；左下角 `SidebarFooterBar` 仅放「回收站 + 快捷键」，缺「设置」入口。 | 左上角菜单收敛为 5–6 项工作区/账户核心操作；左下角补回「设置齿轮」入口；外观/强调色/侧栏定制收归设置或次级面板。 |
| **F-04** | **文档 Hero 区元数据全常驻拥挤、Tag 仍偏生硬** | `apps/web/src/features/docs/DocumentHeroIdentityControls.tsx:205`、`apps/web/src/features/docs/InlineDocumentMetaStrip.tsx:151`、`packages/ui/src/primitives/tag-pill.tsx:189` | 标题上方常驻「添加图标 / 添加状态」；标题下同一行挤满 Space 下拉、带完整 `border` 描边的 TagPill、常驻操作提示；缺乏“无内容时不占位、Hover 渐现”的纸面克制感。 | 参考 Notion/Craft：标题空图标/状态仅在标题区 Hover 时浮现；Tag 去掉硬外框（柔彩低饱和底色 + 微点/图标）；元数据条在空态收敛。 |
| **F-05** | **顶栏灰点像“丑且不居中的 loading 点”** | `apps/web/src/features/sync/SyncStatusPill.tsx:26,214`、`apps/web/src/components/TopHeaderBar.tsx:175` | 同步空闲态渲染成 `size-7` 透明按钮里一颗 `opacity-40` 的 6px 灰圆点，紧挨着同样 6px 的 `ActiveAgentActivityBadge` 绿点。无图标轮廓极易被误认为加载失败或未居中的占位点。 | 健康空闲态直接隐身（仅 syncing/offline/pending/error 时显形），或改用清晰语义的 14px 云朵已同步小图标。 |
| **F-06** | **正文高亮激活圈黑框、双链灰底硬下划线、悬浮预览卡繁杂** | `packages/ui/src/theme/prose.css:563`、`packages/editor/src/article/node-views/WikilinkNodeView.tsx:56`、`packages/editor/src/reader/article-reader/MarkdownComponents.tsx:440`、`packages/editor/src/render/DocumentHoverPreviewCard.tsx:100` | ① `mark[data-active="true"]` 用 `box-shadow: 0 0 0 2px color-mix(..., var(--primary) 45%)`，在 `mono` 深黑主色下给橘底高亮外圈了一道生硬黑灰框；② 双链垫了 `bg-brand-subtle` 灰块 + 实下划线；③ HoverCard 内部同时堆 Badge/Space/时间/标题/带框灰摘录块/4个Tag/按钮。 | 高亮激活改加深同色半透明背景+底线，删除外圈 `box-shadow`；双链去掉灰底方块改干净细底线；HoverCard 精简为纯排版摘要卡（去掉内部灰框与冗余按钮）。 |
| **F-07** | **右侧批注轨卡片物理重叠 + 内部四层嵌套边框** | `packages/editor/src/core/marginalia-helpers.ts:308`、`packages/editor/src/core/MarginaliaHighlightCard.tsx:316` | ① **核心算法 Bug**：`computeMarginaliaLayout` 在 308 行写死 `isExpanded ? Math.max(baseEstimated, measured) : baseEstimated`，**对未展开卡彻底忽略 `ResizeObserver` 实测高度**，而估算函数漏算 `boundThread` 与折行（估 ~60–82px，实际 ~110px），导致第二张展开卡坐到第一张腰上；② 卡内本身+评论条+输入框+按钮四层各自带圆角框。 | 无论展开与否统一优先采用 `measuredHeights[cardKey]`（触发 `ResizeObserver` 即时重排）；批注卡片内部去掉嵌套框线，改为轻底色评论区与无边界输入。 |
| **F-08** | **QuickCapture「扩大」偷换实体丢属性，「创建后继续」动效生硬闪烁** | `apps/web/src/components/quick-capture/use-quick-capture-commit.ts:244`、`apps/web/src/components/quick-capture/quick-capture-surface.tsx:258` | ① `handleExpandToFullDraft` 关弹窗跳去 `/docs/new`——在「待办」Tab 点扩大直接把待办强转成文档并丢掉排期/优先级；② `resetAfterCreate` 让整个表单内容做 `opacity-0 -translate-y-1` 闪烁 120ms，缺少 Linear 的干净体验。 | 参考 Linear（官方 Changelog `2021-03-10`）：Expand 在不丢失当前实体与属性的前提下原地流畅扩大弹窗或打开对应完整编辑器；Create more 去掉整块抽搐闪烁，保留芯片属性、即时清正文回焦标题，并给左下角直达 Toast + 列表新行高亮渐隐。 |
| **F-09** | **任务分组底部「+ 添加任务」把光标抢回顶部「今日」输入框** | `apps/web/src/features/tasks/TasksVirtualList.tsx:156`、`apps/web/src/features/tasks/tasks-workspace-actions.ts:57-60` | 分组底部按钮未传递 `row.bucket` 分组信息，点击只调无参 `openQuickAdd()` 把焦点直接抢回最顶部的「快速新增今日待办」栏，造成严重上下割裂与误归属。 | 改造为分组内原地 Inline 添加行（自动携带该分组日期/优先级预设，参考 `BoardQuickAddFooter`），或移除假组底按钮只保留全局顶栏入口。 |

---

## 三、第二轮 4 张实机截图定位清单

| 编号 | 现象与现场 | 源码 / CSS 精准定位 | 根因分析 | 修复方向 |
| :--- | :--- | :--- | :--- | :--- |
| **F-10** | **Space Hub 顶部 `Research` 重复两行 + 缺少默认左 List 右详情预览** | `apps/web/src/features/spaces/SpaceHubView.tsx:78-115`、`SpaceHubHeader.tsx:66`、`LibraryToolbarHeader.tsx:65`、`packages/core/src/preferences.ts:256`、`DocumentListView.tsx:140` | ① `SpaceHubHeader` 画了 `[Research | 空间概览 | 文档 2 待办 0 协同 3]`，下方 `<LazyDocumentListView>` 又渲染完整 `<LibraryToolbarHeader>`（再次输出 `[Research 2/15 | 文档/划线]`），上下双 Header 且计数口径不一致；② 仓库本来实现了 `<LibrarySplitMasterDetail>`（左 List 右正文），但 `preferences.ts:256` 把 `showSplitPreview` 默认改成了 `false`，且与全局 `grid` 视图联动导致 Space 默认不能直接左 list 右出内容。 | 嵌入式 `DocumentListView` / `TasksView` 隐藏内层重复标题只保留工具条；Space Hub「文档」默认支持或一键启用「左列表 + 右详情（Split Master-Detail）」，同时保留 Grid/Board 切换。 |
| **F-11** | **看板选中卡片双层灰黑粗丑边框** | `apps/web/src/features/tasks/task-card-derivations.ts:111`、`apps/web/src/features/tasks/TaskItemCard.tsx:218` | 看板模式卡片 `selected` 态同时叠了 `border-primary/70`（深灰内框）+ `ring-2 ring-primary/25`（外扩浅灰圈）+ `bg-surface-active`（灰底），叠加父级 `BoardLane` 边框，在 `linear` 皮肤和 `mono` 主色下变成极为脏重的双层灰框；且单击卡片仅选中变丑框、不开详情。 | 选中态只保留单一干净描边或温和背景高亮（删去 `border + ring-2` 双重叠加）；单击顺滑打开详情或预览。 |
| **F-12** | **任务清单右侧一整条大白边 + 点击行不直接打开侧边栏详情** | `apps/web/src/features/tasks/TasksVirtualList.tsx:86-98`、`apps/web/src/features/tasks/components/TaskItemRowActions.tsx:54,92` | ① `TasksVirtualList:94` 写死 `if (!isMdUp)` 刻意阻止桌面端单击打开详情抽屉（看板模式同样拦截且还不渲染详情按钮）；② `TaskItemRowActions` 把动作图标设为 `sm:opacity-0 sm:group-hover:opacity-100`，却占着实打实的右侧列宽，未悬停时全列右侧留出一条空洞白带。 | 桌面端单击任务行（避开勾选框与内联胶囊）直接打开右侧详情抽屉；轻量常驻高信号字段（日程/详情轻触发），不再空占一整条隐身操作列。 |
| **F-13** | **知识库卡片彼此融成一片 + 内部间距失调 + 首卡莫名发灰** | `apps/web/src/features/library/components/LibraryGridCard.tsx:24,245-256`、`packages/ui/src/vendor/skins/linear/linear-surfaces.css:5-8`、`node_modules/@ctrl-ui/react/.../card.css:17-26` | ① `linear-surfaces.css:5` 把 `--cui-card-border-width` 设为 `0px`，改用微弱 `--cui-card-shadow`；但 `LibraryGridCard` 又硬加了 `shadow-none` + `bg-background`，**既清零边框又清零阴影、还和页面背景同色**，所有卡片彻底融为一体！② `<Card>` 自带 `--cui-card-padding-block: 1rem`，内层 `<CardContent className="p-4">` 又加了 `1rem`，**上下双倍 32px 内边距**导致内部间距比例怪异；③ `cursor` 态默认停在首卡并染 `bg-surface-active` 灰块。 | `LibraryGridCard` 显式保留清晰边框与层次（不使用无效 `shadow-none` 配 `bg-background`），移除与 `<Card>` 冲突的重复 padding；收敛虚拟行高与卡片内部上下节奏，仅在真正键盘移动时显示 cursor 焦态。 |

---

## 四、全仓同源扩散审计清单（Blast Radius）

经全局代码扫描，以下页面/组件存在与上述 13 项**同源或连带**问题，后续修改必须打包修复：

| 扩散域 | 命中文件与位置 | 同源风险描述 |
| :--- | :--- | :--- |
| **Badge `variant="default"` 隐形白字扩散（共 5 处）** | `TokenListGroup.tsx:70`、`AccountSettings.tsx:74`、`ScopeTreeSections.tsx:360`、`MatchTester.tsx:62`、`ContextPackPreviewPanel.tsx:86` | 在 `linear` 皮肤下统统会渲染为白底灰框白字空胶囊；另 `xp` / `windows-98` / `cuicui` 皮肤存在同样 `(0,1,0)` 覆盖 `(0,0,0)` Badge 配色风险，需覆盖 **10 皮肤全量验证**。 |
| **`<Card>` 零边框/双倍 Padding 扩散（共 6 处）** | `LibraryGridCard.tsx:245`、`InviteAcceptPage.tsx:{66,88,170}`、`ClipperPairPage.tsx:322`、`MarkdownMirrorPanel.tsx:178`、`DesktopModeOnboarding.tsx:285`、`LocalToRemoteMigrationWizard.tsx:211` | 在 `linear-surfaces.css:5`、`inkade-skin.css:255`、`mastra/skin.css:41` 中 `--cui-card-border-width` 均为 `0px`。任何对 `<Card>` 加 `shadow-none` + `bg-background` 会直接丢失轮廓，内嵌 `CardContent` 加 `p-4` 会产生双倍上下 padding。 |
| **双层嵌套 Header 与 `WorkspaceLayout` 套娃** | `SpaceHubView.tsx` 下挂 `LazyDocumentListView`（Tab 1）与 `LazyTasksView`（Tab 2） | 不止「文档」Tab 重复 `Research` 头，切到「待办」Tab 也会上下叠出 `SpaceHubHeader` + `TasksHeaderBar` 两层顶栏。 |
| **`border` + `ring-2` 双层脏边框扩散** | `task-card-derivations.ts:111`、`MarginaliaHighlightCard.tsx:322`、`HighlightFeedCard.tsx:71`、`marginalia-surfaces.tsx:323`、`InkadeSpeakerNoteNodeView.tsx:26` | 在 `mono` 深黑主色或 `linear` 浅灰底色下同时叠加实线 `border` 与 `ring-2` 外圈，呈现出脏重双层边框。 |
| **桌面端“单击不开详情 / 隐藏占位”行为分裂** | **好样板**：`InboxView`、`ThreadsView`（左队列+右直接出详情）；**反面**：`Tasks`（清单与看板单击均不开详情，且看板无详情按钮）、`Library` / `Space`（默认 `showSplitPreview: false` 导致点击整页跳走）。 | 用户心智跨页面完全不统一。 |
| **反代环境下嵌入沙箱裂图 + 术语微漂移** | ① `packages/editor/src/article/node-views/InkadeArtifactNodeView.tsx`（第一轮图 7 左下角在远端反代域下 `*.localhost` CSP 冲突裂成碎图框）；② `workspace.ts:531` 等处将 Highlight 译作「划线」而文档内叫「批注」。 | 远程访问/反代环境下 Artifact 需要友好静态预览/一键降级态，而非浏览器原生裂图框；全站「批注 / 划线」中文术语需统一口径。 |

---

## 五、Linear 真实交互对比参考（`ego-browser` 直连实机实测 + `document.getAnimations()` 帧采）

已通过 `ego-browser` 直连登录态真实 2026 Linear Web（`linear.app/saywhy`）采集实机截图（`/tmp/linear-ux-inspect/01..06.png`）与 Web Animations API 真实参数：

1. **Create Issue Modal → Expand（扩大，`⤢` ↔ `⤡`）**：
   - **绝不跳页、绝不偷换实体、绝不丢芯片属性**：URL 保持当前列表页（`/saywhy/issues/assigned`），弹窗在原地平滑撑大并把 `Expand` 按钮切换为 `Collapse`，保留所有 Tab（`Issue / Chat / Code`）与底部属性芯片。
   - **实测精确动效参数（`document.getAnimations()`）**：
     - 统一缓动：`cubic-bezier(0.43, 0.07, 0.59, 0.94)`；
     - 容器宽度：`max-width: 750px → 820px`（`220ms`）；
     - 表单高度：`min-height: 180px → 834px`（撑满视口减上下 `60px` 边距，`300ms`）；
     - 外壳垂直边距：`padding-top/bottom: 130px → 60px`（`300ms`）。
   - **底部结构**：Linear 2026 已将属性芯片栏与提交栏**合并为一行紧凑底栏**（左：空间/状态/优先级/标签/`···`；右：回形针附件 + `Create issue ▾` 分体按钮），背景遮罩极克制（无脏灰重糊）。
2. **Create More（持续创建）**：
   - Linear 2026 默认弹窗已去掉底部常驻的 `Create more` 开关，改由 `Create issue ▾` 选项与快捷键 `⌘⇧Enter` 触发连续创建；在经典/连续创建模式下，弹窗保留已选属性、**内部绝不做整块 `opacity-0` 闪烁抽搐**，而是瞬间清空标题/正文并回焦标题，把确认反馈交给弹窗外的左下角直达 Toast 与列表新行渐隐高亮。
3. **侧边栏分工（左上角工作区菜单 vs 左下角）**：
   - 实测 Linear 2026 左上角菜单**仅 6 项、3 分区**：`Preferences… (G then S)` ｜ `Workspace settings (G then K)`、`Invite and manage members`、`Download desktop app` ｜ `Switch workspace (O then W ▸)`、`Log out (⌥⇧Q)`——**零重复项、无主题/强调色/导出杂项**。
   - 左下角固定承接低频基础设施（更新/帮助与快捷键），而设置入口在顶部菜单首位（或如 Notion/Inkade 需求在左下角提供独立齿轮入口，二者可清晰分工不重名）。
4. **文档页与页边批注卡实测（`06-linear-document.png`）**：
   - 标题上方 **0 常驻杂项**，标题下方只有一行极淡元信息；
   - 正文高亮（`underline`）只有柔和琥珀色浅底 + 细下划线，**没有任何深色外框 `box-shadow`**；
   - 右侧批注卡**只有外层唯一 1 道 1px 细边框**：头部仅 `头像 + 作者 + 时间` 和 `✓ / 表情 / ···`；正文直接落在卡面无套盒；底部一条 hairline 分隔线接无边框 `Reply...` 输入与右侧圆钮 `↑`；左侧大纲刻度条放页面最左边缘，永不与右侧批注冲突。

---

## 六、五路专精 Skill 并发全站审计新增发现（去重总账）

> **执行配置**：5 路并发只读子线程（`pi · magpie/group/deepseek-v4.1-flash-free · high`），已安装并全量加载 `refactoring-ui`、`ux-heuristics`、`oil-ui`、`review-animations`、`fix-layout-shift`、`break-ui`。  
> **去重口径**：扣除与前文 F-01..F-13 重叠的 2 条复核确认（`L5-01` 确认 F-01、`L4-M02` 量化 F-08）及跨路重叠 2 组（`L1-08/L2-09` 与 `L1-09/L2-18` 合并，`L4-M08` 并入 `L4-C02`），**净新增 57 个独立原子缺陷编号（3 P0 / 21 P1 / 33 P2；归类摘要共 46 条）**，连同首两轮 `F-01..F-13` 合计 **70 项原子缺陷**，完整分波修复计划见 [docs/UIUX-CRAFT-REMEDIATION-PLAN.md](./UIUX-CRAFT-REMEDIATION-PLAN.md)。  
> **证据目录**：`/tmp/inkade-uiux-audit/{lane1,lane2,lane3,lane4,lane5}/`（全程零仓库改动、零服务端写删）。

### 6.1 新增 P0（发布阻断级，3 项）

| 编号 | 来源 Lane / Skill | 问题标题 | 精准定位 | 实测证据与治本修法 |
| :--- | :--- | :--- | :--- | :--- |
| **L1-01** | Lane 1 (`refactoring-ui`) | **默认 `inkade` 皮肤下 `<Card>` 边框=0 + 阴影被清零 + 底色同画布，全站卡片层次消失** | `packages/ui/src/control-ui/inkade-skin.css:254-257` + `LibraryGridCard.tsx:247` | F-13 扩散至默认皮肤（波及 `inkade`/`linear`/`mastra`/`sketch` 共 4/10 皮肤）。实测 `border: 0px`、`box-shadow` 被 Tailwind `shadow-none` 清成 5 段全透明、`bg` 同页面 `oklch(0.985 0 0)`。修法：皮肤恢复 `--cui-card-border-width: var(--control-rim-width)`，禁止业务层给 `<Card>` 叠 `shadow-none + bg-background`，并在 `check:css-tokens` 加断言。 |
| **L4-C01** | Lane 4 (`fix-layout-shift`) | **`/tasks` 日程视图冷加载与切换触发严重 CLS（桌面 `0.3495` / 移动 `0.5052`）** | `apps/web/src/features/tasks/TasksAgendaView.tsx:140-142,173` | FullCalendar 以 `height="100%"` 挂在弹性容器中，首次渲染 500ms 后 `expandRows` 重算，整张日程格二次跳动 `+49px / +73px / +97px`。修法：用 `useLayoutEffect + ResizeObserver` 测得确定像素高度后再传数字 `height={containerHeight}` 挂载。 |
| **L4-C02** | Lane 4 (`fix-layout-shift`) | **全站冷加载侧栏 `PINNED` 到达后把 `SPACES`/`TAGS` 整体往下推 `193px`（误触级 CLS）** | `apps/web/src/components/workspace-sidebar/SidebarSpacesAndPinnedSection.tsx:30-70` + `packages/ui/src/primitives/grid-disclosure.tsx:34` | 置顶文档未到达时高度为 0，数据到达后 `GridDisclosure` 执行 150ms 滑动把下方 40+ 行整体下推 193px（贡献 `/daily` CLS `0.0892`）。修法：按缓存/已知置顶数预留等高骨架行，且**数据到达不走过渡动画**（仅用户点击开合才动画）。 |

### 6.2 新增 P1（高影响视觉/心智/可读性缺陷，21 项）

| 编号 | 来源 Lane | 问题摘要 | 精准定位 | 实测关键证据与修法 |
| :--- | :--- | :--- | :--- | :--- |
| **L1-02** | Lane 1 | `MasterListRow`（Library/Inbox/Threads）行间零分隔线，15 行融成一块白板 | `apps/web/src/features/shell/MasterListPane.tsx:212-238` | 加 `border-b border-[var(--inkade-divider)]`（末行去除），统一行尾芯片语法。 |
| **L1-03** | Lane 1 | 皮肤覆写契约残缺：`sketch` 导航仍是现代灰块、`xp/win98` badge 规则锁在 `app-shell-corner` | `packages/ui/src/vendor/skins/{sketch,xp,windows-98}/` | 建立「10 皮肤 × 6 类必覆写」静态校验；`xp/win98` badge 规则提升至 `[data-skin]` 根作用域。 |
| **L1-04** | Lane 1 | Tasks 清单右侧元数据簇 `justify-end` 导致日期/时长列左缘参差 60–280px | `apps/web/src/features/tasks/components/TaskMetaBadges.tsx:264-278` | 改为固定列宽 CSS Grid（`tabular-nums`）与独立 ADE 末列。 |
| **L1-05** | Lane 1 | `BoardLane` 空态文案手写 `text-muted-foreground/70`，6 皮肤对比度仅 `3.04–3.99:1` | `packages/ui/src/composites/BoardLane.tsx:97` | 去掉 `/70` 透明度降级，恢复语义 `text-muted-foreground` 并纳入 a11y 门禁。 |
| **L1-06** | Lane 1 | `xp`/`windows-98` 正文语义 badge 落 3D 灰面，对比度跌至 `3.04:1` | `packages/ui/src/vendor/skins/{windows-98,xp}/` | 为固定浅色皮肤提供独立深色 badge 语义前景色或白底黑字经典样式。 |
| **L2-01** | Lane 2 | **Space Hub 把空间作用域降维成可删筛选芯片**：点掉 `Space is Research ×` 后仍在 `/spaces/spc_research` 却倒出全库 15 篇文档 | `SpaceHubView.tsx:97`、`library-filter-dimensions.tsx:46`、`DocumentListView.tsx:271` | 空间归属升级为不可移除的路由级上下文；`Clear` 只清额外筛选。 |
| **L2-02** | Lane 2 | `/library` 切 `Board` 看板默认按 `priority` 分组，15 篇文档全部消失成 4 列空泳道 | `apps/web/src/features/library/library-board-columns.ts:76-83` | 看板默认分组优先级改为 `Space → 首个 select 字段 → Updated`，空分组提供一键切换。 |
| **L2-03** | Lane 2 | `/threads`「Waiting on me」同屏并列两个自相矛盾空态，且 `Reset filters` 是死按钮 | `ThreadsView.tsx:148-200`、`ThreadsMasterPane.tsx:145-160` | 抽统一 `resolveEmptyKind({ hasData, hasFilters, hasQuery })`，无筛选不渲染死按钮。 |
| **L2-04** | Lane 2 | 任务 `When` 弹层堆 7 段 20+ 控件、`Deadline (Due)` 标签重复、三套时间概念打架 | `apps/web/src/features/tasks/TaskSchedulePopover.tsx` | 首层仅留「计划日期 + 时间块」，其余折进 `More`；去重标签、P1–P4 本地化。 |
| **L2-05** | Lane 2 | `⌘K` 的 `Open Settings & Scoped Tokens / MCP` 实际落到「工作区与成员」页 | `apps/web/src/components/command-palette/command-action-builders.tsx:85-89` | 同步命令文案与目标路由，并对 `NAV_COMMAND_DESCRIPTORS` 加单测一致性校验。 |
| **L2-06** | Lane 2 | Tasks 清单 `Upcoming (2)` 与看板 `Upcoming (6)` 同名异物，拖入看板还静默把 12-20 改成明天 | `tasks-list-selectors.ts:210`、`tasks-board-helpers.ts:60,81-87` | 抽单一 `TASK_BUCKETS`，看板合并列改名「明天及以后」且不静默篡改远期排期。 |
| **L2-07** | Lane 2 | 个人偏好（含语言开关）在 `/settings/*` 侧栏与 `⌘K` 中均无入口，形成单向盲区 | `apps/web/src/pages/settings/registry.ts` | 设置侧栏顶部增加 `个人偏好` 分组并同步加入 `⌘K` 命令与侧栏底部齿轮入口。 |
| **L2-08** | Lane 2 | 中文术语三向漂移（`划线/高亮/批注`、`待办/任务`）及 `Inspector`/`Context Packs` 残留英文 | `packages/i18n/src/locales/zh-CN/{workspace,editor,sync,agent}.ts` | 锁定唯一术语表，在 `check:i18n` 加同义词/禁用词检查。 |
| **L3-01** | Lane 3 | **内联批注计数徽标绝对定位压住正文相邻词**（把 `"and"` 吃成 `.!.d`） | `packages/editor/src/core/marginalia-surfaces.tsx:192,196,305-343` | 改为行内 `inline-flex` 占位（或实测宽度 + 碰撞避让），移除 `:307` `overflow-hidden`。 |
| **L3-02** | Lane 3 | 右侧批注卡标题在 **88px** 处被截断，右侧 **222px** 因隐身 `opacity-0 shrink-0` 动作组白白空置 | `packages/editor/src/core/MarginaliaHighlightCard.tsx:144,147,196` | 悬停动作改为卡片右上角绝对定位浮现，标题改 `truncate` 释放完整宽度。 |
| **L3-03** | Lane 3 | `OutlineTickScrubber` 退化为 H1 右侧三条 2px 悬空短横，黏在 `top-14` 且开批注就消失 | `DocumentDetailView.tsx:177`、`OutlineTickScrubber.tsx:33-52` | 改为阅读列外缘垂直居中导轨 + hover 展开章节名药丸，滚屏保持可见。 |
| **L3-04** | Lane 3 | 文档 `···` 菜单 14 项无分组平铺、与顶栏「分享」重复、底部硬塞只读词数统计 | `apps/web/src/features/docs/DocumentHeaderMenu.tsx:99-236` | 收敛为 ≤10 项带标题分组，删重复「分享」，统计移至文档头或 Inspector。 |
| **L4-M01** | Lane 4 | **`--duration-fast` 令牌三方冲突**（`220ms` vs `@ctrl-ui` `150ms`），致弹层退场 220ms 近对称、Tooltip 变慢 47% | `packages/ui/src/theme/tokens-base.css:113-116` | 清理冲突命名，统一 `80/150/200/300ms` 语义时长体系，恢复弹层快退与 150ms Tooltip。 |
| **L4-C03** | Lane 4 | `/library` 切换 Table 视图首行由 `0 → 27px` 跳动（CLS `0.0078`） | `apps/web/src/features/library/LibraryPowerTable.tsx` | 行容器固定预留 `--inkade-row-h`。 |
| **L5-02** | Lane 5 | 不可断 URL 标题在 `LibraryGridCard` 横向硬裁（`sw=499 > cw=244`）无省略号 | `LibraryGridCard.tsx:95`、`LibraryBoardColumn.tsx:126` | 增加 `break-words` / `[overflow-wrap:anywhere]` + `text-wrap:pretty`。 |
| **L5-03** | Lane 5 | `/tasks` 分组筛选条隐藏滚动条且无渐隐遮罩，1024px 下 **254px** 筛选芯片隐形不可达 | `apps/web/src/features/tasks/TasksHeaderBar.tsx:80` | 溢出时加右缘渐隐 `mask-image` 或 `md:flex-wrap` + `min-w-0 flex-1`。 |

### 6.3 新增 P2 汇总（33 个独立原子项，按域归类）

- **文案与本地化成品度**：全站 `(s)` 机器复数（`L1-08`/`L2-09`，如 `9 node(s)`、`15 document(s)`、`2 thread(s)`、`All Spaces (*)`）；Daily 节点标题渲染原始 `**` 星号 + h1 重复读屏日期（`L1-09`/`L2-18`）；设置页 Select 截断成 `"Follow skin recommendati"` 与 `"Codex · Nightly Di..."`（`L1-07`）；`/library` 390px 隐藏标题却残留裸数字 `15`（`L5-06`）。
- **页面布局与信息噪音**：PINNED 侧栏四项共用同一图标未用 `DocumentKindIcon`（`L1-10`）；Agenda 半点全宽横线噪声（`L1-11`）；Inbox 详情右栏 700px 留白 + `Retry` 语义不明 + 3 处计数不一致（`L2-10`）；Inbox Snooze 第 4 项默认填今天且无 Undo（`L2-15`）；Library Table 横向裁切 `Updated`/`Actions` 且 `Priority` 死列（`L2-11`）；划线面 5 色点无文字/无 tooltip、文档标题不可跳、顶部仍显无效 4 视图按钮（`L2-12`）；Space 概览抽屉计数口径与页头不一致（`L2-13`）；设置唯一工作区 `Delete workspace` 按钮仍可点 + 偏好弹窗左栏截断（`L2-14`）；Display options 混入图谱入口、Tag 图标 6 种混排（`L2-16`）；知识图谱图例不解码 6 色、开关黑块、无 `h1`（`L2-17`）。
- **文档与编辑器精致度**：1024px 表格压缩列宽而非横滚（`L3-05`）；属性面板键/值框宽比 `112:790` 截断 placeholder（`L3-06`）；Artifact 工具栏 8 控件混排无分组（`L3-07`）；演讲者备注双层套框（`L3-08`）；Inspector 4 Tab 窄屏静默裁切（`L3-09`）。
- **动效与交互细节**：`SegmentedControl` 过渡 `width`/`height` 布局属性（`L4-M03`）；`tokens-base.css:482` 原生 `:hover` 缺 `@media (hover: hover)` 致触屏粘滞放大（`L4-M04`）；`--ease-bounce-return` 2.2 过冲过皮（`L4-M05`）；`outline-editor.css:100` 与 `MarginaliaHighlightCard.tsx:147` 裸毫秒漏过 `check:motion`（`L4-M06`/`L4-M07`）；`PdfPageCanvas.tsx:97` 装饰性无限 `animate-pulse`（`L4-M09`）；Tasks 完成勾选导致行尾元信息簇横跳 65px（`L4-C04`）；大纲折叠与全站 disclosure 手感不统一（`L4-C05`）；Inbox 筛选描述区微跳（`L4-C06`）。
- **窄屏与边界爆破**：移动端每行任务显形空虚线批量框（`L5-04`）；`*.sandbox.dev` 孤字折行 `v`（`L5-05`）；设置移动端子导航字形腰斩无渐隐（`L5-07`）；设置区 `w-48` 固定触发器压窄描述列（`L5-08`）；20 标签溢出末位 pill 被齐口切断（`L5-09`）。

### 6.4 诚实覆盖缺口（待下轮补测）
- **Slow-4G 慢网冷加载骨架→内容 CLS**：Lane 4 实测 Slow-4G + 4× CPU 下 20s 内未完成 hydration，尚未测到慢网骨架跳变；
- **Side Peek 抽屉 / Split Pane 双栏 / Clip 剪藏 / Outline 交互 / `[[` 触发菜单与 Hover Card**：Lane 3 受单轮时长限制未全量覆盖；
- **`/settings` 其余 9 页逐页表单校验与 `/trash` 有数据态恢复流程**：Lane 2 仅深度实机核查了 `workspace` 页，其余 9 页为静态/rail 复核。

---

## 七、Jobs / Ive 15 维提示词补盲探针复验（新增 5 项真缺陷 `J-01..J-05` + 3 项证伪淘汰）

依据 `@kloss_xyz` 15 维设计审计清单中此前 5 路未显式覆盖的维度（Error States / Touch Ergonomics / Dark Mode Surface Depth / Typography Scale / Alignment Precision），对 `http://127.0.0.1:3491` 做实机验证（截图归档于 `docs/ui-baseline/captures/error-states/`），严格区分**实际真问题**与**理论假警报**：

### 7.1 实锤新增真缺陷（5 项：3 P1 / 2 P2）

| 编号 | 级别 | 命中维度 | 精准定位 | 实机验证事实与修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **J-01** | **P1** | Error States（报错文案错位与样式分裂） | `apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx:58`、`apps/web/src/pages/trash/TrashListViews.tsx:157`、`apps/web/src/features/spaces/SpaceCollaborationTab.tsx:269`、`LibraryStatusWidgets.tsx:64` | 4 个非文档页全部硬复用 `document.loadFailedTitle`：模拟 `/api/v1/tasks` HTTP 500 时，待办页居然大字报错 **“Unable to load document / 无法加载文档”**（见 `error-states/tasks-500-1440.png`）；且错误卡外观在灰虚框+黑实钮（文档页）与红实框+白描边钮（待办页）间完全分裂。修法：拆独立错误文案并抽统一 `<ViewLoadErrorCard>`。 |
| **J-02** | **P1** | Error States（404 死胡同与幽灵 Space） | `apps/web/src/features/docs/DocumentDetailView.tsx:361`、`apps/web/src/features/spaces/SpaceHubView.tsx` | ① 访问 `/docs/doc_nonexistent` 只露出原始 ID 和唯一按钮「Retry」（重试 404 永不成功）且缺「返回知识库/今日」出口（`error-states/doc-404-1440.png`）；② 访问 `/spaces/spc_nonexistent` 不报 404，反而把它塞成 `Space is spc_nonexistent` 芯片并给出 **「Create Article」** 按钮引导在不存在的空间新建文章（`error-states/space-404-1440.png`）。修法：404 明确区分为“未找到”并提供回库主按钮；未知 `spaceId` 直接拦截渲染空间不存在页。 |
| **J-03** | **P1** | Responsiveness / Touch Targets（平板与移动热区不足） | `apps/web/src/features/tasks/components/TaskCardBody.tsx`、`TaskItemRowActions.tsx`、`InlineTagPillEditor.tsx:78`、`SyncStatusPill.tsx`、`TasksHeaderBar.tsx` | 实机 `768×1024` 平板与 `390×844` 移动触控扫描：任务勾选框仅 `14×14px`、`When` 仅 `24×24px`、标签删除叉仅 `16×16px`（外扩后仍仅 `24×24px`）、平板顶栏按钮 `28×28px` 均未挂 `data-touch-expand`，在触屏平板/手机上易误触。修法：补齐 `data-touch-expand` 或提升触控态热区至 `≥ 40–44px` 且避免相邻重叠。 |
| **J-04** | **P2** | Dark Mode 深度层级断层 | `packages/ui/src/control-ui/inkade-skin.css:76-86` | 实测 `inkade` 暗色：`--card` 与 `--popover` 完全同值（`oklch(0.205 0 0)`），浮层压在卡片上零明度阶差，而 `--muted (0.24)` 反而比 `--popover` 更亮；对比 `linear` 暗色具备清晰 4 级明度阶梯（`0.142 < 0.183 < 0.218 < 0.248`）。修法：`inkade` 暗色 `--popover` 提至 `oklch(0.235 0 0)`、`--muted` 回调至 `oklch(0.225 0 0)` 建立清晰层级。 |
| **J-05** | **P2** | Typography 魔法像素绕过令牌 | 全仓 590+ 处 `text-[11px]`(474) / `text-[10px]`(90) / `text-[10.5px]`(17) / `text-[12.5px]`(5) / `text-[9px]`(2) | 非正文控件字号绕过 `--text-micro / --text-caption / --text-label` 令牌导致各模块字阶漂移。修法：收口非正文 UI 字号至 3 个语义档位（`11px / 12px / 13-14px`），保留富文本正文排版多级标题自由度。 |

### 7.2 经实测证伪/不立项的“伪问题”（防过度设计）
1. **顶栏 1–2px 对齐偏移**：实测 `/tasks`、`/library`、`/docs` 顶栏所有按钮垂直中心偏移均 `< 2px`（`misalignedHeader = []`）→ **无问题，不折腾**。
2. **顶栏图标尺寸混搭**：实测上述 3 页顶栏 SVG 100% 统一 `14×14px` → **无问题**（真正要修的仅限侧栏 `PINNED` 统一图标 `L1-10` 与 `TagPill` 图标策略 `L2-16`）。
3. **“文档页有 12 种字号”表象**：富文本包含 `H1(30) / H2(22) / 正文(15.5) / 表格 / 代码 / 批注`，属于内容排版正常分级；只收口 UI 控件的魔法像素值（`J-05`），绝不阉割正文排版层级。
