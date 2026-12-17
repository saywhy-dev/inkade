# Design: Inkade Web 全链路闭环、安全与基础交互基建系统性治理

## 1. 架构治理总纲

本次变更不采用“按页面逐点打补丁”的战术做法，而是围绕 10 模块只读全量审计提炼出的 12 条系统性底层根因（D1–D12），按「**安全与核心数据止血 → 共享基建柱子 → 领域全链路收口 → E2E 不变量门禁**」四层收敛：

### 1.1 已锁定的产品与架构决议（Settled Decisions）
1. **外观设置口径**：主题、表面、强调色、皮肤、图标包、壳层、排版、动效全部严格归属 **「仅本设备生效」**；从服务端 `appearanceSectionSchema` 删除被误同步的 5 个字段（`theme`/`surfaceTheme`/`accentPreset`/`uiSkinId`/`iconPack`），消除「文案写本设备、代码跨设备覆盖」的分裂。
2. **任务列表「添加待办」形态（#19）**：采用 **方案 1** — 删除 `TasksVirtualList` 内的 `GroupQuickAddRow` 重型 `<Card>` 行内表单，点击任意分组的「+ 添加待办」直接唤起带该分组预填上下文（日期、时段、当前筛选空间/项目）的 `QuickCapture` 建待办弹窗（支持「创建后继续」连录），全站创建体验 100% 统一。
3. **零兼容原则**：按 `AGENTS.md` 零兼容策略，不留旧 API/字段 shim、不留死代码（如 `agentDiffQuery`、`reviewMode`、`onTranscribeAudio`、`handleSplitOutlineBatch`、`GroupQuickAddRow`），同步更新全部调用方与测试。

---

## 2. 四层核心技术设计

### Layer 1：离线 WASM 资产、安全权限边界与核心数据模型
1. **WASM 资产定位与运行时容错（#13）**
   - `BrowserSqliteOpenOptions` 增加可结构化克隆字符串字段 `syncWasmUrl?: string` 与 `asyncWasmUrl?: string`（替代不可跨 Worker 传递的函数型 `locateSyncWasm`/`locateAsyncWasm`）。
   - `apps/web/src/lib/sync-sqlite.worker.ts` 顶部以 Vite `?url` 静态导入 `@journeyapps/wa-sqlite/dist/wa-sqlite.wasm?url` 与 `wa-sqlite-async.wasm?url`，Worker 内构造 `locateFile` 透传给 Emscripten；`sync-presenters.ts` 独立 reset Worker 共用同一入口。
   - `apps/web/vite.config.ts` dev 中间件对不存在的 `*.wasm` 与 `/prewarm-manifest.json` 显式返回 404（禁止命中 SPA `htmlFallbackMiddleware` 返回 HTML 200）。
   - `apps/web/src/lib/sw-helpers.ts` 的 `LAZY_ASSET_PATH_RE` 扩展支持 `.mjs`，修复离线 `pdf.worker.min-*.mjs` 加载失败。
   - `runtime-methods.ts` 的 `start()` 失败时回滚 `started = false` 并写入 `SyncEngineState.lastError`；`WebSyncProvider` 暴露可见降级态与在线直连回退；识别 `OpfsNamespaceLockedError` 提供恢复引导。
2. **安全越权与状态机加固**
   - Connect AI `TokenPresetSection` 初始化即按默认预设物化 `presetSpaceIds`；消费 core 的 `requiresSpaceSelection`；空空间选择 fail-closed 禁止回退 `"*"`；`useConnectAiWorkspaceState` 的 `isAdmin` 默认 `false` fail-closed。
   - `Briefing` 取消全选源空间禁止由 `length === 0` 自动改写为 `"*"`，前端阻断提交、服务端 fail-closed。
   - `PATCH /api/v1/thread-bindings/:id` 剥离 `pendingApproval`/`status`/`cancelRequestedAt`/`releasedAt`/`steeringQueue` 等状态机字段，拆为 `POST /thread-bindings/:id/retry`（同步写状态并调用 `wakeService.enqueueWake`）与 `POST /thread-bindings/:id/undo-approval`（要求 `write` 权限与审计校验）。
   - `restoreRevisionOp` 补齐 `expectedVersion` 乐观锁与 `assertNewInlineTagsAllowed` 标签 Scope 校验。
   - `realtime.ts` 的 `viewer-context` 写入标为 `mutating: false`（停止每小时 240 条审计日志写放大）；`import-hub.ts` 写入口统一经 `CommandPipeline`。
3. **版本模型与哈希口径统一（#10）**
   - 明确区分 `documents.version`（并发锁/全量变更计数）与正文快照序列：服务端 `getRevisionDiff` 支持 `fromVersion === doc.version` 或 `toVersion === doc.version` 回退当前正文，`listRevisions` 支持分页；客户端 `useHistoryReviewState` 在 `toVersion === doc.version` 缺行时合成当前版本节点而非回退空串 `""`；`useDocumentSingleFlightAutosave` 仅在正文内容实际变化时进入冲突态，避免标签/属性等纯元信息 `version+1` 阻塞自动保存。
   - 统一大文档 `baseContentSha256` 为 Markdown 内容哈希（修复 `pull/scope.ts` 写入整条 JSON 哈希导致的必然伪冲突）。
   - `sync-runtime.ts` 在冲突解决直接更新 replica 时显式发出 `document`/`revisions` 缓存失效，不受 `hasPendingOutbox()` 吞没。
4. **身份与工作区级状态注册表**
   - `user-scoped-storage.ts` 升级为注册表模式，显式纳管 `inkade:preferences:v1`、`inkade:workspace-tabs`、`inkade:desktop:markdown-mirror-config:v1`；`PreferencesServerSyncWorker` 传入真实 `principalKey`；切换工作区调用 `resetAllWorkspaceScopedClientState()` 清空 Tab/分屏；删除当前工作区先切 fallback 再失效 `whoami`。

### Layer 2：6 根 `@inkade/ui` 与编辑器高杠杆基建柱子
1. **统一 Portal 与 Overlay 边界**
   - `packages/ui/src/lib/overlay.ts` 导出 `useSkinScopeAttributes()`、`<InkadePortal>` 与 `isInsideInkadeOverlay(node)`，完整透传 `data-skin`、`data-fixed-light`、`data-icon-pack`、`data-inkade-ui-overlay="true"` 与最近 `inkade-paper-sepia`；覆盖全部 Control UI Overlay、`AgendaAnchoredPopover`、编辑器 `<EditorPortal anchor={...}>`（按锚点 scoped 取皮肤，淘汰全局单例 `#inkade-bubble-portal-root` 与 `document.querySelector("[data-skin]")`）。
   - 重排 z-index（支持 Popover 内弹出 Modal 不被遮挡）；`DrawerPanel` 拆分 `scroll="body"|"none"|"visible"` 避免误裁浮层。
2. **几何与容器表面契约**
   - 在 `tokens.css`/`control-ui.css` 定义 `--nest-radius` 并由 `Card`/`DialogPopup`/`DrawerPopup`/`PopoverPopup`/`BoardLane`/`InlineCallout` 统一消费；新增 `surface="standalone"|"embedded"` 消除全站框套框（#1/#8/#9/#10/#11/简报三层卡/空间概览/设置分组）。
   - `PaneHeader` 内层加 `h-full items-stretch`（#4）；`BoardLane` body 加 `[&>*]:shrink-0`（#22）；`MenuCheckboxItem`/`ContextMenuCheckboxItem` 改为右侧内联勾号使左侧图标严格纵轴对齐（#5）；`fullcalendar.css` 补全 `body > .inkade-fc-*` 深浅底色与文字色（#14）；`prose.css` Diff 增删色改走语义 token；`AgendaEventCard` 补 `pl-1.5`（#12）；任务列表行分离 `rounded-md` 与 `border-b`（#17）。
3. **唯一标签组件 & 统一领域选择器（D9）**
   - `TagPill` 新增内置 `onRemove` 槽位（#2/#20）；`TagChipsInput` 默认渲染带 `onRemove` 的 `TagPill`、建议走 `<InkadePortal>` 防裁切、支持 `/[,，\n\s]+/` 与 `#` 前缀多标签粘贴拆分。
   - 在 `apps/web/src/features/shell/pickers/` 基于 `EntityPickerPopover` 封装 `SpacePicker`（含 `SpaceIcon`、子空间层级、归档过滤、>5 项显式搜索/<=5 项键入即滤）、`ProjectPicker`、`MemberPicker`、`DocumentPicker`，全站替换手写 `<Select>`/`<OptionalSelect>`。
4. **统一错误收敛层**
   - `notifier.ts` 引入 `presentUserFacingError(error)` 按 `InkadeApiError.code` / 错误类别映射 i18n，禁止裸吐 `error.message`/WASM 堆栈。

### Layer 3：全站前后端断链批量清零
按 M1–M9 审计核查表，将全部确认的 ❌ 断链与 ⚠️ 半通项逐一闭合（涵盖快速新建 `docKind`/附件清理/草稿白名单、草稿 `doc_draft_*` 前置 `ensureMaterializedDoc`、`[[Doc|Alias]]` 双链、任务嵌块 `taskId` 与按需查询、批注 `bridgeSessionId` 与 `@agent` 回复覆写修复、Inspector 批量 AI 回调与关联待办、`outline_node` 反向链接、提醒删除传 `taskId`、ICS 订阅认证、Daily/Project 时区与只读闸、看板跨列统一 local-first、批量完成触发循环、收件箱非文档已读与死按钮清理、`SavedView` 完整筛选/列布局、废纸篓多实体与离线统一、移动端设置页跳工作区设置、左栏标签 Top-N 渐进披露与紧凑胶囊流）。

### Layer 4：视觉与状态不变量 E2E 门禁
把高复发视觉/交互不变量（Portal 皮肤/拖拽对比度、25+ 卡看板不压扁、激活态批注收起可逆、Portal 下拉不触发 `onBlur` 销毁表单、切工作区/账号零残留、dev `wa-sqlite.wasm` content-type 校验）固化到 Playwright E2E 与单元测试，并通过 `prepare:mobile-editor` + 全仓里程碑门禁。
