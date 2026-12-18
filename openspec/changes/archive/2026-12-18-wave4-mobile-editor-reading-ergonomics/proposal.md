# Wave 4 · 原生移动端阅读器与编辑器手感精修（M3 · 8.3）

> **归档与替代声明（2026-12-18）**：本草案已归档至 `openspec/changes/archive/2026-12-18-wave4-mobile-editor-reading-ergonomics/`。其涵盖的移动端嵌入式阅读/编辑体验与窄屏排版重构已被 `openspec/changes/archive/2026-12-16-mobile-editor-and-reading-overhaul/` 与 `openspec/changes/archive/2026-12-17-mobile-v2-3-full-redesign/` 提前覆盖落地，并在后续外部计划 `post-v3-high-value-backlog` 的 Cut List 中正式移出待办，不再单独实施。

## Why

Foundation V3.5 已将移动端嵌入式编辑器独立拆包为 `packages/editor-host`（`@inkade/editor-host`，直出 `apps/mobile/assets/web-dist` 并由 `editor-host-layer-purity` 隔离 SDK 依赖）。随着原生 Mobile App 确立为移动端主力终端，手机长文阅读与编辑中的四类高频手感短板现已无搬家冲突、具备精修条件：文档属性区在窄屏首屏占位过高、长文选字后缺乏就近的批注/引用/转待办动作条、宽表格与长代码块容易撑破窄屏视口，以及软键盘弹出时底栏与光标避让不稳定。

## What Changes

- **阅读滚动压缩属性头区**：在长文向下滚动时平滑收起或压缩文档属性与元信息头区，把有效阅读视口留给正文；回滑顶部或点击紧凑指示条即可还原。
- **选字就近操作条（批注 / 引用 / 转待办）**：经 `packages/editor-host/src/bridge-contract.ts` 与 `apps/mobile/src/editor/editor-canvas-protocol.ts` 扩展受 `sessionToken` 与 `isTrustedCanvasMessageEvent` 保护的选区动作消息，在选字就近呈现原生或桥接操作条，支持一键创建高亮批注、复制/摘录带出处引用、以及转为关联任务。
- **宽表格与代码块横向独立内滚**：在 `packages/editor-host/src/mobile-editor-canvas.css` 与阅读样式层隔离宽表格与代码块的横向滚动容器，确保正文容器 `scrollWidth <= clientWidth` 零整页横向溢出，同时不误触外层返回手势。
- **软键盘避让与光标可视收敛**：协同 `apps/mobile/src/editor/keyboard-sticky-adapter.ts`、`useActiveKeyboardHeight.ts` 与 `packages/editor-host/src/MobileEditorCanvasPage.tsx`，在输入焦点变化或切换格式矩阵时自动把当前光标滚动至键盘工具条上方安全可视区。

## Capabilities

### New Capabilities

- `mobile-editor-reading-ergonomics`: 原生移动端阅读与编辑的窄屏人体工学能力，包括滚动压缩属性头区、选字就近批注/引用/转待办操作、宽表格与代码块横向独立内滚，以及软键盘光标避让。

### Modified Capabilities

<!-- None: 扩展独立 @inkade/editor-host 与 apps/mobile/src/editor 交互细节，不破坏既有 editor-host 隔离与离线闭包契约。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/editor-host`：`src/{MobileEditorCanvasPage.tsx,mobile-editor-canvas.css,mobile-editor.css,useMobileEditorSelectionActions.ts,useMobileEditorBridge.ts,bridge-contract.ts}`（严守零 `@inkade/sdk` 依赖、`sessionToken` 无条件校验、严格 CSP / Mermaid `strict` / KaTeX `trust: false`）
  - `apps/mobile`：`src/editor/{DocumentReaderChrome.tsx,DocumentReaderFloatingBar.tsx,DocumentEditChrome.tsx,DocumentCanvasSurface.tsx,DocumentDetailChromeOverlay.tsx,MobileEditorKeyboardToolbar.tsx,keyboard-sticky-adapter.ts,useActiveKeyboardHeight.ts,useReadingProgressTracker.ts,editor-canvas-protocol.ts}`（严守 `apps/mobile/app/** <= 220L`）
  - `packages/i18n`：`locales/{zh-CN,en-US}/mobile.ts`（双语 100% 对称）
  - `e2e/mobile-editor-bridge.spec.ts` 与 `apps/mobile/assets/web-dist`（通过 `prepare:mobile-editor` + `verify:mobile-editor` 校验 SHA-256 parity 与包体积红线）
- **零 DB DDL / 零服务端协议变更 / 零新增第三方依赖**。
