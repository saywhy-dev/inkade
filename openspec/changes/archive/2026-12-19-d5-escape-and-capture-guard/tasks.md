# Tasks: D5 Cross-Tab `/capture` Guard & Outline Emergency Ops Escape Export

## 1. Cross-Tab D5 Flag & Standalone `/capture` Guard

- [x] 1.1 Add safe storage helpers (`read/write/clearProtocolMismatchFlag` keyed by `normalizeBaseUrl(serverUrl)`) using `apps/web/src/lib/storage.ts`, mirror `protocolMismatch.blocked` from `apps/web/src/features/sync/WebSyncProvider.tsx`, and wire `client.setMutationGuard(...)` + `storage` event updates in `apps/web/src/features/capture/use-quick-capture-session.ts` (blocking synced domain writes with `InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)`, leaving auth/sync/recovery/read-only `POST` exempt); add unit tests proving cross-tab block/unblock/origin-isolation/exempt routes.

## 2. Web Escape Export Outline Emergency Ops

- [x] 2.1 Extend `exportSupplementalEscapeDrafts()` in `apps/web/src/lib/escape-export.ts` to include non-empty `inkade:outline-emergency-ops:v1:` snapshots (formatted summary + fenced JSON, resilient to malformed JSON and empty `operations`, zero `sync-engine`/`sdk` API changes); add unit tests covering ZIP (`supplemental-drafts.json` + `drafts/local-outline-ops-*.md`), Markdown export, empty arrays, and malformed payloads.

## 3. Verification & Archive

- [x] 3.1 Run `bun test apps/web/src/features/capture/ apps/web/src/lib/escape-export.test.ts apps/web/src/features/sync/session-exit-guard.test.tsx`, `bun run lint:changed`, `bun run typecheck`, `bun run check:static`, and `openspec validate d5-escape-and-capture-guard --strict`, then archive and merge locally.
