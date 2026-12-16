# Spec Delta — clipper-shared-submission-and-ui-consistency

## Purpose

统一 Clipper 浏览器扩展在 Popup、SidePanel 与 Content Reader 三端的剪藏提交编排与反馈语义，收敛 Extension 页面的裸控件至 `@inkade/ui`，并在体积红线内规范 Shadow DOM 薄原语。

## ADDED Requirements

### Requirement: 3D-5 Clipper 三端共享剪藏提交编排
`apps/clipper/src/shared/` SHALL 提供统一的 `buildClipPayload()` 与 `submitClipWithFeedback()`，供 Popup、SidePanel 与 Content Reader/HUD 共用，确保三端拥有一致的去重、错误提示与自动关闭行为。

#### Scenario: 分别从 Popup、SidePanel 与网页 Reader HUD 触发剪藏
- **WHEN** 用户在三种入口剪藏同一网页或划词片段（含网络失败重试场景）
- **THEN** 三端均通过共享提交编排构造规范 payload、呈现一致的反馈与错误处理

### Requirement: 3D-6 Clipper Extension 与 Shadow DOM UI 收敛
Extension 页面层（`PopupAiSummarySection`、`PopupDetailsDisclosure`、`SidePanelHighlightsCard`、`TemplateToolbar`、`TemplateDirectory`）的裸控件 SHALL 迁移至 `@inkade/ui`；Content Shadow DOM 层 SHALL 抽象映射 `PAGE_UI_TOKENS` 的薄原语（`InkButton`、`InkTag`、`InkToast`），同时严守体积预算（`content-loader.js <= 15KB`、`content-page-ui.js <= 650KB`、`background.js <= 1250KB`）。

#### Scenario: 构建 Clipper 扩展并检查体积与组件一致性
- **WHEN** 完成 Extension 与 Shadow DOM 原语收口后执行扩展构建
- **THEN** Extension 页面零多余裸控件，Shadow DOM 内嵌交互样式统一，且全部 3 个产物均在体积上限之内
