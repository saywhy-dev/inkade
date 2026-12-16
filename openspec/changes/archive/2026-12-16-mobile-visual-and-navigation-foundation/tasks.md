# Tasks — Pkg A · mobile-visual-and-navigation-foundation

- [ ] 1. 升级视觉底座 Token 与 0-Delta-E Editor Host 暗色同步
  - [ ] 1.1 在 `apps/mobile/src/theme/token-types.ts` 与 `apps/mobile/src/theme/token-palettes.ts` 新增 `groupedCanvas` 到 `MobileBorderlessTokens`，将暗色层级升级为 4 阶暖炭灰（`#111215` → `#141518` → `#1C1E24` → `#252830`、`dark-dimmed` 同步顺延）、Light 分组底色设为 `#F4F5F7`，并将默认 `mono` `actionTint` 升级为克制墨黑主调（Light `#1F2937` / Dark `#F3F4F6`）。
  - [ ] 1.2 消除 `apps/mobile/src/features/daily/DailySevenDayStrip.tsx` 今日选中胶囊的红蓝撞色，改为遵循主题克制主调（`actionTint` + `actionTintOnSolid`），保留 `todayFlag` 专供超期任务语义提示。
  - [ ] 1.3 同步更新 `packages/editor-host/src/mobile-editor-canvas.css` 暗色默认画布（`#141518` / `#191b1f`）与代码块/Mermaid 表面（`#f4f5f7` / `#1c1e24`），运行 `bun run prepare:mobile-editor` 与 `bun run verify:mobile-editor` 确保离线产物同步。
  - [ ] 1.4 更新 `apps/mobile/src/theme/tokens.test.ts` 与 `apps/mobile/src/components/native/native-primitives-polish.test.ts`，校验新 4 阶亮度梯次、墨黑主调与 WCAG AA/AAA 对比度不变量。

- [ ] 2. 补齐双语 i18n 文案与重构 Settings Hub 及子抽屉体系
  - [ ] 2.1 在 `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` 补齐 100% 对称的 Settings Hub、阅读排版、界面语言、同步健康分组与 Daily 日历/快速追加文案，并清理仅被 `/shell` 使用的废弃文案键。
  - [ ] 2.2 在 `apps/mobile/src/features/settings/` 构建 Inset Grouped 设置原语（分组卡片、带实时摘要值与箭头的导航行、工作区顶部身份卡）与串行下钻子抽屉：`AppearanceSettingsSheet`（含 Craft 风格微缩设备表面预览卡）、`ReadingTypographySettingsSheet`（含 `readerFont` 无衬线/衬线/等宽 + 字号 + 纸张 + 样张预览）、`WorkspaceSwitcherSheet`、`SyncHealthSheet`（整合遥测、冲突入口、`DeadLetterQueueSection`、协议恢复与长按清缓存）。
  - [ ] 2.3 重构 `apps/mobile/app/settings.tsx`（严格保持 `<= 220` 行）为 Grouped Inset Settings Hub，接通语言切换（`setInkadeLocale` + `MOBILE_KV_KEYS.locale`）、触觉开关、连接诊断与危险区登出，支持 `section=appearance|reading|workspace|sync|deadletter|conflicts` 串行参数直达（统一经 `useSerialSheetTransition` 避免双 Modal 叠加）。

- [ ] 3. 彻底退役 `/shell` 幽灵遗留页并迁移全部调用方
  - [ ] 3.1 删除 `apps/mobile/app/shell.tsx`、`apps/mobile/src/features/shell-modal/{ShellInfoCard,ShellOfflineSearchCard,ShellSyncAndHapticsCards}.tsx` 与 `apps/mobile/src/components/MobileShellPrimitives.tsx`。
  - [ ] 3.2 更新 `apps/mobile/app/_layout.tsx`（移除 `shell` Stack.Screen）、`apps/mobile/src/features/inbox/InboxSyncPanel.tsx` 与 `TabsStatusBanners.tsx`（死信入口迁移至 `/settings?section=deadletter`），以及 `apps/mobile/src/shell/deep-link-mapper.ts` 与 `apps/mobile/app/+native-intent.tsx`（移除 `{ kind: "shell" }` 判别分支，`inkade://shell` 重定向至 `/settings?section=sync`）。

- [ ] 4. 全局导航减噪、Daily 单层底栏与 Library 4 视图收敛
  - [ ] 4.1 从 `DailyControlsBar`、`MobileTasksTabScreen`、`InboxFilterBar`、`LibraryFilterBar`、`ThreadsFilterBar` 移除常驻 `<MobileSearchTrigger />`，并删除不再引用的 `apps/mobile/src/components/native/MobileSearchTrigger.tsx` 及桶导出（确保 `check:knip` 零死导出）。
  - [ ] 4.2 统一 `Daily`、`Tasks`、`Inbox`、`Library` 与 `Threads` 顶栏右上角双槽为 `[搜索, 设置]`；在 `Daily` 保留清晰日历选择器入口，在 `Tasks` 将视图切换与 `+ 新建任务` 合并为紧凑单行控制带。
  - [ ] 4.3 消除 Daily 双底栏：`shouldShowTabsFloatingFab` 在 `daily` 常态开启底栏 `+` 捕获按钮；点击 `+` 在 `Daily` 展开贴合软键盘的轻量 `DailyQuickAppendDock`（常态隐藏，释放 ~74dp 视口），「回到今天」胶囊改按单层底栏高度定位。
  - [ ] 4.4 将 `LibraryViewMode` 收敛为 4 视图（`documents | projects | highlights | trash`），从 `LibraryViewSheet.tsx`、`useLibraryTabState.ts`、`app/(tabs)/library.tsx` 移除重复的 `tasks` 视图与 `NativeTasksList` 挂载，并对遗留 `?view=tasks` 参数自动转发至 `/(tabs)/tasks`；同时精简 Library 顶部布局至最多 2 行控件。

- [ ] 5. 更新与新增测试套件并全量通过门禁验证
  - [ ] 5.1 迁移并扩展 `apps/mobile/app/__tests__/modal-and-detail-screens.test.tsx`、`apps/mobile/app/__tests__/tabs-capture-fab.test.tsx`、`apps/mobile/src/__tests__/mobile-core.test.ts`、`apps/mobile/src/__tests__/mobile-filter-search-parity.test.tsx`、`apps/mobile/src/__tests__/mobile-native-screens-w3.test.ts`、`apps/mobile/src/components/native/wave3d-primitives.test.tsx`，完整覆盖新 Settings Hub、字体/语言切换、死信与清缓存、`/shell` 重定向、统一顶栏、Daily 单层底栏与内联快速追加、Library 4 视图及 `?view=tasks` 转发。
  - [ ] 5.2 全量运行并验证零报错通过：`bun run prepare:mobile-editor`、`bun run verify:mobile-editor`、`bun run check:static`、`bun run lint`、`bun run typecheck`、`bun run test`（及移动端覆盖率棘轮 `check:coverage`）。
  - [x] 5.3 迁移移动端强制 14 步 Android APK 冒烟与跨端契约（Spec Amendment `amd_c29b66f3`）：
    - 更新 `e2e/mobile/android-smoke.ts`：第 12 步经 `settings-appearance-row` 打开 `settings-appearance-sheet` 并切换 `settings-surface-card-dark` / `settings-surface-card-light`；第 13 步以 `inkade://shell` 验证重定向后的 `settings-sync-health-sheet` / `settings-sync-telemetry-card`，关闭抽屉后定位 `settings-danger-zone`；第 14 步对危区 `Switch Server / Reconfigure` 执行 >=1.8s 长按，再沿用 `settings?section=workspace` 完成多工作区切换。
    - 新增 `e2e/mobile/android-smoke.test.ts` 静态契约：校验脚本引用的 `settings-*` / `tab(-s)-*` / `doc-*` / `connect-*` testID 在 `apps/mobile` 生产源码中存在，防止 UI 迁移再次静默失效。
    - 更新 `docs/DEVELOPMENT-STANDARDS.md` §5.2.3：14 步描述由“Shell 诊断”改为“Settings 同步健康抽屉与危区长按切换服务器”。
    - 更新 `packages/editor-host/index.html` 暗色内联背景为 `#141518` / `#191b1f`，与 `mobile-editor-canvas.css` 0-Delta-E 对齐，并重跑 `bun run prepare:mobile-editor` 与 `bun run verify:mobile-editor`。
  - [x] 5.4 修复 Web 测试跨文件全局状态泄漏（Spec Amendment `amd_3f7e178b`）：在 `apps/web/src/test-utils/dom-harness.ts` 的 `installWebDomHarness` / `reset()` / `cleanup()` 中调用 `resetPreferencesStoreForTests()`（并在 install/reset 后清空 jsdom storage），重置进程级 zustand `usePreferencesStore`，防止 `route-views.test.tsx` 修改 `preferences.threads.viewMode = "conflicts"` 后污染同进程后续测试；在 `apps/web/src/features/threads/threads-wave3.test.tsx` 增加隔离回归用例（先置脏 preferences store，再验证 harness 安装/清理后恢复默认状态），并重跑全量 `bun run test` 零失败。将 `apps/web/src/test-utils/dom-harness.ts` 与 `apps/web/src/features/threads/threads-wave3.test.tsx` 加入 Wave w5_convergence allowedScope。
  - [x] 5.5 修复 Control UI lazy skin loader 跨文件模块级缓存泄漏（Spec Amendment `amd_9b91a2c9`）：在 `packages/ui/src/control-ui/skin-loader.ts` 增加 `resetControlUiSkinLoaderForTests()`（原子重置 `loadedSkins` / `pendingLoads` 并防止旧 in-flight promise 回写），在 `packages/ui/src/control-ui/skin.test.tsx` 顶层 `beforeEach` / `afterEach` 调用该重置，确保 `packages/editor-host/src/mobile-editor-bridge.test.ts` 预加载 `sketch` 后同进程后续执行的 skin 测试仍从干净缓存开始，消除 `bun run test` 分片内顺序依赖；将 `packages/ui/src/control-ui/skin-loader.ts` 与 `packages/ui/src/control-ui/skin.test.tsx` 加入 Wave w5_convergence allowedScope。
