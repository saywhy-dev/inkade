# Design: End-to-End Read/Write Continuity & Cold-Start Responsiveness

## Context
See `proposal.md` for motivation and scope. Milestone B executes **strictly after Milestone A (`kernel-stability-and-gate-hygiene`)** and **must be archived before Milestone C (`ui-craft-system-convergence`)**. This design closes all Round 1, Round 2, and Round 3 adversarial Spec Review P0/P1 findings.

## Goals / Non-Goals

**Goals:**
- Index live `outline_node` plain text into parent outline documents in `local_replica_fts` across pull pages, tombstones (`scopeRootId`), daily reparents, optimistic writes, and direct store deletions.
- Cut Web crash-loss window to `<= 660ms` (260ms serialize + 400ms debounce) with mount-isolated recovery, legacy draft compatibility, synchronous switch/unmount flush, and `IfUnchanged` save cleanup.
- Detect both trusted-origin `bridge_auth_mismatch` signals and mounted `flush_now` ack timeouts on Mobile WebView, triggering draft preservation + bounded 1x WebView rebuild while keeping untrusted-origin & receive-hook rejections 100% silent.
- Persist mutating principal audit outcome rows inside `CommandPipeline`'s `kernel.withTx` tail across single/group/bulk AND MCP lock-free handlers (`clip_url`, `poll_wake_events`).
- Prewarm Web's `apps/web/src/lib/sync-sqlite.worker.ts` sync WASM compilation via dynamic `import()` during `/api/v1/session/boot`, consumed once on first `openNativeSyncOpfsBackend`, guarded against initial-JS bundle leakage.

**Non-Goals:**
- Node-level `nod:${nodeId}` hit routing in offline `SyncSearchEnrichedHit`.
- Unifying online REST document writes into Outbox-only writes.
- Prewarming private-mode `wa-sqlite-async.wasm`.

## Decisions

### 1. Post-Merge, Tombstone-Aware Outline Aggregation into `local_replica_fts` (`packages/sync-engine/src/core/engine-pull-apply.ts`, `packages/sync-engine/src/sqlite/{fts-search,replica-store}.ts`)
- **Decision**:
  1. Introduce `buildOutlineDocumentSearchInput(parentDoc, liveNodes, maxChars = 65_536)` (never feeding `outline_node` rows into `buildSearchDocInputFromRecord`).
  2. Collect affected parent `documentId`s from all 5 paths: (a) `outline_node` puts (`dataRec.documentId`), (b) `outline_node` tombstones using `entry.scopeRootType === "document" ? entry.scopeRootId : ...` first before fallback lookup, (c) `document` puts (`kind === "outline"` or trash/visibility/space changes), (d) `reconcileDailyPlaceholders` reparents, and (e) direct store mutations/deletions in `replica-store.ts` (`applyEntriesMonotonic`, `deleteEntity`, `deleteByRoot` — covering `pruneDiscardedDailyAppendOptimistic`).
  3. Compute merged post-page state via one batched read (in-page puts override store, deletes excluded). If merged parent document is deleted, trashed, or `system_hidden`, emit `searchDeletes` (never resurrecting ghost rows). Cap aggregated text at 64 KiB and execute FTS upserts/deletes inside the same `replicaStore` transaction.

### 2. Mount-Isolated 400ms Web Emergency Draft Persistence (`features/shell/unload-draft-persistence.ts`, `features/docs/{useDocumentDraftAndAutosave,useDocumentEmergencyDraftLifecycle,emergency-draft-replay,useDocumentSaveAndOutlineMutations}.ts`)
- **Decision**:
  1. Extend `StoredEmergencyArticleDraft` in `apps/web/src/features/shell/unload-draft-persistence.ts` with optional `sessionId?: string` and `mountEpoch?: number`, updating `readStoredEmergencyArticleDraft` whitelist to preserve them and treating any legacy stored draft lacking `sessionId` as a prior-session crash draft (100% recoverable).
  2. Pass live `draftMarkdown` from `useDocumentDraftAndAutosave.ts` into `useDocumentEmergencyDraftLifecycle.ts` to trigger `DraftSafetyController`'s 400ms debounce (signature-deduped, with >200KB article throttle guard).
  3. Evaluate `replayPersistedEmergencyDraft` strictly once per mount (`documentId + mountEpoch`, StrictMode-safe, `!isDirty`, requiring stored `sessionId !== activeSessionId`).
  4. On document-switch / unmount cleanup, capture the departing document's snapshot synchronously and call `writeStoredEmergencyArticleDraft` directly (avoiding unawaited `flushNow()` Promise truncation).
  5. Keep initial-mount clean sync `deletePersisted: false`; in `useDocumentSaveAndOutlineMutations.ts`, capture `readStoredEmergencyArticleDraft(workspaceScope, payload.targetDocId)` at save-start into a `WeakMap<SaveDocumentVariables, StoredEmergencyArticleDraft | null>` (alongside `saveAttemptSequence`), and in `onSuccess` clear only via `clearStoredEmergencyArticleDraftIfUnchanged(workspaceScope, vars.targetDocId, capturedSnapshot)` when a snapshot existed at save-start—or when `capturedSnapshot === null`, only if the currently stored draft (if any) has `contentMarkdown === vars.markdown` and `stillSameDraft` holds—so newer `snapshotId` drafts written during an in-flight save are never erased.

### 3. Dual-Path Mobile WebView Token-Mismatch Recovery (`packages/core/src/mobile-bridge*.ts`, `packages/editor-host/src/{bridge-contract,useMobileEditorHostSync}.ts`, `apps/mobile/src/editor/`)
- **Decision**:
  1. Preserve 100% fail-closed zero-`postMessage` silence for untrusted `event.origin` and `__INKADE_MOBILE_CANVAS_RECEIVE__` calls (verified via `ReactNativeWebView.postMessage` spy in `bridge-contract.test.ts`).
  2. Add payload-free `{ kind: "bridge_auth_mismatch", protocolVersion, reason }` to `mobileCanvasToHostMessageSchema` (`packages/core/src/mobile-bridge.ts:334-489`) and `mobile-bridge-runtime.ts:44-77`, emitted at most once per mount on trusted-origin `handleMessageEvent` token mismatch.
  3. Because mounted native injections (`buildInjectHostMessageScript`) call `__INKADE_MOBILE_CANVAS_RECEIVE__` directly without `window.postMessage`, add **timeout-only callback separation + foreground-eligible mounted recovery** across `apps/mobile/src/editor/{editor-canvas-flush,EditorCanvasWebView,EditorCanvasSessionFence,editor-canvas-url,editor-exit-navigation}.ts*`:
     - Extend `createCanvasFlushLedger` (`editor-canvas-flush.ts`) with an optional `onTimeout?: (info: { requestId: string; reason?: string }) => void` callback that fires **strictly on timer expiry**, never when `settleAll(false)` cancels pending flushes during reload/unmount/fence invalidation.
     - Define an explicit foreground recovery gate `isForegroundMountedRecoveryEligible(reason)`:
       - **Eligible (foreground mounted WebView stays alive)**: `done_edit`, `doc_switch`, `session_fence_doc_switch`, `appstate_resume_retry`, and a bounded foreground dirty liveness probe (`dirty_probe`, armed once after edits sit unacknowledged while `AppState.currentState === "active" && !unmountedRef.current && canvasReadyRef.current`).
       - **Excluded (teardown / exit / background)**: `navigate_back` (`editor-exit-navigation.ts`), `appstate_background`, `crash_draft_background`, `unmount`. On excluded reasons, native MUST NOT attempt WebView rebuild or block navigation; it persists the latest known draft snapshot in `draft-safety-store` and lets exit/suspension proceed immediately.
     - On `bridge_auth_mismatch` OR an eligible foreground `onTimeout`, native persists the latest known draft snapshot in `draft-safety-store`, executes bounded 1x WebView session rebuild (`retryCanvasLoad` with a fresh `sessionToken`, tracked per mount), and if recovery fails again surfaces an explicit unsaved-state warning banner. Keep canvas→host token behavior and `packages/editor-host/src/useMobileEditorHostSync.ts:125` exact `ready` JSON shape untouched.

### 4. In-Transaction Principal Audit Commit Tail Including MCP Lock-Free Handlers (`command-pipeline.ts`, `audit-runner.ts`, `mcp/{server,handlers/{tool-command,docs-packs,ade-wake}}.ts`, `services/{wake-service,wake/delivery}.ts`)
- **Decision**:
  1. Execute mutating principal audit outcome writes inside the `kernel.withTx` callback tail across `CommandPipeline` (`commitEntry`, `runGroup`, `runBulkChunked`) whenever `mutating && !suppressed && !replayed && !sink.recorded`, setting `sink.recorded = true` inside the transaction so `runAuditedUseCase`'s `catch` never double-writes on audit rollback.
  2. Refactor MCP lock-free write tools end-to-end (removing `spec.runAudited` from `prepare` in `apps/server/src/mcp/handlers/tool-command.ts` and wiring prepared/commit split in `apps/server/src/mcp/server.ts`):
     - **`clip_url` (`mcp/handlers/docs-packs.ts`)**: `prepare` resolves `spaceId` and runs `services.clipper.prepareClipIngest(...)` (zero DB/disk writes); `commit` runs `services.clipper.commitClipIngest(..., execCtx)` + `stampAuditSinkDocument` inside `CommandPipeline`'s `kernel.withTx` alongside the principal audit tail.
     - **`poll_wake_events` (`mcp/handlers/ade-wake.ts`, `services/wake-service.ts`, `services/wake/delivery.ts`)**: add pure read-only lock-free `waitForWakeCandidatesOp` / `services.wake.waitForWakeCandidates` (checks authorized non-stale candidates in memory and awaits `workspaceWaiters` until notified/`timeoutMs`/`signal.aborted` with **zero DB writes**—no `expireStalePendingWakeEvents` and no `claimPendingWakeEvents` in `prepare`); then `commit` runs short transactional `services.wake.pollWakeEvents` inside `CommandPipeline`'s `kernel.withTx` to expire stale pending rows, claim authorized wakes, and persist the principal audit row atomically (never holding `BEGIN IMMEDIATE` across long-poll waits).
  3. On non-transactional denied/prepare failures, preserve and rethrow the primary error while emitting a structured non-swallowed alert metric if audit persistence fails; register `apps/server/src/application/audit-runner.ts` in `DEFAULT_MUTATION_TARGETS`.

### 5. Dynamic-Imported One-Shot WASM Prewarm in `apps/web/src/lib/sync-sqlite.worker.ts`
- **Decision**:
  1. Add `{ id: number; kind: "prewarm" }` to `WorkerRequestMessage` in `packages/sync-engine/src/browser/worker-protocol.ts`.
  2. Implement a one-shot compiled WASM module cache inside `packages/sync-engine/src/browser/{wa-sqlite-worker,wa-sqlite-backend}.ts` and `apps/web/src/lib/sync-sqlite.worker.ts` (compiling sync `wa-sqlite.wasm` with zero OPFS/IDB probing, consumed once by `openNativeSyncOpfsBackend` on first `open` and invalidated on error).
  3. Add `apps/web/src/lib/sync-runtime/worker-prewarm.ts` (zero static import of `wa-sqlite-backend.ts`), dynamically imported by `AuthGate.tsx` strictly when `desktopReady && !exchangingTicket && !isNavigatorOffline && sessionBootQuery.fetchStatus === "fetching"` (guarded once-per-boot, fail-open), handed off to `createWebSqliteBackendHandle` / `CreateWebSyncRuntimeOptions` (preserving `terminateWorker` ownership), and disposed immediately on `unauthenticated`/`token_revoked`/`needs_onboarding`/auth errors.
  4. Enforce initial-JS ban (`SQLiteESMFactory|OPFSCoopSyncVFS|IDBBatchAtomicVFS|@journeyapps/wa-sqlite`) in `scripts/lib/web-bundle-chunks.ts` / `scripts/check-web-bundle-budget.ts`.

## Risks / Trade-offs
- **[Risk] Native `flush_now` ack timeout threshold must distinguish slow WebView rendering from dead token mismatch** → Mitigation: Use a conservative timeout aligned with `EditorCanvasSessionFence` readiness bounds and cap automatic session rebuild strictly at 1 retry per mount with draft preservation beforehand.
- **[Risk] Splitting MCP `clip_url` / `poll_wake_events` into `prepare` + `commit` touches `ClipperService.ingestUrl`** → Mitigation: Reuse the exact REST clips prepare/commit seam already audited in `pipeline-side-effect-hygiene` and add failing-first rollback tests proving failed commit leaves zero audit rows.
