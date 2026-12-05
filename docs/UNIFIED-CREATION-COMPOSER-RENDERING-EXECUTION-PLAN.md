# Inkade 统一新建流、分层富文本输入底座与全站富文本渲染改造执行计划

> **文档状态**：`DESIGN_LOCKED_READY_FOR_EXECUTION`（经用户全量确认：主线 A–C + 扩展 E1–E8 + 全站渲染对称补齐 R1–R4 一次性完整设计，待确认开工分支/worktree 后按 Phase 1 → Phase 5 落地）  
> **代码实盘基线**：`main` @ `f9eb026`（已合入 `fix/live-hunt-root-causes` 全部根因修复）  
> **竞品调研依据**：`.local-research/competitor-deep-dive/`（8 款头部竞品 × `M1–M9` 全量 256 张实机截图档案）  
> **兄弟计划协同**：与 `.local-research/competitor-deep-dive/INKADE-OVERHAUL-EXECUTION-PLAN.md`（`@thread:thr_p72xtn2zwd`）严格划分模块边界与共享原语契约，零重复造轮子、零补丁式叠加。

---

## 一、核心目标与五大非妥协架构原则

本计划一次性打通 Inkade 当前最上游、最影响“写改看流转”整体质感的三条断层：**① 创作入口零阻力（废弃重表单弹窗 → 0ms 懒落库画布）**、**② 全站输入底座统一（废弃 6 处裸 `<Textarea>` → `@inkade/editor/composer`）**、**③ 全站渲染输出对称（废弃 10 处纯文本/残缺正则 → `@inkade/editor/core` 统一富文本渲染原语）**。

### 五大非妥协架构原则
1. **输入与输出 100% 同构对称（Authoring ↔ Rendering Symmetry）**：
   - 用户在任何地方能用统一语法写出来的内容（`**粗体**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``、`==高亮==`、`[链接](url)`、`[[双链]]`、`((块引用))`、`#标签`、`![图片](url)`、`- [ ] 待办`、列表、引用、表格、围栏代码块、Callout、`$公式$`），在任何展示表面（任务卡、看板卡、Daily 专注栏、AI 回答、Agent 摘要、边注评论、悬浮预览、反向链接、收件箱）都必须按同一套 Markdown AST 语义准确渲染，**彻底清零“写时富文本、看时裸符号”的割裂感**。
2. **单一事实来源 & 零新增第三方依赖**：
   - 写入内核复用 `@inkade/editor` 已有 Tiptap v3 + `@tiptap/markdown`；渲染内核复用 `@inkade/editor/core/markdown-pipeline.ts` 已有 `unified` / `remark-parse` / `remark-gfm` / `remark-math` / `remarkInkadeWikilinks` / `remarkInkadeHighlights` / `remarkInkadeCallouts` / `rehypeSafeUrlAttributes` / `react-markdown`。
   - **0 新增 npm 依赖**，天然满足 100% Permissive License 门禁与包依赖方向（`@inkade/editor` 零 `@inkade/sdk` / `apps/web` 依赖）。
3. **体验优先的动态体积预算（遵循最新 `AGENTS.md` 政策）**：
   - 不再以“死守 632 KiB 历史地板”作为阉割富文本输入、统一渲染器或空闲预热的理由；严格遵守 `scripts/check-web-bundle-budget.ts` 的「软告警基线（`[WARN]` 动态抬升）+ 硬防爆天花板（`[FAIL]` 防 PDF/Mermaid/KaTeX/Graph/Shiki 意外静态泄漏）」，并通过 `requestIdleCallback` + Workbox `CacheFirst` 实现首屏零阻塞 + 点击 0ms 瞬开。
4. **严格按「上下文守恒」决定是否使用浮层**：
   - 目的地型创作（新建文章 / 大纲 / 笔记）→ **0 弹窗，0ms 直落懒草稿画布 `/docs/new`**；
   - 过路式捕获 / 顺手建任务（`C` 键 QuickCapture、任务页顶部 `TasksQuickAddBar`）→ **保留轻浮层或行内输入，绝不把用户踢离当前页面**，但内嵌统一富文本与一键升维通道。
5. **代码/公式/配置表面严守边界，绝不误改富文本**：
   - `ArticleEditor` Markdown 源码态、`MathBlockNodeView`（LaTeX）、`InkadeViewNodeView`（视图查询）、`ScopeRulesSettings`、`ContextPackSection`、`SpaceSchemaEditor`、`BackupImportTab`、`BriefingJobDialog` 保持等宽纯文本。

---

## 二、与 `@thread:thr_p72xtn2zwd`（`INKADE-OVERHAUL-EXECUTION-PLAN.md`）的精确边界与共享契约

为确保两份计划无论是**先后执行**还是**合并统筹**都零冲突、零返工，明确以下边界：

| 共享原语 / 重叠模块 | 归属与解耦契约 |
| :--- | :--- |
| **`FloatingTriggerMenu` 双栏预览 & `DocumentHoverPreviewCard`** | `thr_p72xtn2zwd` 模块 5 沉淀在 `packages/editor/src/core/`；本计划 `@inkade/editor/composer` 与 `<InkadeInlineMarkdown>` 直接消费同一组件与 `EditorDocumentPreviewSummary`，绝不把预览逻辑写死在 `ArticleEditor` 内部 state。 |
| **`SelectionActionBar` 净空避让翻转** | `thr_p72xtn2zwd` 模块 7 重构 `computeSelectionAnchorRect` 后，`@inkade/editor/composer` 的划词精简工具条直接复用。 |
| **全栈 `Escape` 逐层消费栈（`hasActiveOverlayInDom`）** | `thr_p72xtn2zwd` 模块 9 统一 `apps/web/src/features/shell/shortcuts.ts`；本计划 `@inkade/editor/composer` 内部 `/`、`@`、`[[` 浮层统一挂 `data-inkade-ui-overlay="true"` 并在关闭时阻断冒泡，天然融入单层消费栈。 |
| **文章块拆出子文档（`onExtractBlockToDocument`）** | `thr_p72xtn2zwd` 模块 6 在 `EditorDragHandle` 落地块级拆出；本计划 E3 将其扩展到**划词选区工具条**并统一走无弹窗瞬时创建 + Undo Toast，与大纲无弹窗升维（E2）对称。 |
| **Ask SSE 阶段轨 & 上下文自动挂载** | `thr_p72xtn2zwd` 模块 1/11 负责后端阶段流与文档芯片自动挂载；本计划负责把 `AskInkadePanel` 的输入框升级为 `@inkade/editor/composer`（`inline` 档）并把 `CitedAnswerCard` 的回答渲染从“粗体正则纯文本”升级为完整 `<InkadeRichText>`！ |
| **独立大纲页 `PromoteNodeDialog` 补接** | `thr_p72xtn2zwd` 模块 6 指出 `DocumentOutlineStage.tsx` 漏接大纲升维；本计划 E2 直接把大纲升维升级为全站通用的「一键无弹窗瞬时升维 + Undo Toast」，同时覆盖 Daily 大纲与独立大纲页。 |

---

## 三、维度一：零弹窗新建流与懒落库空白画布（主线 A1–A3 + 扩展 E1–E3、E7）

### 3.1 现状实盘痛点
- 全站所有新建入口（`SidebarWorkspaceMenu.tsx:277`、`SpaceTreeView.tsx:218`、`DocumentListView.tsx:382,554,604`、`LibraryListMode.tsx:105`、`useCommandPaletteActions.tsx:447`）均被重表单弹窗 [CreateDocumentDialog.tsx](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/CreateDocumentDialog.tsx) 拦住：强迫先填标题（`min(1)`）、选 Space、选 Kind（且 `z.enum(["article", "clip"])` **压根建不了独立 `outline` 文档**）、手填 Tags、底部还放着一个 `font-mono` 纯文本 `<Textarea>` 填“初始 Markdown”。
- `InlineDocumentTitle.tsx` 其实已具备 `<h1 contentEditable>` + `Enter` 直落正文，但 `DocumentHeaderBar.tsx:334` 漏掉了 `doc.kind === "outline"` 的 `onEnterToBody`，且标题下方没有任何就地元数据栏（改 Space/加 Tag 只能专门开右栏 Inspector）。
- `packages/core/src/types/document.ts:372` 与 `packages/db/src/repositories/sqlite/document.repo.ts:306` 强制 `title.min(1)`，不允许“先正文后起名”。

### 3.2 Core / DB / Server 契约升级（A3）
1. **`packages/core/src/types/document.ts`**：
   - `createDocumentInputSchema.title` 放宽为 `z.string().trim().max(300).default("")`；
   - `updateDocumentInputSchema.title` 放宽为 `z.string().trim().max(300).optional()`（允许清空标题回退到未命名态而非报 400）；
   - 新增单一真相源辅助函数 `resolveDocumentDisplayTitle(doc: { title: string; excerpt?: string; contentText?: string }, untitledLabel: string): string`：当 `doc.title.trim()` 为空时，自动取正文首行清洗后的前 60 字符兜底；正文亦为空时返回本地化的 `untitledLabel`（DB 中仍存干净的 `""`，绝不把英文 `"Untitled"` 或中文 `"未命名"` 写死进数据库污染多语言切换）。
2. **`packages/db/src/repositories/sqlite/document.repo.ts`**：
   - `createDocument` 计算 slug 时若 `input.slug ?? input.title` 为空，自动回退 `deriveSlugSeed(parsed.plainText, docId)`（如取正文首句 slugify 或 `draft-<shortId>`），保证 `UNIQUE(workspace_id, slug)` 永远成立；
   - `updateDocument` 当空标题文档首次由用户填写正式标题且原 slug 为 `draft-*` 自动占位时，可按既有 `syncBacklinks` 策略平滑更新或保持稳定，绝不破坏已有外链。

### 3.3 0ms 懒落库空白画布状态机（`/docs/new`，A1 + A2）
1. **路由与导航入口**：
   - `apps/web/src/router.tsx` 新增独立路由 `/docs/new`，search params 支持 `{ spaceId?: SpaceId; kind?: "article" | "outline" | "clip"; templateId?: string; focus?: "title" | "body" }`；
   - 侧栏 `+`、Space 树右键 `在此新建文档`、Library `新建文档`、`⌘K` 新建文档全部直达 `/docs/new`（自动带入当前上下文 `spaceId` 与 `space.defaultKind ?? "article"`）；
   - **废弃并移除 `CreateDocumentDialog.tsx`** 及其在 `workspace-shell-store.ts` / `ShellDialogsRegistry.tsx` 中的弹窗状态（遵循 `subtract-before-you-add`，零死代码残留）。
2. **懒落库单飞生命周期（Ephemeral Lazy Draft）**：
   - **进入态（0ms，0 网络请求）**：本地构造草稿状态 `draftState = { status: "ephemeral", spaceId, kind, title: "", contentMarkdown: "", tags: [], properties: null }`，直接渲染与真实文档完全同构的 `DocumentHeaderBar` + `InlineDocumentTitle`（自动聚焦，占位本地化 `未命名`）+ `ArticleEditor`（或 `ProseMirrorOutlineEditor`）。
   - **首屏渐进起始芯片（Empty Starter Strip）**：当草稿为空（标题与正文均空）时，在正文首行下方渲染一行低噪音水平芯片：
     `空白文章` · `大纲文档` · `从模板开始` · `粘贴链接剪藏` · `导入 Markdown / PDF`
     - 点击 `空白文章` / `大纲文档`：0ms 切换当前空画布编辑引擎（彻底补齐独立 `outline` 文档新建能力！）；
     - 点击 `从模板开始`：就地弹出模板选择器，选中后渲染模板变量并触发落库；
     - 点击 `粘贴链接剪藏`：就地展开单行 URL 输入条，走既有 `clips.ingestUrl` 直接落入当前 Space；
     - 点击 `导入 Markdown / PDF`：复用既有文件导入管线；
     - **退场规则**：一旦用户键入任意 1 个字符、插入任意块或粘贴图片，起始芯片立刻淡出销毁，还原零噪音白纸。
   - **首次实质变更静默落库（Materialization）**：
     - 触发条件：标题输入首个非空字符 / 正文产生首个非空内容 / 粘贴上传文件 / 选中模板 / 修改属性或标签；
     - 执行机制：通过**单飞 Promise 锁（`materializePromiseRef`）**调用一次 `client.documents.create(...)`；创建期间继续在本地缓冲用户的后续敲击（零丢字、零卡顿），返回 `createdDoc` 后立即把缓冲增量同步进去，同时写入 `queryClient.setQueryData(inkadeQueryKeys.document(createdDoc.id), createdDoc)` 并调用路由 `navigate({ to: "/docs/$docId", params: { docId: createdDoc.id }, replace: true })`；
     - **零闪烁核心保障**：`/docs/new` 与 `/docs/$docId` 共用外层 `DocumentWorkspaceStage`（通过稳定 `editorSessionKey` 保持挂载中的 Tiptap/ProseMirror 实例不被 React 卸载重建），保证从草稿切到真实 ID 时光标位置、输入法组合态（CJK IME）与撤销栈 100% 不断裂！
     - **未写即离开**：若用户没输入任何内容就切去别的页面或关标签，直接丢弃内存态——**0 数据库写入、0 空壳文档垃圾**。
3. **补齐大纲文档标题 `Enter` 落正文**：
   - 修复 `DocumentHeaderBar.tsx:334`：`onEnterToBody` 对 `outline` 文档同样生效，按 `Enter` / `ArrowDown` 直接聚焦大纲首条节点末尾（若大纲为空则自动创建并聚焦首条空节点）。

### 3.4 标题下方「就地元数据轻条（InlineDocumentMetaStrip）」（E1）
- **位置**：紧跟 `DocumentHeaderBar.tsx` 的 `<InlineDocumentTitle>` 下方（`heroSection` 内，位于标题与正文之间），同时服务于 `/docs/new` 与 `/docs/$docId`。
- **视觉与交互设计（零噪音渐进披露）**：
  - 单行紧凑轻条（`min-h-7 text-xs text-muted-foreground`），仅包含：
    1. **Space 切换胶囊**：`<SpaceIcon /> {space.name}`，点击直接弹出轻量 Space 选择 Popover，就地移动文档归属空间（草稿态直接更新 `draftState.spaceId`，真文档态调 `onMoveSpace`）；
    2. **类型微标**（仅非默认或草稿态可点切换 `文章 / 大纲`）；
    3. **就地 `#Tags` 胶囊列 + `+ 标签` 内联输入**：点击标签跳转筛选，点 `×` 删除，点 `+` 就地键入补全或新建标签（支持 Space 已有标签联想）；
    4. **Schema 属性折叠按钮**（仅当当前 Space 定义了 `spaceSchemaFields` 或已有必填缺失时显示）：点击就地向下展开简洁 Key-Value 行内属性编辑（与右栏 Inspector 共享同一字段渲染原语，无需强迫用户打开右栏即可填完必填字段）。
- **收益**：彻底承接原 `CreateDocumentDialog` 的“选 Space / 选类型 / 打标签”全部能力，同时让已有文档的元信息编辑一步可达。

### 3.5 侧栏新建 Split Button & 双向无弹窗升维（E2 + E3 + E7）
1. **侧栏新建 Split Button（E7）**：
   - `SidebarWorkspaceMenu.tsx:277` 的新建图标改为轻量化组合触发：主点击 = 0ms 直达 `/docs/new`（覆盖 90% 场景）；旁侧极小 `▾`（或右键）展开紧凑菜单：`新建文章`、`新建大纲`、`从模板新建`、`网页剪藏`、`导入文件`。
2. **大纲节点「一键无弹窗升维文章」（E2）**：
   - 在 `DailyOutlineView.tsx` 与 `DocumentOutlineStage.tsx` 中，点击节点菜单「升维为文章」时**不再弹出 4 字段 `PromoteNodeDialog`**：
     - 直接以节点首行文本作标题、以默认目标 Space（优先用户上次升维偏好 Space → `research` → 首个活跃 Space）瞬时执行 `client.outlineNodes.promote(..., { keepLinkInNode: true })`；
     - 立刻弹出带交互的 Toast：`已升维为文章「xxx」` + **`打开文档`** + **`改 Space`** + **`撤销`**（调用后端软删/恢复原节点快照，彻底无压尝试）。
   - 原 `PromoteNodeDialog.tsx` 仅保留作为“高级选项（如按住 `Option` 点击菜单项）”或直接按需精简为轻 Popover。
3. **文章块/选区「就地拆出为子文档」（E3）**：
   - 在 `thr_p72xtn2zwd` 模块 6 的 `EditorDragHandle` 块拆出基础上，同步为 `EditorBubbleMenu`（划词/多块选区工具条）增加「拆出为关联文档」按钮；
   - 选中多段文字或若干块点击即瞬时创建新文章，原地无缝替换为 `[[新文档]]`（带 Undo 撤回单步还原原文）。

---

## 四、维度二：全站统一分层富文本输入底座（主线 B1–B5 + C1 + 扩展 E4–E6、E8）

### 4.1 架构设计：`@inkade/editor/composer`（B1）
- **新增子入口**：
  - `packages/editor/src/composer/index.ts`
  - `packages/editor/package.json` `exports` 新增 `"./composer": "./src/composer/index.ts"`
  - `eslint.config.mjs` 的 `@inkade/editor` 允许子入口列表补充 `"@inkade/editor/composer"`。
- **核心组件接口（`RichMarkdownComposer`）**：
  ```ts
  export type ComposerPreset = "composer" | "inline";

  export interface RichMarkdownComposerProps {
    readonly preset: ComposerPreset;
    readonly value: string;
    readonly onChange: (nextMarkdown: string) => void;
    readonly placeholder?: string;
    readonly autoFocus?: boolean;
    readonly readOnly?: boolean;
    readonly minHeightClassName?: string;
    readonly maxHeightClassName?: string;
    readonly submitShortcut?: "mod-enter" | "enter" | "none";
    readonly onSubmit?: (markdown: string) => void;
    readonly onCancel?: () => void;
    // 共享能力注入（全部可选，按表面按需开启）
    readonly mentionDocuments?: readonly EditorDocumentPreviewSummary[];
    readonly slashCommands?: readonly ComposerSlashCommandItem[] | "default" | "prompts" | "none";
    readonly promptTemplates?: readonly ComposerPromptTemplateItem[];
    readonly onUploadFile?: (file: File) => Promise<{ url: string; alt?: string }>;
    readonly onDetectUrl?: (url: string) => void;
    readonly onMentionedDocsChange?: (docs: readonly EditorDocumentPreviewSummary[]) => void;
    readonly onOpenWikilink?: (target: string, event?: React.MouseEvent) => void;
    readonly className?: string;
  }
  ```
- **两档预设严格分层（绝不塞重型块污染小框）**：
  | 能力项 | `preset="composer"`（QuickCapture / 任务备注） | `preset="inline"`（边注 / Agent / Ask） | `ArticleEditor`（完整长文 / 模板） |
  | :--- | :--- | :--- | :--- |
  | 实时 Markdown 排版（粗/斜/删/行内代码/链接） | ✅ | ✅ | ✅ |
  | 块级结构（H2/H3、无序/有序列表、`- [ ]` 待办、引用、代码块、分割线） | ✅ | 仅简洁列表 & 代码块 | 全量块（含表格/双栏/Toggle/Callout/Math/Mermaid/View/Artifact） |
  | `/` 斜杠唤起菜单 | ✅ 精简块集合（待办/列表/引用/代码块/分割线/图片/日期） | ✅ `/Prompt` 模板指令（如 Agent/Ask） | ✅ 完整文档级斜杠菜单 |
  | `@` / `[[` 文档双链 + 双栏预览 | ✅ 复用 `FloatingTriggerMenu` + `DocumentHoverPreviewContent` | ✅ **行内原子化 `@DocMentionNode` 芯片**（Backspace 整块删，同步回调 `onMentionedDocsChange`） | ✅ 完整双链 + 缺页即建 |
  | 智能粘贴管道（选字贴链/图片上传/Markdown 块清洗） | ✅ | ✅（图片/代码/链接） | ✅（全量含 URL 书签/剪藏） |
  | 划词格式化气泡 | ✅ 精简格式条（复用 `SelectionActionBar`） | ❌（保持极简无干扰） | ✅ 完整气泡 + AI 改写 + 划线高亮 |
  | 拖拽手柄 `⋮⋮` / Marquee 框选 / Yjs | ❌ | ❌ | ✅ |
  | `Esc` 消费契约 | 浮层挂 `data-inkade-ui-overlay="true"`，先退菜单再透出关外层弹窗 | 同左 | 同左 |

### 4.2 全站共享「智能粘贴管道（Smart Paste Pipeline）」（E4）
将当前散落在 `ArticleEditor`（`InkadeMarkdownPasteExtension`）与 `QuickCapture`（手工 `handlePaste`）的粘贴逻辑收口为 `packages/editor/src/core/smart-paste.ts` + Tiptap 扩展 `InkadeSmartPasteExtension`，全站 `ArticleEditor` 与 `RichMarkdownComposer` 100% 共享：
1. **选中文字 + 粘贴有效 HTTP/HTTPS URL** → 自动把选区包装为 `[选中文字](url)` 超链接，不覆盖选中的文字（Notion / Linear / Craft 标配）；
2. **空白处粘贴独立网页 URL** → 直接插入可点链接，同时在链接旁弹出 5 秒自动退场的无打扰微浮条：`保留纯链接` | `转为标题链接` | `剪藏为文章入库`（调用 `clips.ingestUrl`）；
3. **粘贴剪贴板图片 / 拖拽本地图片文件** → 统一调用 `onUploadFile` 上传并插入真正的所见即所得图片节点（带上传中骨架占位，不再在框里糊原始 `![uploading](...)` 字符串）；
4. **粘贴多行 Markdown / HTML / 代码块** → 复用既有 `InkadeMarkdownPasteExtension` 与安全 URL 清洗，自动转成结构化列表/标题/代码块，绝不破坏当前段落结构。

### 4.3 全仓 14 处输入表面逐一落点表（B2–B5 + C1 + E5–E6）

| # | 表面 / 文件 | 当前状态 | 本次改造具体落点 |
| :--- | :--- | :--- | :--- |
| 1 | `CreateDocumentDialog.tsx` | 弹窗 + `font-mono` `<Textarea>` | **彻底废弃删除**，入口全部直达 `/docs/new` 懒落库空白画布（A1/A2）。 |
| 2 | `QuickCaptureDrawer.tsx` & `QuickCaptureFormFields.tsx` | 裸 `<Textarea>` + 手工图片拼接 | 保留轻浮层不踢离原页；主体换 `RichMarkdownComposer(preset="composer")`；新增**关窗自动本地保草稿**（`localStorage` 按 workspace 隔离，再按 `C` 恢复并提示一键清空）、**右上角「展开为完整文档 ↗」**（一键创建并跳 `/docs/:id`）、目标升级为 `今日大纲 | 收件箱 | 指定 Space`（B2/C1/E7）。 |
| 3 | `QuickCapturePage.tsx`（桌面端独立捕获浮窗） | 独立维护的一套 `<Textarea>` | **合并复用 `QuickCaptureCore` 状态机与 `RichMarkdownComposer(preset="composer")`**，彻底消灭 Web 弹窗与桌面浮窗双份逻辑与体验割裂（B2）。 |
| 4 | `useQuickCaptureIngest.ts`（Daily 写入） | 多行内容硬塞进单条扁平 `outlineNode` | 复用并增强 `packages/core` 的 `parseMarkdownListToOutlineOps`：缩进列表/待办树通过 `client.outlineNodes.batchMutate` 还原为真正父子层级节点；多段散文则首行作节点正文、其余落 `noteMarkdown`（C1）。 |
| 5 | `TaskDetailDrawer.tsx:419`（任务详情备注） | 原生小写 `<textarea>` | 替换为 `RichMarkdownComposer(preset="composer")`（绑定 `noteMarkdown`）；底部新增**「转为关联文档」**按钮，一键把长备注抽离成文章并把 `[[新文档]]` 回链至该任务备注（B3/C1）。 |
| 6 | `MarginaliaHighlightCard.tsx:174` & `MarginaliaReplyComposer.tsx:196` | 裸 `<Textarea>` | 替换为 `RichMarkdownComposer(preset="inline")`，支持 `@` 引用工作区其他文档直喂给 Agent、行内代码、贴图与 `⌘Enter` 快捷发送（B4）。 |
| 7 | `AgentComposerPanel.tsx:527` | `<Textarea>` + 手工游标正则 `detectComposerTrigger` + 顶部外挂 Pills | 替换为 `RichMarkdownComposer(preset="inline")` + 原生行内原子化 `@DocMentionNode` 与 `/PromptTemplate`，**彻底删除脆弱的手工游标字符串替换逻辑**，支持粘贴报错日志/代码片段/截图（B4）。 |
| 8 | `AskInkadePanel.tsx:177` | 最素朴 `<Textarea>` | 替换为 `RichMarkdownComposer(preset="inline")`，获得与 `AgentComposerPanel` 同等的 `@` 指定参考文档与 `/` 快捷提问模板能力（`Enter` 发送、`Shift+Enter` 换行）（B4）。 |
| 9 | `TemplatesSettings.tsx:423` | 盲写纯 `<Textarea>` | 升级为内嵌 `ArticleEditor`（支持顶部 `所见即所得 | Markdown 源码` 双切，兼容 `{{date}}`/`{{title}}` 模板变量芯片提示）（B5）。 |
| 10 | `TasksQuickAddBar.tsx:78` | 单行 `<Input>`（已有 `p1/tomorrow/30m` 实时解析） | **保留 1 秒敲完回车连发基因**；新增 `@`/`[[` 弹出轻量文档联想关联，并支持 **`Shift+Enter` 或点击右侧折叠图标原地平滑展开迷你 `RichMarkdownComposer(preset="composer")` 备注区**，一步带富文本备注创建任务（E5）。 |
| 11 | `InboxDocumentDetail.tsx` | 右栏锁死只读 `ArticleReader` | 默认保持清爽阅读态；顶栏新增一键 `快速编辑` 切换（或双击段落原地激活内联 `ArticleEditor` 编辑剪藏/简报，自动防抖保存），底栏可展开轻量 `RichMarkdownComposer(preset="inline")` 快速追加「分拣批注」而不离开 Inbox 队列（E6）。 |
| 12 | `InkadeSpeakerNoteNodeView.tsx:55` | 裸 `<Textarea>` | 升级为极简 `RichMarkdownComposer(preset="inline")`（演示提词支持加粗重点、条目提示与链接）。 |
| 13 | 源码 / 公式 / 视图查询 / 系统配置类（8 处） | 等宽 `<Textarea>` | **严格保留等宽纯文本**：`ArticleEditor` 源码态、`MathBlockNodeView`、`InkadeViewNodeView`、`ScopeRulesSettings`、`ContextPackSection`、`SpaceSchemaEditor`、`BackupImportTab`、`BriefingJobDialog`。 |

### 4.4 空闲静默预热机制（0ms 瞬开体验，E8）
- 在 `apps/web/src/components/AppShell.tsx` 挂载完成后，利用 `requestIdleCallback`（降级 `setTimeout(1500)`）且仅在非省流量模式（`!navigator.connection?.saveData`）下静默执行：
  - `void import("@inkade/editor/composer");`
  - `void import("@inkade/editor/article");`
- 配合 `apps/web/vite.config.ts` 已配置的 Workbox `runtimeCaching: CacheFirst`（30 天本地持久化缓存），首屏 FCP/LCP **0ms 额外阻塞**，但用户首次点新建文档或按 `C` 打开 `QuickCapture` 时 chunk 已在本地缓存就绪，彻底消灭首次打开的骨架屏闪烁。

---

## 五、维度三：全站统一富文本渲染底座（解决“写时富文本、看时裸纯文本”对称断层，R1–R4）

### 5.1 全仓实盘审计：10 处“纯文本 / 残缺正则”渲染盲区
通过全仓静态扫描与逐文件源码核验，定位到以下 **10 处真实渲染断层**（升级输入底座后若不同步修补，用户在富文本输入框写的语法将全部原样裸露）：

| 编号 | 渲染位置（精确文件与行号） | 现网实现（问题实锤） | 真实用户痛点 |
| :--- | :--- | :--- | :--- |
| **R-01** | [CitedAnswerCard.tsx:61-83,235](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/agents/CitedAnswerCard.tsx#L61-L83) & [AskResultsPane.tsx:82](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/ask/AskResultsPane.tsx#L82) | 手写一行 `text.split(/(\*\*[^*\n]+\*\*)/g)` 只认粗体和 `[1]`；流式态直接 `<StreamText>` 纯文本；用户提问气泡裸字符串 | Ask AI 返回的标题、列表、代码块、表格、行内代码、链接、双链全变裸符号糊在脸上！ |
| **R-02** | [MarginaliaHighlightCard.tsx:183](file:///Users/euanguo/Documents/projects/personal/inkade/packages/editor/src/core/MarginaliaHighlightCard.tsx#L183) & [MarginaliaReplyComposer.tsx:20-39,84](file:///Users/euanguo/Documents/projects/personal/inkade/packages/editor/src/core/MarginaliaReplyComposer.tsx#L20-L39) | 18 行手写 `renderInlineCommentMarkdown` 只认 `` `code` `` 和 `**bold**` | 边注和 Agent 评论里的斜体、删除线、链接、`[[双链]]`、`@文档`、列表、代码块、图片全失效 |
| **R-03** | [DocumentOutlineSidebarPanel.tsx:101-105](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/docs/DocumentOutlineSidebarPanel.tsx#L101-L105) | 直接裸渲染 `{hl.noteMarkdown}` | 侧栏边注摘要把原始星号、反引号、Markdown 链接整串输出 |
| **R-04** | [TaskItemCard.tsx:395,491-497](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/tasks/TaskItemCard.tsx#L491-L497) | 标题 `{cleanTitle}`、子任务 `{sub.contentText \|\| sub.contentMarkdown}`、备注 `{item.node.noteText \|\| item.node.noteMarkdown}` 全为裸文本 | 任务里的 `[[双链]]`、`` `code` ``、`**加粗**`、`[PR链接](url)` 及升级后的富文本备注全被打回纯文本 |
| **R-05** | [KanbanCard.tsx:122-128](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/kanban/KanbanCard.tsx#L122-L128) | 标题与备注全部裸输出 | 看板卡片同样丢失全部 Markdown 语法与可点击双链 |
| **R-06** | [DailyFocusTasksList.tsx:125-130](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/daily/DailyFocusTasksList.tsx#L125-L130)、[DailyFocusRail.tsx:198](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/daily/DailyFocusRail.tsx#L198)、[DailyWorkspaceStrips.tsx:200](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/daily/DailyWorkspaceStrips.tsx#L200) | 全为裸文本渲染 | 同一条大纲待办，左边编辑器里渲染得好好的，右边专注栏和顶部待办条瞬间打回原形 |
| **R-07** | [InboxThreadDetail.tsx:177-181,564,581-583](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/inbox/InboxThreadDetail.tsx#L177-L181) & [InspectorActivityThreadsTab.tsx:274-277](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/docs/inspector/InspectorActivityThreadsTab.tsx#L274-L277) | 裸 `<div>{binding.lastSummary}</div>` / `<p>{b.lastSummary}</p>` | Agent 回传的结构化 Markdown 摘要（列表、代码、粗体、`[[引用]]`）全变成一坨无格式文本 |
| **R-08** | [OutlineHoverPreviewCard.tsx:67,90-96](file:///Users/euanguo/Documents/projects/personal/inkade/packages/editor/src/outline/outline-editor/OutlineHoverPreviewCard.tsx#L90-L96) | `{doc.excerpt}`、`{refNode.contentMarkdown}`、`{refNode.noteMarkdown}` 全部裸出 | 悬浮预览文档或镜像节点时直接展示原始 Markdown 源码 |
| **R-09** | [outline-live-preview.ts:19-26,395-397](file:///Users/euanguo/Documents/projects/personal/inkade/packages/editor/src/outline/outline-editor/outline-live-preview.ts#L19-L26) | 仅支持 8 条行内正则装饰；缺 `==高亮==`、`$公式$`、图片预览与多行 `outlineNote` 块级样式 | 在 `TaskDetailDrawer` 富文本备注里写的待办/列表/引用/代码块/图片回到大纲 `outlineNote` 中露出裸语法 |
| **R-10** | [typed-properties.ts:330-356](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/shell/typed-properties.ts#L330-L356) & `WikilinkNodeView:116` / `GraphPage:1065` / `InspectorRelationsTab:320` / `PublicSitePage:450` / `BacklinksPanel` | ① 多处裸出 `{doc.excerpt}` 未清洗也未渲染；② `stripMarkdownSyntax` 第 353 行 `.replace(/[*_]/g, "")` **误删代码标识符如 `foo_bar_baz` 中的下划线**！ | 摘要里要么露原始语法，要么把技术文档里的 `snake_case` 变量名全洗坏 |

### 5.2 统一双层富文本渲染架构（落于 `@inkade/editor/core`，R1–R4）

依托 `@inkade/editor/core/markdown-pipeline.ts` 已有的 unified/remark/rehype 安全管线，新增两个零业务、可复用的标准渲染原语并彻底删除全仓手写残缺正则：

#### 原语 1 · `<InkadeRichText>`（块级轻量富文本渲染器，R1）
- **路径**：`packages/editor/src/core/InkadeRichText.tsx`（从 `@inkade/editor/core` 导出）
- **核心能力**：
  - 复用 `react-markdown` + `remark-gfm` + `remarkInkadeWikilinks` + `remarkInkadeHighlights` + `remarkInkadeCallouts` + `remark-math` + `rehype-katex`（按需）+ `rehypeSafeUrlAttributes`（100% XSS 安全白名单，禁止 `javascript:`/`data:` HTML 注入）；
  - **支持紧凑排版变体**（`density: "compact" | "prose"`，专用于 AI 回答卡、边注气泡、Agent 摘要卡、任务备注展开态，绝不产生文章大字号与过宽上下边距）；
  - **原生支持行内 `[1]` 引文交互插槽**（`renderCitationMarker?: (index: number) => React.ReactNode`）与**流式输出容错预处理**（`streaming?: boolean` 时自动安全闭合未写完的 ```` ``` ```` 围栏、`**` 与 `` ` ``，实现 LLM 流式输出边打字边实时渲染成精致 Markdown，零闪烁跳动！）；
  - **支持可点击回调**：`onOpenWikilink`、`onClickTag`、`onOpenExternalLink`（内部 `/docs/:id` 与 `inkade://doc/:id` 自动路由内跳，外链安全 `noopener noreferrer`）。
- **直接替换落点**：
  - `CitedAnswerCard.tsx`（Ask AI 回答与流式回答，删除手写 `splitInlineCitationTokens` 粗体正则）& `AskResultsPane.tsx`（用户提问中的 `@文档` 与代码渲染）；
  - `MarginaliaHighlightCard.tsx` & `MarginaliaReplyComposer.tsx`（边注笔记与评论列表，**删除 `renderInlineCommentMarkdown`**）；
  - `InboxThreadDetail.tsx` & `InspectorActivityThreadsTab.tsx`（Agent `lastSummary` 完整 Markdown 渲染，支持其中 `[[文档]]` 直接点击跳转！）；
  - 卡片点击展开后的完整任务备注预览态。

#### 原语 2 · `<InkadeInlineMarkdown>`（行内 / 截断态轻渲染器，R2）
- **路径**：`packages/editor/src/core/InkadeInlineMarkdown.tsx`（从 `@inkade/editor/core` 导出）
- **核心能力**：
  - 面向高频列表行、卡片标题、2 行 `line-clamp-2` 截断摘要等**性能敏感表面**（避免每行挂载重型 `react-markdown` 树）：采用轻量、确定性、**O(N) 单遍词法扫描器**（复用 `INKADE_WIKILINK_REGEX`、`INKADE_BLOCK_REF_REGEX`、`INKADE_HIGHLIGHT_REGEX` 与 `parseWikilinkInner` 单一真相源，并正确处理词边界绝不破坏 `snake_case`！）；
  - 渲染支持：`**粗体**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``、`==高亮==`、`[链接](url)`、`[[双链]]`（带芯片样式与可选点击，若卡片本身可点击则自动 `e.stopPropagation()` 或提供 `interactive={false}` 纯视觉芯片模式）、`((块引用))`、`#标签`（支持 `hideTags` 选项避免与下方 Tag Badge 重复显示！）、`![图片](url)`（行内渲染极简图片微徽标或缩略图）；
  - 内置 `stripBlockSyntax` 预处理：自动把块级前缀（`# `、`> `、`- [ ] `、`1. `）规范展平为干净行内流，保证放在 `line-clamp-1` / `line-clamp-2` 中布局绝不撑破。
- **直接替换落点**：
  - `TaskItemCard.tsx`（任务标题、子任务、2 行截断备注 — 自动与已有 `inlineTags` 徽标去重不重复显示 `#tag`）；
  - `KanbanCard.tsx`（看板标题与备注）；
  - `DailyFocusTasksList.tsx`、`DailyFocusRail.tsx`、`DailyWorkspaceStrips.tsx`（Daily 右栏与顶条任务）；
  - `DocumentOutlineSidebarPanel.tsx`（侧栏边注列表）；
  - `DocumentHoverPreviewCard.tsx` / `OutlineHoverPreviewCard.tsx`（文档摘要与镜像节点预览）；
  - `BacklinksPanel.tsx`（反向链接节点与未链接提及片段）；
  - `GraphPage.tsx`、`InspectorRelationsTab.tsx`、`PublicSitePage.tsx` 与 Library 卡片/列表摘要（同时修复 `typed-properties.ts:330` `stripMarkdownSyntax` 误删 `snake_case` 下划线的 Bug：仅匹配词边界两侧成对的 `_text_`，绝不全局 `.replace(/[*_]/g, "")`！）。

#### 原语 3 · 大纲编辑器 `outline-live-preview.ts` 补齐语法对齐（R3）
- 在 `packages/editor/src/outline/outline-editor/outline-live-preview.ts` 中补齐与文章/Composer 对齐的装饰规则：
  - 新增 `==高亮==`（复用 `INKADE_HIGHLIGHT_REGEX`）；
  - 新增 `$行内公式$` 轻渲染标记；
  - 新增 `![alt](url)` 行内图片微缩略图 Widget 预览（失焦态在下方轻展示缩略图，聚焦该行即回显源码可改）；
  - 增强 `outlineNote` 多行展示：对以 `- ` / `- [ ] ` / `> ` 开头的副行给予清晰的视觉缩进、圆点/复选框与左竖线引用装饰，让 `TaskDetailDrawer` 富文本写的备注回到大纲里依然赏心悦目。

#### 原语 4 · 架构卫生守卫（防以后再冒出裸 `<Textarea>` 或裸 `{noteMarkdown}`，R4）
- 编写单测覆盖：
  - `InkadeRichText.test.tsx`：全量语法矩阵 + 流式未闭合围栏容错 + XSS 注入向量（`javascript:` / `<script>` / `onerror=`）100% 拦截；
  - `InkadeInlineMarkdown.test.tsx`：`snake_case` 保真 + 嵌套语法边界 + `hideTags` 去重 + 点击事件冒泡隔离 + 1000 条列表渲染性能基准（`<16ms`）；
  - `typed-properties.test.ts`：`stripMarkdownSyntax("fix foo_bar_baz and **bold**") === "fix foo_bar_baz and bold"` 回归测试。

---

## 六、分波次实施路线与全量验收门禁

### 推荐执行波次（自底向上，严格按依赖方向，零补丁）

| 波次 | 涵盖项 | 核心产物与关键文件 | 阶段可验证门槛 |
| :--- | :--- | :--- | :--- |
| **Phase 1 · 底层契约与双核基座** | A3、B1、E4、R1、R2、R3 | `packages/core/src/types/document.ts`、`packages/db/.../document.repo.ts`、`packages/core/src/template-vars.ts`、`packages/editor/src/composer/`、`packages/editor/src/core/{InkadeRichText,InkadeInlineMarkdown,smart-paste}.ts(x)`、`outline-live-preview.ts`、`eslint.config.mjs` | Core/DB 空标题单测、Composer 双向 Markdown 往返单测、RichText XSS 与流式容错单测、InlineMarkdown 性能与 `snake_case` 单测全绿 |
| **Phase 2 · 零弹窗新建流与就地元数据** | A1、A2、E1、E7（侧栏 Split） | `apps/web/src/router.tsx`（`/docs/new`）、`DocumentDraftStage` / `DocumentDetailView` 无闪烁接管、`InlineDocumentMetaStrip`、`SidebarWorkspaceMenu` Split Button、删除 `CreateDocumentDialog.tsx` | E2E 验证：侧栏/Space/Library/`⌘K` 点新建 0ms 落笔、无写离开 0 空文档、输入首字自动 `replaceState` 光标不丢、可直建 `outline`、就地改 Space/Tag |
| **Phase 3 · 全站次级输入统一替换与流式升维** | B2–B5、C1、E5、E7（QC Space） | `QuickCaptureDrawer` & `QuickCapturePage` 合并升级 + 保草稿 + 一键展开文档 + Daily 多级解析、`TaskDetailDrawer` 富文本备注 + 转文档、`Marginalia*`、`AgentComposerPanel`、`AskInkadePanel`、`TemplatesSettings`、`TasksQuickAddBar` 原地展开 | 6 处核心表达裸 `<Textarea>` 归零；`QuickCapture` 误关恢复草稿 & 展开文档 E2E PASS；`AgentComposer` `@` 行内芯片 Backspace 整块删除 PASS |
| **Phase 4 · 全站 10 处富文本渲染对称落地** | R-01 ~ R-10、R4 | `CitedAnswerCard`、`AskResultsPane`、`MarginaliaHighlightCard`、`MarginaliaReplyComposer`、`DocumentOutlineSidebarPanel`、`TaskItemCard`、`KanbanCard`、`DailyFocus*`、`InboxThreadDetail`、`InspectorActivityThreadsTab`、`OutlineHoverPreviewCard`、`BacklinksPanel`、`typed-properties.ts` | 全站 10 处实机验证：写下的加粗/代码/双链/列表/代码块/图片在所有视图正确渲染；`renderInlineCommentMarkdown` 死代码清零 |
| **Phase 5 · 心流抛光、0ms 预热与终验门禁** | E2、E3、E6、E8 | 无弹窗大纲升维 + Undo Toast、文章选区/块拆出子文档、Inbox 右栏就地微编辑与批注、`AppShell` `requestIdleCallback` 空闲预热、同步更新 `scripts/check-web-bundle-budget.ts` 软告警基线与 `docs/` | 全量 14 项自动化门禁 + 真浏览器 2x 截图验收全绿 |

### 工作区与分支建议
- 当前同仓线程 `@thread:thr_mpeqbxh3dx` 与 `@thread:thr_p72xtn2zwd` 均已处于 `idle` 状态，基线为 `main @ f9eb026`，工作树上保留有本线程刚改好的 3 个动态体积预算文件（`AGENTS.md`、`scripts/check-web-bundle-budget.ts`、`scripts/check-web-bundle-budget.test.ts`）。
- **推荐两种落地路径**：
  1. **合流统筹（推荐若想一次合并交付）**：基于 `main @ f9eb026`（先提交那 3 个动态预算文件）开独立 worktree `feat/unified-ux-overhaul`，先落 `thr_p72xtn2zwd` 共享原语层（`DocumentHoverPreviewCard` / `SelectionActionBar` / `Esc` 栈）再顺接本计划 Phase 1 → Phase 5，最后一次性全绿合并 `main`。
  2. **独立隔离落地**：先提交 3 个动态预算文件，再由本线程独立拉 worktree `feat/unified-creation-composer-rendering` 完整落地本计划 Phase 1 → Phase 5（严格按第二节共享原语接口预留扩展点，与 `thr_p72xtn2zwd` 无缝合流）。

### 全量验收门禁清单（每次落地完必须 100% 实测通过）
1. `bun run check:licenses`（0 新增非宽松许可依赖）
2. `bun run check:i18n`（`zh-CN` / `en-US` 100% 键对称、0 未用死键）
3. `bun run check:motion`（0 `transition-all`、全走 `--duration-*`）
4. `bun run check:css-tokens`（25 项 L1 令牌零污染）
5. `bun run typecheck`（全包 + `scripts` + `e2e` 0 错误）
6. `bun run lint`（0 错误，含 `@inkade/editor/composer` 依赖方向校验）
7. `bun test`（全仓既有单测 + 本次全部新增单测 100% 通过）
8. `bun run build`
9. `bun scripts/check-web-bundle-budget.ts`（动态软基线可同步更新，硬事故护栏 0 违例）
10. `@inkade/clipper` build & verify（`styles.css <= 480 KB` 不受主 Web 改造影响）
11. `bun run verify:e2e`（后端 live journeys 全绿）
12. `bun run test:e2e`（Playwright 全套 + 新增懒草稿、Composer、渲染对称、流式升维 E2E 全绿）
13. 真浏览器多视口 & 明暗双态人工/子代理视觉终审（0 P0 / 0 P1 / 0 P2）
14. 文档同步校验（更新 `docs/ARCHITECTURE.md` / `docs/UX-DESIGN-SYSTEM.md` 记录 `@inkade/editor/composer`、`<InkadeRichText>`、`<InkadeInlineMarkdown>` 与 `/docs/new` 懒落库契约）
