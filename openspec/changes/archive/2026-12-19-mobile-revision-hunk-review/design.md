# Design: Mobile Revision Hunk-Level Review

## Context
Depends on `revision-hunk-diff-pbt-and-web-guard` confirming `buildInlineReviewModel` / `reconstructMarkdownFromSuggestions` round-trip invariants. Zero file overlap with `inkade-hotkeys`, Milestone B, Milestone C, or Milestone D.

## Decisions

### 1. Reuse Existing `@inkade/core` SSOT & `sdk.documents.update`
- Import `buildInlineReviewModel` and `reconstructMarkdownFromSuggestions` directly from `@inkade/core` (already imported by `apps/mobile/src/components/threads/thread-diff-helpers.ts`).
- Do NOT add new server routes or DB DDL: `client.documents.update(document.id, { contentMarkdown, expectedVersion: document.version, changeSummary })` runs through `CommandPipeline`, 6-mouth Scope pushdown, inline `#tag` authorization, and `reconcileInlineBlobRefsInTx`.
- For `document.kind === "outline"`, hide hunk toggles and apply button completely, keeping only whole-snapshot `restoreRevision` and existing `diff.outlineSnapshotDiffNote`.

### 2. Local State & Decision Lifecycle (`DocumentRevisionsSheet.tsx`)
- Store per-hunk decisions as `Record<string, SuggestionDecision>` (default `"pending"` -> treated as `"new"` / keep current).
- Reset decisions whenever: (a) `visible` becomes `false`, (b) `document.id` changes, or (c) `selectedRevision?.version` changes.
- Disable apply when: `revertedCount === 0` (nothing differs from current), `!isOnline || !isConnected`, or mutation `isPending` (prevent duplicate submits).
- Note on direction: `oldText = rev.contentMarkdown` (selected historical snapshot), `newText = document.contentMarkdown` (current document). Marking a hunk `"rejected"` reverts that hunk back to the selected historical snapshot; `"accepted"` or `"pending"` keeps current text.
- On success: `clearCrashDraft(updated.id)`, update query cache via `inkadeInvalidations.documentChanged`, haptic + success toast, call `onRestored?.(updated)`, and close sheet.
- On `409 VERSION_CONFLICT` (`err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")`): surface explicit conflict warning toast, do NOT close sheet, and do NOT reset hunk decisions.

### 3. Native UI Craft (`DocumentRevisionDiffView.tsx`)
- Use existing `MobileChip` / `MobileButton` / `useMobileTheme` tokens and `triggerSelectionHaptic` (zero hardcoded colors or raw copy).
- Keep the existing `ThreadDiffPreview` and whole-snapshot restore/batch-rollback controls intact below or alongside hunk cards so users never lose the one-tap restore path.
- Keep `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` keys in plain Chinese (no English parenthetical jargon).

## Risks / Trade-offs
- **[Risk] Large revision with many hunks inside a bottom sheet** → Mitigation: Reuse the sheet's existing scroll container and render compact hunk summaries (line range + concise old/new snippet) rather than heavy syntax-highlighted editors.
- **[Risk] `document.version` changes externally while sheet is open** → Mitigation: Submitting always sends the captured `expectedVersion` from the opened revision comparison so the server safely rejects with `409 VERSION_CONFLICT` instead of silently overwriting remote edits.
