# Inkade 全站 UI/UX 缺陷分波根治计划（P0 → P1 → P2，70 项原子缺陷全覆盖）

> **规划基线**：`main @ fdc31a7d`  
> **问题总账来源**：[docs/VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md](./VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md)（首两轮 13 张实机截图 `F-01..F-13` + 5 路专精 Skill 审计去重后全部原子项 `L1..L5`）  
> **数量透明度说明**：此前摘要口径为「59 项」（13 项 `F-*` + 3 P0 + 21 P1 + 22 条 P2 归类汇总）；按原子编号逐条拆解后，22 条 P2 汇总对应 **33 个独立 P2 原子项**，再叠加上 Jobs 15 维探针实锤补盲的 **5 项真缺陷（`J-01..J-05`：3 P1 / 2 P2）**，合计 **75 个不重不漏的原子缺陷编号（6 P0 / 34 P1 / 35 P2）**，本计划确保 **75/75 全部映射到明确波次、页面与防回潮门禁**。  
> **视觉基线档案**：全站 58 张精选实机截图与页面状态图鉴已沉淀至 [docs/ui-baseline/INDEX.md](./ui-baseline/INDEX.md)（每次改动对应功能时同步刷新对应截图）。  
> **执行原则**：先修底层设计系统与共享原语（一处根治多页同病），再逐页面清淤，最后升级静态/E2E 门禁锁死不再回潮；严守 `AGENTS.md` 零历史兼容负担原则，同步更新 `apps/mobile`、`apps/clipper`、`apps/desktop` 与活文档。

---

## 一、全仓 7 大系统性根因与扩散核查总表（为什么不是“零散小毛病”？）

在动手改单个页面前，先锁定跨页面、跨皮肤的 7 条共性根因，确保每一类问题**连同全仓所有兄弟位点一次性端掉**：

| # | 系统性根因 | 本次实机/源码查实的扩散范围 | 根治手段（兼永久防回潮门禁） |
| :--- | :--- | :--- | :--- |
| **RC-1** | **皮肤 CSS 特异性 `(0,1,0)` 半截覆写 `@ctrl-ui` `(0,0,0)`** | `linear` 白底白字波及全仓 **5 处 `Badge variant="default"`**（TokenListGroup/AccountSettings/ScopeTreeSections/MatchTester/ContextPackPreviewPanel）；`inkade`/`linear`/`mastra`/`sketch` 共 **4/10 皮肤** `<Card>` 边框归零，波及 **6 处 `<Card>` 页面**；`xp`/`win98` Badge 规则锁在 `app-shell-corner` 子树。 | 补齐 10 皮肤 × 6 类组件覆写契约；Card 恢复可见边线且禁用 `shadow-none + bg-background`；在 `check:css-tokens` 写入双零断言与覆盖率校验。 |
| **RC-2** | **容器套娃导致双倍留白与多层边框** | `SettingsGroup` 套 `MarkdownMirrorPanel bare`（双倍 `p-4/p-5`）；`<Card>` 套 `<CardContent p-4>`（32px 上下留白）；`MarginaliaHighlightCard` 四层嵌套框；`InkadeSpeakerNoteNodeView` 虚线框套实线卡；`DocumentHoverPreviewCard` 套灰框；5 处 `border + ring-2` 双重脏边框。 | 确立“唯一外框原则（Single Rim）”：由最外层容器独占边框与内边距，内部子块用轻底色或 hairline 分隔；统一单层选中高亮语法。 |
| **RC-3** | **数据到达无占位 / 误用过渡动画引发大面积 CLS** | `/tasks` Agenda（FullCalendar `height="100%"` 导致 **CLS 0.3495/0.5052**）；全站侧栏 `PINNED`（数据到达走 `GridDisclosure` 下推 **193px**）；`/library` Table 首行 `0→27px`；`/tasks` 完成勾选横跳 **65px**。 | 容器先定高再挂载第三方网格；异步导航区预留等高骨架且数据到达禁动画（仅用户点击开合才动）；固定列表行高与操作列槽位。 |
| **RC-4** | **隐身元素仍占流 + 绝对定位不占流导致“一面大白边、一面压正文”** | `TaskItemRowActions` `sm:opacity-0` 右侧留出 140px 白边；`MarginaliaHighlightCard` `opacity-0 shrink-0` 把引文标题压碎在 88px（空置 222px）；`MarginaliaInlineBadges` 绝对定位 `left=rect.right+2` 吃掉正文 `"and"`。 | 悬停动作一律改为**绝对定位浮层**（不抢正文/标题宽度）或改常驻轻触发；行内批注徽标改为真正占位的 **`inline-flex`**。 |
| **RC-5** | **导航/筛选/作用域边界混用与跨页面交互心智分裂** | Space 作用域被做成可删筛选芯片（点 `×` 穿墙出全库 15 篇）；Space Hub 双 Tab 嵌套两套 Header；Tasks 清单/看板禁用桌面单击且组底按钮抢焦回顶；Tasks List `Upcoming(2)` vs Board `Upcoming(6)` 同名异物；Threads 双矛盾空态；Inbox 3 处不同计数；QuickCapture Expand 偷换待办为文档。 | 路由作用域与筛选芯片物理分离；抽唯一 `resolveEmptyKind` 与 `TASK_BUCKETS`；全站列表统一“单击即看详情/预览”；QuickCapture 按 2026 Linear 实测参数原地扩缩不换实体。 |
| **RC-6** | **动效时长令牌三方打架 + 门禁漏扫 `.css`** | `tokens-base.css` 把 `--duration-fast` 写成 `220ms` 覆盖 `@ctrl-ui` `150ms`（弹层退场拖沓、Tooltip 慢 47%）；原生 `:hover` 缺 `@media (hover: hover)`；`outline-editor.css:100` 等裸毫秒漏过 `check:motion`。 | 收口为 `80 / 150 / 200 / 300ms` 唯一尺度；原生 hover 补介质查询；升级 `scripts/check-motion.ts` 扫描 `.css` 文件。 |
| **RC-7** | **文案成品度与窄屏隐形裁切** | 全站 `(s)` 机器复数与 `All Spaces (*)`；中文「划线/高亮/批注」「待办/任务」三向漂移与 `Inspector`/`Context Packs` 残留；Daily 裸 `**` 星号；所有 `overflow-x-auto [scrollbar-width:none]` 容器（Tasks 筛选条裁 254px、设置移动子导航、Inspector Tab、TagList）无渐隐遮罩提示。 | 走 i18next 复数与统一中文术语表（写入 `check:i18n` 禁止 `\(s\)` 与禁用词）；提供统一横滚边缘渐隐遮罩工具类；URL/长词加 `break-words` + `text-wrap:pretty`。 |

---

## 二、分波修复执行路线（P0 → P1 → P2，共 5 个波次）

### Wave 0 · P0 设计系统底座与永久防回潮门禁（串行地基，先修 1 处治 10 处）
- **锁定编号（17 项）**：`L1-01`（含 `F-13` 底座）、`F-01`（含 `L5-01`）、`L1-03`、`L1-05`、`L1-06`、`L1-02`、`L4-M01`、`L4-M03`、`L4-M04`、`L4-M05`、`L4-M06`、`L4-M07`、`L4-M09`、`L2-08`、`L1-08/L2-09`、`J-04`（`inkade` 暗色 `--popover`/`--muted` 明度阶差）、`J-05`（UI 控件魔法字号收敛 + 统一 `<ViewLoadErrorCard>` 原语）
- **关键改动范围**：
  - `packages/ui/src/control-ui/{inkade-skin.css,control-ui-base.css}`、`packages/ui/src/vendor/skins/{linear,sketch,xp,windows-98,mastra,cuicui,modern-apple}/`
  - `packages/ui/src/theme/{tokens-base.css,prose.css}`、`packages/ui/src/primitives/{segmented-control.tsx,tag-pill.tsx,tag-list.tsx,space-icon.tsx}`、`packages/ui/src/composites/BoardLane.tsx`
  - `packages/i18n/src/locales/{zh-CN,en-US}/**`
  - `apps/web/src/features/shell/MasterListPane.tsx`、`apps/web/src/features/shell/empty-state-resolver.ts`（新建）
  - `scripts/{check-css-tokens.ts,check-motion.ts,check-i18n.ts}`
- **退出标准**：10 皮肤 Card 边界与 Badge 对比度 ≥ 4.5:1；`--duration-fast` 收口 150ms；全仓零 `(s)` 复数；新增 3 条静态门禁全绿。

### Wave 1 · P0/P1 全局外壳、侧栏、顶栏、命令面板与 QuickCapture（2 路并行：1A 外壳导航 / 1B 新建弹窗）
- **锁定编号（7 项）**：`L4-C02`（含 `L4-M08`）、`F-03`、`F-05`、`F-08`（含 `L4-M02`）、`L1-10`、`L2-05`、`L2-07`
- **关键改动范围**：
  - 1A：`WorkspaceSidebar.tsx`、`SidebarWorkspaceMenu.tsx`、`SidebarSpacesAndPinnedSection.tsx`、`SyncStatusPill.tsx`、`command-action-builders.tsx`
  - 1B：`QuickCaptureSurface.tsx`、`composer-controls.tsx`、`use-quick-capture-commit.ts`、`QuickCaptureFormFields.tsx`
- **退出标准**：冷加载侧栏位移 `0px`；左上菜单 ≤ 6 项且左下有设置齿轮；顶栏健康空闲态零孤立灰点；QuickCapture 原地平滑扩缩（`220ms/300ms`，不换实体、不丢排期）且连续创建零闪烁。

### Wave 2 · P0/P1 阅读、写作、批注与大纲核心画布（2 路并行：2A 文档 Hero/正文/悬浮卡 / 2B 批注轨/内联徽标/菜单/Daily）
- **锁定编号（14 项）**：`F-04`、`F-06`、`F-07`、`L3-01`、`L3-02`、`L3-03`、`L3-04`、`L3-05`、`L3-06`、`L3-07`、`L3-08`、`L3-09`、`L1-09/L2-18`、`L4-C05`
- **关键改动范围**：
  - 2A：`DocumentHeroIdentityControls.tsx`、`InlineDocumentMetaStrip.tsx`、`DocumentPropertiesGrid.tsx`、`WikilinkNodeView.tsx`、`MarkdownComponents.tsx`、`DocumentHoverPreviewCard.tsx`、`InkadeArtifactBlock.tsx`、`InkadeSpeakerNoteNodeView.tsx`、`prose.css`
  - 2B：`marginalia-helpers.ts`、`MarginaliaHighlightCard.tsx`、`marginalia-surfaces.tsx`、`DocumentDetailView.tsx`、`OutlineTickScrubber.tsx`、`DocumentHeaderMenu.tsx`、`InspectorShellHeader.tsx`、`DailyOutlineView.tsx`、`DailyHeaderBar.tsx`
- **退出标准**：批注轨 0 重叠、0 吃字、引文标题释放 ≥ 260px；单边框批注卡与无黑框高亮对齐 Linear 实测质感；大纲不再显示原始 `**`；Artifact 远端反代友好降级。

### Wave 3 · P0/P1/P2 五大业务工作区全量收敛（3 路并行：3A Space+Library / 3B Tasks / 3C Inbox+Threads+Graph+错误态）
- **锁定编号（32 项）**：
  - 3A（Space & Library，13 项）：`F-10`、`F-13`（落地）、`L2-01`、`L2-02`、`L2-11`、`L2-12`、`L2-13`、`L2-16`、`L4-C03`、`L5-02`、`L5-06`、`L5-09`、`J-02`（不存在 Space/Doc 404 与回库出口）
  - 3B（Tasks，13 项）：`L4-C01`、`F-09`、`F-11`、`F-12`、`L1-04`、`L1-11`、`L2-04`、`L2-06`、`L4-C04`、`L5-03`、`L5-04`、`L5-05`、`J-03`（平板/移动触控热区补齐 `data-touch-expand`）
  - 3C（Inbox & Threads & Graph & 统一错误态，6 项）：`L2-03`、`L2-10`、`L2-15`、`L2-17`、`L4-C06`、`J-01`（全站 4 处错用「无法加载文档」拆分并接入 `<ViewLoadErrorCard>`）
- **退出标准**：`/tasks` Agenda 冷加载与切换 CLS `< 0.01`；Space 默认左 List 右正文、单 Header 且作用域不可删；Library Board 默认有内容、卡片轮廓清晰；Tasks 单击开抽屉、组底原地添加、列网格对齐；Inbox/Threads/Graph 计数与空态全部自洽。

### Wave 4 · 设置双轨收口 + 跨端对齐 + 补盲走查与全矩阵终验
- **锁定编号（5 项 + 3 项补盲）**：`F-02`、`L1-07`、`L2-07`（rail 落地）、`L2-14`、`L5-07`、`L5-08`
- **关键改动范围**：`SettingsLayout.tsx`、`registry.ts`、`SettingsRailFooter.tsx`、`SettingsModal.tsx`、`SettingsMobileHeader.tsx`、`WorkspaceSettings.tsx`、`TokensAndScopeSettings.tsx`、`AppearanceSettings.tsx`、`MarkdownMirrorPanel.tsx` + `apps/mobile`（`sync:web-dist`）/ `apps/clipper` / `apps/desktop` / `docs/`
- **终验矩阵**：全量 `check:static`、`typecheck`、`lint`、`test`、`test:e2e`（含 10 皮肤 WCAG AA 与冷加载 CLS 回归测试）+ 补测 Side Peek/Split/其余 9 页设置/Slow-4G + 重启 `:3491` 预览交付。

---

## 三、逐页面改造清单（改什么 · 原先表现 · 改完表现 · 原因与扩散核查）

### 1. 全局设计系统与 10 套皮肤（`packages/ui` + `packages/i18n`）
- **改什么**：10 皮肤 Card/Badge/导航覆写契约、`border + ring-2` 单层高亮语法、`BoardLane` 空态文字色、`--duration-fast` 时长尺度、原生 hover 触屏保护、中英文复数与术语表、横滚渐隐工具类。
- **原先表现**：默认 `inkade` 及 `linear`/`mastra`/`sketch` 卡片 0 边框+0 阴影+同底色融进画布；`linear` 皮肤下全仓 5 处 `Badge variant="default"` 白底白字完全隐形；`xp`/`win98` 正文 Badge 仅 3.04:1；`BoardLane` 空态文字 6 皮肤对比度 3.04–3.99:1；`--duration-fast` 被改成 220ms 导致弹层退场拖沓、Tooltip 变慢；全站遍布 `9 node(s)`、`15 document(s)`、`All Spaces (*)` 及「划线/高亮/批注」三词混用。
- **改完表现**：10 套皮肤下每张卡片轮廓清晰、所有权限与语义 Badge 对比度 ≥ 4.5:1；选中态统一清爽单边框；弹层“快退慢进”（入 200ms / 出 150ms）、Tooltip 150ms、触屏点击不残留放大；全站中文统一「高亮 / 批注 / 待办 / 空间 / 检查器 / 上下文包」，英文走标准单复数彻底清零 `(s)`。
- **原因与扩散**：根因是皮肤 `(0,1,0)` 半截覆写与缺少跨皮肤门禁；已扩散排查全部 10 皮肤、5 处 `Badge variant="default"`、6 处 `<Card>` 页面、5 处 `border + ring-2` 与全部 `.css` 文件，通过升级 `check:css-tokens` / `check:motion` / `check:i18n` 永久锁死。

### 2. 全局外壳：侧边栏、顶栏与命令面板 `⌘K`
- **改什么**：左上工作区菜单、左下底部栏、侧栏 `PINNED` 骨架与图标、顶栏 `SyncStatusPill`、命令面板导航命令。
- **原先表现**：左上角工作区菜单塞满 11 项 4 分区，同时出现「工作区与成员设置」与「工作区设置」两个重复项且挤切 `⌘,`；左下角只有回收站和快捷键、缺设置入口；冷加载 `PINNED` 数据到达时用滑动动画把下方 `SPACES`/`TAGS` 往下猛推 **193px** 致误触；PINNED 4 篇不同类型文档全用同一图标；顶栏右侧常驻一颗无语义 6px 淡灰圆点（像坏掉的 loading）与 Agent 绿点撞车；`⌘K` 的「Open Settings & Scoped Tokens / MCP」点完却跳去「工作区与成员」。
- **改完表现**：左上菜单对齐实测 Linear 收敛为 **6 项 3 分区**（个人偏好 / 工作区与成员 / 切换工作区 / 退出，零重复）；左下角补回「设置齿轮」直达入口；`PINNED` 预留等高骨架且数据到达瞬时渲染（**0px 位移**），每条按文档类型显示 `DocumentKindIcon`；顶栏同步在健康空闲态完全隐身（仅同步中/离线/异常时以清晰图标+语义胶囊出现）；`⌘K` 命令名与落地页 100% 一致并补齐个人偏好与语言直达命令。
- **原因与扩散**：根因是 Track A/B 设置拆轨后入口未双向闭环、数据驱动列表误套了 `GridDisclosure` 过渡动画；已扩散检查 `SidebarTagTree` 与全站 `GridDisclosure` 用法，确保数据加载场景全部取消展开动画。

### 3. 新建内容弹窗（`QuickCaptureDrawer`）
- **改什么**：右上角 `Expand（扩大）` 行为与动效、底部工具栏结构、`Create more（创建后继续）` 提交重置体验。
- **原先表现**：点 `Expand` 直接关闭弹窗跳去 `/docs/new`——在「待办」Tab 点扩大直接把任务偷换成文档草稿并丢光排期和优先级；开启「创建后继续」提交时，整个表单区做 `opacity-0 -translate-y-1` 闪烁抽搐 120ms，像页面卡顿。
- **改完表现**：严格对齐 `ego-browser` 实测 2026 Linear 体验——点 `Expand` **留在当前页面原地平滑放大弹窗**（`max-width: 640→820px` `220ms`，高度撑满视口留上下 `60px` `300ms`，`cubic-bezier(0.43, 0.07, 0.59, 0.94)`，图标切换为 `Collapse`），保留所有模式与芯片属性（文档模式在菜单内仍保留「转为完整新建页」次级项）；开启连续创建提交时弹窗稳态零闪烁，瞬间清空标题/正文并回焦标题，反馈由弹窗外左下角直达 Toast + 列表新行高亮渐隐承接。
- **原因与扩散**：根因是把“大编辑面需求”粗暴耦合到了“新建文档路由”，且用淡出动画遮盖状态重置；已扩散核查移动端 `Drawer` 形态，确保移动端全屏抽屉无需多余 Expand 按钮。

### 4. 文档阅读与写作页 + Daily 大纲页（`/docs/$docId`、`/daily`）
- **改什么**：文档 Hero 区、Tag 与行内属性表、正文高亮/双链/悬浮预览卡、右侧批注轨与内联徽标、大纲刻度条、文档 `···` 菜单、Inspector 4 Tab、表格/Artifact/演讲者备注、Daily 大纲标题与折叠。
- **原先表现**：标题上方常驻「添加图标 / 添加状态」，下方描边 Tag 拥挤；属性名输入框固定 112px 把 placeholder 截成 `statu…`；高亮激活外套一圈黑灰框，双链垫灰块硬下划线，悬浮预览卡元素堆砌且套灰框；右侧批注轨因折叠卡忽略 `ResizeObserver` 实测高度导致两张卡物理叠压、卡内叠四层圆角框、标题被隐身 hover 按钮挤碎在 88px；窄屏/开 Inspector 时内联批注徽标绝对定位直接把紧邻的 `"and"` 吃成 `.!.d`；大纲刻度条退化成标题右边 3 条悬空 2px 短横；文档 `···` 菜单平铺 14 项无分组、重复「分享」、末尾塞只读词数；Inspector 4 Tab 290px 紧绷无溢出提示；Artifact 8 控件混排且远端反代裂成碎图；演讲者备注双层套框；1024px 表格压碎代码列；Daily 首行裸露 `**` 星号且 `h1` 读屏念两遍日期。
- **改完表现**：标题上方空图标/状态仅在标题区 Hover 渐现；Tag 走去硬框柔彩底色；属性名/值按 `1:2` 弹性分配、主按钮高亮；高亮激活改同色加深底色+细底线（无黑框）、双链去灰块仅留清透底线、悬浮卡精简为纯净摘要卡；批注轨全态吃实测高度 **0 重叠**、单层外框+内部无套盒+右上角悬浮操作释放完整引文宽度；内联批注徽标改为 `inline-flex` **永不吃字**；大纲刻度改阅读列外侧垂直居中导轨+Hover 章节药丸；`···` 菜单收敛至 ≤10 项带分组标题；Inspector Tab 文案精炼防裁切；Artifact 工具栏 3 段分组+远端反代友好降级卡；演讲者备注单边框；1024px 表格优雅横向滚动；Daily 标题正确解析内联粗体/代码且 `h1` 语义干净。
- **原因与扩散**：已同步扩散检查 `ArticleReader`（剪藏/只读/公开分享）、`OutlineHoverPreviewCard`、`BacklinksPanel` 与 `mobile-editor`，确保共享的 `DocumentHoverPreviewCard` / `prose.css` / `MarginaliaHighlightCard` 一次修正全端受益。

### 5. Space Hub（`/spaces/$spaceId`）与知识库（`/library`）
- **改什么**：Space Hub 双层 Header 去重、路由级不可移除作用域、Space 默认左 List 右正文（与 Grid/Table/Board 共存）、Library 卡片/列表/表格/看板/高亮五大视图、窄屏溢出。
- **原先表现**：Space Hub 顶栏和内嵌列表各画一遍 `Research`（待办 Tab 同样双 Header）；点掉筛选芯片 `Space is Research ×` 后仍在 Research 页却倒出全库 15 篇文档；`showSplitPreview` 默认关导致点文档直接整页跳走；概览抽屉计数与页头不一致；Library Grid 卡片融成一片+32px 双倍留白+首卡默认涂灰+长 URL 硬裁；List 行零分隔线；Board 看板默认按文档没有的 `priority` 分组变 4 列 `0 docs` 全空；Table 首行跳高（CLS 0.0078）、死列 `Priority`、`Updated/Actions` 裁出屏外；高亮面 5 色点无文字、裸 `✓`、文档标题不能跳、顶栏还显 4 个无效视图按钮；390px 隐藏标题却留裸数字 `15`；20 标签末位被切一半。
- **改完表现**：Space Hub 嵌入式子视图隐藏重复 Header，顶部单行清晰；空间归属改为不可删的路由上下文，`Clear` 只清额外筛选；Space 文档 Tab **默认左 List 右直接出正文**且可一键切换 Grid/Table/Board；Library Grid 卡片轮廓分明、16px 统一内边距、长 URL 自然换行；List 增加柔和 hairline 分隔；Board 默认按 `Space → 首个 select 字段 → Updated` 分组首屏即有卡片；Table 固定行高、删死列、sticky 首列与右侧 `Open`；高亮面色点带语义提示、裸 `✓` 改 `Resolve`、标题直跳原文锚点、隐藏无效视图切换；390px 标题与计数联动隐显、`TagList` 精确计算溢出数量。
- **原因与扩散**：已扩散排查 `SpaceHubView` 的文档/待办/协同三 Tab、`LibraryListMode`/`GridMode`/`Table`/`Board`/`Highlights` 五种模式，保证统一计数口径与空态策略。

### 6. 待办中心（`/tasks`）
- **改什么**：Agenda 日程 CLS 根治、清单/看板点击行为与组底原地添加、固定列网格与勾选防横跳、看板选中边框与分桶一致性、`When` 弹层分层、筛选条渐隐与窄屏孤字。
- **原先表现**：Agenda 冷加载/切换触发 **CLS 0.3495 / 0.5052**（网格跳 +97px）且每半小时一条全宽横线；桌面端单击任务行/看板卡不开详情抽屉，只给看板卡套上脏重的 `border + ring-2` 双层黑灰框；清单右侧 `sm:opacity-0` 隐身操作列白占 140px 空洞白带，移动端每行显出空虚线方块；分组底 `+ 添加任务` 点完抢焦回最顶部「今日」输入框；右侧日期/时长列逐行左缘错位 60–280px，勾选完成还横跳 65px；List `Upcoming(2)` 与 Board `Upcoming(6)` 同名异物，拖远期任务进 Board `Upcoming` 静默改成明天；`When` 弹层 7 段 20+ 控件堆叠、`Deadline (Due)` 重复；1024px 分组筛选条隐藏 254px 芯片无提示；`*.sandbox.dev` 折成孤字 `v`。
- **改完表现**：Agenda 实测容器高度后再挂载 FullCalendar（**CLS < 0.01**），弱化半点横线；桌面端单击任务行或看板卡（避开勾选框/内联胶囊）**直接滑出右侧详情抽屉**；看板选中改干净单层高亮；分组底部 `+ 添加任务` **原地展开带该分组日期预设的内联输入行**（参考 `BoardQuickAddFooter`）；右侧元数据改固定列网格对齐、完成勾选零横跳、移除隐身死白边与移动空虚线框；统一 `TASK_BUCKETS`，看板合并列明确命名「明天及以后」且不静默篡改远期日期；`When` 弹层首层只留「计划日期 + 时间块」，其余收纳进 `More` 并去重标签、优先级中文化；筛选条溢出显示右缘渐隐；标题加 `text-wrap:pretty` 抑制孤字。
- **原因与扩散**：已同步扩散核查 `/spaces/$id?tab=tasks` 与 `/daily` 焦点任务复用点，共用同一分桶、单击详情与调度组件。

### 7. 收件箱（`/inbox`）、AI 线程（`/threads`）、知识图谱（`/graph`）与废纸篓（`/trash`）
- **改什么**：Inbox 详情布局与计数/Snooze、Threads 空态判定与 ID 脱敏、Graph 图例与开关、全站空态策略统一。
- **原先表现**：Inbox 详情右栏下方 700px 纯白空洞、`Retry` 语义模糊、3 处计数打架、Snooze 第 4 项默认填今天且无撤销、筛选时描述区微跳；Threads「Waiting on me」同屏左报“无匹配+死 Reset 按钮”、右报“尚无 AI 线程”，属性面板露出原始 `nod_*` ID，Briefings 双空态并暴露 `30 7 * * *` 原始 Cron；Graph 6 种节点颜色只给 1 个灰图例点、标签压边线、开关黑块、缺 `h1`；Trash 空态不说明保留策略。
- **改完表现**：Inbox 详情改三段式（摘要 / 明确动词动作区 / 备注与历史），统一“未读/总数”标签，Snooze 自定义日期默认留空并带 Undo Toast，描述区固定最小高防跳；Threads 接入唯一 `resolveEmptyKind`（无筛选不渲染 Reset，只展示精准状态），隐藏内部 ID，Cron 默认人类可读（`每天 07:30`）；Graph 提供可折叠「空间→颜色」图例、标准 `Switch`、标签底色避让与 `<h1>`；Trash 空态注明清理/恢复说明。
- **原因与扩散**：空态判定、计数口径与开关控件全部收口到共享原语，避免后续新视图再造新轮子。

### 8. 全站设置体系（`/settings/*` 10 页 + 个人偏好弹窗 4 Tab）
- **改什么**：个人偏好与工作区设置双向贯通、`MarkdownMirrorPanel bare` 布局、唯一工作区危险区防呆、Select 宽度防截断、移动端设置导航渐隐与响应式堆叠。
- **原先表现**：`/settings/*` 侧栏只有工作区 10 页，找不到语言/外观等个人偏好（单向孤岛）；`MARKDOWN 镜像` 因双层内边距产生顶部 34px、左缩进 40px（错位 20px）大空白；唯一工作区仍可点击红框 `Delete workspace`；rail 底部状态统计伪装成导航行；偏好弹窗左栏 3 个 Tab 与设置页 Select（`Follow skin recommendati`、`Codex · Nightly Di…`）截断；移动端设置子导航字形被齐口腰斩且无滚动提示；`TokensAndScopeSettings` `w-48` 固定触发器把描述列压成 145px。
- **改完表现**：设置侧栏顶部增加 `个人偏好` 分组与工作区 10 页双向直达；`MarkdownMirrorPanel bare` 去掉多余外层 padding/space 直接成为 `SettingsGroup` 扁平子行，左边缘与分隔线严格对齐；唯一工作区禁用 `Delete workspace` 并提示原因；弱化 rail 底部状态区视觉层级；放宽偏好左栏与设置 Select `min-w` 彻底清零截断；移动子导航加边缘渐隐（或改紧凑下拉）；`TokensAndScopeSettings` 触发器改 `w-full sm:w-48` 在窄屏垂直堆叠。
- **原因与扩散**：已连带核查其余 `bare` / 嵌入式设置面板（`DesktopModeOnboarding`、`LocalToRemoteMigrationWizard`）与全部 `<SelectTrigger className="w-*">` 调用点，统一消除双倍留白与截断。

---

## 四、验收与交付标准（Gate Checklist）

1. **静态防回潮门禁全绿**：`bun run check:static`（含升级后的 `check:css-tokens` / `check:motion` / `check:i18n`）+ `bun run typecheck` + 全量无缓存 `bun run lint`。
2. **自动化测试全绿**：`bun run test` + `bun run test:e2e`（扩展覆盖 10 皮肤 Badge/Card 对比度、空态对比度、`/tasks` Agenda 与侧栏冷加载 `CLS < 0.02`、批注零重叠零吃字、Space 作用域不可穿墙、QuickCapture 原地扩缩）。
3. **跨端同步产物一致**：重建 `web` / `mobile-editor`（`sync:web-dist` 至 `apps/mobile/assets/web-dist`）/ `clipper` / `ade-plugins`，`check:artifacts` 全绿。
4. **实机重启预览 + 目视闭环**：基于修复后分支重建并更新预览实例，逐张核对 13 张原始报错现场与 5 路新增 P0/P1 现场的 Before/After 截图，补齐 Slow-4G、Side Peek/Split 与其余 9 个设置页的遗留走查缺口。
