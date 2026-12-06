# Inkade Mobile 架构设计（离线外壳 + 本地 Bundled Web 工作区 + Native Bridge）

> 移动端（`apps/mobile`）采用 **Local-First Native Shell + Bundled `@inkade/web` + Native HTTP/SQLite Bridge** 架构，严格遵守 App Store 2.5.2 / 4.7.2 合规底线（仅离线加载随二进制构建打包的静态前端资源，零远程 HTML/JS 热更新）。

---

## 1. 为什么采用「薄原生外壳 + 内嵌 `@inkade/web`」？

- **单一 UI 真相源**：`apps/web` 已具备完整 V4.0 Linear-Calm 扁平专注能力（390px 移动端抽屉与底部 5 槽居中快记 Dock、平面无阴影与单色默认预设、Today 写作画布与 Inbox 分拣控制站分离、长文阅读与 Track Changes、KaTeX/Mermaid）。移动端主工作区直接内嵌服务端 `@inkade/web`，**零 UI 双线维护成本**。
- **保留全部原生能力**：系统级能力（iOS Keychain / Android Keystore 安全凭证、秒开原生极速快记、Android `ACTION_SEND` 系统分享与 `inkade://` 深链、断网 SQLite 写队列与自动补发、`OfflineStatusBar`、原生震动反馈与断网兜底）继续由 Expo / React Native 承担；原生层视觉严格对齐 V4.0 规范（`surface="light"` + `accent="mono"` 开箱默认、`6px/8px` 紧致圆角、无嵌套卡片与平面阴影、按 Web `theme_sync` 实时同步 `surface`/`accent` 与深浅模式）。

---

## 2. 原生层 vs WebView 职责边界

| 模块 | 运行层 | 核心架构约束与交互说明 |
| :--- | :--- | :--- |
| 连接向导与凭证存储 | 原生（`app/connect.tsx`, `storage/credentials.ts`） | 校验 `/api/v1/health` 与 `whoamiScope`，Scoped Token 仅存于 Keychain / Keystore（WebView 零持明文私钥） |
| 离线内置 Web 壳与同源协议 | 原生模块 + 构建期产物同步（`modules/inkade-offline-shell/*`, `scripts/sync-web-dist.ts`） | 构建期将 `apps/web/dist` 同步打包进原生包体；iOS 通过 `WKURLSchemeHandler` 提供 `inkade-app://localhost`，Android 通过 `WebViewAssetLoader` 提供 `https://appassets.androidplatform.net`，**严格仅允许 `GET`/`HEAD` 本地静态读取** |
| 原生认证 HTTP 桥 | 原生网络层（`src/api/native-http-bridge.ts`） | 拦截 WebView `/api/v1/*` 请求，在原生层附加 Keychain Bearer Token 转发并与 Server Sync Engine 通信；驱动 6 态 `MobileFetchStatus`（`idle \| fetching \| retrying \| offline_paused \| session_expired \| revoked`） |
| 双区 `expo-sqlite` 与本地 FTS5 | 原生存储与共享适配器（`src/storage/sync-sqlite-store.ts`, `@inkade/sync-engine/sqlite-adapter`） | 基于 `expo-sqlite` 实现与浏览器对称的双物理隔离区（`replica_*` 镜像区 + `outbox_*` 待推区），并在移动端内置 SQLite FTS5 全文检索索引；`SyncEngine` 实例由 `src/api/offline-sync-controller.ts` 统一托管 |
| 主工作区（Daily / Inbox / Library / Tasks / Threads / Docs / Settings） | 内嵌 WebView（`app/web.tsx` -> Bundled `@inkade/web`） | 从本地只读静态资源加载完整工作区并消费 Native Bridge 数据与状态；同步顶部状态栏深浅主题 |
| 极速快记与系统分享 | 原生（`app/capture.tsx` + `with-android-share-intent.js`） | 点击 Web 内 `+ Quick Capture`、系统分享文本或 `inkade://capture` 直接弹出原生快记页，断网自动写入 SQLite Outbox |
| 外壳设置与安全清理 | 原生（`app/shell.tsx`, `HoldConfirmButton.tsx`） | 切换服务器、查看队列/诊断与长按 `1.5s` 清理本地镜像缓存（保留未推送 `outbox` 变更） |

---

## 2.5 离线同步与 App Store 合规补充设计

1. **零远程热更新合规**：`apps/mobile/scripts/sync-web-dist.ts` 在原生打包阶段将 `apps/web/dist` 复制进 App 包内资源目录，WebView 运行时仅通过本地只读协议加载（无远程 CDN Bundle 下载）。
2. **原生 HTTP Bridge 安全隔离**：WebView 侧请求通过原生桥转交 `native-http-bridge.ts`，敏感 Scoped Token 仅保存在原生 Keychain / Keystore；遇到 `401 TOKEN_REVOKED` 时立即清理 `replica_*` 并冻结自动拉取，遇到 `401 SESSION_EXPIRED` 则保持 `outbox` 与镜像等待重新认证恢复。
3. **跨端同核持久化与检索**：`@inkade/sync-engine/sqlite-adapter` 为移动端复用与 Web 端一致的 Pull-Push-Rebase、3-Way Merge 及自然键重定向语义，而 `sync-sqlite-store.ts` 直接以 `expo-sqlite` + 原生 FTS5 承载本地全文检索，断网即可即时检索与读写本地文档。

---

## 3. 通信契约（`packages/core/src/mobile-bridge.ts` & `apps/web/src/lib/mobile-shell.ts`）

- **Native → Web（前置注入 + 事件）**：
  - `window.__INKADE_MOBILE_SHELL__` + `localStorage["inkade:auth-token"]`（仅 `token` 模式）+ `html[data-mobile-shell="native"]`；
  - `inkade:mobile-shell-refresh`：原生快记或离线队列同步完成后无刷失效 TanStack Query；
  - `inkade:mobile-shell-navigate`：原生深链（如 `inkade://doc/<id>`）直接客户端路由跳转。
- **Web → Native（`parseMobileShellWebMessage` Zod 校验）**：
  - `ready`、`theme_sync`、`open_native_capture`、`open_shell_settings`、`sign_out`、`open_external_url`、`haptic`。

---

## 4. 安全与双端适配

- **导航同源白名单（`classifyWebViewNavigation`）**：仅同源 `http:`/`https:` 页面在壳内加载；外部链接与 `bb://` / `paseo://` / `cindy://` 通过系统 `Linking.openURL` 跳出；`javascript:` / `data:` / `file:` 协议一律拦截。
- **键盘与安全区**：WebView 外层按 `insets.top` 与 `insets.bottom` 留白并随 `theme_sync` 同步系统状态栏；Android `softwareKeyboardLayoutMode: "resize"` 下软键盘弹出时底部自动贴合键盘顶缘，无重复双底栏。
