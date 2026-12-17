# Spec Delta

## ADDED Requirements

### Requirement: Site-Wide CJK IME Enter Protection and Tab-Close Dirty Draft Flush
Every `onKeyDown(Enter)` form submission or focus transition across the workspace (`QuickCaptureFormFields`, `TaskDetailCommentsSection`, `AgendaTaskQuickEditor`, `ScopeTreeSections`, and sibling controls) SHALL ignore `isImeReactKeyEvent` composition strokes, and closing an internal workspace tab via `closeTab` SHALL flush active save handlers or prompt for confirmation before discarding unsaved edits.

#### Scenario: Confirming CJK IME candidate text or closing a dirty workspace tab
- **WHEN** a user presses `Enter` during CJK IME composition inside Quick Capture, Task Comments, Quick Editor, or Scope Rules, or triggers `closeTab` on a document tab with unsaved changes
- **THEN** IME composition never prematurely submits or shifts focus, and `closeTab` drains active save handlers or prompts confirmation rather than silently dropping dirty drafts
