# Proposal

## Why

Web (`apps/web/src/lib/sync-runtime/session-exit-guard.ts` + `session-exit-store.ts`) and Mobile (`apps/mobile/src/api/mobile-sync-runtime.ts::executeSignOutMobileSession`) currently maintain two separate implementations of sign-out data-loss protection, draft flushing, and forced token revocation wipes. Red-team audit also verified critical security and reliability defects on both platforms today:
1. **Incomplete forced revocation wipes**: `invokeRegisteredWebSyncSessionPurge` returns silently if no handler is registered (`sync-session-purge.ts:16-19`), Web only runs `clearAll()` without fencing peer tabs or physically deleting backing storage databases (with `.catch` swallows across `api.ts:248,382-389`, `session-exit-auth.ts:63`, `useAuthOfflineFallback.ts:180,242,256`, `session-registry.ts:173-213`, and `runtime-methods.ts:354-361`), and Mobile uses fire-and-forget `void purgeMobileLocalSessionData()` (`app/_layout.tsx:133-136`, `mobile-sync-runtime.ts:123-126,189`) while swallowing errors (`mobile-sync-runtime.ts:182-185`, `sync-sqlite-store.ts:324-335`) and lacking a native `InkadeOfflineShellModule` handle-release primitive.
2. **Legacy `packages/sdk/src/offline-queue.ts` duplication**: `packages/sdk/src/offline.ts` (`@inkade/sdk/offline`) is still actively consumed across 4 sites: `apps/clipper/src/core/offline-queue-policy.ts:8` + `apps/clipper/src/core/offline-queue.test.ts:11`, `apps/web/src/features/shell/new-doc-draft.ts:17-22` (localStorage offline create-queue replay), and `apps/web/src/features/docs/document-draft-persistence.ts:13` (`isLikelyNetworkError` + `isRetryableOfflineStatus`), and is an active target in `scripts/run-mutation-tests.ts:241`.

Separating this high-ROI, zero-browser-WASM headless controller unification (**V3.4a**) from the higher-risk Web SQLite engine swap (**V3.4b**) delivers immediate cross-platform security and data-safety parity with zero risk of conflating session-state bugs with browser storage bugs.

## What Changes

- **Zero-DOM Headless Lifecycle Controllers in `@inkade/sdk`**:
  - Implement `SessionLifecycleController` (`packages/sdk/src/controllers/session-lifecycle.ts`) unifying voluntary sign-out protection (write freeze → draft drain → fail-closed cross-namespace inspection → sync-and-recheck → byte-verified ZIP escape backup → explicit discard authorization), workspace switching, and **fenced forced-revocation physical wipes** through a minimal `PlatformSessionAdapter`.
  - **Classify the event before deleting anything**: expiry (plain `401`) suspends sync with work retained; a resource denial (`403`) affects that resource only. Only explicit revocation of the matching session (`TOKEN_REVOKED`) invokes forced cleanup: isolate strictly locally authored, unsent standalone personal drafts (never derived from a restricted server replica) in owner-bound escape recovery matching `packages/i18n/src/locales/{zh-CN,en-US}/sync.ts`, and physically wipe all revoked replicas, edited copies of restricted documents, attachment caches, and credentials.
    - Fence tabs and workers with an identity-bound monotonic `sessionGeneration`. A memory-only fence is sufficient only for an isolated ephemeral instance, never for shared storage;
    - Await affected Web cleanup paths and identity transitions. Clear revoked credentials even on error, surface cleanup failures, and handle confirmed revocation before provider mount without requiring an active runtime;
    - On Mobile, eliminate every fire-and-forget `void` / swallowed purge (`app/_layout.tsx:133-136`, `mobile-sync-runtime.ts:123-126,182-185,189`, `sync-sqlite-store.ts:324-335`), upgrade sync callbacks `mobile-client-factory.ts:57-61,170-176` (`onTokenRevokedHandler`) and `bootstrap-logic.ts:14,65` (`onAuthError`) to `() => void | Promise<void>` and `await` them, serialize `configureOfflineShellNativeConfig` (`sync-sqlite-store.ts:245-250`) under the handle/generation lock so late IPC cannot race `releaseSqliteDbPath()`, add atomic `releaseSqliteDbPath()` to native `InkadeOfflineShellModule.{kt,swift}` + `index.ts` (clearing `sqliteDbPath` and draining in-flight `readPendingBlobFromSqlite`), maintain a `(dbName -> SQLiteDatabase)` handle + in-flight promise-tail registry, run `await releaseSqliteDbPath()` → `interruptSync()` → `await settleInFlight()` → `await closeAsync()` (no pre-delete `VACUUM`), and call `await deleteDatabaseAsync` verifying `-wal`/`-shm` removal with zero swallowed errors (surfacing `localError?: string` in `executeSignOutMobileSession` when `localCleared = false`).
  - Implement `DraftSafetyController` (`packages/sdk/src/controllers/draft-safety.ts`) unifying editor dirty tracking, debounced durable draft persistence, immediate flush on platform suspend (`pagehide`/`visibilitychange` on Web, `AppState` on Mobile), and crash-draft recovery.
  - Implement `ObjectReplicaController` (`packages/sdk/src/controllers/object-replica.ts`) unifying reactive local replica subscriptions, optimistic create/settlement reconciliation on Sync V3 primitives, and query invalidation across Web and Mobile.
- **Clean Retirement of `@inkade/sdk/offline` (`offline-queue.ts`)**:
  - Move `isRetryableOfflineStatus` into `packages/sdk/src/errors.ts` (for `document-draft-persistence.ts:13,155`), relocate Web `new-doc-draft.ts`'s `localStorage` offline create-queue replay into `apps/web/src/features/shell/new-doc-offline-queue.ts` (updating `useAppShellPlatformSync.ts:11-14` and keeping it distinct from `DraftSafetyController`), relocate Clipper policy helpers + `DEFAULT_OFFLINE_MAX_*` constants into `apps/clipper/src/core/` (updating `offline-queue.test.ts:11`), delete `./offline`, `packages/sdk/src/offline.test.ts`, and `packages/sdk/src/offline-queue*`, remove dead rule `sdk-offline-zero-heavy-deps` in `.dependency-cruiser.cjs:226-237`, and mark `packages/sdk/src/offline-queue.ts` `retired: true` in `scripts/run-mutation-tests.ts:241` in the same commit (`check:ratchet-lock` compliant).
- **Non-Goals (Isolated in Phase V3.4b / V3.5)**:
  - Replacing Web Dexie/MiniSearch with `wa-sqlite` (isolated in Phase V3.4b after Dexie bottleneck benchmarking).
  - Extracting `@inkade/editor-host` from `apps/web` (Phase V3.5).

## Capabilities

### New Capabilities

- `headless-sdk-lifecycle`: Zero-DOM `SessionLifecycleController`, `DraftSafetyController`, and `ObjectReplicaController` in `@inkade/sdk` with fenced cross-tab/mobile physical revocation wipes, verified backup exports, and clean migration/retirement of legacy `@inkade/sdk/offline`.

### Modified Capabilities

<!-- None: existing main specs do not yet cover cross-platform SDK lifecycle controllers. -->

## Impact

- **Prerequisites**: Session and draft protection can ship after V3.1.1 on the existing stores. Only `ObjectReplicaController` requires V3.3 (targeting SQLite or Dexie according to the early V3.4b Gate 0 decision).
- **Affected Packages & Apps**:
  - `packages/sdk`: Add `src/controllers/{session-lifecycle,draft-safety,object-replica}.ts`, migrate and delete `src/offline.ts` & `src/offline-queue*`.
  - `apps/web`: Thin adapter wiring `src/lib/sync-runtime/session-exit-guard.ts`, `src/features/sync/session-exit-store.ts`, `new-doc-draft.ts`, and `document-draft-persistence.ts` to `@inkade/sdk` controllers with `sessionGeneration` fencing and physical DB deletion.
  - `apps/mobile`: Thin native adapter wiring `app/_layout.tsx:133-136`, `src/shell/bootstrap-logic.ts:14,65`, `src/api/mobile-client-factory.ts:57-61,170-176`, `src/api/mobile-sync-runtime.ts`, `src/storage/sync-sqlite-store.ts`, `src/test-utils/rn-module-mocks.ts:104-127,321-323`, `src/__tests__/mobile-offline-sync.test.ts`, and native `modules/inkade-offline-shell/{index.ts,android/.../InkadeOfflineShellModule.kt,ios/.../InkadeOfflineShellModule.swift}` (`releaseSqliteDbPath()`) to `@inkade/sdk` controllers with awaited `deleteDatabaseAsync` (zero `void`/swallowed exceptions).
  - `apps/clipper`: Decouple `src/core/offline-queue-policy.ts` from `@inkade/sdk/offline`.
  - `scripts/run-mutation-tests.ts` & `.github/workflows/ci.yml`: Ensure `--diff-filter=d` on `ci.yml:46` and Option-(a) skip in `run-mutation-tests.ts:876` (skipping ONLY explicit `retired: true` targets or on-disk zero-mutant barrels—never blind `!existsSync` so `static-guardrails.test.ts:1380-1395` stays green), mark `packages/sdk/src/offline-queue.ts` `retired: true`, and register active mutation targets (`>= 85%`) for ALL new/modified mutable `packages/sdk/src/` files (`controllers/{session-lifecycle,draft-safety,object-replica}.ts`, `errors.ts`) so PR CI `--mutate` passes fail-closed under `PROTECTED_MUTATION_PREFIXES`.
- **Dependencies**: Zero new third-party dependencies.
