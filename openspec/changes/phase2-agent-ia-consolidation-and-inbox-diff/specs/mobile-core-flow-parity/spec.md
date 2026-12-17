# Spec Delta

## MODIFIED Requirements

### Requirement: Unified Inbox with Exceptions, Agent Digests, Comment Replies, and Snoozed Bucket
`apps/mobile/src/features/inbox/` SHALL project triage into four segments (`待处理`, `剪藏`, `已延后`, `同步`) where `待处理` surfaces external session approvals (including full `options[]` selection and `adjusted` review notes), conflicts (inline stop + diff review), failed bindings, briefing failures, Agent quiet digests (`undoBatch`), and comment replies alongside clips, with swipe snooze/archive/move and 5s undo.

#### Scenario: Pending ADE approval and Agent quiet digest appear directly in Inbox
- **WHEN** a workspace has a waiting approval carrying `options[]`, a conflict, a comment reply, and an unread Agent digest
- **THEN** all appear in `待处理` with full inline `options[]` + `adjusted` controls, conflict stop/diff, or `batchId` undo without jumping to `/threads`

#### Scenario: Viewing and unsnoozing snoozed items
- **WHEN** a user swipes to snooze an item and opens `已延后`
- **THEN** the item is listed with its wake time and one-tap unsnooze

## ADDED Requirements

### Requirement: In-Place AI Rewrite and Ask Sheet Without Fake ADE Placeholder Tab
Document selection actions and the reader bottom bar SHALL open an in-place sheet supporting **AI 改写** (`client.ai.rewriteStream` red/green diff + apply) and **AI 问答** (`client.ai.askStream`), omitting the legacy hardcoded `ade` tab and unclaimed placeholder dispatch.

#### Scenario: In-place AI rewrite streams and applies a selection revision
- **WHEN** a user triggers `AI 改写` on a text selection and taps `应用到正文`
- **THEN** `client.ai.rewriteStream` streams a diff preview and writes the applied revision back to the document

#### Scenario: Selection sheet omits legacy fake host dispatch tab
- **WHEN** a user opens `DocumentAiAdeSheet` on Mobile
- **THEN** no hardcoded `["codex", "claude-code", "opencode", "paseo"]` fake `ade` tab or unclaimed `PENDING_THREAD_PREFIX` dispatch is offered

## REMOVED Requirements

### Requirement: In-Place AI Rewrite and Real ADE Dispatch Sheet
**Reason**: The hardcoded `ade` tab inside `DocumentAiAdeSheet` fabricated unclaimed `PENDING_THREAD_PREFIX` bindings in standalone Mobile sessions without waking any external tool (`phase1`/`phase2` Zero-Fake-Dispatch contract).
**Migration**: Replaced by `In-Place AI Rewrite and Ask Sheet Without Fake ADE Placeholder Tab`, while real external tool collaboration surfaces in `/inbox` and inline Document/Task views.

### Requirement: Thread Steering Input, Retry, and Archive
**Reason**: The standalone Mobile `/threads` workbench (`app/threads.tsx` and `apps/mobile/src/features/threads/`) is retired under Zero-Legacy IA consolidation (`phase2-agent-ia-consolidation-and-inbox-diff`).
**Migration**: Shared diff and lifecycle utilities migrate to `apps/mobile/src/features/inbox/` or `apps/mobile/src/components/threads/`, and retry, stop/remove, approval decisions (`options[]` + `adjusted`), and diff rollback execute directly inside `/inbox` and document views.
