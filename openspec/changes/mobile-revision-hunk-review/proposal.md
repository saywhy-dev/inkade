# Mobile Revision Hunk-Level Review (Selective Keep / Revert)

## Why
Web already supports per-hunk accept/reject revision review (`InlineTrackChangesViewer.tsx` + `DocumentHistoryReviewView.tsx`), while native Mobile (`apps/mobile/src/editor/{DocumentRevisionDiffView,DocumentRevisionsSheet}.tsx`) currently offers only read-only diff preview and whole-snapshot restore. Because `@inkade/core` already provides `buildInlineReviewModel` and `reconstructMarkdownFromSuggestions` (proven via `revision-hunk-diff-pbt-and-web-guard`) and `sdk.documents.update` already enforces `CommandPipeline`, `expectedVersion`, 6-mouth Scope, inline `#tag`, and inline blob ref reconciliation, Mobile can deliver selective hunk-level review with zero new server endpoints and zero DB DDL.

## What Changes
- **Mobile hunk-level keep/revert controls (`apps/mobile/src/editor/DocumentRevisionDiffView.tsx`, `DocumentRevisionsSheet.tsx`)**:
  - For `document.kind !== "outline"` when viewing a non-current historical revision with `hunks.length > 0`, build the review model using `@inkade/core`'s `buildInlineReviewModel(rev.contentMarkdown, document.contentMarkdown)`.
  - Render each hunk with a compact native toggle ("Keep current" / "Revert this change"), show the count of hunks marked for revert, and provide a guarded "Apply review" button (disabled while offline/disconnected or submitting) alongside the existing whole-snapshot "Restore" action.
  - Submit reconstructed Markdown via `client.documents.update(document.id, { contentMarkdown, expectedVersion: document.version, changeSummary })` using `reconstructMarkdownFromSuggestions(model.segments, decisions, "new")`.
  - On `409 VERSION_CONFLICT`, show a clear conflict warning toast, keep the sheet open, and preserve the user's current hunk selections.
  - Strictly reset local hunk decisions when switching `document.id`, changing selected revision version, or closing the sheet.
  - Keep `outline` documents strictly on whole-snapshot restore (no Markdown hunk write-back).
- **Symmetric i18n (`packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`)**:
  - Add matching plain-language Chinese and English keys for hunk keep/revert toggles, revert count, apply button, and version-conflict feedback (100% key symmetry; zero edits to `common.ts` or `settings.ts`).

## Capabilities

### New Capabilities
- `document-revision-hunk-review`: Native Mobile selective keep/revert review over historical `article`/`clip` revisions reusing `@inkade/core` `buildInlineReviewModel` / `reconstructMarkdownFromSuggestions` and `sdk.documents.update` with `expectedVersion`.

### Modified Capabilities
<!-- None. -->

## Out of Scope / Non-Goals
- Adding duplicate diff engines or new REST endpoints (reuses existing SSOT).
- Markdown hunk write-back on `outline` documents (preserves stable `nodeId` & `AdeThreadBinding`).
- Modifying `apps/mobile/app/**` route shells (`<= 220L` invariant preserved).
- Touching `packages/i18n/src/locales/{common,settings}.ts` (active in `inkade-hotkeys`).

## Impact
- `apps/mobile/src/editor/DocumentRevisionDiffView.tsx`
- `apps/mobile/src/editor/DocumentRevisionsSheet.tsx`
- `apps/mobile/src/editor/` unit tests
- `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`
