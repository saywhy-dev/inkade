# entity-draft-and-autosave-lifecycle Specification

## Purpose

统一 Web 工作区实体属性、任务抽屉、批注编辑与创建类弹窗的提交时机、防丢拦截、失败保留/回滚与 IME 输入法保护，消除每键写库弹 Toast 与关闭静默丢稿。

## Requirements

### Requirement: 3A-3 属性与实体提交批次化与失败回滚
项目自定义属性编辑 SHALL 采用失焦（`onBlur`）或 `Enter` 批次提交而非每次按键直写服务端，单次编辑仅发出一次更新请求与一次反馈；任意属性（含 `SchemaTypedFieldControl`）提交失败时 SHALL 回滚或明确标脏并保留用户输入，不得在界面残留看似已保存的脏值。

#### Scenario: 在项目自定义属性输入框连续输入文本
- **WHEN** 用户在 `ProjectCustomPropertiesSection` 文本或数字字段连续键入多个字符后失焦提交
- **THEN** 键入过程中不向服务端发请求也不弹成功 Toast，失焦或按 Enter 时仅发送一次保存请求，失败时回滚并提示错误

### Requirement: 3A-4 抽屉与批注草稿防丢
`TaskDetailDrawer` 关闭前 SHALL 等待待提交文本 flush 完成，失败时阻止静默丢弃并保留用户草稿与错误提示，切任务重开不得残留上一任务草稿；`InspectorAnnotationsTab` SHALL 仅在提交成功后清空输入草稿，失败时保留已输入文本。

#### Scenario: 任务抽屉网络失败时关闭与批注提交失败
- **WHEN** 用户在任务抽屉修改标题或笔记后在网络异常下点击关闭，或在文档 Inspector 提交新批注时请求失败
- **THEN** 任务抽屉保留未保存草稿并显示保存失败提示而不静默丢失；批注输入框保留已键入文本供重试

### Requirement: 3A-4b 创建弹窗防误关与 IME 组合保护
创建类弹窗（`CreateSpaceDialog`、`CreateProjectDialog`、`SavedViewCreateDialog`、`TasksSaveViewDialog`）在存在未保存修改时关闭 SHALL 触发 `useDraftCloseGuard` 拦截确认；支持 `Enter`/`Escape` 的行内输入（`TaskDetailSubtasksSection`、`TasksSaveViewDialog`、`TaskAttributeFields`）SHALL 校验 `isComposing` 防止中文输入法误提交，`LibraryTagEditDialog` 的 `Cmd/Ctrl+Enter` SHALL 在标签输入框聚焦时触发保存。

#### Scenario: 使用中文输入法在子任务或视图命名框按 Enter 选词
- **WHEN** 用户处于 IME 组合态按下 Enter 确认候选词
- **THEN** 系统不触发提前提交或关闭弹窗

### Requirement: Site-Wide CJK IME Enter Protection and Tab-Close Dirty Draft Flush
Every `onKeyDown(Enter)` form submission or focus transition across the workspace (`QuickCaptureFormFields`, `TaskDetailCommentsSection`, `AgendaTaskQuickEditor`, `ScopeTreeSections`, and sibling controls) SHALL ignore `isImeReactKeyEvent` composition strokes, and closing an internal workspace tab via `closeTab` SHALL flush active save handlers or prompt for confirmation before discarding unsaved edits.

#### Scenario: Confirming CJK IME candidate text or closing a dirty workspace tab
- **WHEN** a user presses `Enter` during CJK IME composition inside Quick Capture, Task Comments, Quick Editor, or Scope Rules, or triggers `closeTab` on a document tab with unsaved changes
- **THEN** IME composition never prematurely submits or shifts focus, and `closeTab` drains active save handlers or prompts confirmation rather than silently dropping dirty drafts
