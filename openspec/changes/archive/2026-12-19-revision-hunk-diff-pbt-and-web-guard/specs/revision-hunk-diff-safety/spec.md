# revision-hunk-diff-safety Specification

## Purpose

Verify mathematical round-trip invariants of Inkade's single-source revision hunk diff and reconstruction engine (`packages/core/src/track-changes/diff-model.ts`) and ensure Web history review preserves user hunk decisions across `409 VERSION_CONFLICT` errors while blocking Markdown write-back on `outline` documents.

## ADDED Requirements

### Requirement: Single-Source Revision Hunk Reconstruction Invariants
`buildInlineReviewModel` and `reconstructMarkdownFromSuggestions` SHALL deterministically partition `oldMarkdown` and `newMarkdown` into unchanged segments and `SuggestionHunk` entries such that full acceptance equals `newMarkdown`, full rejection equals `oldMarkdown`, and toggling one hunk decision never alters any other hunk or unchanged segment.

#### Scenario: Arbitrary Markdown inputs satisfy full-accept, full-reject, and single-hunk isolation invariants
- **WHEN** `fast-check` generates pairs of Markdown documents covering empty strings, trailing newlines, repeated lines, CJK characters, and callout headers
- **THEN** reconstructing with all `accepted` (or `pendingFallback: "new"`) equals `newMarkdown`, all `rejected` (or `pendingFallback: "old"`) equals `oldMarkdown`, and flipping any single hunk affects only that hunk's text

### Requirement: Web History Review Preserves Hunk Decisions on Conflict and Protects Outlines
Web history review SHALL submit reconstructed Markdown through `sdk.documents.update` with `expectedVersion`, keep the user's hunk decisions intact without closing the review view when the server returns `409 VERSION_CONFLICT`, and forbid Markdown write-back on `outline` documents.

#### Scenario: Concurrent version conflict leaves selected hunk decisions intact
- **WHEN** a user toggles hunk decisions in `DocumentHistoryReviewView` and submits while the server returns `InkadeApiError(409, "VERSION_CONFLICT", ...)`
- **THEN** an error notification is shown, `onWritebackSuccess` is not invoked, and the user's hunk selections remain intact inside the open review view
