# Design

## Context

See `proposal.md` for motivation and scope boundaries. Phase 1 locks down the backend delegation/claim state machine, offline stale-binding comment resilience, protected `created_by_token_id` provenance, honest UI dispatch without unclaimed `PENDING_THREAD_PREFIX` zombies, and a unified `useSessionCapabilities` operator contract before Phase 2 removes `/threads`.

## Goals / Non-Goals

**Goals:**
- Separate UI-fabricated zero-wake `PENDING_THREAD_PREFIX` placeholders from backend `PENDING_THREAD_PREFIX` CAS protocols (`packages/core/src/ids-pure.ts:121`), fixing `suggestionMode` omission in `dispatch-ade-helpers.ts:175-180`.
- Move task `started` transition + `cancelRevertStatusId` capture out of premature `queued` delegation into a single shared transactional helper invoked atomically by `delegateToAgentOp` (only when attaching an already-`running` `bindingId`), `claimBinding`, `updateBinding` (`queued` -> `running`), and Sync V3 `handleThreadBindingSyncOp`.
- Unify Web/Mobile operator capability resolution (`useSessionCapabilities`), decouple `isOperatorReadOnly` from human `whoami` agent shields, persist server-only `created_by_token_id` + redacted `tokenScopeSummary` on `ade_thread_bindings`, and protect `created_by_token_id`/`createdByTokenId` in `SYNC_PROTECTED_SERVER_FIELDS`.
- Degrade stale/released `mentionBindingId` on `createComment` without 409 sync dead-lettering and wire `bridgeSessionId` at `entity-comment-service.ts:433`.

**Non-Goals:**
- No deletion of `/threads`, `apps/web/src/features/threads/`, `apps/mobile/src/features/threads/`, or `ConnectAiPage.tsx` (Phase 2).
- No changes to Settings layout or global error humanization (Phase 4).
- No changes to the 40 MCP tool definitions or 6-mouth SQL scope pushdown semantics.

## Decisions

1. **Strict Two-Layer Split for `PENDING_THREAD_PREFIX` (`PENDING_THREAD_PREFIX`) + `suggestionMode` Fix (B1):**
   - *Verified live source*:
     - UI placeholders: `apps/web/src/features/shell/dispatch-ade/dispatch-ade-helpers.ts:138` (ad-hoc pending prefix `${Date.now().toString(36)}` + `extraInstructions` on L175 missing `payload.suggestionMode`), `apps/web/src/components/quick-capture/quick-capture-commit-receipt.ts:86` (`attachCaptureAdeBinding`), `apps/mobile/src/editor/DocumentAiAdeSheet.tsx:289` (`ADE_HOST_KINDS` + `PENDING_THREAD_PREFIX`).
     - Backend CAS contract: `packages/core/src/ids-pure.ts:121` (`PENDING_THREAD_PREFIX`), `packages/db/src/repositories/sqlite/stores/object/thread-binding.ts:249-282` (`claimThreadBinding` enforces `isPendingExternalThreadId(current.externalThreadId)` + SQL `LIKE` prefix check).
   - *Decision*: Remove ONLY the 3 UI placeholder creators (replacing standalone Web/Mobile flows with honest Embed/online-Bridge direct dispatch vs structured prompt copy containing `suggestionMode`). Leave `PENDING_THREAD_PREFIX` and `claimThreadBinding` CAS untouched on the server/core so MCP 40 tools keep full parity.

2. **Shared Transactional Delegation-Promotion Helper Across All 4 Entrypoints (B1):**
   - *Verified live source*:
     - `apps/server/src/services/task/delegation.ts:44-46,77-87,106-139` currently sets `externalThreadId: task-thread-...` (breaking `claimThreadBinding` CAS!) and transitions eligible tasks to `started` while `binding.status === "queued"`.
     - `apps/server/src/services/thread-binding-service.ts:296-328` (`updateBinding`), `:492-523` (`claimBinding`), and `apps/server/src/services/sync/sync-push-entity-kernel.ts:333-414` (`handleThreadBindingSyncOp`) mutate binding status without promoting the delegated task or writing `cancelRevertStatusId`.
     - `apps/server/src/services/wake/sweep.ts:55-64` and `delegation.ts:249-310` read `task.cancelRevertStatusId` on cancel/timeout.
   - *Decision*:
     - In `delegation.ts:77-87`, use `PENDING_THREAD_PREFIX` (`createId` with pending prefix) when creating an unclaimed `queued` binding without `externalThreadId` (and optionally extend `claimThreadBinding` CAS predicate to also match unclaimed `status = 'queued'` with a dedicated pending marker if needed), and ONLY promote the task immediately in `delegateToAgentOp` if an existing `bindingId` already has `status === "running"`.
     - Extract one shared helper `promoteDelegatedTaskToStartedInTx(kernel, principalWorkspaceId, binding, prevStatus)` (using `shouldMoveToStartedState` + `pickApplicableWorkflowState` + `kernel.work.setTaskDelegation` setting `nextStatusId` & `cancelRevertStatusId`) and call it inside the existing transaction in:
       1. `ThreadBindingService.claimBinding` when claimed status is `"running"`;
       2. `ThreadBindingService.updateBinding` when `binding.status === "queued"` transitions to `"running"`;
       3. `handleThreadBindingSyncOp` when an existing `"queued"` binding transitions to `"running"` or a new `"running"` binding is pushed for a delegated task.
     - *Exemplar*: Follow `apps/server/src/services/wake/sweep.ts:36-71` (single `runInTx` writing both `adeThreadBindings` and `work.setTaskDelegation` atomically, emitting SSE only after commit).

3. **Unified Session Capability Hook, `isOperatorReadOnly` Decoupling, & `created_by_token_id` (B5 / M3 / `M5 P0-10`):**
   - *Verified live source*:
     - `apps/web/src/pages/settings/WorkspaceSettings.tsx:193-196` sets `currentRole = whoami?.workspaceRole ?? activeWorkspace?.role ?? (whoami?.scope.permission === "admin" ? "owner" : "viewer")`, falsely granting `"owner"` to API token `admin`s.
     - `apps/web/src/pages/connect-ai/useConnectAiWorkspaceState.ts:40`, `apps/web/src/features/inbox/useInboxSources.ts:108-109`, and `apps/mobile/src/features/threads/ThreadDetailSheet.tsx:257-275` each re-implement capability logic; `apps/mobile/src/lib/useMobileWriteAccess.ts` already consumes `whoami.effectiveSummary`.
   - *Decision*:
     - Introduce a single shared capability evaluator + React hook (`resolveSessionCapabilities` in `@inkade/core`, `useSessionCapabilities` in `@inkade/sdk/react` and consumed by Web + Mobile), strictly separating `principalKind === "user"` (`workspaceRole`: `owner`/`admin`/`member`/`viewer`) from `principalKind === "token"` (`scope.permission`, `spaceIds`, `allowedEntityTypes`, `allowedTrustTiers`, `denyHardDelete`). Keep `isOperatorReadOnly` intact for mutation/approval gating while removing ONLY fake agent shields (`resolveThreadScopePosture` / `resolveThreadScopeSummary` reading human `whoami`).
     - Add `createdByTokenId: text("created_by_token_id").references(() => apiTokens.id, { onDelete: "set null" })` to `adeThreadBindings` (`packages/db/src/schema/sqlite/agent-collab.ts:31-64`), regenerate single Drizzle baseline via `bun run db:reset`, project redacted `tokenScopeSummary` on `AdeThreadBinding`, populate `createdByTokenId` strictly server-side when `principal.kind === "token"`, and add `"created_by_token_id"` + `"createdByTokenId"` to `SYNC_PROTECTED_SERVER_FIELDS` (`packages/core/src/sync/protected-fields.ts:9-31`).
     - *Exemplar*: Follow `packages/core/src/sync/protected-fields.ts` and `apps/server/src/services/scope-guard.ts` for fail-closed server derivation.

4. **Offline Stale `bindingId` Comment Degradation & `bridgeSessionId` Wiring (B5):**
   - *Verified live source*: `apps/server/src/services/entity-comment-service.ts:183-195` throws `InkadeError("NOT_FOUND")` or `InkadeError("CONFLICT")` inside `resolveActiveBinding`, called unconditionally by `createComment` at `:388-390`, turning valid offline comments into Sync dead letters if the binding was released before replay; `:433` passes `undefined` for `bridgeSessionId` to `emitMentionWake`.
   - *Decision*: Keep `dispatchCommentToAgent` (`POST /api/v1/comments/:id/dispatch`) strictly fail-closed on inactive bindings; in `createComment` (and Sync V3 comment replay), resolve `mentionBindingId` via a non-throwing lookup (`tryResolveActiveBinding`) so a missing/released/inactive binding cleanly degrades to `bindingId = null` (persisting the comment text without throwing 409/404) while passing `bridgeSessionId` through at L433.

## Risks / Trade-offs

- **Drizzle single baseline reset (`bun run db:reset`)** → Mitigation: Only add nullable `created_by_token_id` on `ade_thread_bindings` with FK `ON DELETE SET NULL`, verify `packages/db/src/migrations-inline.ts` SHA-256 parity and `check:orphans` + `PRAGMA foreign_key_check = 0`.
- **Silent suppression of intentional mention dispatch failures** → Mitigation: Keep `POST /api/v1/comments/:id/dispatch` fail-closed (`409 CONFLICT`) while degrading only `createComment` / offline sync comment persistence so comment text is never dead-lettered.
- **Test/fixture drift on `delegateToAgentOp` status expectations** → Mitigation: Audit and update `tasks-calendar-workflows.test.ts` and `wake-routing.test.ts` to assert `queued` retains prior status until `claimBinding`/`updateBinding` moves to `running` and reverts via `cancelRevertStatusId`.

## Migration Plan

1. Add `created_by_token_id` to `ade_thread_bindings` schema + `PROTECTED_SYNC_FIELDS` + redacted `tokenScopeSummary` projection (`packages/core`, `packages/db`), run `bun run db:reset`, verify `check:orphans`.
2. Extract and wire `promoteDelegatedTaskToStartedInTx` across `delegation.ts`, `thread-binding-service.ts`, and `sync-push-entity-kernel.ts`; fix `entity-comment-service.ts` stale-binding degradation & `bridgeSessionId` forwarding.
3. Build `resolveSessionCapabilities` / `useSessionCapabilities` (`@inkade/core`, `@inkade/sdk/react`), replace the 4 ad-hoc permission sites (`M5 P0-10`), decouple `isOperatorReadOnly` from human `whoami` agent shields, and remove the 3 UI `PENDING_THREAD_PREFIX` fake dispatch blocks + fix `suggestionMode` propagation.
4. Run independent fresh-context diff review + remediation wave, then execute Phase 1 milestone gates (targeted server/sync/SDK tests + `test:mutation` on `delegation.ts`, `entity-comment-service.ts`, `thread-binding-service.ts`, `sync-push-entity-kernel.ts`, `protected-fields.ts` + `check:mcp-ssot` + `check:orphans` + `check:static`).
