# Design: Kernel Stability, Sync Guard Hardening & Gate Hygiene

## Context
See `proposal.md` for motivation and scope. This design closes all Round 1 and Round 2 adversarial Spec Review P0/P1 findings so Waves A1–A3 stay strictly `<= 35` production files per wave, match exact TypeScript unions (`SyncEnginePhase`, `InkadeApiError`, `SyncPushServiceDeps`), honor `check:ratchet-lock`, and stay collision-free with Milestone C.

## Goals / Non-Goals

**Goals:**
- Close 4 verified P0/P1 runtime correctness bugs (`sse-hub.ts`, `realtime.ts`, `sync-push-service.ts`, D5 isolation + domain-scoped client write guard + app-layer escape draft merge).
- Slim `ObjectReplicaController`, remove `Object.setPrototypeOf`, drop `document_yjs_states`, and remove `GlobalCommandPalette` `MutationObserver` in a zero-compatibility pass.
- Tighten mutation, health, and test-hygiene gates monotonically while keeping Wave A3 `<= 35` files and zero Milestone C conflicts.

**Non-Goals:**
- Changing online REST document writes into Outbox-only writes.
- Bulk-rewriting all 75 pre-existing `best-effort` catch files or bulk-renaming the 46 grandfathered legacy test files inside Milestone A.

## Decisions

### 1. SSE Process Crash Isolation (`apps/server/src/realtime/sse-hub.ts:270,274-301`)
- **Decision**: Wrap `SseHub.dispatch()` (including `await this.getSpaces(envelope.workspaceId)` at `:280`) in `try/catch` logging a structured warning, and attach `.catch(...)` to `void this.dispatch(envelope)` at `:270`. Sibling exemplar: `publishListeners` loop (`:263-269`).

### 2. Guarded `finally` Post-Commit Flush & Blob Cleanup (`apps/server/src/services/sync/sync-push-service.ts:140-231`)
- **Decision**: Add optional `readonly logger?: ServerLogger` to `SyncPushServiceDeps` (passed from `apps/server/src/services/create-services.ts`). Capture `let primaryError: unknown` around the unit loop (`:167-200`). Inside `finally`:
  1. If `mutatedAny && !batchExecCtx.suppressSse`, resolve `finalState` via `ensureWorkspaceState(workspaceId)` and enqueue one coalesced `sync.poke` inside `try/catch` (logging on error; rethrowing ONLY if `primaryError === undefined`).
  2. Call `await batchQueue.flush({ syncAudit, publish, onDocumentChanged, logger: this.deps.logger })` inside `try/catch` (rethrowing ONLY if `primaryError === undefined`).
  3. Call `await this.releaseConsumedAssembledBlobs(workspaceId, req.mutations, results)` inside `try/catch` (safe on sparse `results` since `:254` skips `!result`).

### 3. Leader-Scoped SSE Storm Suppression on Exact `SyncEnginePhase` (`packages/sdk/src/react/realtime.ts:236-247,335-378`)
- **Decision**: Define `const HEALTHY_COALESCE_PHASES: ReadonlySet<SyncEnginePhase> = new Set(["idle", "syncing"])` matching the exact union in `packages/sync-engine/src/types/runtime.ts:111-118`. Update `hasSyncEngine` (`:367-378`) to check `engineState.bootstrapComplete && engineState.online && engineState.isLeader && !engineState.protocolMismatchBlocked && HEALTHY_COALESCE_PHASES.has(engineState.phase)`.
- **Rationale**: `engine.ts:326-330` sets `syncRequestedAgain = true` during `syncing` so trailing pokes are never dropped; `degraded_quota` (`engine-pull-apply.ts:306-313`) triggers only after L1/L2/L3 `QuotaExceededError` when local SQLite writes fail, so `degraded_quota` MUST stay excluded alongside `bootstrapping`, `offline`, `paused_session_expired`, `revoked`, and Follower tabs (`!isLeader`) to prevent stalling online UI on stale local data. `pendingCatchupPull` remains exclusively for `isRealtimeReplicaFresh` read freshness.

### 4. Per-Namespace D5 Isolation, Domain-Scoped `InkadeClient` Guard & App-Layer Escape Merge
- **Active-only blocking + preserved inactive diagnostics** (`packages/sync-engine/src/core/protocol-mismatch-guard.ts:299-376`, `engine-lifecycle.ts:396-419`):
  - Compute `blocked`, `primaryReason`, `recoveryActions`, and blocking totals strictly from `activeResult`.
  - Populate `inactiveNamespaceDiagnostics` (filtered from `report.namespaces.filter((n) => !n.active && n.blockedReasons.length > 0)`) on `SyncEngineState`, never wiping it in `engine-lifecycle.ts:417-419` when `!blocked`.
  - Keep `confirmDiscardProtocolMismatchAndResetReplica()` (no target parameter) scoped strictly to the active namespace; inactive namespace cleanup remains explicit opt-in. Update the 3 existing tests (`engine-v3-semantics.test.ts:227-398`, `wave1-resilience.test.ts:421-487`, `mobile-sdk-sync-provider.test.ts:821-934`).
- **Domain-scoped `InkadeClient` write guard** (`packages/sdk/src/http-transport.ts`, `packages/sdk/src/client.ts`, `apps/web/src/features/sync/WebSyncProvider.tsx`, `apps/mobile/src/api/{MobileSdkSyncProvider,mobile-sync-runtime,mobile-client-factory}.ts*`):
  - Add `setMutationGuard(guard: ((method: string, path: string) => void) | null)` on `InkadeHttpTransport` / `InkadeClient`.
  - Wire on Web inside `WebSyncProvider.tsx`; on Mobile, publish a shared protocol-mismatch signal from `MobileSdkSyncProvider` / `mobile-sync-runtime` read by the guard installed in `createConfiguredInkadeClient` so every created `InkadeClient` instance enforces the guard uniformly.
  - Match only mutating HTTP methods (`POST`/`PUT`/`PATCH`/`DELETE`) targeting synced domain write paths (`/api/v1/{documents,outline-nodes,tasks,projects,spaces,objects,object-types,comments,entity-links,entity-tags,milestones,property-schemas,preferences,views,saved-views,clips,daily,inbox,briefings,calendar,workflows,templates,artifacts}`), explicitly exempting `/api/v1/sync/*`, `/api/v1/attachments`, `/api/auth/*`, `/api/v1/auth/*`, `/api/v1/whoami`, `/api/v1/session/*`, `/api/v1/maintenance/*`, `/api/v1/search/*`, `/api/v1/embed/*`, `/api/v1/ai/test-*`, and the 3 read-only `POST` endpoints (`POST /api/v1/views/query`, `POST /api/v1/artifacts/validate`, `POST /api/v1/artifacts/:id/sandbox-ticket`) — deriving or cross-checking against `@inkade/core/contracts` descriptors in unit tests.
  - On block, throw `new InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)` (matching the existing engine error code `PROTOCOL_MISMATCH_BLOCKED`), routed to explicit recovery UI banners/toasts on Web and Mobile (plus a Mobile protocol-mismatch export trigger).
- **App-layer escape-bundle draft merge seam**:
  - Keep `engine.exportEscapeBundle()` (`packages/sync-engine/src/core/engine.ts:482`) pure to `outboxStore`.
  - Implement `exportSupplementalEscapeDrafts()` at the Web (`WebSyncProvider.tsx` / `web-session-lifecycle.ts`, collecting `DraftSafetyController` localStorage drafts + `new-doc-offline-queue`) and Mobile (`apps/mobile/src/api/mobile-session-adapter.ts`, enumerating `draft-safety-store`) app layers, merging them into the zip payload for BOTH the protocol-mismatch recovery button and session-exit backup.

### 5. Slimmed `ObjectReplicaController`, Explicit Store Wrappers, Ghost Table & Daily Store Signal
- **`ObjectReplicaController` & `SyncRuntimeCoordinator`** (`packages/sdk/src/controllers/{object-replica,sync-runtime-coordinator,index}.ts`, `WebSyncProvider.tsx:446`, `apps/mobile/src/editor/useDocumentSaveLifecycle.ts:178-200`):
  - Retain `object-replica.ts` strictly as a telemetry-only stop-loss shell (`syncFromOutboxState`, pending/conflict snapshot subscriptions, maintaining `>=85%` mutation floor under `check:ratchet-lock`; no new business state permitted).
  - Delete `optimisticCreate`, `applyPendingOverlay`, `readEntityWithOverlay`, `clearPendingOverlay`, `optimisticMap`, `settleCanonicalId`, `rollbackOptimistic`, coordinator's `settleOptimisticAliases` (`sync-runtime-coordinator.ts:320`), `pendingOverlayCount` (`WebSyncProvider.tsx:446`), Mobile's dead `applyPendingOverlay` call, and retired type exports in `packages/sdk/src/controllers/index.ts` (`OptimisticCreateInput`, `OptimisticEntityEntry`, `ReplicaEntityView`, `SettleCanonicalIdInput`) so `check:knip` stays at `0` dead exports.
  - Replace `attachStorePrototype` (`Object.setPrototypeOf`) in `sync-runtime-coordinator.ts:93-99` with explicit typed wrappers forwarding all required AND optional replica methods (`hasAnyEntities`, `queryEntitiesByAst`, `getEntitiesByKeys`), updating `apps/mobile/src/api/offline-sync-controller.test.ts:591-684` and all **11** `toBeInstanceOf` assertions across `apps/web/src/lib/sync-runtime.test.ts` (7), `sync-runtime-sqlite.test.ts` (3), and `sw-helpers.test.ts` (1).
- **Ghost Table `document_yjs_states`**: Delete from `packages/db/src/schema/sqlite/sync-ops.ts:27-38`, regenerate baseline (`0000_enterprise_kernel.sql`, `meta/0000_snapshot.json`, `migrations-inline.ts`), update `migrations-inline.test.ts:71,195-230`, `document-outline-cascade.test.ts:417`, and all docs (`AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT-STANDARDS.md`, `docs/ARCHITECTURE-ZERO-LEGACY-AUDIT.md`, `docs/ENTERPRISE-KERNEL-V2-PLAN.md`, `docs/OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md`) from 65 to 64 tables.
- **`GlobalCommandPalette` Daily Readiness Signal** (`apps/web/src/components/GlobalCommandPalette.tsx:49-108`, `workspace-shell-store.ts:228,540`, `workspace-shell-types.ts`, `DailyOutlineView.tsx`): Preserve `dailySerendipitySeq` (and existing `GlobalCommandPalette.test.tsx:91-161` assertions) and add `dailyBodyMounted: boolean` + `setDailyBodyMounted` in `workspace-shell-types.ts` / `workspace-shell-store.ts` toggled by `DailyOutlineView.tsx` mount/unmount, replacing `document.body` `MutationObserver` while keeping the 1s timeout, route-cancel, and `requestSeqRef` logic intact.

### 6. Ratchet-Safe Gate Hygiene (`scripts/`)
- **Mutation Runner** (`scripts/lib/mutation-runner.ts`, `scripts/run-mutation-tests.ts`, `scripts/static-guardrails.test.ts`):
  - Check AST mutant count **before** spawning the baseline test process; when `total === 0`, return `{ skipped: true, passed: true, killRatePct: 100 }` (`TargetMutationSummary.skipped?: boolean`).
  - Add `--tier core` to `parseMutationCli` and optional `tier?: "core" | "extended"` to `MutationTargetConfig` (`--mutate` always overrides tier filtering).
  - Register a new `DEFAULT_MUTATION_TARGETS` entry for `apps/server/src/realtime/sse-hub.ts` (`tests: ["apps/server/src/realtime/sse-hub.test.ts"]`, floor `>= 75%`), and monotonically raise `0%` floors on `sync-tracker.ts`, `helpers/fts.ts`, `realtime.ts`, and `protocol-mismatch-guard.ts`.
- **Health & Boilerplate Fallback Ratchet** (`scripts/check-code-health.ts`, `scripts/check-ratchet-lock.ts`, `scripts/static-guardrails.test.ts`):
  - Filter out `test-utils` directories via `excludeRelDirs` and exempt `DECLARATIVE_DATA_FILE_RE` (`SiteBrandIcons.tsx`) from complexity counts, then tighten `HEALTH_RATCHET_CEILINGS` downward (~5% headroom).
  - Wire `boilerplateFallbackCatches` through `HealthRatchetCeilings`, `HealthReport`, `CEILING_METRICS`, and `parseHealthRatchetCeilingsFromSource`, ensuring `check-ratchet-lock.ts` and `--assert-no-ceiling-increase` treat newly introduced ceiling keys absent from base ref as monotonic additions (not missing-key errors).
- **Relative-Path Shrink-Only Archaeology Guard** (`scripts/check-test-hygiene.ts:19-20,229-248`):
  - Take the **union** of existing `ARCHAEOLOGY_TEST_NAME_RE` (`pr`/`phase`/`w`/`-v`, preserving `w4-smoke` in `scripts/static-guardrails.test.ts`) and basename pattern `/(?:^|[-_])wave\d+[a-z]?(?:[-_.]|$)|(?:^|[-_])hygiene(?:[-_.]|$)/i`; key `LEGACY_ARCHAEOLOGY_TEST_ALLOWLIST` by **repo-relative path** across all **46** existing legacy files (handling `scripts/privacy-hygiene.test.ts`, Milestone C's `controls-hygiene.test.ts`, and both `wave0-sync.test.ts` paths cleanly without collisions or stale-check ambiguity). Measure the exact `boilerplateFallbackCatches` baseline at implementation time (do not assume a hardcoded count).

## Risks / Trade-offs
- **[Risk] Adding a new key (`boilerplateFallbackCatches`) to `HEALTH_RATCHET_CEILINGS` interacts with `--assert-no-ceiling-increase` against pre-change `HEAD`** → Mitigation: Explicitly handle new keys absent in base snapshot inside `check-code-health.ts` and `check-ratchet-lock.ts`, covered by `scripts/static-guardrails.test.ts`.
- **[Risk] Explicit domain-write path allowlist in `InkadeHttpTransport` must stay aligned with synced write endpoints** → Mitigation: Derive or unit-test the path matcher against every resource in `packages/sdk/src/resources/` so recovery/auth/sync endpoints are provably exempt and synced writes are provably blocked.
