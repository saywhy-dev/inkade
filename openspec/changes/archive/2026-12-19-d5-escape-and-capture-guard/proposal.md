# D5 Cross-Tab `/capture` Guard & Outline Emergency Ops Escape Export

## Why
Milestone A (`kernel-stability-and-gate-hygiene`) closed D5 protocol-mismatch isolation, `InkadeClient.setMutationGuard`, and app-layer `DraftSafetyController` escape merging, leaving two small non-blocking P2 gaps:
1. **Standalone `/capture` bypasses D5**: `apps/web/src/features/capture/use-quick-capture-session.ts:307` creates a standalone `InkadeClient` without `setMutationGuard`, and a standalone `/capture` window does not mount `WebSyncProvider` or observe the main tab's in-memory `sessionConnectivityStore.protocolMismatch.blocked`.
2. **Web escape export omits outline emergency ops**: `apps/web/src/lib/escape-export.ts:81-144` collects new-doc drafts/queues and `inkade:doc-emergency-draft:v1:` article snapshots, but skips `inkade:outline-emergency-ops:v1:` snapshots written by `outline-reconcile.ts` during unload/offline flushes.

## What Changes
- **Cross-tab D5 mismatch flag & `/capture` guard**:
  - Persist the active workspace's D5 blocked boolean per normalized origin via `apps/web/src/lib/storage.ts` when `sessionConnectivityStore.setProtocolMismatch` / `WebSyncProvider` updates `protocolMismatch.blocked` (clearing on unblock or logout).
  - Read that key and subscribe to window `storage` events inside `apps/web/src/features/capture/use-quick-capture-session.ts`, installing `setMutationGuard` on the standalone `/capture` `InkadeClient` so synced domain writes fail closed with `InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)` while auth, recovery, and read-only `POST` endpoints stay exempt.
- **Outline emergency ops in Web escape export**:
  - Extend `exportSupplementalEscapeDrafts()` in `apps/web/src/lib/escape-export.ts` to scan `inkade:outline-emergency-ops:v1:` snapshots (non-empty `operations` array only), producing structured JSON entries and readable Markdown summaries inside both ZIP and single-file Markdown escape exports while tolerating malformed JSON and avoiding duplicates. Keep `packages/sync-engine` `exportEscapeBundle()` strictly pure.

## Capabilities

### New Capabilities
<!-- None; extends durable protocol-mismatch-isolation contract. -->

### Modified Capabilities
- `protocol-mismatch-isolation`: Mirror D5 blocked status across same-origin tabs to guard standalone `/capture` writes, and include `inkade:outline-emergency-ops:v1:` snapshots in Web app-layer escape exports.

## Out of Scope / Non-Goals
- Refactoring `/capture` UI modes or `composer-controls.tsx` (owned by Milestone D `product-experience-subtraction`, paused until `inkade-hotkeys` merges).
- Changing `packages/sync-engine` `exportEscapeBundle()` or Mobile escape export behavior.
- Modifying `packages/i18n/src/locales/{common,settings}.ts` (active in `inkade-hotkeys`).

## Impact
- `apps/web/src/lib/session-connectivity-store.ts` (or a small helper imported by `WebSyncProvider.tsx` and `use-quick-capture-session.ts`)
- `apps/web/src/features/sync/WebSyncProvider.tsx`
- `apps/web/src/features/capture/use-quick-capture-session.ts`
- `apps/web/src/lib/escape-export.ts`
- Focused unit tests in `apps/web/src/lib/` and `apps/web/src/features/capture/`
