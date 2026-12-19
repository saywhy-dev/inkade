# Revision Hunk Diff Property Tests & Web Conflict Safety

## Why
Audit of `wave4-revision-hunk-review` against `main @ 753c1b42` revealed that Inkade already ships a single-source hunk diff and selective reconstruction engine (`packages/core/src/track-changes/diff-model.ts`: `buildInlineReviewModel`, `reconstructMarkdownFromSuggestions`) plus Web's full inline accept/reject review flow (`InlineTrackChangesViewer.tsx`, `DocumentHistoryReviewView.tsx`, `useHistoryReviewMutations.ts`) committing through `UPDATE_DOCUMENT_ENDPOINT` with `expectedVersion`. Building a second diff engine in `packages/core/src/diff.ts` and a second REST endpoint would duplicate existing SSOT code. What actually remains before Mobile reuses this core engine is property-based proof of round-trip invariants and explicit Web 409/outline guard verification.

## What Changes
- **Property-based tests on existing SSOT (`packages/core/src/track-changes/diff-model.test.ts`)**:
  - Add `fast-check` property tests proving three mathematical invariants across arbitrary Markdown strings (including empty strings, trailing newlines, Unicode/CJK, and callout headers):
    1. All hunks `accepted` (or `pendingFallback: "new"`) reconstructs `newMarkdown` identically;
    2. All hunks `rejected` (or `pendingFallback: "old"`) reconstructs `oldMarkdown` identically;
    3. Flipping a single hunk's decision changes only that hunk's slice and never mutates any other hunk or unchanged segment.
  - Fix root cause directly in `packages/core/src/track-changes/diff-model.ts` only if `fast-check` shrinks a real counterexample.
- **Web history review 409 & outline guard verification**:
  - Add focused tests covering `apps/web/src/features/docs/history/{DocumentHistoryReviewView,useHistoryReviewMutations}.tsx*` to prove: (a) a `409 VERSION_CONFLICT` on `applyMarkdownMutation` surfaces an error toast, does NOT invoke `onWritebackSuccess`, and preserves the user's current hunk selections in `InlineTrackChangesViewer`; (b) `outline` documents never invoke Markdown write-back and only allow whole-snapshot `restoreRevision`.
- **Zero new REST endpoints, zero DB DDL, zero duplicate diff engines.**

## Capabilities

### New Capabilities
- `revision-hunk-diff-safety`: Property-tested mathematical invariants for `buildInlineReviewModel` / `reconstructMarkdownFromSuggestions` and verified Web `409 VERSION_CONFLICT` selection preservation + `outline` non-Markdown guard.

### Modified Capabilities
<!-- None. -->

## Out of Scope / Non-Goals
- Adding duplicate `computeRevisionDiffHunks` / `applyRevisionHunkDecisions` in `packages/core/src/diff.ts`.
- Adding a new REST endpoint when `UPDATE_DOCUMENT_ENDPOINT` already enforces `CommandPipeline`, `expectedVersion`, 6-mouth Scope, inline `#tag`, and `reconcileInlineBlobRefsInTx`.
- Native Mobile hunk review UI (split cleanly into sibling change `mobile-revision-hunk-review`).

## Impact
- `packages/core/src/track-changes/diff-model.test.ts` (and `diff-model.ts` only if PBT finds a genuine bug)
- `apps/web/src/features/docs/history/` test files (and minimal `useHistoryReviewMutations.ts` conflict-message polish only if needed)
