# document-revision-hunk-review Specification

## Purpose

Bring selective hunk-level keep/revert review over historical `article` and `clip` document revisions to native Mobile by reusing `@inkade/core`'s `buildInlineReviewModel` / `reconstructMarkdownFromSuggestions` and `sdk.documents.update` with optimistic `expectedVersion` locking.

## ADDED Requirements

### Requirement: Native Mobile Selective Hunk Keep/Revert Over Historical Revisions
For non-`outline` documents comparing a historical revision against the current version, `DocumentRevisionDiffView` and `DocumentRevisionsSheet` SHALL render per-hunk keep/revert toggles, submit reconstructed Markdown via `sdk.documents.update` with `expectedVersion`, preserve hunk decisions across `409 VERSION_CONFLICT`, reset decisions on close or target switch, and keep `outline` documents restricted to whole-snapshot restore.

#### Scenario: User reverts one of multiple changed hunks on Mobile and applies safely
- **WHEN** an `article` or `clip` revision differs from the current document across 3 hunks, the user toggles 1 hunk to revert, and taps Apply
- **THEN** Mobile sends `documents.update` with `expectedVersion` equal to the reviewed current version and `contentMarkdown` restoring only that 1 hunk while preserving the other 2 hunks and unchanged content

#### Scenario: Version conflict preserves Mobile hunk selections without closing the sheet
- **WHEN** the user selects hunk reverts on Mobile and taps Apply while the server returns `409 VERSION_CONFLICT`
- **THEN** Mobile displays a clear conflict warning toast, keeps the sheet open, and preserves the user's selected hunk decisions

#### Scenario: Outline documents never expose Markdown hunk write-back on Mobile
- **WHEN** the user opens revision history for a document with `kind === "outline"`
- **THEN** hunk keep/revert toggles and Apply are hidden and only whole-snapshot restore remains available
