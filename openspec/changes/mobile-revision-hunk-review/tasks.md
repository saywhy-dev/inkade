# Tasks: Mobile Revision Hunk-Level Review

## 1. Symmetric Mobile i18n Keys

- [ ] 1.1 Add symmetric plain-language keys for hunk keep/revert toggles, reverted count summary, apply review button, and version-conflict feedback in `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` (zero edits to `common.ts` or `settings.ts`); verify with `bun run check:i18n`.

## 2. Mobile Hunk-Level Review UI & Safe Submission

- [ ] 2.1 Upgrade `apps/mobile/src/editor/DocumentRevisionDiffView.tsx` and `apps/mobile/src/editor/DocumentRevisionsSheet.tsx` to build hunk models with `@inkade/core`'s `buildInlineReviewModel`, render per-hunk keep/revert toggles and apply button for non-`outline` historical revisions, submit via `client.documents.update` with `expectedVersion` and `reconstructMarkdownFromSuggestions(..., "new")`, guard against double submits/offline state, keep decisions open on `409 VERSION_CONFLICT`, and reset decisions on sheet close, document switch, or revision switch.

## 3. Tests, Verification & Archive

- [ ] 3.1 Add unit tests covering selective single-hunk revert payload, all-keep disabled apply button, `outline` hiding hunk controls, `409 VERSION_CONFLICT` preserving sheet & decisions, and decision reset on revision/document switch; run `bun test apps/mobile/src/editor/`, `bun run check:i18n`, `bun run lint:changed`, `bun run typecheck`, `bun run check:static`, and `openspec validate mobile-revision-hunk-review --strict`, then archive and merge locally.
