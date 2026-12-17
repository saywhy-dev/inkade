# unified-shortcuts-and-overlay-registry Specification

## Purpose

以单一快捷键注册与 `overlayOwnerId` 自排除机制替代 7 份散落守卫，解决按键冲突、浮层穿透与自吞，并强制所有浮层具备统一标记、一致关闭交互与名实相符的组件命名。

## Requirements

### Requirement: 3B-5 单一快捷键守卫与按键冲突消除
1. 全局与局部快捷键 SHALL 统一通过 `useAppShortcut` 注册，内置 `isImeEvent`、`isEditableEventTarget` 与支持 `overlayOwnerId` 自排除的全局浮层检测，删除 7 份本地手写 `keydown` 守卫；
2. 消除 `c` 键在全局 QuickCapture 与 Agenda 新建日程间的非确定性竞争，明确 `e` 键作用域（移除注册表中未实现的 Daily `E` 假声明或补齐实现）；
3. `Cmd/Ctrl+S` SHALL 在 Outline、Task 抽屉与 Inspector 拦截浏览器“保存网页”并触发安全 flush；`Cmd/Ctrl+F`、`InlineTrackChangesViewer`（`j/k/y/n/z`）与 `Agenda` 快捷键 SHALL 接入统一浮层守卫；输入框聚焦时 `Cmd/Ctrl+W` SHALL 不误关标签页；`SidePeekDrawer` 内的文档视图 SHALL 通过 `overlayOwnerId` 自排除保留内部快捷键。

#### Scenario: 在 SidePeekDrawer 内按文档快捷键或在弹窗打开时按 Cmd+F
- **WHEN** 用户在 `SidePeekDrawer` 中按 `e` 切换文档编辑，或在任意 Dialog 打开时按 `Cmd/Ctrl+F`
- **THEN** `SidePeekDrawer` 内部文档快捷键正常响应不被自身 Drawer 吞掉；Dialog 打开时 `Cmd/Ctrl+F` 不穿透触发底层文档查找栏

### Requirement: 3B-6 强制浮层识别标记、关闭契约与命名修正
所有浮动表面（包含 `PdfStudyViewer` 选区颜色浮层与 `AgendaAnchoredPopover`）SHALL 统一携带 `data-inkade-ui-overlay="true"` 并接入统一 `Esc` 与外部点击关闭逻辑；名实不符的浮层组件（`GlobalShortcutsDialog`、`MobileViewSwitcherSheet`、`ConflictResolutionDrawer`）SHALL 按其实际渲染容器统一命名并全仓迁移调用点（零兼容别名）。

#### Scenario: 打开 PDF 选区浮层并按 Escape 或点击空白处
- **WHEN** 用户在 PDF 阅读器划选文本弹出颜色浮层后按下 `Escape` 或点击画布外部区域
- **THEN** 浮层被全局守卫识别为活动浮层并干净关闭，不触发底层全局快捷键

### Requirement: Browser-Safe Tab Shortcuts and Single-Tab Web Canvas Relief
`ShellShortcutsBridge` SHALL distinguish Web browsers from Tauri Desktop so Web does not hijack browser-native `Cmd+W` / `Cmd+Shift+T` / `Cmd+1..9` tab shortcuts, and Web workspace chrome SHALL auto-collapse the internal `WorkspaceTabStrip` when `tabs.length <= 1` to reclaim vertical writing height.

#### Scenario: Opening a single workspace route in Web browser vs Desktop app
- **WHEN** a user views a single open document or view (`tabs.length <= 1`) in a Web browser and presses `Cmd+W` or reads the top canvas
- **THEN** the internal `WorkspaceTabStrip` remains collapsed on Web freeing 36–40px of vertical height, while `Cmd+W` is never hijacked away from native browser tab management (whereas Tauri Desktop keeps internal tab bar and tab shortcuts active)
