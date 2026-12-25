# Inkade Mobile 零服务端首屏闭环 + Android 原地待办小组件 V2 + Desktop 托盘速览施工主计划（可执行终版）

> **权威口径**：本文档为 Inkade 移动端零服务端离线优先闭环（`local_only` 四大 Tab 全打通、诚实同步状态灯、离线 ZIP 导入导出、首绑非空无损合并）、Android 原地可勾待办与一键闪记小组件 V2、以及 Desktop Tauri 菜单栏托盘待办速览 Popover 的**唯一权威可执行施工计划**。
> **核验基线**：基于 `dev @ 95ae3c973`（已同步复核至最新 `dev @ bb7b64997`）完成双盲架构设计、底层原生安全/并发排雷与独立只读交叉终审；待内存优化 Phase 3 合流后按需刷新行号偏移即可直接启动施工。
> **零重造轮子与零越界承诺**：100% 复用仓库已落地的 `LocalVaultAdapter`、`@inkade/migration-core`、Expo 原生插件骨架与 Tauri Sidecar/WebSync 体系；**0 Drizzle SQL 变更、0 Sync V4 协议变更、0 新增第三方 npm/Cargo/Gradle 依赖、0 触碰 Tier G1/G2 受保护路径、严守 `apps/mobile/app/** <= 220L`**。
> **关联文档**：继承 [AGENTS.md](../AGENTS.md)、[apps/mobile/AGENTS.md](../apps/mobile/AGENTS.md) 与 [MOBILE-ARCHITECTURE.md](./MOBILE-ARCHITECTURE.md)；Web/Editor/Library/Calendar 体验打磨专项见姊妹计划 [INKADE-V1.1-UX-POLISH-PLAN.md](./INKADE-V1.1-UX-POLISH-PLAN.md)。

---

## 一、基线摸底、跨计划去重边界与 16 项源码实锤缺口

### 1.1 基线重要纠偏（切忌推倒重来）

经逐行核验 `dev @ 95ae3c973` 源码，**移动端零服务端首启与小组件并非从零建设**：
- `apps/mobile/src/shell/local-vault-flag.ts:10` 已默认启用 `MOBILE_LOCAL_VAULT_ENABLED = true`；无凭据冷启已由 `bootstrap-logic.ts:206-216` 自动创建/复用 `local_vault_<ulid>` 并直达 `/(tabs)/daily`（不阻断跳转 `/connect`）。
- `apps/mobile/src/storage/local-vault-adapter.ts` 已实现 `WorkspaceDataAdapter` 9 大子面（`documents`/`tasks`/`projects`/`spaces`/`outlineNodes`/`daily`/`savedViews`/`tags`/`links`/`searchEnriched`），`first-bind-migration-adapter.ts` 已接入 `@inkade/migration-core` 6 阶段可断点续传引擎，`with-android-app-widget.js` 与 `with-ios-share-and-widgets.js` 已挂载 V1 小组件骨架并通过 `verify:native-plugins` / `verify:android-security`。
- **真正的工程目标**：不是重写 `LocalVaultAdapter` 或引入第三方 Widget 库，而是**定点清除 `local_only` 下绕过 Adapter 的断链页面与假状态灯、将 Android 小组件从「强拉主 App」升级为「零 SQLite 直写锁冲突的原地静默勾选 V2」、以及在 Desktop Tauri 交付零沙盒冲突的跨平台托盘待办 Popover**。

### 1.2 与《v1.1 产品口碑与跨端体验打磨主计划》的唯一归属边界

| 边界项 | 本计划唯一负责（100% 归口） | 归属姊妹计划 [INKADE-V1.1-UX-POLISH-PLAN.md](./INKADE-V1.1-UX-POLISH-PLAN.md)（本计划禁碰） |
| :--- | :--- | :--- |
| **口碑 P0-2 全项** | Mobile `local_only` 全链路闭环、数据可携带（ZIP 外发+导入）、首绑 `merge_existing` 解锁、Android AppWidget V2、iOS/Widget 隐私与竞态加固、Desktop Tauri 托盘 Popover 与快记 Task 模式 | 仅保留引用指针，零重复排工 |
| **口碑 P1-4 同步状态灯** | **Mobile 全端同步/离线状态诚实化**：`TabsStatusBanners.tsx`、`SyncHealthContent.tsx`、`SettingsHubContent.tsx`、`OfflineStatusBar.tsx`、`CaptureComposerBody.tsx`、`SearchResultsBody.tsx`、`daily-helpers.ts`（清零 `local_only` 假绿点/假离线横幅、在线待传误绿与 3 处 `CloudOffIcon`） | **Web 端 `SyncStatusPill`**：`apps/web/src/features/sync/{SyncStatusPill.tsx,sync-presenters.ts}` 与 `locales/*/sync.ts` |
| **移动端其余局部文件** | 仅改 `src/{store,providers,api,storage,capture}/**`、`src/features/{daily,inbox,tasks,connect,settings}/**`、`src/editor/{useDocumentQueriesAndSync.ts,DocumentSheets*.tsx}`、`plugins/**`、`modules/inkade-offline-shell/**` | `src/features/library/{library-helpers.ts,LibraryDocumentRow.tsx}`、`src/editor/DocumentTriggerSheet.tsx`、`src/shell/{FloatingCapsuleTabBar.tsx,floating-tab-bar-motion.ts}`、`src/theme/token-palettes.ts`、`modules/inkade-glass/**` |

---

### 1.3 经源码 100% 实证的 16 项真实缺口总表（`dev @ 95ae3c973`）

#### A. Mobile 零服务端（`local_only`）、同步状态灯与首绑迁移（10 项）

| 编号 | 级别 | 精确文件与行号 | 源码实证问题与用户可感知后果 |
| :--- | :---: | :--- | :--- |
| **G-M0** | **P0** | `apps/mobile/src/store/app-store.ts:279-300` | **异常态误清本地库陷阱**：`setConnectionError` 在 `!prev.sessionExpired` 时无条件写入 `sessionMode: null` 与 `activeLocalVaultId: null`；一旦任何路径误触连接错误回调，处于 `local_only` 的用户会被直接踢回 `/connect`。 |
| **G-M1** | **P0** | `apps/mobile/src/features/daily/DailyFocusTasksCard.tsx:180,255-261` | **首屏「今日聚焦任务」绕过 `WorkspaceDataAdapter`**：无条件调用 `useInfiniteMobileTasks()` + `useInkadeWorkflowStates()`（因 `local_only` 下 `syncCtx.engine === null` 落入 `disconnectedFetch` 失败），勾选直调 `useLocalFirstTaskMutations()`，导致首屏今日待办在 `local_only` 下恒空且无法勾选。 |
| **G-M2** | **P0** | `apps/mobile/src/features/inbox/{useInboxTabState.ts:95-108,182-189,useMobileInboxActions.ts:122}`、`TabsStatusBanners.tsx:50` | **Inbox 标签页在 `local_only` 下彻底空屏且只读**：`spacesQuery`/`docsQuery` 硬编码 `enabled: isConnected`（`local_only` 时 `connection.status === "unconfigured"` 为 `false`），`isOperatorReadOnly = !isConnected \|\| ...` 恒为 `true`，导致闪记入库后 Inbox 恒空、底栏角标恒 0、无法归档/移动/推迟/删除。 |
| **G-M3** | **P0** | `apps/mobile/src/features/tasks/agenda/MobileAgendaView.tsx:69-107`、`TaskDetailSubtasksSection.tsx:196-206` | **Tasks 日程视图与子任务在 `local_only` 下断链**：`MobileAgendaView` 5 个核心查询硬编码 `enabled: isConnected`，切到 Agenda / Unscheduled 全空且不可新建；`TaskDetailSubtasksSection` 未接 `adapter.tasks.listSubtasks` 与 `adapter.tasks.{create,complete}`。 |
| **G-M4** | **P1** | `TabsStatusBanners.tsx:100-108,252-262`、`SyncHealthContent.tsx:115-134,419-540`、`OfflineStatusBar.tsx:2,27`、`CaptureComposerBody.tsx:3,352`、`SearchResultsBody.tsx:4,110`、`DailyResurfacingStrip.tsx:147` | **同步状态灯失真（P1-4 Mobile 收口）+ 废请求**：① `local_only` 联网态无条件渲染绿色成功点 `tabs-sync-healthy-dot`（制造已上云假象且 `pointerEvents="none"` 不可点），飞行模式反弹出警告色 `tabs-offline-banner`；② `SyncHealthContent` 在**已连接在线且 `effectivePending > 0` 但 `phase === "idle"`** 时 fallthrough 误亮绿字 `syncStateHealthyTitle`，且在 `local_only` 下仍渲染远程同步遥测与 `/settings/conflicts` 入口；③ 3 个组件仍残留 `CloudOffIcon`；④ `DailyResurfacingStrip` 仅判 `isOnline` 向 `inkade.disconnected.invalid` 发无效请求。 |
| **G-M5** | **P1** | `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:464-488` | **本地 SQLite 打开失败静默白屏**：`createLocalSession` 异步打开失败仅打 `console.warn`，无错误状态与重试/逃生导出 UI，`workspaceDataAdapter` 永久保持 `null` 致全 App 静默空数据。 |
| **G-M6** | **P1** | `apps/mobile/src/editor/{useDocumentQueriesAndSync.ts:294-297,DocumentSheetsHost.tsx:155,192,218,DocumentSheets.tsx:128-149}` | **编辑器远程面板在 `local_only` 漏拦报错**：`preferencesQuery` 在 `local_only` 禁用导致 `showAiShortcuts` 回退默认 `true`，点击划词 AI 打开 `DocumentAiAdeSheet` 直调 disconnected `client.ai.rewriteStream`/`askStream` 抛错；`DocumentMoreSheet` 未拦截/引导 `Revisions`，点开呈现空历史。 |
| **G-M7** | **P1** | `local-vault-session.ts`、`DailyTabScrollContent.tsx`、`ConnectFirstBindPanel.tsx`、`SettingsHubContent.tsx:748-768`、`local-vault-flag.ts:25-41` | **首装引导、7/7 守卫与退出闭环缺口**：① `spc_local_inbox` 仅首次写入懒建，冷启首帧空间列表为空且无轻量本地模式欢迎卡；② `remote_permissions` 与 `realtime_sse` 在 `apps/mobile/src` 生产代码中 `0` 次调用 `guardLocalOnlyCapability`；③ 已连用户登出后跳 `/connect` 缺「以本地模式继续」逃生入口，且有未同步变更登出确认框内缺一键导出备份动作。 |
| **G-M8** | **P1** | `apps/mobile/src/features/settings/local-vault-export-helper.ts:55` | **离线数据可携带性仅做半程**：备份 ZIP 仅写入私有沙盒目录未调起系统分享/外部转存，用户无法直接拿出手机；且缺少本地 Vault Backup ZIP / Markdown 导入恢复能力。 |
| **G-M9** | **P1** | `apps/mobile/src/api/first-bind-migration-helpers.ts:154,365`、`useConnectFirstBindController.ts:171,427` | **首绑非空合并被策略锁死 + 仅登录状态误标**：`evaluatePreflightDecision` 硬拦截 `has_user_content`（尽管底层 `first-bind-migration-adapter.ts` 已接通 `merge_existing`）；更危险的是选「仅登录不上传」时 `completeAtomicRemoteSwitch` 仍将未迁移本地库标为 `migrated_snapshot` 而非 `archived`，且设置页无入口找回/导出该归档本地库。 |

#### B. Android / iOS 小组件交互、并发竞态与隐私门禁（5 项）

| 编号 | 级别 | 精确文件与行号 | 源码实证问题与门禁卡点 |
| :--- | :---: | :--- | :--- |
| **G-W1** | **P0** | `apps/mobile/plugins/with-android-app-widget.js:211-235,244-281`、`src/__tests__/mobile-share-widget-plugins.test.ts:350` | **勾选待办强拉起全屏主 App，且 Receiver 含 BAL 违例死代码**：任务行绑定 `PendingIntent.getActivity` 打断桌面；`InkadeWidgetActionReceiver.kt` 全仓 `0` 引用且内含 `context.startActivity`（Android 10+ 后台启动 Activity 限制 BAL 必拦），同时单测 L350 旧断言锁定了 `not.toContain("PendingIntent.getBroadcast(")`。 |
| **G-W2** | **P1** | `apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts:535-566` | **冷启 DeepLink 勾选竞态永久丢动作**：冷启经 `inkade://widget-action`（含 iOS `Link(destination:)` 路径）进入时，若首帧 `adapter === null` 尚未就绪，Effect 仍立即执行 `clearWidgetRouteParams` 并锁死 `handledWidgetSigRef`，随后 `resolveTargetTask()` 返回 `null` 报 `widgetActionFailed`，勾选动作永久丢失。 |
| **G-W3** | **P1** | `useTasksWidgetIntegration.ts:146,241-254,277,454,478`、`app/+native-intent.tsx:106`、`local-vault-normalizers.ts:59` | **锁屏隐私假开关 + 同模式切库残留 + 缺省 ID 分裂**：① 3 处硬编码 `lockscreenRedacted: false`，缺用户可配锁屏脱敏偏好；② 仅监听 `sessionMode` 进出 `local_only`，直接切换 `activeWorkspaceId` 或 `activeLocalVaultId` 时未立即清空旧快照；③ `local_only` 缺省 ID 在 `+native-intent.tsx:106` / `useTasksWidgetIntegration.ts:146`（`"local_vault"`）与 `local-vault-normalizers.ts:59`（`LOCAL_VAULT_WORKSPACE_PLACEHOLDER = "ws_local_vault"`）间不一致，只改单侧必触发 `workspace_mismatch`。 |
| **G-W4** | **P1** | `with-android-app-widget.js:11-80,155-205`、`with-ios-share-and-widgets.js:435,594-595` | **原生视觉、尺寸与本地化停留在原型态**：Android 写死 `@android:color/background_light`（深色模式刺眼白底）、纯文本 `[x]/[ ]` 无矢量框与删除线、忽略 `snapshot.summaryLabel` 致空态无文案、固定 `minWidth="250dp"` 不支持 `2×2`；iOS 小组件配置名与描述硬编码英文。 |
| **G-W5** | **P2** | `InkadeOfflineShellModule.kt:414`、`with-android-app-widget.js:229` | **包名反射与 `requestCode` 隐患**：`Class.forName("${ctx.packageName}.InkadeTodayWidgetProvider")` 在带 `applicationIdSuffix` 构建变体下会静默失败；`widgetId * 10 + i + 1` 步长仅 10，不利于多动作扩展。 |

#### C. Desktop Tauri 菜单栏与快记对应体验（1 项）

| 编号 | 级别 | 精确文件与行号 | 源码实证问题 |
| :--- | :---: | :--- | :--- |
| **G-D1** | **P1** | `apps/desktop/src-tauri/{tauri.conf.json:37-49,src/lib.rs:580-645}`、`apps/web/src/pages/QuickCapturePageContent.tsx` | 左键点击系统托盘仅聚焦主窗口，缺少菜单栏锚定「今日待办原地勾选 + 一行速记」Popover；全局热键 `Cmd/Ctrl+Shift+Space` 呼出的 `/quick-capture` 悬浮窗仅支持 `note` / `clip-url` / `daily`，缺少 `task` 模式。 |

---

## 二、锁定架构与产品决策表（含硬红线与 Non-Goals）

### 2.1 五大锁定架构与并发安全决策

| 编号 | 决策主题 | 锁定工程架构与安全不变量 |
| :--- | :--- | :--- |
| **A1** | **严禁原生后台直写 SQLite；锁定「单写主库 + 独立原子 Pending Queue + 乐观叠层重绘 + 双路径 Drain」协议** | **三大禁直写铁证**：① `connected` 模式下直写 `local_replica_entities` 会绕过 `SyncEngine.enqueueMutationWithProjection` 与 `local_outbox_mutations`（永不推送且会被下次 Pull 静默覆盖）；② `local_only` 下会绕过 `LocalVaultWriter` 的 `isFrozen()` 迁移冻结锁、`local_vault_commit_seq` 单调递增、FTS/属性索引事务一致性及 `replicaController` UI 失效通知；③ Kotlin 独立句柄不共享 `expoSqliteTxQueueByExecutor` FIFO 锁，引发 `SQLITE_BUSY` 并导致登出/吊销时 5 步物理删库 `verifySqliteDatabaseFilesRemoved`（`.db/-wal/-shm`）失败。<br>**锁定协议**：`inkade-sync-*.db` 保持 JS 单写者；Android 桌面勾选经 `PendingIntent.getBroadcast` 发往内部 `InkadeWidgetActionReceiver`（`exported="false"`，**彻底移除 `startActivity` 消除 BAL 违例**），在单一 `InkadeWidgetStorageLock`（`synchronized` + `SharedPreferences.Editor.commit()`）下校验 `(workspaceId, snapshotEpoch, toggleProof)` 常量时间相等且未处于锁屏脱敏态，按 `(workspaceId, taskId)` 幂等写入/偶数次抵消 `inkade_widget_pending_actions`，并在 `<16ms` 内用 `applyPendingOverlay(snapshot, pending)` 原地重绘复选框与删除线；主进程存活时经 `Expo Event ("onWidgetPendingActions")` 秒级唤醒 JS `WorkspaceDataAdapter.tasks.complete` 落库回刷，杀进程态持久化保留至下次冷启 / 点 `+` 闪记 / 回前台时**先 Drain 后 Publish**，并按 `(actionId, updatedAtMs)` 精确 `ack` 防并发连点误删。 |
| **A2** | **Android 原生插件 100% 兼容五大门禁（零改 Tier G1）** | 1. **技术栈**：升级现有 `with-android-app-widget.js` + 原生 Kotlin `RemoteViews` + `InkadeOfflineShellModule.kt`（APK 增量 `< 30 KiB`，`prepare:mobile-editor` `0` 字节增量）。<br>2. **严守 `verify:android-security` 与 `verify:native-plugins`（Tier G1 零触碰）**：保持全 Manifest 仅 `.MainActivity` 与 `.InkadeTodayWidgetProvider` 声明 `android:exported="true"`，且 `.InkadeTodayWidgetProvider` `<intent-filter>` 仅含唯一 `android.appwidget.action.APPWIDGET_UPDATE`；保持 `.InkadeWidgetActionReceiver` `android:exported="false"`；保留 `inkade_widget_root`、`inkade_widget_quick_capture`、`inkade_widget_task_0`、`inkade_widget_task_4` 全部必填 View ID；插件模板严禁出现未转义 `${...}`、单词 `undefined` 或新增 Swift `try?`（守 `NATIVE_TRY_OPTIONAL_ALLOWLIST`）；保持 `android:allowBackup="false"`。<br>3. **同步演进非 G1 单测**：更新 `apps/mobile/src/__tests__/mobile-share-widget-plugins.test.ts:350`，断言头部与 `+` 走 `PendingIntent.getActivity`、任务行勾选走 `PendingIntent.getBroadcast`，并新增防回退断言 `expect(receiverKt).not.toContain("startActivity(")`。<br>4. **诚实威胁模型表述**：`widgetActionSecret`（32 字节 CSPRNG）存储于 `expo-sqlite/kv-store`（受 `MODE_PRIVATE` + `allowBackup="false"` 保护，防跨 App Intent 伪造与云备份提取，非 Keystore 级防 Root 硬件加密；用户 Bearer Token 仍严格存于 `expo-secure-store`）。 |
| **A3** | **`local_only` 四大 Tab 单轨 `WorkspaceDataAdapter` 收敛与首绑 `merge_existing` 无损闭环** | 1. **单轨数据面**：`DailyFocusTasksCard`、`useInboxTabState`/`useMobileInboxActions`/`TabsStatusBanners`、`MobileAgendaView`、`TaskDetailSubtasksSection` 全部收敛至 `WorkspaceDataAdapter`；纯远端查询（`workflowStates`、`calendarEvents`、`relatedDocuments`、`preferences`、`threads`、`briefingRuns`、`inboxFeed`）显式门控 `enabled: !isLocalVaultMode && isConnected`。<br>2. **首绑 5 大不变量与非空合并解锁**：① 先完成 `local_backup` ZIP + SHA-256 校验并 `setFrozen(true)` 再上传；② 全链路确定性 `Idempotency-Key`（`mig:v2:<runId>:...`）；③ SQLite + KV 双源锁定 `BindingTuple`；④ `atomic_switch` 前可无损取消回退 `local_only`，进入 `atomic_switch` 后单向向前收敛；⑤ 预检遇 `has_user_content` 时提供显式二次确认「安全合并（`allowMergeNonEmpty: true`）」——直接消费 `@inkade/migration-core` `runMigrationOrchestrator({ mode: "merge_existing" })` 的 `reconciliation.verified`（`targetBefore + migratedDelta == targetAfter`）替代仅支持空目标的 `findCountMismatch`；选择「仅登录不上传」时将本地库标为 **`archived`**（严禁误标 `migrated_snapshot`），并在设置页提供归档本机库导出/补迁入口。 |
| **A4** | **Desktop Tauri 采用跨平台托盘锚定 Popover，明确否决 macOS WidgetKit `.appex`** | 1. **否决 macOS `.appex` 依据**：WidgetKit 强制要求 App Sandbox + App Group + Apple 付费 Provisioning 签名公证，与 `apps/desktop/src-tauri/entitlements.plist` 为 Bun Sidecar 配置的 `allow-jit` / `allow-unsigned-executable-memory` / `disable-library-validation`（无沙盒）及临时内存 `SidecarState.secret` 生命周期正面冲突，且 Windows/Linux 收益为 0。<br>2. **锁定方案**：在 `tauri.conf.json` 新增常驻隐藏无边框窗口 `tray-popover`（`360×480`，`/tray-popover?chromeless=1`），左键点击托盘图标利用 Tauri v2 `TrayIconEvent::Click { rect }` 与 `monitor.work_area()` 多屏 Retina 边界夹紧算法秒开锚定面板（失焦 150ms 去抖自动收起，右键保留原生托盘菜单）；同源共享 `WebSyncProvider` + `useQuickCapturePageSession` 实现今日待办原地勾选与一行速记，同时为 `/quick-capture`（`Cmd/Ctrl+Shift+Space`）补齐 `task` 模式。 |
| **A5** | **严守 `apps/mobile/app/** <= 220L` 与零新增三方依赖** | 当前 `capture.tsx`（211L）、`search.tsx`（211L）、`connect.tsx`（210L）、`doc/[docId].tsx`（209L）、`daily.tsx`（198L）、`inbox.tsx`（194L）均临近 220L 硬顶：所有新增状态与组件 100% 落于 `apps/mobile/src/**`；ZIP 外部导出直接在既有第一方 `InkadeOfflineShellModule.{kt,swift}` 增加严格子路径白名单 `shareLocalFile`（Android `FileProvider` / iOS `UIActivityViewController`），零新增第三方 npm 包、零许可证风险。 |

---

### 2.2 关键协议序列图（Android 原地静默勾选 + 双路径幂等 Drain）

```mermaid
sequenceDiagram
    participant User as 用户 (Android 桌面)
    participant Widget as InkadeTodayWidgetProvider
    participant Recv as InkadeWidgetActionReceiver (exported=false)
    participant Store as InkadeWidgetStorageLock (Prefs: snapshot + pending_actions)
    participant Mod as InkadeOfflineShellModule
    participant JS as Mobile JS (WorkspaceDataAdapter)
    participant DB as expo-sqlite (LocalVaultWriter / Sync Outbox)

    JS->>Mod: writeWidgetSnapshot(snapshotJson 含 snapshotEpoch + toggleProof)
    Mod->>Store: synchronized commit() + clear stale epoch items
    Mod->>Widget: APPWIDGET_UPDATE

    User->>Recv: 点击待办行 PendingIntent.getBroadcast(ACTION_WIDGET_TOGGLE_TASK)
    Recv->>Store: synchronized 校验 workspaceId + snapshotEpoch + toggleProof 常量时间相等 && !lockscreenRedacted
    Recv->>Store: 按 (workspaceId, taskId) 幂等写入/偶数次抵消 pending_actions (commit() 同步刷盘)
    Recv->>Widget: updateWidget = applyPendingOverlay(snapshot, pending_actions) (<16ms 原地勾选+删除线, 0 Activity 拉起)

    alt 主 App 进程存活
        Recv->>Mod: notifyPendingActionsChanged()
        Mod-->>JS: Expo Event "onWidgetPendingActions"
        JS->>Mod: drainWidgetPendingActions()
        JS->>DB: 二次验签 verifyWidgetActionProof -> adapter.tasks.complete(taskId, expectedCompleted)
        JS->>Mod: ackWidgetPendingActions([(actionId, updatedAtMs)]) + writeWidgetSnapshot(权威最新态)
    else 主 App 进程已杀（冷态）
        User->>JS: 下次打开 App / 点击小组件 "+" 进 /capture / AppState->active
        JS->>Mod: 先 await drainWidgetPendingActions()（早于首次快照回写！）
        JS->>DB: 顺序原子入账 LocalVaultWriter 或 SyncEngine Outbox
        JS->>Mod: ackWidgetPendingActions + writeWidgetSnapshot(权威最新态)
    end
```

---

### 2.3 明确不做清单（Non-Goals & Hard Prohibitions）

- **严禁原生 Kotlin / Swift 进程直接打开或写入 `inkade-sync-*.db` SQLite 文件**。
- **严禁引入 `react-native-android-widget`、Jetpack Glance / Compose Compiler 或在 v1.1 引入 Android `WorkManager` + RN `HeadlessJsTask` 后台冷唤醒 JS 引擎**（避免 RN 0.88/Hermes 后台单例争抢、国产 ROM 杀后台异常与 APK 膨胀）。
- **严禁在 Desktop Tauri 强上 macOS 原生 WidgetKit `.appex` 扩展或开启破坏 Bun Sidecar 的 App Sandbox**。
- **严禁新增第二个 `android:exported="true"` `<receiver>`、严禁向 `.InkadeTodayWidgetProvider` 添加非 `APPWIDGET_UPDATE` `<action>`、严禁放宽 `android:allowBackup="false"` 或引入 `SYSTEM_ALERT_WINDOW` 权限**。
- **严禁修改 `apps/mobile/scripts/verify-native-plugins.ts`、`scripts/check-*`、`scripts/lib/*` 等 Tier G1 文件及任何 Tier G2 Drizzle 冻结迁移**。
- **不在本版本扩写「最近笔记 / 知识书架」第二品类桌面小组件**（先将单品「今日待办 + 一键闪记」打磨至 GA 精品级并守住单一导出 Provider 安全白名单）。

---

## 三、可执行波次拓扑与自然模块切片详表

### 3.1 波次依赖与并行/串行调度图

```mermaid
flowchart LR
  subgraph MobileTrack["移动端轨道（共享 InkadeOfflineShellModule / keys.ts / mobile.ts，须串行）"]
    W1["Wave 1（P0/P1 · ~28 文件）\nMobile local_only 全闭环 + 状态灯/离线图标除伪\n+ FileProvider ZIP 外发与导入 + 首绑 merge_existing"]
    W2["Wave 2（P0/P1 · ~13 文件）\nAndroid AppWidget V2 原地静默勾选 + 2×2/4×2 深浅色\n+ 锁屏隐私真开关 + 冷启/切库防串台加固"]
    W1 -->|"串行依赖"| W2
  end

  subgraph DesktopTrack["桌面端正交轨道（apps/desktop + web router/quick-capture/tray + desktop.ts）"]
    W3["Wave 3（P1 · ~12 文件）\nDesktop Tauri 托盘锚定待办 Popover\n+ /quick-capture Task 模式"]
  end

  MobileTrack <-.->|"生产代码 100% 正交\n（可双工作树并行，或单树 W1→W2→W3 顺序交付）"| DesktopTrack
```

- **串行硬约束**：**Wave 2 必须在 Wave 1 之后串行执行**（两者均修改 `InkadeOfflineShellModule.{kt,swift}`、`modules/inkade-offline-shell/index.ts`、`apps/mobile/src/storage/keys.ts`、`SettingsHubContent.tsx` 与 `locales/*/mobile.ts`）。
- **正交可并行轨道**：**Wave 3（Desktop Tauri + Web Tray/QuickCapture）与 Wave 1–2 移动端代码 100% 零业务文件重叠**，既可在单工作树（`WIP=1`）按 `Wave 1 → Wave 2 → Wave 3` 顺序推进，也可在独立 BB worktree 中与移动端轨道真并发推进。

---

### 3.2 Wave 1：Mobile `local_only` 全链路闭环 + 同步状态灯诚实化 + 数据导入导出 + 首绑 `merge_existing`（P0/P1 · ~28 个生产文件）

#### 1) 精确文件清单（全部下沉 `src/**` 与 `modules/**`，**0 行膨胀 `apps/mobile/app/**`**）
- **Store 防护、Session 容错与默认空间预种（4 文件）**：
  - `apps/mobile/src/store/app-store.ts`（L279-300 `setConnectionError` 在 `prev.sessionMode === "local_only" && prev.activeLocalVaultId !== null` 时保持 `local_only` 会话与 `activeLocalVaultId` 不被清空）
  - `apps/mobile/src/providers/MobileSdkSyncProvider.tsx`（L464-488 捕获 `createLocalSession` 失败写入显式 `localVaultOpenError` 状态，暴露一键重试与逃生导出提示，告别静默 `console.warn` 空屏）
  - `apps/mobile/src/api/local-vault-session.ts`（新本地库首次打开时单事务幂等预种默认收件箱空间 `spc_local_inbox`）
  - `apps/mobile/src/storage/keys.ts`（新增 `localVaultWelcomeDismissed` 与 `widgetLockscreenRedacted` KV 键名预留）
- **四大 Tab 漏网页面统一收敛 `WorkspaceDataAdapter` + 首屏欢迎卡（8 文件）**：
  - `apps/mobile/src/features/daily/DailyFocusTasksCard.tsx`（L180, L255 改接 `useMobileWorkspaceDataAdapter()` + `useWorkspaceAdapterValue` 读取今日任务，`adapter.tasks.complete` 执行勾选；`useInkadeWorkflowStates` 加 `{ enabled: !isLocalVaultMode && isConnected }`）
  - `apps/mobile/src/features/daily/DailyResurfacingStrip.tsx`（L147 `useInkadeRelatedDocuments` 加 `!isLocalVaultMode && isConnected`）
  - **新建** `apps/mobile/src/features/daily/LocalVaultWelcomeCard.tsx` & 接入 `DailyTabScrollContent.tsx`（`isLocalVaultMode && !dismissed && 0 文档 && 0 任务` 时展示极简三动作欢迎引导卡）
  - `apps/mobile/src/features/inbox/{useInboxTabState.ts,useMobileInboxActions.ts}` & `apps/mobile/src/storage/local-vault-adapter-ops.ts`（`local_only` 下经 `adapter.spaces.list` / `adapter.documents.list` 驱动 `clips` 与 `snoozed` 分拣，`isOperatorReadOnly` 改由 `useMobileWriteAccess` 判定，`useMobileInboxActions` 改走 `adapter.documents.{update,trash,restore}` 并在 `local-vault-adapter-ops.ts` 完整合并 `triage` 补丁）
  - `apps/mobile/src/features/tasks/agenda/MobileAgendaView.tsx`（L69-107 改接 `adapter.tasks.list` / `adapter.spaces.list` / `adapter.projects.list`，仅 `calendarQuery`/`workflowQuery` 保留远程门控）
  - `apps/mobile/src/features/tasks/TaskDetailSubtasksSection.tsx`（L196-206 改接 `adapter.tasks.{listSubtasks,create,complete,update,delete}`）
- **编辑器面板与 7/7 受限能力矩阵补齐（3 文件）**：
  - `apps/mobile/src/editor/{useDocumentQueriesAndSync.ts,DocumentSheets.tsx,DocumentSheetsHost.tsx}`（`local_only` 下点击 AI 改写/问答或历史版本统一触发 `guardLocalOnlyCapability("remote_ai_briefing" / ...)` 友好 Toast 引导 `/connect`，杜绝直打 disconnected client；在协作/权限入口补齐 `remote_permissions` 与 `realtime_sse` 守卫调用）
- **同步状态灯诚实化与 `CloudOffIcon` 清零（P1-4 Mobile 全量收口，7 文件）**：
  - `apps/mobile/src/features/inbox/TabsStatusBanners.tsx`（接入 `useMobileWorkspaceDataAdapter` 计算本地未分拣角标；`local_only` 下屏蔽 `offlineBanner` 与绿色 `tabs-sync-healthy-dot`，改为可点击 `Pressable`（44pt `hitSlop`）中性本机状态点直达 `/settings/sync`；`connected` 模式下补传 `pendingBlobCount`/`blockedMutationCount` 并让状态点同样可点击进 `/settings/sync`）
  - `apps/mobile/src/features/daily/daily-helpers.ts`（`resolveMobileSyncDotStatus` 在 `local_only` 下不报黄色离线点）
  - `apps/mobile/src/features/settings/SyncHealthContent.tsx`（① 修复 L115-134 在线且 `effectivePending > 0` 但 `phase === "idle"` 时误返回绿色 `syncStateHealthyTitle` 的分支，改为待上传琥珀态；② `isLocalVaultMode` 下隐藏远程同步遥测与 `/settings/conflicts` 入口，渲染「本机资料库健康与备份」专属卡 + 已连接态下展示「未迁移的归档本机资料库」找回/导出列表）
  - `apps/mobile/src/features/settings/SettingsHubContent.tsx`（L748-768 有未同步数据登出确认框内嵌「先导出备份 ZIP」一键按钮）
  - `apps/mobile/src/components/OfflineStatusBar.tsx`、`apps/mobile/src/features/capture/CaptureComposerBody.tsx`、`apps/mobile/src/features/search/SearchResultsBody.tsx`（彻底移除 3 处 `CloudOffIcon`，统一替换为无云朵歧义的离线断网图标）
- **离线备份外部导出（含 Android `FileProvider` 安全声明）、ZIP/MD 导入与首绑 `merge_existing` 解锁（7+ 对称字典文件）**：
  - `apps/mobile/modules/inkade-offline-shell/{index.ts,android/src/main/AndroidManifest.xml,android/src/main/java/app/inkade/mobile/InkadeOfflineShellModule.kt,ios/InkadeOfflineShellModule.swift}` & **新建** `apps/mobile/modules/inkade-offline-shell/android/src/main/res/xml/inkade_offline_file_paths.xml`：
    - **必补 `FileProvider` 防崩溃声明**：当前模块 `AndroidManifest.xml` 仅 2 行空节点，必须在 `<application>` 内显式声明 `androidx.core.content.FileProvider`（`android:authorities="${applicationId}.inkade.offline.fileprovider"`、**`android:exported="false"`**、`android:grantUriPermissions="true"`，满足 `verify:android-security` 非导出组件强审），配套 `inkade_offline_file_paths.xml` 仅开放最小范围 `<files-path name="local_vault_backups" path="inkade-local-vaults/" />`；
    - `shareLocalFile` 严格校验 `inkade-local-vaults/*/backups/*.{zip,md}` 规范化子路径白名单（防 `..` 路径穿越），Android 走 `FileProvider.getUriForFile` + `FLAG_GRANT_READ_URI_PERMISSION`，iOS 走 `UIActivityViewController`。
  - `apps/mobile/src/features/settings/local-vault-export-helper.ts` & **新建** `apps/mobile/src/storage/local-vault-zip-import.ts`（导出后调起 `shareLocalFile`；导入使用既有 `expo-document-picker` + `mobileZipArchiveCodec` zip-bomb 限额 + `workspaceBackupManifestSchema.strict()` + 逐附件 SHA-256 fail-closed 校验）
  - `apps/mobile/src/api/{first-bind-migration-helpers.ts,first-bind-migration-adapter.ts}` & `apps/mobile/src/features/connect/{useConnectFirstBindController.ts,ConnectFirstBindPanel.tsx}`（① `evaluatePreflightDecision` 支持显式二次确认 `allowMergeNonEmpty: true`，对账阶段改消费 `@inkade/migration-core` `reconciliation.verified`；② `completeAtomicRemoteSwitch` 区分迁移完成 `migrated_snapshot` 与仅登录不上传 `archived`；③ `/connect` 非重认证未连接态提供「以本地模式继续使用」按钮）
  - `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`

#### 2) 波次门禁与必过单测
```bash
bun run check:i18n && bun run check:deps && bun run check:health:strict && bun run verify:native-plugins && bun run prepare:mobile-editor
# 验证新增模块级 FileProvider (<provider android:exported="false">) 合入 Manifest 后 100% 通过安全门禁（验毕清理未跟踪 prebuild 目录）：
(cd apps/mobile && bunx expo prebuild --platform android) && bun run --cwd apps/mobile verify:android-security -- --require-generated
bun run --cwd apps/mobile test && bun run typecheck && bun run lint:changed
```
- 必含回归与属性测试：
  1. `local-only-capability-matrix.test.ts`：7/7 项受限能力（含 `remote_permissions`、`realtime_sse`、`DocumentAiAdeSheet`、`DocumentRevisionsSheet`）全覆盖断言，0 次 disconnected HTTP 请求；`setConnectionError` 不破坏 `local_only` 会话。
  2. **新建单测** `daily-focus-local-only.test.tsx` / `inbox-local-only.test.tsx` / `agenda-local-only.test.tsx`：断网 `local_only` 下创建/勾选今日待办、闪记进 Inbox 并归档/推迟、Agenda 与子任务读写及重启持久化全绿。
  3. `tabs-status-banners.test.tsx` & **新建单测** `sync-health.test.tsx`：`local_only` 联网无绿点、飞行模式无离线警告横幅；`connected` 在线 + `effectivePending=2` + `phase="idle"` 时 `SyncHealthContent` 绝不显示绿色健康标题；`apps/mobile/src` 全目录 `CloudOffIcon` 检索为 `0`。
  4. **新建单测** `local-vault-zip-import.test.ts` & 更新 `first-bind-migration.test.ts`：导出→导入 SHA-256 往返一致、zip-bomb 越界拒绝、非空目标 `allowMergeNonEmpty=true` 幂等合并对账通过、「仅登录不上传」本地库状态精确标为 `archived` 并可在设置页导出。

---

### 3.3 Wave 2：Android AppWidget V2 原地静默勾选 + `2×2`/`4×2` Paper/Dark 自适应 + 锁屏隐私与防串台加固（P0/P1 · ~13 个生产文件，须在 Wave 1 后串行执行）

#### 1) 精确文件清单
- **Android 原生插件与 Native Queue 桥接（3 文件）**：
  - `apps/mobile/plugins/with-android-app-widget.js`：
    - 生成独立 `res/values/inkade_widget_colors.xml`（Paper 浅色 `#FAF9F5`）与 `res/values-night/inkade_widget_colors.xml`（Ink 深色 `#15171C`），**严禁覆写主 App `colors.xml`**；
    - 生成圆角卡片与矢量勾选框 `res/drawable/{inkade_widget_bg,inkade_widget_capture_btn_bg,ic_widget_check_off,ic_widget_check_on}.xml`；
    - `inkade_today_widget_info.xml` 放宽 `minWidth="110dp"`、`minResizeWidth="110dp"` 支持 `2×2`（`<200dp` 紧凑 2 行 + 大号进度 + 48dp `+` 钮）、`4×2`（标准 4 行）与 `4×3+`（完整 5 行），**完整保留 `inkade_widget_root` / `inkade_widget_quick_capture` / `inkade_widget_task_0..4` 必填 ID 与 `keyguard` 属性**；
    - `InkadeTodayWidgetProvider.kt` 消费 `snapshot.optString("summaryLabel")` 本地化文案，采用 `SpannableString` + `StrikethroughSpan` 绘制已完成删除线，`requestCode` 步长扩为 `widgetId * 100 + i + 10`，任务行改绑 `PendingIntent.getBroadcast(..., InkadeWidgetActionReceiver::class.java, FLAG_UPDATE_CURRENT or FLAG_IMMUTABLE)`；
    - `InkadeWidgetActionReceiver.kt` **彻底删除 `context.startActivity`**，改为在 `InkadeWidgetStorageLock` 下校验 `(workspaceId, snapshotEpoch, toggleProof)`、幂等更新/抵消 `inkade_widget_pending_actions`（`commit()` 同步落盘，上限 64 条、7 天 TTL）并立即调 `InkadeTodayWidgetProvider.updateAllWidgets` 乐观叠层重绘 + 通知存活 `InkadeOfflineShellModule`。
  - `apps/mobile/plugins/with-ios-share-and-widgets.js`（同时生成 `en.lproj` / `zh-Hans.lproj` 下的 **`Localizable.strings`**（供 SwiftUI `.configurationDisplayName` / `.description` `LocalizedStringKey` 解析）与 **`InfoPlist.strings`**（供 `CFBundleDisplayName` 解析），并在 `applyIosExtensionTargetsToXcodeProject` 中为 `InkadeTodayWidget` 扩展 target 完整注册 `PBXVariantGroup` 与 `PBXResourcesBuildPhase` 确保 `.strings` 被 Xcode 打包进 `.appex`；**严格保持 Swift `try?` 数量零新增**）。
  - `apps/mobile/modules/inkade-offline-shell/{index.ts,android/src/main/java/app/inkade/mobile/InkadeOfflineShellModule.kt}`（修复 L414 广播刷新改用 `ComponentName(ctx.packageName, "${BuildConfig_or_Class_Package}.InkadeTodayWidgetProvider")` / 类引用避免 `applicationIdSuffix` 反射失败；新增 `drainWidgetPendingActions`、`ackWidgetPendingActions`、`onWidgetPendingActions` 事件，并在 `clearWidgetSnapshot` 内同锁原子清空 `inkade_widget_pending_actions`）。
- **JS 快照协议、双路径 Drain、锁屏隐私开关与冷启竞态修复（6+ 测试/字典文件）**：
  - `apps/mobile/src/shell/widget-snapshot.ts` & **新建** `apps/mobile/src/shell/widget-pending-queue.ts`（快照新增单调递增 `snapshotEpoch` 及本地化辅助标签；实现先验签 `verifyWidgetActionProof` 再调 `adapter.tasks.complete` 的 FIFO 幂等消费器）
  - `apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts` & `apps/mobile/app/+native-intent.tsx`（① 挂载及 `AppState -> active` 时**先 Drain 待执行队列再 Publish 快照**；② 修复 `useTasksWidgetIntegration.ts:535-566` DeepLink 路径（供 iOS `Link` 及兜底使用）：在 `adapter === null` 或本地查询首帧 `isPending` 时**暂缓 `clearWidgetRouteParams` 与 `handledWidgetSigRef` 提交**，待 `adapter` 就绪后精确执行 1 次；③ 修复 L241-254：同时监听 `sessionMode`、`activeWorkspaceId`、`activeLocalVaultId` 任一变化立即原子清空快照与队列；④ 将 `useTasksWidgetIntegration.ts:146` 与 `app/+native-intent.tsx:106`（原位 1 行常量替换，保持 `191L <= 220L` 零增行）统一对齐为 `LOCAL_VAULT_WORKSPACE_PLACEHOLDER`（`"ws_local_vault"`），根除回退场景 `workspace_mismatch`；⑤ 将 L277,454,478 三处硬编码 `lockscreenRedacted: false` 替换为读取用户锁屏隐私偏好）
  - `apps/mobile/src/features/settings/SettingsHubContent.tsx`（新增「小组件锁屏隐私保护」开关，切换即时重刷双端快照）
  - `apps/mobile/src/capture/useCaptureFormState.ts` & `app/capture.tsx`（如仅改 hook 保持 `capture.tsx <= 211L` 零增行：支持 `inkade://capture?mode=task&source=widget` 预选待办态并顺带触发静默 Drain）
  - `apps/mobile/src/__tests__/mobile-share-widget-plugins.test.ts`（同步更新 L350 `getBroadcast` 断言、锁死 `expect(receiverKt).not.toContain("startActivity(")`，并新增 iOS `InkadeTodayWidget` `PBXVariantGroup` + `PBXResourcesBuildPhase` 幂等挂载断言）
  - `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`

#### 2) 边界陷阱防线（必核 4 条）
1. **模板卫生死线**：`with-android-app-widget.js` 生成的 Kotlin 字符串内所有 Kotlin 字符串插值如 `$var` 严禁写成 `${var}`（否则未加 `\` 转义会被 JS 展开，加了 `\` 转义成 `${var}` 又会直接撞死 Tier G1 `verify-native-plugins.ts` 的 `UNEXPANDED_TEMPLATE_RE = /\$\{[^}]*\}/`！Kotlin 侧一律使用纯 `$simpleVar` 或字符串 `+` 拼接），且生成注释/代码内**严禁出现单词 `undefined`**！
2. **Swift `try?` 单调棘轮**：修改 `with-ios-share-and-widgets.js` 本地化字符串时，绝不新增任何 `try?` 表达式。
3. **Android Manifest 唯一导出锁**：不新增任何 Receiver，不给 `.InkadeTodayWidgetProvider` 增加自定义 `<action>`。
4. **`capture.tsx` 行数防线**：`apps/mobile/app/capture.tsx` 当前 211/220L，所有 `source=widget` / `mode=task` 解析一律放在 `src/capture/useCaptureFormState.ts`，`app/capture.tsx` 保持 `0` 净增行。

#### 3) 波次门禁与必过单测
```bash
bun run verify:native-plugins && bun run check:protected-paths && bun run check:health:strict && bun run check:i18n
bun run --cwd apps/mobile test && bun run typecheck && bun run lint:changed
```
- 必含回归单测：
  1. `mobile-share-widget-plugins.test.ts` & `verify:native-plugins`：14 份原生渲染产物 0 违例；`InkadeWidgetActionReceiver` `exported="false"` 且不含 `startActivity(`；`2×2`/`4×2` 与 `values-night` 资源生成幂等。
  2. `widget-pending-queue.test.ts` & `widget-integration.test.tsx`：① 连续偶数次点击同一任务抵消队列、奇数次保留最终目标态；② Drain 期间并发新点击（`updatedAtMs` 更新）不被旧 `ack` 误删；③ 伪造 `proof`、跨 `snapshotEpoch` 或跨 `workspaceId` 动作 100% 拒收丢弃；④ 冷启 `adapter === null` 期间收到 `inkade://widget-action` 不提前丢参，`adapter` 就绪后精确消费 1 次；⑤ 开启锁屏隐私开关后落盘快照 `tasks === []` 且无 `toggleProof`；⑥ 直接切换 `activeWorkspaceId` 或登出时原子清空快照 + 队列。

---

### 3.4 Wave 3：Desktop Tauri 菜单栏托盘待办速览 Popover + `/quick-capture` Task 模式（P1 · ~12 个生产文件，与 Wave 1–2 及《计划 1》100% 正交可并行）

#### 1) 精确文件清单
- **Tauri 原生壳层与窗口锚定（4 文件）**：
  - `apps/desktop/src-tauri/tauri.conf.json`（新增预热隐藏窗口 `tray-popover`：`url: "/tray-popover?chromeless=1"`, `width: 360`, `height: 480`, `resizable: false`, `decorations: false`, `alwaysOnTop: true`, `skipTaskbar: true`, `visible: false`）
  - `apps/desktop/src-tauri/capabilities/default.json`（`windows` 数组加入 `"tray-popover"`）
  - `apps/desktop/src-tauri/src/lib.rs`（左键 `TrayIconEvent::Click { rect, .. }` 调用 `toggle_tray_popover_at` + 多显示器物理/逻辑 `scale_factor` 与 `work_area` 边界夹紧；`Focused(false)` 150ms 去抖自动 `hide()`；右键保留既有原生菜单；新增 `open_main_route` 复用 `ipc_allowlist::validate_internal_route_path` 白名单校验）
  - `apps/desktop/src/bridge.ts`（导出轻量 `hideTrayPopover` / `openMainRouteFromPopover` 桥接函数）
- **Web 同源独立托管托盘面板、路由豁免与 QuickCapture Task 模式（8 文件，字典仅碰 `desktop.ts` 零跨计划撞车）**：
  - **新建** `apps/web/src/pages/TrayPopoverPage.tsx`（严格参照 `QuickCapturePage.tsx` 自包 `QueryClientProvider + InkadeSdkProvider + WebSyncProvider` 并复用 `useQuickCapturePageSession` 同源 IndexedDB/Web Locks：顶部一行速添待办/闪记切换条 + 中部今日/逾期未完成待办原地乐观勾选列表 + 底部 Sidecar/同步状态点与「打开主窗口」按钮，`Escape` 即收起）
  - `apps/web/src/router/{root-route.tsx,public-routes.tsx,route-views.tsx}`（在 `root-route.tsx:36` 将 `pathname === "/tray-popover"` 加入免 `AuthGate` 独立窗口白名单并注册路由，同步更新 `apps/web/src/router/route-views.test.tsx:843` 的 `isolatedRoutesWithSearch` 断言）
  - `apps/web/src/pages/QuickCapturePageContent.tsx`（扩展 `QuickCaptureMode` 加入 `"task"` 模式，将 L249 模式切换栏由 `grid-cols-3` 升级为 `grid-cols-4`，支持 `Cmd/Ctrl+Shift+Space` 全局热键一键录入今日排期任务）
  - `packages/i18n/src/locales/{zh-CN,en-US}/desktop.ts`（统一在 `desktop.*` 命名空间下对称补齐托盘 Popover 与快记任务态词条，**不触碰 `common.ts` 或 `workspace.ts`**，与《计划 1》100% 物理隔离）

#### 2) 波次门禁与必过单测
```bash
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
bun run check:i18n && bun run check:deps && bun run check:licenses
bun run lint:changed && bun run typecheck && bun run test
```
- 必含单测：
  1. Rust 单测（`apps/desktop/src-tauri/src/lib.rs`）：验证 macOS 顶部菜单栏、Windows 底部/侧边任务栏及双屏不同 `scale_factor` 下的 `clamp_popover_position` 坐标不越界；验证 `open_main_route` 拦截外部协议与非法路径；验证 `tray-popover` 隐藏不影响主窗退出 flush 握手。
  2. Web 单测（`TrayPopoverPage.test.tsx` & `QuickCapturePage.test.tsx`）：验证托盘面板勾选今日任务调用 `useLocalFirstTaskMutations().complete`、一行回车创建今日任务、以及 `/quick-capture` 切至 `task` 模式成功提交。

---

## 四、全计划完成定义（DoD）与多端实机验收矩阵

### 4.1 自动化门禁总闸（合流前必 100% 通过）
- [ ] **全仓静态、类型与治理门禁**：`bun run lint && bun run typecheck && bun run check:static && bun run check:health:strict && bun run check:protected-paths && bun run check:licenses && bun run check:privacy-hygiene`（确认 `apps/mobile/app/**` 全部 `<= 220L`、0 Tier G1/G2 改动、0 新增依赖违规、0 隐私路径残留）。
- [ ] **移动端原生插件、安全与离线编辑器门禁**：
  - `bun run verify:native-plugins`（14 份内存产物 0 占位符、0 `${...}`、0 新增 Swift `try?`）；
  - `cd apps/mobile && bunx expo prebuild --platform android` 后执行 `bun run --cwd apps/mobile verify:android-security -- --require-generated`（确认仅 `.MainActivity` 与 `.InkadeTodayWidgetProvider` 导出、`allowBackup="false"`、HTTPS-only 与 release 签名 fail-closed 完好；验毕清理未跟踪生成目录保持工作树干净）；
  - `bun run prepare:mobile-editor`（SHA-256 双目录一致且 `<= 7.00 MiB` 软线）。
- [ ] **全量测试套件**：`bun run --cwd apps/mobile test && bun run test && cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`。

### 4.2 端侧实机 / 独立模拟器验收清单
- [ ] **Android 独立模拟器 `emulator-5554` 实机全链路验真（严禁触碰任何物理真机）**：
  - 构建 QA 签名 Release APK（显式注入 `INKADE_ALLOW_DEBUG_RELEASE_SIGNING=true`）并安装至 `emulator-5554`：
  1. **断网零服务端冷启**：`adb -s emulator-5554 shell pm clear app.inkade.mobile` + 开启飞行模式冷启动 → 0 阻断直入 `/(tabs)/daily` 并展示极简本地欢迎卡；顶栏无假绿点、无黄色离线警告横幅、logcat 零 401/disconnected 报错；在 Daily 建今日待办并勾选、用 `+` 闪记进 Inbox 并完成归档/推迟、切 Tasks Agenda 与子任务新建勾选、点文档 AI 改写弹友好连接引导 Toast、导出备份 ZIP 成功拉起系统分享面板、导入备份 ZIP 数据完整还原、强杀重开数据 100% 留存。
  2. **Android 小组件 V2 原地静默勾选 & 杀进程 Drain**：将 Inkade 小组件添加至桌面，拖拽验证 `2×2` 与 `4×2` 自适应排版，切换系统深色/浅色主题验证 Ink 暗色 / Paper 纸色平滑切换无刺眼白块；执行 **`adb -s emulator-5554 shell am force-stop app.inkade.mobile` 强杀主进程**，随后在桌面连续点击勾选 2 条待办：确认 **`<16ms` 原地翻转矢量勾选框并出现删除线，全程零拉起全屏主 App**；接着点击小组件右上角 `+` 秒开 `/capture` 提交一条新待办，回到 Tasks/Daily 验证杀进程期间的勾选已精确 Drain 落库且无重复、无回弹。
  3. **锁屏隐私与首绑非空合并**：开启「小组件锁屏隐私保护」，验证桌面/锁屏快照隐去任务标题与工作区名且禁止盲勾；关闭飞行模式连接一个已有历史文档/任务与同日 Daily 的本地测试服务端，选择「安全合并本机内容」，验证冲突空间与同日 Daily 节点无损合流、双端计数对账一致、桌面小组件平滑切换为远端工作区最新待办快照。
- [ ] **Desktop Tauri 本地构建实测**：
  - 执行 `bun run build:desktop`（或桌面开发实例）：左键点击菜单栏托盘图标精准在图标正下方弹出 `360×480` Popover，原地勾选今日待办立即同步至主窗口与本地 Sidecar SQLite，顶部输入回车秒建新待办，点击桌面空白处或按 `Escape` 即刻收起；右键托盘菜单功能完好；按 `Cmd/Ctrl+Shift+Space` 呼出悬浮快记窗切至 `Task` 模式创建任务成功。
