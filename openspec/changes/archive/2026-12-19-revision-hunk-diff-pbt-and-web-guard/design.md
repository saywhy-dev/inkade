# Design: Revision Hunk Diff Property Tests & Web Conflict Safety

## Context
Supersedes the Core/Server/Web half of legacy `wave4-revision-hunk-review` by reusing Inkade's existing SSOT instead of duplicating it. Mobile UI parity is split into `mobile-revision-hunk-review` so each change stays small, zero-overlap, and independently verifiable.

## Decisions

### 1. Reuse `packages/core/src/track-changes/diff-model.ts` as SSOT
- `buildInlineReviewModel(oldMarkdown, newMarkdown)` and `reconstructMarkdownFromSuggestions(segments, decisions, pendingFallback)` already exist and are used by both Web (`InlineTrackChangesViewer.tsx`) and Mobile (`thread-diff-helpers.ts`).
- Do NOT introduce parallel functions in `packages/core/src/diff.ts` or new routes in `apps/server/src/routes/v1/documents.ts`.
- Add `fast-check` generators spanning empty/single-line/multi-line, repeated lines, callout headers (`> [!NOTE]`), trailing newlines, and CJK text. Keep run counts fast/deterministic (fixed `numRuns`, zero flakes).
- Verify whether `oldMarkdown === "" && newMarkdown !== ""` or trailing `"\n"` exposes any subtle edge case in `reconstructMarkdownFromSuggestions` (note lines 465-469 join `parts` with `"\n"` and check `lineCount > 0 || chosen.length > 0`). Fix any shrunk counterexample at the root cause.

### 2. Web `409 VERSION_CONFLICT` Selection Preservation & Outline Guard
- `useHistoryReviewMutations.ts` already calls `sdk.documents.update(documentId, { contentMarkdown, expectedVersion, changeSummary })` and calls `onWritebackSuccess?.()` strictly in `onSuccess`.
- Verify via component/hook tests that on `InkadeApiError(409, "VERSION_CONFLICT", ...)`:
  1. `onWritebackSuccess` is NOT called;
  2. the review view remains mounted with the user's selected hunk decisions intact;
  3. an error notification is surfaced.
- Verify `doc.kind === "outline"` never triggers `applyMarkdownMutation` and remains restricted to `restoreRevision`.

## Risks / Trade-offs
- **[Risk] `fast-check` discovers a real edge-case mismatch in `diff-model.ts` (e.g. empty old/new or callout boundary)** → Mitigation: Fixing it immediately before `mobile-revision-hunk-review` starts protects both Web and Mobile on the same SSOT.
