# Inkade Mobile 架构设计（Native-First Shell + Local-First SQLite Sync + Standalone Editor Canvas WebView）

> 移动端（`apps/mobile`）采用 **Native-First React Native + Local-First `expo-sqlite` SyncEngine + 独立轻量 Editor-Only WebView（`@inkade/editor-host`）** 架构，严格遵守 App Store 2.5.2 / 4.7.2 合规底线（仅离线加载随二进制构建打包的编辑器画布静态包，零远程 HTML/JS 热更新）。

---

## 1. 分层与核心职责边界

| 模块 | 运行层 / 代码真源 | 核心架构职责与双端契约 |
| :--- | :--- | :--- |
| **原生导航与五大工作台屏幕** | Expo Router 原生页面（`app/(tabs)/{daily,inbox,library,threads}.tsx`, `app/{connect,capture,tasks,search,settings,shell}.tsx`） | 全原生手势列表、卡片与底部表单，由 `@inkade/core/projections`、`@inkade/sdk/react` 单轨 Hooks 及 `@inkade/i18n` 驱动 |
| **文档列表身份 (`icon` / `docStatus`)** | `src/features/library/LibraryDocumentRow.tsx`, `library-helpers.ts` | 按需展示可选 `doc.icon`（前缀 Emoji 或映射 `@solar-icons/react-native/linear` 图标）与紧凑 `doc.docStatus` 胶囊（`draft`/`active`/`evergreen`/`archived`）；为空时保持零多余视觉噪音 |
| **整篇讨论 (`anchorKind: "document"`)** | `src/features/library/{LibraryHighlightsFeed.tsx,useMobileHighlightsFeed.ts}`, `src/editor/DocumentRelationsTabs.tsx` | 全局高亮流与文档批注页签通过 `isDocumentDiscussionHighlight` 将 `anchorKind === "document"` 条目渲染为 `document.discussionsTitle` 标签 + `noteMarkdown` 内容，杜绝空白引用框；同时 `editor-canvas-mappers.ts` 在发往编辑画布前过滤 `anchorKind === "document"` 以守住 Bridge 契约 (`quote.min(1)`) |
| **待办任务溯源 (`sourceDocId`)** | `src/features/tasks/{TaskDetailSheet.tsx,NativeTasksList.tsx}` | 当 `task.node.sourceDocId` 存在且不同于所属 `task.document.id` 时，动态解析源文档标题并渲染可跳转来源卡片（`mirrorNode.openSourceDocLabel`）回跳原文章/剪藏 |
| **无损双向偏好同步** | `src/theme/{preferences-sync-adapter.ts,preferences-sync-logic.ts,useMobilePreferencesSync.ts}` | `UserPreferences` 经 `@inkade/sdk/react` `usePreferencesBidirectionalSync` 与 KV 持久化在离线编辑与在线重连间双向收敛，无损保留 `reader.measure`、`layout.{enableWorkspaceTabs,weekStartDay,sendMessageKey}` 及扩展 `appearance.{hoverPeek,typesetPreset,motionProfile}` 字段不丢失 |
| **单职轻量正文画布 (`@inkade/editor-host`)** | `app/doc/[docId].tsx`, `src/editor/EditorCanvasWebView.tsx`, `packages/editor-host/**` | 仅承载富文本阅读与大纲/文章编辑（独立产物 `packages/editor-host/dist` 直接 sync 至 `apps/mobile/assets/web-dist`）；`mobile-editor-mappers.ts` 在 `toMobileCanvasHighlights` 中保留 `item.anchorKind ?? "quote"`，并经 `filterQuoteHighlights` 与 `syncReadModeHighlightNoteDots` 跳过 `anchorKind === "document"` 的正文高亮 mark |
| **原生认证传输与 SQLite SyncEngine** | `src/api/mobile-http-transport.ts`, `src/api/offline-sync-controller.ts`, `src/storage/{credentials.ts,sync-sqlite-store.ts}` | Scoped Token 仅存 Keychain / Keystore；双区 `expo-sqlite` (`replica_*` + `outbox_*`) + FTS5 支持完全离线读写与 Pull-Push-Rebase 同步 |

---

## 2. Web ↔ Mobile Bridge v2 与安全合规

1. **零远程热更新与离线资源同源校验**：`apps/mobile/scripts/sync-web-dist.ts` 将 `packages/editor-host/dist`（`7.00 MiB advisory / 8.50 MiB hard ceiling`、零桌面重 chunk，见 `apps/mobile/scripts/mobile-editor-bundle-contract.ts`）复制进 App 包体资源目录；`EditorCanvasWebView.tsx` 与 `packages/editor-host/src/bridge-contract.ts` 通过 `packages/core/src/mobile-bridge.ts`（`parseMobileHostMessage` / 同源 `event.origin` 与无条件 `sessionToken` 校验）双向通信。
2. **钩子依赖与输入法稳定**：`packages/editor-host/**` 遵守 `inkade-arch/no-inline-debounce-callback` 与固定 Hook 依赖契约，`MobileEditorCanvasPage.tsx` 使用稳定的 `useMemo(() => filterQuoteHighlights(highlights), [highlights])` 传参给 `ArticleReader` / `ArticleEditor`，确保中文 IME 与高亮装饰同步零闪烁。
3. **跨端同步开发与校验铁律**：凡改动共享契约、`packages/editor`、样式或 `packages/editor-host/**`，需同步校验 Web 与 Mobile 单元测试、静态门禁及 `bun run prepare:mobile-editor` / `verify:mobile-editor` 资产一致性（由 `bun run check:artifacts` 校验 SHA-256 100% 匹配）。
