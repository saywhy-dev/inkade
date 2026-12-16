# Design — Wave 4 · 原生移动端阅读器与编辑器手感精修（M3 · 8.3）

## Context

V3.5 已将原 `apps/web/src/features/mobile-editor/**` 完整迁移至独立包 `packages/editor-host`（零 `@inkade/sdk` 依赖，通过 `packages/editor-host/src/bridge-contract.ts` 与原生 `apps/mobile/src/editor/editor-canvas-protocol.ts` 通信，打包产物经 `prepare:mobile-editor` 同步至 `apps/mobile/assets/web-dist`）。本设计在此清洁分层之上，集中解决手机窄屏阅读与写作的四项核心手感痛点。

## Goals / Non-Goals

**Goals:**
- 滚动阅读时自动压缩属性头区，释放手机阅读视口。
- 选字后就近弹出批注 / 引用 / 转待办动作，复用受 `sessionToken` 与来源校验保护的桥接契约。
- 宽表格与长代码块严格横向独立内滚，零整页溢出。
- 软键盘与格式矩阵工具条高度动态同步至画布，确保光标始终在可视区内。
- 全程遵守 `editor-host-layer-purity`、`verify:mobile-editor` 包体积与闭包禁令，以及 `apps/mobile/app/** <= 220L`。

**Non-Goals:**
- 不改动 Web 端桌面阅读器或 `apps/server/**` / `packages/db/**`。
- 不在 `packages/editor-host` 引入 `@inkade/sdk`、网络请求或新第三方富文本插件。
- 不破坏 App Store 2.5.2 / 4.7.2 全离线本地静态包约束。

## Decisions

### D1 · 属性头区滚动压缩（状态机收敛在原生 Chrome）
- 利用 `apps/mobile/src/editor/useReadingProgressTracker.ts` 与 `useDocumentChromeState.ts` 已有的滚动进度/方向信号，增加滞后阈值（hysteresis，避免临界点抖动）驱动 `DocumentReaderChrome.tsx` 在 `expanded` / `compact` 两态间平滑切换。
- 动效时长使用统一动效令牌；用户点按紧凑头栏或回滑至顶部区间恢复展开。

### D2 · 选字就近动作经 `bridge-contract.ts` 单一安全通道
- 复用并扩展 `packages/editor-host/src/useMobileEditorSelectionActions.ts` 与 `bridge-contract.ts`（Zod 严格 schema + 无条件 `sessionToken` + `isTrustedCanvasMessageEvent`），新增结构化选区动作 payload（`action: "annotate" | "quote" | "create_task"`, `quote`, `prefixContext`, `suffixContext`, `rect`）。
- 原生侧 `apps/mobile/src/editor/useDocumentActions.ts` / `DocumentReaderFloatingBar.tsx` 消费该消息并调起原生批注输入、带出处剪贴板/摘录或任务创建流程，保持 `packages/editor-host` 零 SDK 耦合。

### D3 · 宽表格与代码块容器级横向内滚
- 在 `packages/editor-host/src/mobile-editor-canvas.css` 与 `mobile-editor.css` 为表格包裹容器与 `pre` 代码块设定 `max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain;`，并配置渐变边缘提示，防止横向滑动被外层导航返回手势劫持或引发页面级溢出。

### D4 · 键盘高度下发与光标可见性校准
- 结合 `apps/mobile/src/editor/useActiveKeyboardHeight.ts`、`keyboard-sticky-adapter.ts` 与 `MobileEditorKeyboardToolbar.tsx`，把实时底部遮挡高度（系统键盘 + 工具条/格式矩阵）通过桥接消息同步给 `MobileEditorCanvasPage.tsx`（映射为 CSS 变量 `--inkade-mobile-keyboard-inset`）。
- 画布侧在 `selectionchange`、焦点获得及键盘高度变化时调用 `scrollIntoView` / 坐标校准，确保光标距离可视底部保留安全缓冲（>= 24px）。

## Risks / Trade-offs

- [新增桥接消息与样式可能推高离线包体积接近 7.00 MiB advisory 线] → 仅写轻量 CSS 与薄 TypeScript 消息，零新增依赖，并通过 `prepare:mobile-editor && verify:mobile-editor` 严格验证不超 8.50 MiB 硬顶与静态闭包禁令。
- [真机 iOS / Android 软键盘事件时序差异] → 抽象纯函数避让计算并覆盖 WebView 桥接 E2E，同时在验收记录中如实标注未跑真机设备的 `untested` 项，不以模拟替代真机验收。
