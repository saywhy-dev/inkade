# Tasks — Wave 4 · 原生移动端阅读器与编辑器手感精修（M3 · 8.3）

> **归档状态**：本任务清单已过期并归档；对应能力已被 Mobile V2.3（`2026-12-16-mobile-editor-and-reading-overhaul` 与 `2026-12-17-mobile-v2-3-full-redesign`）替代覆盖，切勿从本文件继续派发新任务。

对照 [design.md](./design.md) 与 [spec.md](./specs/mobile-editor-reading-ergonomics/spec.md) 执行。严守 `editor-host-layer-purity`（零 SDK）、无条件 `sessionToken`、`apps/mobile/app/** <= 220L` 与零 DB DDL。

## 1. 滚动压缩属性头区

- [ ] 1.1 在 `apps/mobile/src/editor/useReadingProgressTracker.ts` 与 `useDocumentChromeState.ts` 中加入带滞后阈值的属性头区折叠状态机（向下滚动压缩、回滑顶部或点击紧凑栏恢复），接入 `DocumentReaderChrome.tsx` 并补充双语文案与单测。

## 2. 选字就近批注、引用与转待办

- [ ] 2.1 在 `packages/editor-host/src/bridge-contract.ts` 与 `apps/mobile/src/editor/editor-canvas-protocol.ts` 扩展选区动作消息 schema（保留无条件 `sessionToken` 与来源校验 + 负例测试），更新 `packages/editor-host/src/useMobileEditorSelectionActions.ts` 上报选区锚点与坐标。
- [ ] 2.2 在 `apps/mobile/src/editor/DocumentReaderFloatingBar.tsx` 与 `useDocumentActions.ts` 承接选字就近的“批注 / 引用 / 转待办”动作流，补齐原生单测与 `e2e/mobile-editor-bridge.spec.ts` 回归用例。

## 3. 宽表格与代码块横向独立内滚

- [ ] 3.1 在 `packages/editor-host/src/mobile-editor-canvas.css` 与 `mobile-editor.css` 为宽表格与代码块增加独立横向滚动容器、溢出边缘提示与 `overscroll-behavior-x: contain`，验证 390px 窄屏零页面级横向溢出并补回归测试。

## 4. 软键盘避让与光标可视校准

- [ ] 4.1 协同 `apps/mobile/src/editor/useActiveKeyboardHeight.ts`、`keyboard-sticky-adapter.ts`、`MobileEditorKeyboardToolbar.tsx` 与 `packages/editor-host/src/MobileEditorCanvasPage.tsx`，实时同步底部键盘与工具条高度至 `--inkade-mobile-keyboard-inset` 并校准光标落点至安全可视区，补单测与桥接测试。

## 5. 全量门禁与离线闭包验收

- [ ] 5.1 执行 `bun run prepare:mobile-editor && bun run verify:mobile-editor`、`bun run check:static`、uncached `bun run lint`、`bun run typecheck`、`bun test packages/editor-host/ apps/mobile/`、`bun run test:e2e -- e2e/mobile-editor-bridge.spec.ts` 与 `openspec validate wave4-mobile-editor-reading-ergonomics --strict`，确认零死导出、零包闭包漂移与零棘轮回退。
