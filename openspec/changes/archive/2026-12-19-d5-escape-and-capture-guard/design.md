# Design: D5 Cross-Tab `/capture` Guard & Outline Emergency Ops Escape Export

## Context
See `proposal.md`. Zero file overlap with `inkade-hotkeys`, Milestone B, Milestone C, or Milestone D. Reuses `apps/web/src/lib/storage.ts` wrappers (`readStorageJson`, `writeStorageJson`, `removeStorageKey`) and `InkadeClient.setMutationGuard` established in Milestone A.

## Decisions

### 1. Per-Origin Cross-Tab D5 Flag (`apps/web/src/lib/protocol-mismatch-storage.ts` or helper)
- Key prefix: `inkade:protocol-mismatch-blocked:v1:<normalizedOrigin>` (derived with `normalizeBaseUrl(serverUrl)` from `@inkade/core`, keeping multiple servers isolated).
- Payload: `{ readonly blocked: true; readonly reason: string | null; readonly updatedAt: string }` written when `blocked === true`; key removed via `removeStorageKey` when `blocked === false` or on session reset/logout.
- `WebSyncProvider.tsx` updates this key in the same effect that calls `sessionConnectivityStore.setProtocolMismatch(nextMismatch)`, refreshes it unconditionally once `runtime.start()` completes cleanly (clearing stale flags left behind by a crashed blocked tab without touching `session-connectivity-store.ts`'s purity), and checks `readProtocolMismatchFlag(serverBaseUrl)` in both its mount and unmount `client.setMutationGuard(...)` callbacks so `<QuickCapturePage>`'s cross-tab guard is never overwritten.
- `QuickCapturePage.tsx` passes `syncProtocolMismatchFlag={false}` to `<WebSyncProvider>` so a standalone `/capture` tab (potentially using a scoped token or degraded store) consumes the cross-tab flag without clearing the main tab's active lock.
- `apps/web/src/lib/user-scoped-storage.ts` includes `PROTOCOL_MISMATCH_FLAG_PREFIX` in `USER_SCOPED_CACHE_STORAGE_PREFIXES` so sign-out/account switches clear the flag without counting it as unsynced draft risk.
- `apps/web/src/features/capture/use-quick-capture-session.ts` reads the flag for the active normalized `connState.serverUrl`, installs `client.setMutationGuard(...)` throwing `new InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)`, and subscribes to `window` `storage` events (handling `event.key === null` clear as unblocked). Because `InkadeHttpTransport` already enforces route-level exemptions, auth/sign-out/sync/read-only `POST` calls stay unblocked automatically.

### 2. Outline Emergency Ops Merging in `apps/web/src/lib/escape-export.ts`
- Define `EMERGENCY_OUTLINE_OPS_PREFIX = "inkade:outline-emergency-ops:v1:"` matching `apps/web/src/features/shell/unload-draft/outline-reconcile.ts:19`.
- Inside `exportSupplementalEscapeDrafts()`:
  - Skip entries whose parsed JSON is not an object, whose `operations` is not a non-empty array, or whose key was already recorded.
  - Extract `docId` after the last `:` in the key suffix (`<workspaceScope>:<docId>`).
  - Emit a `SupplementalEscapeDraft` entry with `id: "outline-ops:${docId}"`, `title: "Outline emergency ops (${docId})"`, `contentMarkdown` containing a concise operation summary plus fenced JSON of `operations`, and `updatedAt` from the snapshot (fallback `new Date().toISOString()`).
  - Because `buildEscapeZipFiles` and `buildEscapeMarkdownText` already serialize `supplementalDrafts` into `supplemental-drafts.json`, `drafts/local-*.md`, and single-file Markdown output, zero extra archive format changes or `packages/sdk` signature changes are required.
- Note on owner filtering: `exportSupplementalEscapeDrafts()` intentionally preserves every recoverable local draft on disk during escape export (consistent with existing `inkade:doc-emergency-draft:v1:` handling so users never lose unpushed work across relogin/token rotation).

## Risks / Trade-offs
- **[Risk] Stale `inkade:protocol-mismatch-blocked:v1:*` flag left behind if the main tab crashes while blocked** → Acceptable fail-closed behavior: next healthy main-tab boot calls `setProtocolMismatch({ blocked: false, ... })` and clears the key, restoring `/capture` writes immediately.
- **[Risk] Existing unit tests for `escape-export.ts` or `use-quick-capture-session.ts` share global `localStorage`** → Clear new test keys cleanly in `beforeEach`/`afterEach`.
