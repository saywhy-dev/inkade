# Inkade 全站 UI 工艺与几何一致性架构设计文档

> **状态**：v8（已完成多轮独立对抗式 Spec Review 全部 P0/P1 修订，对应外部 OpenSpec 提案 `ui-craft-system-convergence`）
> **覆盖范围**：`packages/ui`、`packages/editor`、`packages/editor-host`、`apps/web`、`apps/clipper`（并同步 `apps/mobile/assets/web-dist` 编辑器产物闭环）
> **核心目标**：以**原语单点事实源、同层皮肤令牌通道与静态/E2E 防腐蚀门禁**一次性根治全站 5 类系统性视觉与布局断裂（胶囊标尺与跨皮肤圆角断裂、滚动槽右缘错位、文档进场 CLS 跳变、Composer 行内样式劫持与面板垂直节奏失守、Clipper 并行样式漂移），严格贯彻零兼容策略与 `<= 35` 生产文件/波的受控粒度。

---

## 1. 系统性根因全景（跨 5 模块静态审计结论）

1. **胶囊标尺与皮肤令牌断裂**：9 档胶囊高度（`16–32px`）+ 3 套圆角制度；`Badge` 默认变体 `1px transparent` 缺少外框对比度，8 个 `--badge-*-border` 令牌（`neutral/red/orange/yellow/green/blue/purple/pink`）在默认与多数皮肤未消费；自定义胶囊原语硬编码 `rounded-full`/`rounded-md`/`rounded-sm`；`inkade-{badge,button,input}` utility 压死非默认皮肤 `--control-h` / `--cui-*` 密度变量。
2. **滚动槽常驻占位与裸 div 经典滚动条**：`ScrollArea` 在 `lockAxis="x"` 时隐式默认 `scrollbarGutter="stable"`（真 Grid 列 8/18/19px，空态仍占布局，偏移约 28 处窄栏与居中列）；另存 10 处原生 `[scrollbar-gutter:stable]` + `DocumentListView.tsx:190` 显式 `stable`、`BoardLane`/`Agenda` 基础 padding 不齐与嵌套双滚动、`SettingsLayout:153` 反向三元、`DocumentHistoryReviewView` 双 `<ScrollArea>`、`LibraryStudioContentPane` 表格末行遮挡、`inkade-calendar` TimePicker 偏移及 `TagChipsInput` `scrollable={false}` 丢弃 `max-h-40`。
3. **文档画布进场 CLS**：`prose.css:804-844` 宽块外扩绑定异步 `data-has-margin-rail`（`-160px` 骤缩）、`prose.css:846` 通用 `72rem` 断点在 1152–1320px 压扁 `88ch` 主列（`-192px`）、`prose.css:430` 与 `:545`（`mark[data-inkade-mark]`）双通道横向 padding 导致批注高亮重折行；缓存文档跳过 `!doc` 骨架在评论水合前以 1 列绘制，且 `useInkadeThreadBindings` 的 `keepPreviousData` 会让上一文档的 binding 污染下一文档造成 3→1 列回跳；`InkadeViewBlock` 挂载自我塌陷；`DocumentDetailSkeleton` padding 反置且遗留过期 tick 与已退役底栏。
4. **Composer 行内样式劫持与面板垂直节奏漂移**：`RichMarkdownComposer.tsx:207` 以行内 `style={{ minHeight }}` 踩死调用方 `min-h-*` 且对 `borderless` 多算 `+18px` chrome；`useComposerEditor` 不响应运行期 `editorClassName` 变更；底层 `CuDrawerBody` 无 `compact`、`CuDialogBody` 无 `padding`，6 抽屉头距漂移至 8/12/16/28px，`--_popup-header-close-clearance` 零绑定；约 30 个文件使用已弃用 `PopoverPopup.viewportClassName`；`docs/UX-DESIGN-SYSTEM.md` 圆角与 Card 契约过期。
5. **语义边界令牌缺失与 Clipper 漂移**：缺 8 个 `--{info,success,warning,destructive}-{border,subtle}` 令牌导致 25 个生产文件发明 19 种边框透明度；`apps/clipper/src/ui/styles.css` 并行维护 `.ink-badge.*`/`.ink-status.*`（16 处使用点）与固定 `block-size` 覆盖。

---

## 2. 目标架构：五大统一不变量

严格遵循 `check:css-tokens` 命名空间纪律：**L1 `--inkade-*` / `--z-*` 仅声明于 `packages/ui/src/theme/tokens.css`，皮肤与 `control-ui.css` 不得越权覆写；所有 L2 皮肤默认与覆盖处于同一 `@layer components` 层，杜绝 unlayered 规则压死 layered 皮肤。**

### 2.1 不变量 I — Micro-Pill 三档标尺与 `@layer components` L2 `--pill-radius` 通道

1. **单一高度与字号标尺（声明于 `packages/ui/src/theme/tokens.css`）**：
   - `--inkade-pill-h-compact: 1.125rem`（18px：`Badge sm`、`PropertyOptionPill`、`AdePlatformBadge sm`）
   - `--inkade-pill-h: 1.25rem`（20px：`Badge default`、`TagPill sm`、`TagList` sm 溢出项、`FilterChip xs`、`AdePlatformBadge md`、`AdeThreadChip`）
   - `--inkade-pill-h-chip: 1.5rem`（24px：`Badge lg`、`TagPill md`、`TagList` md 溢出项、`FilterChip sm`）
   - `--inkade-pill-text: 0.6875rem`（11px，compact & default 档）；`--inkade-pill-text-chip: 0.75rem`（12px，chip 档）
   - **控件边界**：`SyncStatusPill`（`h-7` = 28px）与 `ActiveAgentActivityBadge`（对齐 `h-7`）属于 `TopHeaderBar` 按钮控件梯队（`Button size="icon-sm"` = 28px），不归入元数据 Micro-Pill 标尺。
2. **全皮肤同层 L2 `--pill-radius` 通道（不改既有 `data-slot`，杜绝 unlayered 覆盖与 `@property` `0px` 初值）**：
   - 自定义胶囊原语保留各自语义 `data-slot`（`tag-pill` / `filter-chip` / `ade-platform-badge` 等，绝不改为 `data-slot="root"`），完整保留既有单测与 `check-css-tokens.ts:621` / `skin.test.tsx:779-786` 的精确选择器。
   - 在 `packages/ui/src/control-ui/control-ui-base.css` `@layer components` 声明默认回落 `:where(:root, [data-skin]) { --pill-radius: var(--radius-control); }`（严禁写在 unlayered `control-ui.css:69`），并在全部 7 套自定义/方角皮肤的 `@layer components` 中显式声明同名 L2 `--pill-radius`：`cuicui` (`9999px`)、`linear` (`9999px`)、`mastra` (`calc(var(--radius) * 1.75)`)、`sketch` (`4px`)、`xp` (`2px`)、`windows-98` (`0px`)、`rig` (`0px`)。
   - 胶囊原语绑定 `rounded-[var(--nest-radius,var(--pill-radius))]`：在 `[data-inkade-surface="embedded"]` 嵌入表面内自动消费 `--nest-radius`，在独立表面与常规卡片内消费当前皮肤的 `--pill-radius`（`FilterChip shape="rounded"` 绑定皮肤感知 `rounded-[var(--radius-control)]`）；删除 `tag-pill.tsx` 中的死类 `inkade-tinted-tag`。
3. **非透明 1px 光学边界（复活 8 个 `--badge-*-border` + primary `--primary`）**：
   - 在 `control-ui-base.css` `@layer components` 增加 `:where([data-control-family="badge"][data-slot="root"][data-variant="default"]) { --cui-badge-border-color: var(--_badge-color-border); }`（不设置 `--cui-badge-background`）。
   - `TagPill` `tinted` 使用 `token.chipBorder`、`neutral` 使用 `border-border/55`；`FilterChip` inactive neutral 保留同宽柔和边界；`task-presenters.ts` 与 `LibraryBoardColumn.tsx:228` 统一优先级徽标色源。
4. **Adapter 高度/字号唯一无歧义级联**：
   - **`Badge`（`inkade-badge.tsx`）**：在 `control-ui-base.css` `@layer components` 全局声明 3 条字面量规则（**不限定到 inkade，防止非默认皮肤 default/lg 塌陷**）：
     - `[data-inkade-size="sm"]` → `block-size: var(--cui-badge-height, var(--inkade-pill-h-compact)); min-inline-size: var(--cui-badge-height, var(--inkade-pill-h-compact)); font-size: var(--cui-badge-font-size, var(--inkade-pill-text)); padding-block: 0; padding-inline: 0.375rem;`
     - `[data-inkade-size="default"]` → `block-size: var(--cui-badge-height, var(--inkade-pill-h)); ... font-size: var(--cui-badge-font-size, var(--inkade-pill-text));`
     - `[data-inkade-size="lg"]` → `block-size: var(--cui-badge-height, var(--inkade-pill-h-chip)); ... font-size: var(--cui-badge-font-size, var(--inkade-pill-text-chip)); padding-inline: 0.5rem;`
     并在 `xp/skin.css` 与 `windows-98/skin.css` 的 `@layer components` 显式声明 `[data-skin="xp|windows-98"] :where([data-control-family="badge"][data-slot="root"][data-inkade-size="sm"]) { --cui-badge-height: 1rem; }`，保留复古皮肤 16px `sm` 徽标与所有皮肤 20/24px `default`/`lg` 高度。
   - **`Button` / `Input`（`inkade-button.tsx` / `inkade-input.tsx`）**：将 Inkade 默认响应式高度严格限定在 `[data-skin="inkade"]` 与 `:not([data-skin] *)` 的 `@layer components`（`xs`: 移动端 28px / `sm+` 24px；`sm`: 32px / 28px；`default`: 36px / 32px；`lg`: 40px / 36px；`xl`: 44px / 40px），图标按钮使用 `aspect-square` + `--cui-button-height`；`inkade-input.tsx` 将 `SIZE_MAP` 拆分为 `padding`（仅 `px-*`，供正常 `CuInput`/`InputGroup` + `data-inkade-size` 使用，彻底移出 `@layer utilities` 的 `h-*` 覆盖，使非默认皮肤 `--cui-field-height` 真正生效）与 `box`/`text`（保留在 `nativeInput` 分支 `:92-100` 保护 `Autocomplete` 高度与字号）。
5. **8 个语义状态边界令牌与 Clipper 去重**：
   - `tokens-base.css` 与 `control-ui.css` `[data-skin="inkade"]` 声明 `--{info,success,warning,destructive}-{border,subtle}`；Wave 1a 迁移 `packages/ui/src`（3 文件），Wave 1b 迁移 `apps/web/src`（22 文件）与 `apps/clipper`（删除 `.ink-badge.*`/`.ink-status.*`，迁移 16 处使用点 + `e2e/clipper-extension.spec.ts:361,364,396,661`，固定 `block-size` 改驱动 `--cui-button-height`/`--cui-field-height`，统一高光色板）。

### 2.2 不变量 II — 滚动容器 Overlay-Default、`::before` 复古轨道占位与 Scroller `viewportRef` 保活

1. **同层默认 + 双声明修复 `--cui-scroll-area-scrollbar-size`**：
   - `control-ui-base.css` `@layer components` 声明 `:where(:root, [data-skin]) { --cui-scroll-area-scrollbar-size: 0.375rem; }`；`xp-scroll.css` 与 `windows-98/skin.css` 双声明 `17px`/`16px`（皮肤根 + ScrollArea root）；`tokens.css` 声明 `--inkade-scroll-gutter: calc(var(--cui-scroll-area-scrollbar-size) + 2px);`。实测：`inkade` 8px（scrollbar 6px）、`windows-98` 18px（16px）、`xp` 19px（17px）。
2. **`ScrollArea` 默认 `"auto"` + `xp`/`windows-98` 溢出 `::before` Spacer**：
   - `inkade-scroll-area.tsx` 移除 `lockAxis === "x" ? "stable" : undefined`，缺省走 `"auto"` overlay。
   - `xp`/`windows-98` 在 `:has(> [data-slot="scrollbar"][data-orientation="vertical"][data-has-overflow-y])` 时切 2 列 Grid 并用 `::before`（不碰 `scroll-area.css:79` 的 `:focus-visible::after`）充当 col-2 in-flow 占位块（`inline-size: var(--cui-scroll-area-scrollbar-size)`）：空态 0px，溢出不遮字。
3. **10 处原生 `[scrollbar-gutter:stable]` + `DocumentListView:190` 切换 `<ScrollArea>` 并正确绑定 `viewportRef`**：
   - **`BoardLane.tsx`**：外层 `<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="board-lane-body">` 仅保 `data-slot`，`<ScrollArea className="min-h-0 flex-1" contentClassName={cn("flex flex-col gap-2 px-2.5 py-2 [&>*]:shrink-0 [&>.contents>*]:shrink-0", bodyClassName)} lockAxis="x" scrollbarGutter="auto" viewportRef={bodyRef}>` 将 `bodyRef` 绑定至真实滚区 viewport、完整保留 flex 列与 `shrink-0` 语义并让 `TasksBoardColumn` 的 `gap-1.5` 生效，header 与 footer 同步对齐 `px-2.5`（10px）；同步更新 `e2e/craft-wiring-invariants.spec.ts:52-61`（`assertLaneMetrics`）在 `[data-slot="board-lane-body"] [data-scroll-area-viewport]` 上滚动与测量。
   - **`FloatingTriggerMenu.tsx`**：外层 `data-slot="floating-trigger-scroll"` 包裹 `<ScrollArea viewportRef={scrollRef}>`，同步更新 `FloatingTriggerMenu.test.tsx:60,96,116` 与 `editor-menus-parity.test.tsx:388` 查询 `[data-slot="floating-trigger-scroll"] [data-scroll-area-viewport]`。
   - **`AgendaPlanningSidebar` + `AgendaBacklogSection`**：外层去滚动，`AgendaMiniMonth.tsx:142` 加 `shrink-0`，backlog `<ScrollArea>` 保留 `min-h-[120px] flex-1`，全栏统一 `px-2.5`（10px，匹配 `PaneHeader`）。
   - 其余 8 处原生 stable + `DocumentListView:190` 切换 `<ScrollArea>`，清零 `SettingsLayout:153`、`DocumentHistoryReviewView`、`LibraryStudioContentPane:315`、`inkade-calendar:400`、`TagChipsInput:473,486`（`scrollable={true}`）。

### 2.3 不变量 III — 零 CLS 文档画布（清除跨文档 `keepPreviousData` 污染 + 双通路 Replica Priming）

1. **移除宽块破框 + 双通道零宽 `<mark>` + 删除旧通用 `72rem` 容器查询**：
   - 删除 `prose.css:804-844` 条件宽块外扩，宽块恒与 `--doc-measure` 齐平（`width: 100%`）；
   - `prose.css:430-438`（`.inkade-prose mark, .inkade-highlight`）与 `:545-546`（`.inkade-prose mark[data-inkade-mark]`）同时设 `padding-inline: 0`，`useHighlightDomSync.ts` 改为 diff 更新；
   - **删除** `prose.css:846-881` 无 measure 限定的旧通用 `72rem` `@container` 块，仅保留 `65ch (66rem)` / `72ch (72rem)` / `88ch (82.5rem)` 三档 measure 规则。
2. **消除 `bindingsQuery` 跨文档 `keepPreviousData` 污染 + 诚实界定 Replica Priming 边界**：
   - **根治跨文档 3→1 回跳**：`useInkadeThreadBindings`（`packages/sdk/src/react/queries/collaboration.ts:69-79`）自带 `placeholderData: keepPreviousData`（且 `BaseQueryOptions` 不开放 `placeholderData`），从有 binding 的文档 A 切到无 binding 的文档 B 时会先带出 A 的旧数据导致 3→1 跳变。在 `packages/sdk/src/react/queries/collaboration.ts:76` 改为仅在无 `params.targetId`（工作区列表查询）时启用 `placeholderData: keepPreviousData`，实体定向查询不保留跨实体旧数据；同时在 `DocumentDetailView.tsx:258` 按真实 `AdeThreadBinding.target: EntityRef` 过滤 `bindingsQuery.isPlaceholderData ? EMPTY_BINDINGS : (bindingsQuery.data ?? EMPTY_BINDINGS).filter((b) => b.target.entityType === "document" && b.target.entityId === doc.id)`，并在单测与 E2E 同时断言 Doc A 的 binding 正常渲染（`data-has-margin-rail="true"`）且 Doc B 首帧绝不误亮 3 轨（`data-has-margin-rail="false"`）。
   - **Replica-First 批注与嵌入式视图 Priming 契约与诚实边界**：在 `DocumentDetailBodyContent`（覆盖冷开 `!doc` 与缓存 `doc` 双通路）的同一 150ms 本地 SQLite Replica priming 门控窗口内，同时等待 Replica-First 的 `commentsQuery` 与（仅当 `doc.contentMarkdown.includes("\`\`\`inkade-view")` 且 `workspaceDocsProp === undefined` 时）`allDocsQuery`（不阻塞于网络 `bindingsQuery`）。诚实边界：0 批注且无锚定绑定的文档保持 100% 光学居中；本地 Replica 150ms 内命中的批注与 `inkade-view` 文档在首帧正文绘制前即拿齐本地评论与 `workspaceDocs`，零 post-paint 横移（`CLS < 0.02`）；冷开且尚未缓存评论时的骨架呈中性居中态（骨架卸载替换为正文按 W3C Layout Instability API 计 `CLS = 0`）；纯 binding-only（0 评论 + 未缓存网络 binding）文档有意不在冷开阻塞等待网络延迟（已缓存 binding 从 TanStack Query 同步水合，且跨文档 A→B 3→1 泄漏已根除）；`PublicSharePage` 独立 `ArticleReader` 不在 rail priming 范围内。
   - `DocumentCanvasFrame.tsx` 应用 measure 感知阈值（`65ch: 1056` / `72ch: 1152` / `88ch: 1320` / `full: Infinity`，零 `check:knip` 死导出），`measuredWidth === 0` 判 `false`（保 SSR `null` 为 `true`），`onMarginRailFitChange` 迁至 `useLayoutEffect`。
3. **纯 `@inkade/ui` 同源骨架（零 `@inkade/editor` 导入）+ 可预测异步块高度**：
   - `DocumentDetailSkeleton`（`ViewSkeletons.tsx`）直接使用 `@inkade/ui` `.inkade-doc-canvas-grid` + `.inkade-doc-canvas-main`（带 `data-slot="document-canvas"`、`data-doc-measure`、`data-has-margin-rail`），删过期 ticks（`:179-191`）与底栏（`:194-197`），不动 `RouteContentFallback.tsx`。
   - `InkadeViewBlock`：在 `useDocumentSecondaryQueries.ts:186` `shouldEnableWorkspaceDocsList` 补充 `if (doc.contentMarkdown.includes("\`\`\`inkade-view")) return true;` 并纳入上述 `DocumentDetailBodyContent` 150ms Replica priming 门控，同时将 `InkadeViewBlock` 内容舞台区统一包裹在 `max-h-[24rem]`（384px）`<ScrollArea scrollbarGutter="auto">` 有界滚动视口内（既避免 24 行内联表撑破文章阅读流，又不让 2–3 行短表出现大片空白）。当本地 Replica 命中且行数与服务端一致时（Local-First 常规态），无论 3 行还是 24 行首帧即按真实高度渲染并在后台服务端校对期间原地叠 header `aria-busy`（零塌陷、`CLS = 0`）；同时 `useInkadeViewQuery.ts:48` 将 `loading` 初值改为 `Boolean(!embeddedSnapshot && parsed.ok && onQueryInkadeView)`，在冷开且本地 Replica 为空 `[]` 或超时（`loading && documents.length === 0`）时，渲染与满视口对齐的固定骨架（默认 `limit >= 10` 为 `h-[24rem]` = 384px，显式小 `limit < 10` 为 `h-[12rem]` = 192px），彻底消除 56px 空态闪现并保证冷开默认 `limit=24` 满视口返回（≥10 行）时 `384px → 384px` 零位移。诚实边界：冷开空本地 `[]` 下服务端返回不足满视口的极少行数（如默认 `limit=24` 仅返回 3 行），或本地部分同步与服务端行数不一致时，舞台有意贴合真实内容高度以避免短表下方大片死区，不承诺 `0px` 高度不变；`packages/editor/src/core/block-geometry.ts` 统一 `InkadeArtifactBlock`（420px 默认）、`MermaidBlock`（等高卡片壳）、`InkadeTaskBlock`、`ImageNodeView`/阅读态 `<img>` 与 `DocumentPropertiesGrid` pending 态。

### 2.4 不变量 IV — 纯 Class Composer 尺寸、单通道 Panel 节奏与防腐蚀门禁

1. **`RichMarkdownComposer` 去行内 `style={{ minHeight }}`**：删除 `RichMarkdownComposer.tsx:207` 行内 `style`，新增 `minHeightClassName`，用静态 Tailwind 字面量表映射 `minRows` `1..12`（`inline/borderless/1` → `min-h-7`），同步修复 `useComposerEditor.ts:252` 运行期 `editorClassName` 更新，全量清理 Web/Editor/Clipper 全部 JSX 调用点。
2. **Drawer / Dialog 显式 `compact`/`none` CSS + `DrawerHeader bordered` 明确双节奏 + Close Clearance**：
   - `control-ui-base.css` `@layer components` 新增 drawer/dialog `[data-padding="compact"]`（`10px 16px`）、dialog `[data-padding="none"]`（`0`）与 `[data-has-close-button="true"] { --_popup-header-close-clearance: 2.75rem; }`。
   - `DrawerPanel` / `DialogPanel` 开放 `padding?: "default" | "compact" | "none"`（`DrawerPanel` 在 `compact` 时传 `padding="none"` + `data-padding="compact"` 保 TS 安全；`DialogPanel` 解构 `padding` 仅落 `data-padding`）。
   - `DrawerHeader` 开放 `bordered?: boolean`：**无底线头**（`pb-0` + body `pt-4` → 文本底→正文顶 `16px`）；**有底线头**（`py-3` 上下对称 12px 头部条 + 1px 底线 + body `pt-4` 16px，明确由细分隔线隔开的独立 chrome 区，头文本→正文为 29px 而分隔线→正文恒为 `16px`）。显式清除 6 抽屉重复 `border-b`/`pb-*`/`py-*`/`pt-*`（含删除 `TaskDetailDrawer.tsx:447` 骨架 `pt-8` 使骨架与正文顶部内边距精确对齐标准 `DrawerPanel` `16px`，消除骨架→正文顶部跳动）及 4 处手写 `pr-7`/`pr-8`；统一 `DialogFooter` 上下对称。
3. **`PopoverPopup` 逐文件内层滚动容器审计 + 删除 `@deprecated viewportClassName`**：逐文件迁移约 30 处 `PopoverPopup` 调用点至 `density` + 内层滚动容器，删除 `PopoverPopupProps.viewportClassName`。
4. **规范文档、静态门禁与跨端产物闭环**：更新 `docs/UX-DESIGN-SYSTEM.md` 与受影响 `docs/ui-baseline/`；强化 `scripts/check-css-tokens.ts`（8 语义令牌、L1 令牌、7 皮肤 `--pill-radius` 对称性、白名单胶囊逃逸检查）；Wave 3 与 Wave 4b 均执行 `bun run prepare:mobile-editor` + `bun run verify:mobile-editor`。

---

## 3. 6-Wave 受控分波执行计划（每波严格 `<= 35` 生产文件）

| Wave | 依赖 | 生产文件数 | 核心交付 | 必跑退出门禁（完整测试矩阵） |
|---|---|---|---|---|
| **Wave 1a** `wave-1a-pill-skin-token-core` | — | ~34 | L1 pill 标尺 + `--inkade-scroll-gutter`；`@layer components` L2 `--pill-radius`（7 皮肤）+ 8 语义令牌 + `packages/ui` 3 文件语义边框；`Badge` 1px rim + 全局 3 条高度规则 + `xp`/`windows-98` 16px `sm`；`Button`/`Input` 皮肤隔离（`inkade-input` 拆 `padding` 供正常分支、`box`/`text` 仅留 `nativeInput`）；胶囊原语 `rounded-[var(--nest-radius,var(--pill-radius))]` + P0 Web 混排收敛 | `check:css-tokens`、更新 `tag-pill.test.ts` / `tag-list.test.ts` / `skin.test.tsx:763,779-786` / `e2e/first-principles-workflow.spec.ts:348` / `e2e/control-ui-acceptance.spec.ts:851-852` + 新增 `micro-pill.contract.test.ts` & `property-option-pill.test.tsx` + `Autocomplete` 高度与多皮肤 Input 高度回归 + 多皮肤 computed `--pill-radius` & Badge 高度 E2E（inkade 18/20/24，xp/win98 sm 16） |
| **Wave 1b** `wave-1b-semantic-tokens-and-clipper` | `1a` | ~33 | `apps/web` 22 文件语义边框迁移；删除 Clipper `.ink-badge.*`/`.ink-status.*`（16 处）、固定 `block-size` 改 CSS 变量、`ClipperShellHeader`/`SidePanelAdeTab` 与高光色板统一 | `check:css-tokens`、更新 `e2e/clipper-extension.spec.ts:361,364,396,661`、`apps/clipper` bundle `verify` |
| **Wave 2** `wave-2-scroll-container-alignment` | `1b` | ~22 | `@layer components` 6px 默认 + `xp`/`windows-98` 双声明 17/16px 与 `::before` 溢出 spacer；`ScrollArea` 默认 `"auto"`；10 处原生 `[scrollbar-gutter:stable]` & `DocumentListView:190` 改 `<ScrollArea>`（`BoardLane` 外层 `data-slot="board-lane-body"` + `viewportRef={bodyRef}` + `contentClassName="flex flex-col gap-2 px-2.5 py-2 [&>*]:shrink-0 [&>.contents>*]:shrink-0"` 合并 `bodyClassName`，`FloatingTriggerMenu` 外层 `data-slot="floating-trigger-scroll"` + `viewportRef={scrollRef}`）；`BoardLane`/`Agenda` 统一 10px + `AgendaMiniMonth shrink-0` + 单滚区；修 `SettingsLayout:153` / `DocumentHistoryReviewView` / `LibraryStudioContentPane:315` / `inkade-calendar:400` / `TagChipsInput scrollable={true}` | 更新 `controls-hygiene.test.ts:329`、`composites.test.tsx:417`、`AgendaPlanningSidebar.test.tsx:159-163`、`FloatingTriggerMenu.test.tsx:60,96,116`、`editor-menus-parity.test.tsx:388`、`library-views.test.tsx:556`、`document-history-review.test.tsx:408`、`e2e/craft-wiring-invariants.spec.ts:52-61,143,148`、`e2e/workspace-studio.spec.ts`；新增 `--inkade-scroll-gutter`（8/18/19px）+ `[data-slot="scrollbar"]` 实测宽度（6/16/17px）+ 600px Agenda + 60 标签滚动 + 填充态 `<= 1px` 右缘 E2E（含 `xp`/`windows-98`） |
| **Wave 3** `wave-3-zero-cls-document-canvas` | `2` | ~19 | `prose.css` 去破框 + 双通道零宽 `<mark>`（`:430` & `:545`）+ 删除旧通用 `72rem` 替换为 `65ch/72ch/88ch` 三档 `@container`；`DocumentCanvasFrame` measure 阈值 / `measuredWidth===0` / `useLayoutEffect`；`collaboration.ts:76` 对 `params.targetId` 禁用 `keepPreviousData` + `DocumentDetailView:258` 按 `b.target.entityType === "document" && b.target.entityId === doc.id` 过滤 + `DocumentDetailBodyContent` 双通路 Replica-First `commentsQuery` &（`inkade-view` 文档）`allDocsQuery` 联合 150ms priming；`shouldEnableWorkspaceDocsList` 启用 `\`\`\`inkade-view` + `useInkadeViewQuery:48` 初始 `loading` + `InkadeViewBlock` 有界 `max-h-[24rem]` `<ScrollArea>` 舞台与等高 `h-[24rem]` 默认 `limit=24` 骨架（384px→384px 零位移）；`block-geometry.ts`；纯 `@inkade/ui` `DocumentDetailSkeleton`（不动 `RouteContentFallback`）；`DocumentPropertiesGrid` pending 态 | 更新 `document-ui-craft.test.tsx:536`、验证 `PublicSharePage.test.tsx:190`、`ArticleReader.behavior.test.tsx:338`、`AuthGate.test.tsx`、`useDocumentDetailState.test.tsx`、`secondary-queries-lazy-gate.test.tsx`、`e2e/first-principles-workflow.spec.ts`；新增 `e2e/layout-shift-gates.spec.ts`（含 A(binding 确认展示)→B(无 binding) 防 3→1 回跳、缓存 doc 入口、真实 `mark[data-inkade-mark]`、冷开默认 `limit=24` 非空 `InkadeView`（含本地 Replica 命中与空本地 Replica `[]` → 服务端 24 行两条路径），`CLS < 0.02`）；`check:knip` + `prepare:mobile-editor` + `verify:mobile-editor` |
| **Wave 4a** `wave-4a-composer-and-drawer-rhythm` | `3` | ~24 | `RichMarkdownComposer` 去行内 `style` + 静态 Tailwind 行高表（1..12）+ `minHeightClassName` + `useComposerEditor` 同步 `editorClassName` + 全仓 JSX 清理；`control-ui-base.css` 补 drawer/dialog `compact`/`none` & `--_popup-header-close-clearance`；`DrawerPanel`/`DialogPanel` `padding`、`DrawerHeader bordered`、6 抽屉显式去重（含 `TaskDetailDrawer:447` 删 `pt-8` 对齐 `16px`）、删 4 处 `pr-7`/`pr-8`、`DialogFooter` 对称 | `composer.test.tsx`（零 `style` + `min-h-7`）、`controls-hygiene.test.ts`（`data-padding="compact"` / `data-bordered` / `data-has-close-button`） |
| **Wave 4b** `wave-4b-popover-density-and-guards` | `4a` | ~34 | 逐文件审计迁移约 30 处 `PopoverPopup` `viewportClassName` 至 `density` + 内层滚动容器，删除 `PopoverPopupProps.viewportClassName`；更新 `docs/UX-DESIGN-SYSTEM.md` 与受影响 `docs/ui-baseline/`；强化 `scripts/check-css-tokens.ts`（含 `--pill-radius` 7 皮肤对称与圆形白名单）；同步 `apps/mobile/assets/web-dist` | 更新 `inkade-popover.test.tsx`、`prepare:mobile-editor` + `verify:mobile-editor`、全量 `check:static`、`lint`、`typecheck`、`test`、`test:e2e` |

---

## 4. 明确非目标（Out of Scope）

1. **不全仓迁移 186 处遗留手写业务 `<div className="rounded-lg border">`**。
2. **不重构 42 处无错位/无双滚动投诉的次级裸 `overflow-y-auto` 列表**。
3. **不升级 `@ctrl-ui/react` 或修改 `patches/@ctrl-ui+react@0.15.0.patch`**。
4. **不修改 Mobile 原生 React Native 页面样式**（仅通过 `prepare:mobile-editor` 同步 `packages/editor-host/dist` → `apps/mobile/assets/web-dist`）。
5. **不改造 `PublicSharePage` 独立 `ArticleReader` 的边注接口**。
