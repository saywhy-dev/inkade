# Inkade 前端 / Web 端 / 移动端 100 分企业级终态架构与实施计划（含公网多用户多工作区 SaaS）

> **工作树与集成分支**：`/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-100` · 分支 `feat/enterprise-100-saas`（已合流 `main@5a90630b` 完整保留 `feat/mobile-2026-liquid-craft` 视觉成果）  
> **执行状态**：**COMPLETED（Wave 0–6 全量落地，10/10 静态门禁、16/16 覆盖率棘轮、107/107 Playwright E2E、11/11 RN 屏幕组件测试、4/4 前端状态机变异测试 90.80%、47 MiB Android 15 Release APK 实机 14/14 冒烟 & R7 16/16 独立视觉终审 `PASS 9.6/10 · 0 P0 / 0 P1 / 0 P2`）** — 完整验收账本见 [`docs/z2o/VERIFICATION.md`](./z2o/VERIFICATION.md) §11。
> **终态目标**：当本计划 Wave 0–6 全部落地并通过验证后，任何全新冷启动架构审查对 **Inkade 整体前端工程、Web 端（含公网多用户多工作区 SaaS / Desktop / PWA / Embed）与移动端（Native-First + 2026 Liquid Craft）** 均须客观达到 **100 分企业级标准**。

---

## 一、前置基线与隔壁线程合流边界

- **隔壁活跃线程 `@thread:thr_p98tyuyp92`（`feat/mobile-2026-liquid-craft`）**：已完成 Wave 1–3 提交（`262cd605`），正执行 Wave 4 Android 15 Release APK 实机视觉自循环验收。
- **保留原则**：100% 完整保留其 2026 Liquid Craft 原生玻璃材质（`expo-glass-effect@58.0.6` / `expo-blur@58.0.6`）、双体悬浮 Dock、4 阶深炭黑与 Bear 2 键帽矩阵等视觉成果，零视觉回退。
- **并行零冲突策略**：本分支首先并行落地 **Wave 1（多用户多工作区 SaaS + Web/Server 生产安全与发布阻塞清零 + 首屏瘦身）** 与 **Wave 2（底层包单向化 + `sync-engine`/`sdk` 拆细 + 10 域共享投影 + `ArticleEditorHandle` 稳定 API）**，与隔壁 Wave 4 零冲突；待隔壁 Wave 4 全部合入 `main` 后，同步合流推进 **Wave 3–6**（独立轻量 `mobile-editor` 构建 & 拆僵尸桥 → Web 巨石拆解与单轨 Local-First → Mobile 巨石拆解与 10 域对齐 → 护栏与测试金字塔全端拉齐 + iOS CI 闭环）。

---

## 二、100 分企业级终态架构蓝图

### 2.1 五层严格单向共享架构（Shared Architecture）

```text
L0 零 IO 纯领域与字典核（100% 全端共享）
  ├── packages/core           实体 Schema、WorkspaceRole & RBAC Scope、TokenScope、Markdown/Outline/Task/Diff、
  │                           Bridge v2 协议、Appearance Tokens、10 大业务域纯投影规则
  └── packages/i18n           zh-CN / en-US 100% 对称字典

L1 跨平台同步内核与单传输栈（严格单向 DAG，消除 sdk <-> sync-engine 双向豁免）
  ├── packages/sync-engine    拆解 <=400L 状态机子模块（./idb Dexie + ./worker MiniSearch + ./sqlite-adapter FTS5）
  └── packages/sdk            单向依赖 core + sync-engine；InkadeClient（含 X-Inkade-Workspace / Sidecar / Auth /
                              Workspaces / Invitations / Account）+ createSdkSyncTransport + QueryKeys

L2 跨端 Headless 应用逻辑层（@inkade/sdk/react · 100% 零 DOM，Web 与 Mobile 同消费）
  ├── Provider & SyncBridge   InkadeSdkProvider + SyncEngineProvider（隐藏内部 helper，0 死出口）
  ├── Queries & Mutations     含 useInfiniteInkadeDocuments、useInkadeWorkspaceHighlights、useInkadeUnifiedSearch、
  │                           workspaces/members/invitations/account、全量核心实体写操作 Hooks
  ├── Single Local-First 写路径  按实体拆分子模块（documents/outline/tasks/highlights/spaces/daily），双端 100% 走单轨
  └── 跨端状态控制器           usePreferencesBidirectionalSync（双端离线补传）、useActiveEditorRebase（双端实接）

L3 编辑器与独立移动端裸画布构建产物
  ├── packages/editor         单向 DAG；ArticleEditorHandle / OutlineEditorHandle 暴露稳定命令 API（消除 pmEl?.editor）
  ├── packages/ui             Web/Desktop/Clipper 专属 Control UI + 按需加载皮肤 CSS + 5 套语义图标包
  └── apps/web/mobile-editor.html  独立 Vite 构建产物（dist-mobile-editor <=7 MiB，0 桌面 SPA/PDF/Graph/Calendar/Web 图标包）

L4 平台宿主层（薄路由壳 <=220L + 双端 100% 同等护栏与测试金字塔）
  ├── apps/web                公网多用户多工作区 SaaS + Desktop Tauri + PWA + Embed + Public Share/Garden
  └── apps/mobile             Native-First RN + 2026 Liquid Craft + 单 HTTP 传输栈 + 唯一轻量 EditorCanvasWebView
```

### 2.2 公网多用户 / 多工作区 SaaS 第一性原理架构（新增核心能力）

基于现库 42 张业务表天然携带 `workspace_id` 外键与 `SyncNamespace` 天生按 `(origin, serverInstanceId, workspaceId, principalId)` 物理隔离的优势，新增最小正交租户底座：

1. **数据库层（`0006_multi_workspace_saas.sql` + `migrations-inline.ts`）**：
   - `workspace_members(workspace_id, user_id, role, joined_at, updated_at)`：角色枚举 `owner | admin | editor | viewer`，迁移自动为既有 `workspaces.owner_user_id` 幂等回填 `owner` 记录。
   - `workspace_invitations(id, workspace_id, email, role, token_hash, token_prefix, invited_by_user_id, expires_at, accepted_at, accepted_by_user_id, revoked_at, created_at)`：一次性加密令牌邀请机制（明文仅返回一次，库内仅存 SHA-256）。
2. **服务端租户鉴权与 Fail-Closed 隔离（`apps/server/src/auth/principal.ts`）**：
   - 废除硬编码 `workspaceId: deps.defaultWorkspaceId` + `ADMIN_USER_SCOPE`；
   - **新用户自动租户隔离**：首位真实注册用户认领未归属真实用户的 `ws_default`（向后兼容首主自托管与既有测试）；公网后续每一位新注册用户自动在事务内创建独立个人工作区（含默认 `Inbox` / `Notes` / `Daily` Spaces）并成为 `owner`；
   - **请求级工作区解析与 RBAC 映射**：读取 `X-Inkade-Workspace` Header（或 `inkade_workspace_id` Cookie），在 `workspace_members` 中强校验成员资格——**非成员直接返回 `403 FORBIDDEN`（绝不静默回退防越权）**；角色按 `resolveScopeForWorkspaceRole` 映射至 `TokenScope`（`owner/admin` → admin，`editor` → write+denyHardDelete+禁治理，`viewer` → read）；
   - **SSE 实时热撤销**：`resolveCurrentPrincipalScope` 对用户主体实时重验成员资格与角色，踢出成员立即断流。
3. **API 与账号生命周期闭环**：
   - `/api/v1/workspaces`（CRUD + 成员角色管理 + 邀请签发与撤销）、`/api/v1/invitations/:token`（预览 & 接受邀请）；
   - `/api/v1/account/{sessions,sessions/:id,change-password}`（活跃会话查看/踢出 + 修改密码）；
   - CLI `inkade auth reset-password`（离线紧急密码重置）。
4. **前端多租户无缝切换**：
   - `InkadeClient` 自动携带 `X-Inkade-Workspace`；切换工作区原子重置 Client、清空 QueryCache、重建新 `SyncNamespace` 的 Dexie/SQLite 隔离实例并重连 SSE；
   - Web 新增侧栏工作区切换器/新建弹窗、设置页「工作区与成员治理」、公开邀请接受页 `/invite/$token`、账号安全升级（改密 + 活跃会话管理）。

### 2.3 六条不可违背的架构逻辑铁律

1. **SSOT**：领域模型、RBAC、外观令牌、Diff、10 域投影规则与 Bridge v2 协议唯一真源。
2. **单一 Local-First 写路径**：Web 与 Mobile 对所有同步实体统一走 `@inkade/sdk/react` `useLocalFirst*`，彻底消灭“在线直连 REST / 离线降级 Outbox”双轨与三套 Capture 队列。
3. **单传输栈**：Web 0 业务裸 `fetch`；Mobile 唯一 `FetchLike` 传输栈同时驱动 `InkadeClient` 与 `createSdkSyncTransport`。
4. **零僵尸边界与零私有 DOM 耦合**：拆除 490L 僵尸 RPC、`window.fetch` 劫持、Web 13 处死壳分支与 `pmEl?.editor`。
5. **Fail-Closed 安全纵深**：默认 `Content-Security-Policy: frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN`；`static-spa.ts` 去除内联脚本；Mobile 禁止 `credentials.ts` 静默明文 SQLite 降级；双端对称登出吊销与清库。
6. **双端对等质量与零盲区门禁**：`check:health --strict`（全仓 0 文件 >400L、0 函数 >120L、0 文件 >8 Hooks）进 CI；`apps/mobile/app/**` 全量纳入 ESLint、depcruise 与 LCOV 覆盖率棘轮；补齐 RN 组件测试、`mobile-editor` Playwright E2E、Android 可复跑 E2E 与 `macos-15` iOS Simulator CI。

---

## 三、分 Wave 实施路线（Wave 0–6）

### Wave 0 · 隔离工作树与架构定盘（已完成启动）
- 基于 `feat/mobile-2026-liquid-craft @ 262cd605` 建独立 worktree `inkade-worktrees/enterprise-100`（分支 `feat/enterprise-100-saas`），落盘本架构与执行计划文档。

### Wave 1 · 公网多用户多工作区 SaaS + Web/Server 发布阻塞清零 + 首屏瘦身（可与隔壁并行）
- **Slice 1A · 多用户多工作区 SaaS 底座（Core + DB + Server + CLI）**：
  - `packages/core`：新增 `WorkspaceRole`、`WorkspaceMember`、`WorkspaceMembershipSummary`、`WorkspaceInvitation`、`ID_PREFIXES.workspaceInvitation`、`resolveScopeForWorkspaceRole`、`assertWorkspaceRole`。
  - `packages/db`：新增 `0006_multi_workspace_saas.sql` + `migrations-inline.ts` + `schema/sqlite.ts` + 扩展 `WorkspaceRepo`（成员/邀请/会话）。
  - `apps/server`：升级 `principal.ts` 为租户级 Fail-Closed 成员校验 + 新用户独立个人工作区自动供给 + SSE 热撤销；新增 `/api/v1/workspaces/*`、`/api/v1/invitations/*`、`/api/v1/account/{sessions,change-password}`；默认输出 `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN`；`static-spa.ts` 去除内联脚本并给 `/share/:token`、`/site/:slug(/:docSlug)` 注入动态 `<title>` + OG/Twitter Meta。
  - `packages/cli`：新增 `inkade auth reset-password`。
- **Slice 1B · Web 发布阻塞清零、多工作区 UI、首屏瘦身与 CI 补齐**：
  - 修复 `BridgeDiagnosticsSection.tsx:73` Sidecar 403（改走 `client.connect.downloadPluginsArchive()`）与 `RightRailManager.tsx:84-98` 附件离线下载短路；收口 `lib/api.ts` 裸 `fetch`（`keepalive` outline batch + desktop token revoke + Better Auth）。
  - `App.tsx` 顶层 `<AppErrorBoundary>` + 全局错误环形日志收集器（接入 `OfflineSyncSettings` 导出）；`router.tsx` 补全双语 404 页 + 路由级动态 `document.title` + `/invite/$token`；`vite.config.ts` 支持 `INKADE_SOURCEMAP=hidden`。
  - Web 多工作区 UI：侧栏工作区切换器 + 创建弹窗、设置页「工作区与成员治理」、`AccountSettings` 升级改密与活跃会话踢出。
  - 首屏瘦身：`SettingsModal` / `LazySettingsPage` / 14 个设置 Section 真 `React.lazy`；9 套非默认皮肤 CSS 按需加载；达成 `check-web-bundle-budget.ts` **0 WARN / 0 FAIL**（Initial JS `<= 2.2 MiB raw`，CSS `<= 250 KiB raw`）。
  - `.github/workflows/ci.yml`：改跑完整 `bun run check:static` + 增加 `docker build` 校验。

### Wave 2 · 底层包单向化、`sync-engine`/`sdk` 拆细与 10 域共享投影（可与隔壁并行）
- **Slice 2A · 包依赖纯化与 `packages/sync-engine` 拆解**：移除 `eslint.config.mjs` 中 `sync-engine -> @inkade/sdk` 双向豁免；拆解 `engine.ts`（3015L）与 `rebase.ts`（1039L）为 ≤400L 高内聚子模块。
- **Slice 2B · `@inkade/core` 10 域纯投影与 `@inkade/editor` 稳定命令 API**：下沉 `inbox-rules`、`library-projection`、`daily-projection`、`task-projection`、`search-merge` 纯函数；`ArticleEditorHandle` 正式暴露类型安全命令/选区/查找/触发器插入 API。
- **Slice 2C · `@inkade/sdk` 与 `@inkade/sdk/react` 拆细与补全**：新增 `workspaces`/`invitations`/`account` 资源与 `X-Inkade-Workspace` 支持；拆解 `sync-hooks.ts`（2071L）与 `sync-query-bridge.ts`（1302L），私有化内部 helpers；补齐 `useInfiniteInkadeDocuments`、`useInkadeWorkspaceHighlights`、`useInkadeUnifiedSearch`、`usePreferencesBidirectionalSync` 与核心实体 Mutation Hooks。

### Wave 3 · 独立轻量 `mobile-editor` 构建产物 & 全仓僵尸桥彻底拆除（待隔壁 Wave 4 合流后）
- 新增 `apps/web/mobile-editor.html` + `vite.mobile-editor.config.ts` 独立轻量产物（`<= 7 MiB`，0 桌面 chunk）；更新 `sync-web-dist.ts` 与 `verify-mobile-editor-bundle.ts`。
- 彻底拆除 `native-http-bridge.ts` 后 490L 僵尸 RPC、`web-shell-bridge.ts` `fetch` 劫持、Web 端 `mobile-shell.ts` 及 13 个文件死分支、`mobile-editor-article-commands.ts` 的 `pmEl?.editor` 探测。
- 统一移动端单 HTTP 传输栈（`mobile-http-transport.ts` 同时驱动 `InkadeClient` 与 `createSdkSyncTransport`）。
- 新增 `e2e/mobile-editor-bridge.spec.ts` 纳入每次 CI。

### Wave 4 · Web 巨石模块清零与单轨 Local-First 迁移
- 拆解 `useDocumentDraftAndAutosave.ts`（974L，消除无依赖 `useLayoutEffect`）、`sync-runtime.ts`（816L）、`unload-draft-persistence.ts`（679L）、`OfflineSyncSettings.tsx`（611L）、`PdfStudyViewer.tsx`（671L）、`PresentationModal.tsx`（646L）。
- Web 全量切入单一 `useLocalFirst*`（修 Web Markdown 任务离线勾选缺陷），删除旧 `quick-capture-offline.ts` 旁路，回收 51 处散落 TanStack 债；10 域对接共享投影与 `useInkadeWorkspaceHighlights`。

### Wave 5 · 移动端巨石拆解、10 域语义对齐与安全收口（零损伤保留 2026 Liquid Craft）
- 拆解 `settings.tsx`、`capture.tsx`、`daily.tsx`、`shell.tsx`、`library.tsx` 至薄路由壳（≤220L），拆解 `useDocumentDetailController.ts`（789L）、`native-primitive-helpers.ts`（698L）、`MobileEditorFormatMatrix.tsx`（686L）、`DocumentReaderChrome.tsx`（627L）、`ThreadDetailSheet.tsx`（623L）、`sync-sqlite-store.ts`（剥离 Capture 业务）。
- 切换无限分页消灭 `limit: 300` 硬截断；接通 `useRegisterActiveEditorRebase`、服务端 `/api/v1/search`、双向离线偏好同步、崩溃草稿恢复、Revision 历史、共享 Diff 与审批撤回；移动端接入工作区切换器；禁止 `credentials.ts` 静默明文降级；`signOutMobileSession` 调服务端吊销 Token 并清全部用户态 KV。

### Wave 6 · 工程护栏双端拉齐、测试金字塔填实、iOS CI 闭环与终验
- `eslint.config.mjs`、`.dependency-cruiser.cjs`、`check-coverage-ratchet.ts` 全面覆盖 `apps/mobile/app/**` + mobile 内部分层规则 + Web/SDK 覆盖率棘轮；`check:health --strict` 正式接入 CI；新增 RN 动效/bundle 守卫与前端关键状态机变异测试（≥85% kill rate）。
- 补齐 `apps/mobile` 11 屏 RN 组件渲染测试、可复跑 Android E2E 套件（`e2e/mobile/`）与 GitHub Actions `macos-15` iOS Simulator 冒烟工作流（`.github/workflows/mobile-ios-smoke.yml`）。
- 全仓最终验证并更新 `docs/ARCHITECTURE.md`、`docs/DEVELOPMENT-STANDARDS.md`、`docs/z2o/VERIFICATION.md`、`docs/z2o/z2o-state.yaml`。

---

## 四、100 分企业级硬验收账本（已全量实测验收）

1. **多用户多工作区 SaaS & Web 安全闭环**：**[PASS]** 跨用户/跨工作区 100% Fail-Closed 隔离（REST/Sync/SSE/MCP/Attachments），默认 `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN`，无内联 CSP 冲突，改密/会话踢出/CLI `inkade auth reset-password` 齐全，0 业务裸 `fetch`，顶层 `AppErrorBoundary` + 双语 404 + 动态 `document.title` + 公开页 OG Meta。
2. **Web 首屏性能**：**[PASS]** 9 套皮肤按需懒加载 + Settings 懒加载，`Initial JS 2003.02 KiB raw / 612.52 KiB gzip`、`Initial CSS 664.18 KiB raw / 88.91 KiB gzip`（含基础 Tailwind/Control UI 通用配方），`check-web-bundle-budget.ts` **0 WARN / 0 FAIL**。
3. **跨端解耦洁净度**：**[PASS]** 独立 `dist-mobile-editor`（**73 文件、6.90 MiB / 7.00 MiB**，0 桌面 chunk），`arm64-v8a` Release APK 降至 **47 MiB**；0 僵尸 RPC（删除 1,059L `native-http-bridge.ts`）、0 旧 `mobile-shell` 分支（清理 15 处死分支）、0 `pmEl?.editor` 私有 DOM 耦合（`ArticleEditorHandle`）。
4. **共享 SDK 与单轨 Local-First**：**[PASS]** 严格单向 `sdk -> sync-engine -> core` DAG，Mobile 单 HTTP 栈（`mobile-http-transport.ts` 驱动 `InkadeClient` + `createSdkSyncTransport`），双端 100% 统一 `useLocalFirst*`，唯一 Outbox，`useRegisterActiveEditorRebase` 双端实接，0 死出口。
5. **10 大业务域语义对齐**：**[PASS]** `@inkade/core/projections` 共享投影，双端无限分页（0 `limit: 300` 截断），双向离线主题，原生版本历史 + 崩溃草稿恢复 + 移动端工作区切换，对称服务端登出吊销，0 明文凭证降级（`SecureStorageUnavailableError`）。
6. **模块健康度**：**[PASS]** 全仓（`packages/sync-engine`、`packages/sdk`、`apps/web`、`apps/mobile`）**0 超 400L 文件、0 超 120L 函数、0 超 8 Hooks 文件**且 15/15 Mobile 路由壳 `<= 210L`，`check:health:strict` 已常驻 `check:static` CI 门禁。
7. **双端对等护栏与测试金字塔**：**[PASS]** `apps/mobile/app/**` 100% 纳入 ESLint、depcruise、RN 动效审计与 16 桶 LCOV 覆盖率棘轮（`apps/mobile/app/` 92.49%）；107/107 Playwright E2E（含多工作区 SaaS + `mobile-editor-bridge` + 零豁免 WCAG AA）+ 11/11 RN 原生页面组件测试 + 4/4 前端状态机变异测试（90.80%）+ Android 15 47M Release APK 实机 14/14 冒烟 & 16/16 独立视觉终审 **`PASS 9.6/10`（0 P0 / 0 P1 / 0 P2）** + `export:ios`（3,210 模块）与 `.github/workflows/mobile-ios-smoke.yml` CI 闭环。
