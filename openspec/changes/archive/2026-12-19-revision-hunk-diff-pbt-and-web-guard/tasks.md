# Tasks: Revision Hunk Diff Property Tests & Web Conflict Safety

## 1. Core Property-Based Tests

- [x] 1.1 Add `fast-check` property tests in `packages/core/src/track-changes/diff-model.test.ts` proving all-`accepted`/`pendingFallback="new"` === `newMarkdown`, all-`rejected`/`pendingFallback="old"` === `oldMarkdown`, and single-hunk decision isolation (covering empty strings, trailing newlines, repeated lines, CJK, and callout headers); fix any shrunk counterexample at root cause in `packages/core/src/track-changes/diff-model.ts`.

## 2. Web Conflict Preservation & Outline Guard Tests

- [x] 2.1 Add focused tests under `apps/web/src/features/docs/history/` proving `409 VERSION_CONFLICT` from `applyMarkdownMutation` surfaces an error notification without calling `onWritebackSuccess` or losing hunk selections in `InlineTrackChangesViewer`, and that `outline` documents never invoke Markdown write-back.

## 3. Verification & Archive

- [x] 3.1 Run `bun test packages/core/src/track-changes/diff-model.test.ts apps/web/src/features/docs/history/`, `bun run lint:changed`, `bun run typecheck`, `bun run check:static`, and `openspec validate revision-hunk-diff-pbt-and-web-guard --strict`, then archive and merge locally.
