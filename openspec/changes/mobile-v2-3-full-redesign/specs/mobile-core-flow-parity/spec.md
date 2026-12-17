# Specification: Web Core-Flow Parity (Unified Inbox, Inline AI/ADE Steering, Space Hub & Projects)

## ADDED Requirements

### Requirement: Unified Inbox with Exceptions, Agent Digests, Comment Replies, and Snoozed Bucket
`apps/mobile/src/features/inbox/` SHALL project triage into four segments (`待处理`, `剪藏`, `已延后`, `同步`) where `待处理` surfaces ADE approvals, conflicts, failed bindings, briefing failures, Agent quiet digests (`undoBatch`), and comment replies alongside clips, with swipe snooze/archive/move and 5s undo.

#### Scenario: Pending ADE approval and Agent quiet digest appear directly in Inbox
- **WHEN** a workspace has a waiting ADE approval, a comment reply, and an unread Agent digest
- **THEN** all three appear in `待处理` with inline approve/diff or undo controls

#### Scenario: Viewing and unsnoozing snoozed items
- **WHEN** a user swipes to snooze an item and opens `已延后`
- **THEN** the item is listed with its wake time and one-tap unsnooze

### Requirement: In-Place AI Rewrite and Real ADE Dispatch Sheet
Document selection actions and the reader bottom bar SHALL open an in-place sheet with two live modes: **AI 改写** (`client.ai.rewriteStream` red/green diff + apply, plus `client.ai.askStream`) and **派发 ADE** (`client.threadBindings.upsert`), replacing legacy fake `/capture` dispatch.

#### Scenario: In-place AI rewrite streams and applies a selection revision
- **WHEN** a user triggers `AI 改写` on a text selection and taps `应用到正文`
- **THEN** `client.ai.rewriteStream` streams a diff preview and writes the applied revision back to the document

#### Scenario: Real ADE thread dispatch from document selection
- **WHEN** a user selects `派发 ADE` and submits an instruction
- **THEN** the app calls `client.threadBindings.upsert` with document/selection context and never redirects to `/capture`

### Requirement: Thread Steering Input, Retry, and Archive
`apps/mobile/src/features/threads/` SHALL add a Steering instruction composer (`useSteerThreadBindingMutation`), retry for failed bindings, and thread archiving alongside semantic diff approval and undo.

#### Scenario: Steering a waiting or running ADE thread
- **WHEN** a user submits a steering prompt inside `ThreadDetailSheet`
- **THEN** `useSteerThreadBindingMutation` sends the steering instruction and updates the thread state

### Requirement: Space Hub and Project Detail with Full Project CRUD
Mobile SHALL provide `app/space/[spaceId].tsx` (Space Hub uniting Docs, Tasks, Projects, and Collaboration) and `app/project/[projectId].tsx` (Project Detail with progress hero, Space breadcrumb, `任务`/`概览` tabs, Main Spec, Milestones, Related Docs) plus Create/Edit Project mutations.

#### Scenario: Navigating to Space Hub and managing a Project
- **WHEN** a user taps a Space row in Library or taps/creates a Project
- **THEN** Space opens `/space/[spaceId]` with multi-domain tabs and Project opens `/project/[projectId]` with working project CRUD
