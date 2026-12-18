# mobile-core-flow-parity Specification

## Purpose

TBD - created by archiving change mobile-v2-3-full-redesign. Update Purpose after archive.

## Requirements

### Requirement: Unified Inbox with Exceptions, Agent Digests, Comment Replies, and Snoozed Bucket
`apps/mobile/src/features/inbox/` SHALL project triage into four segments (`待处理`, `剪藏`, `已延后`, `同步`) where `待处理` surfaces external session approvals (including full `options[]` selection and `adjusted` review notes), conflicts (inline stop + diff review), failed bindings, briefing failures, Agent quiet digests (`undoBatch`), and comment replies alongside clips, with swipe snooze/archive/move and 5s undo.

#### Scenario: Pending ADE approval and Agent quiet digest appear directly in Inbox
- **WHEN** a workspace has a waiting approval carrying `options[]`, a conflict, a comment reply, and an unread Agent digest
- **THEN** all appear in `待处理` with full inline `options[]` + `adjusted` controls, conflict stop/diff, or `batchId` undo without jumping to `/threads`

#### Scenario: Viewing and unsnoozing snoozed items
- **WHEN** a user swipes to snooze an item and opens `已延后`
- **THEN** the item is listed with its wake time and one-tap unsnooze

### Requirement: In-Place AI Rewrite and Ask Sheet Without Fake ADE Placeholder Tab
Document selection actions and the reader bottom bar SHALL open an in-place sheet supporting **AI 改写** (`client.ai.rewriteStream` red/green diff + apply) and **AI 问答** (`client.ai.askStream`), omitting the legacy hardcoded `ade` tab and unclaimed placeholder dispatch.

#### Scenario: In-place AI rewrite streams and applies a selection revision
- **WHEN** a user triggers `AI 改写` on a text selection and taps `应用到正文`
- **THEN** `client.ai.rewriteStream` streams a diff preview and writes the applied revision back to the document

#### Scenario: Selection sheet omits legacy fake host dispatch tab
- **WHEN** a user opens `DocumentAiAdeSheet` on Mobile
- **THEN** no hardcoded `["codex", "claude-code", "opencode", "paseo"]` fake `ade` tab or unclaimed `PENDING_THREAD_PREFIX` dispatch is offered

### Requirement: Space Hub and Project Detail with Full Project CRUD
Mobile SHALL provide `app/space/[spaceId].tsx` (Space Hub uniting Docs, Tasks, Projects, and Collaboration) and `app/project/[projectId].tsx` (Project Detail with progress hero, Space breadcrumb, `任务`/`概览` tabs, Main Spec, Milestones, Related Docs) plus Create/Edit Project mutations.

#### Scenario: Navigating to Space Hub and managing a Project
- **WHEN** a user taps a Space row in Library or taps/creates a Project
- **THEN** Space opens `/space/[spaceId]` with multi-domain tabs and Project opens `/project/[projectId]` with working project CRUD
