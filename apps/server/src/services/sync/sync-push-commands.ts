import {
  InkadeError,
  resolveSyncOpMetadata,
  sha256Hex,
  asDocumentId,
  type DocumentId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncClientIdAliasKey } from "@inkade/db";
import { defineCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  GroupRollbackSignal,
  mapMutationErrorToRejectedResult,
} from "./sync-push-aliases.ts";
import { assertNoProtectedSyncFields } from "./protected-fields.ts";
import { handleDocumentSyncOp, type SyncDocumentOp } from "./sync-push-document.ts";
import {
  NO_PREPARED_STAGED_BODY,
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";
import { handleEntitySyncOp } from "./sync-push-entities.ts";
import { handleOpenObjectSyncOp } from "./sync-push-open-objects.ts";
import type {
  SyncEntityOp,
  SyncOpHandledResult,
  SyncOpenObjectOp,
  SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import { handleOutlineSyncOp, type SyncOutlineOp } from "./sync-push-outline.ts";
import {
  prepareSyncInlineRefs,
  syncInlineRefsKey,
  type PendingClientAlias,
  type SyncGroupPrepareContext,
} from "./sync-push-inline-refs.ts";
import type { PreparedInlineBlobRefs } from "../inline-blob-refs.ts";

/** Post-commit effects stay local to this execution, never in the wire result or replay ledger. */
export interface SyncPushMutationOutcome {
  readonly result: SyncPushMutationResult;
  readonly mutated: boolean;
  readonly consumedBlobSha256?: string;
}

/** Position of a mutation inside an atomic `groupId` batch. */
export interface SyncMutationGroupPosition {
  readonly groupId: string;
  readonly index: number;
}

/** Shared, mutable byte counter for one atomic group's lock-free staged-body preparation. */
export interface PreparedBytesBudget {
  totalBytes: number;
  readonly maxBytes: number;
}

export interface SyncMutationCommandInput {
  readonly envelope: SyncMutationEnvelope;
  readonly idempotencyClientKey: string;
  readonly aliasKey: SyncClientIdAliasKey;
  /**
   * Preflight `sync_applied_mutations` probe result (`null` = probed, nothing cached). It only lets
   * lock-free preparation skip blob I/O; `commit` always rechecks the ledger under the write lock.
   */
  readonly replay?: SyncPushMutationResult | null | undefined;
  /** Present only when the mutation runs inside `CommandPipeline.runGroup`. */
  readonly group?: SyncMutationGroupPosition | undefined;
  /** Shared byte budget; only staged bodies that need I/O contribute to it. */
  readonly preparedBytesBudget?: PreparedBytesBudget | undefined;
  /** Sequential group preparation context for intra-group alias prediction & text overlay. */
  readonly groupContext?: SyncGroupPrepareContext | undefined;
  /** True when `documentId` is targeted by a later `prose.patch` sibling in the same atomic group. */
  readonly isDailyRedirectSuperseded?: ((documentId: string) => boolean) | undefined;
}

export interface SyncMutationCommandPrepared {
  readonly stagedBody: PreparedStagedBody;
  readonly inlineRefs: ReadonlyMap<string, PreparedInlineBlobRefs>;
  readonly preparedOp: SyncMutationOp;
}

/** Narrow port the command needs from `SyncPushService`; keeps the ledger helpers private. */
export interface SyncPushCommandRuntime {
  readonly deps: SyncPushServiceDeps;
  loadReplayResult(
    workspaceId: WorkspaceId,
    idempotencyClientKey: string,
    mutationId: string,
  ): Promise<SyncPushMutationResult | null>;
  rewriteWithCurrentAliases(
    workspaceId: WorkspaceId,
    aliasKey: SyncClientIdAliasKey,
    op: SyncMutationOp,
    pendingAliases?: ReadonlyMap<string, PendingClientAlias>,
  ): Promise<SyncMutationOp>;
  materializeHandledResult(
    workspaceId: WorkspaceId,
    envelope: SyncMutationEnvelope,
    rewrittenOp: SyncMutationOp,
    handled: SyncOpHandledResult,
  ): Promise<SyncPushMutationResult>;
  persistAppliedOutcome(
    workspaceId: WorkspaceId,
    idempotencyClientKey: string,
    envelope: SyncMutationEnvelope,
    result: SyncPushMutationResult,
  ): Promise<void>;
}

function dispatchOperation(
  deps: SyncPushServiceDeps,
  principal: Principal,
  aliasKey: SyncClientIdAliasKey,
  op: SyncMutationOp,
  execCtx: ExecutionContext,
  stagedBody: PreparedStagedBody,
): Promise<SyncOpHandledResult> {
  const { entityType, serverGroup } = resolveSyncOpMetadata(op);
  if (serverGroup === "open_object" || entityType === "object_type") {
    return handleOpenObjectSyncOp(deps, principal, op as SyncOpenObjectOp);
  }
  if (serverGroup === "document") {
    return handleDocumentSyncOp(
      deps,
      principal,
      aliasKey,
      op as SyncDocumentOp,
      stagedBody,
      execCtx,
    );
  }
  if (serverGroup === "outline") {
    return handleOutlineSyncOp(deps, principal, op as SyncOutlineOp, execCtx);
  }
  return handleEntitySyncOp(deps, principal, op as SyncEntityOp, execCtx);
}

/**
 * The document a committed mutation actually wrote, if any. Outline ops report their document as
 * both the canonical entity and the canonical document, so one lookup covers documents + outlines.
 */
function resolveCommittedDocumentId(
  op: SyncMutationOp,
  handled: SyncOpHandledResult,
): DocumentId | null {
  if (handled.canonicalDocumentId !== undefined) return handled.canonicalDocumentId;
  if (
    resolveSyncOpMetadata(op).entityType === "document" &&
    handled.canonicalEntityId !== undefined
  ) {
    return asDocumentId(handled.canonicalEntityId);
  }
  return null;
}

/**
 * One Sync V2 Push mutation as a pipeline command.
 *
 * `prepare` runs lock-free: staged bodies are read, byte-counted and hash-verified there, and a
 * preflight replay hit skips blob I/O entirely. Expected body failures travel into `commit` as a
 * typed union instead of throwing early, so authorization, alias order and denied-target error
 * precedence stay inside the write lock. `commit` always rechecks the idempotency ledger under
 * that lock, so two concurrent prepares that both missed can never double-apply. Dispatch runs in
 * a nested savepoint: a single failure maps to a structured `rejected` result after its partial
 * writes roll back, so one bad mutation never aborts the rest of the batch. Inside `runGroup` the
 * same failure (or a `conflict`/`rejected` materialized result) escalates to `GroupRollbackSignal`,
 * rolling back every prior member and suppressing all of the group's post-commit effects.
 */
function collectPreparedInlineRefKeys(op: SyncMutationOp): readonly string[] {
  if (op.op === "prose.patch") {
    return [syncInlineRefsKey("document", op.documentId)];
  }
  if (op.op === "daily.append") {
    return [syncInlineRefsKey("outline_node", op.nodeId)];
  }
  if (op.op === "outline.batch") {
    const keys: string[] = [];
    for (const item of op.operations) {
      if (item.op === "create" && item.id) {
        keys.push(syncInlineRefsKey("outline_node", item.id));
      } else if (item.op === "update") {
        keys.push(syncInlineRefsKey("outline_node", item.nodeId));
      }
    }
    return keys;
  }
  if (op.op === "relation.mutate" && op.relation === "entity_comment") {
    return op.action === "create" && op.targetType && op.targetId
      ? [syncInlineRefsKey(op.targetType, op.targetId, op.entityId)]
      : [];
  }
  if (op.op === "object.upsert" || op.op === "object.patch") {
    return [syncInlineRefsKey(op.entityType, op.entityId)];
  }
  return [];
}

function remapPreparedInlineRefs(
  inlineRefs: ReadonlyMap<string, PreparedInlineBlobRefs>,
  preparedOp: SyncMutationOp,
  rewrittenOp: SyncMutationOp,
): ReadonlyMap<string, PreparedInlineBlobRefs> {
  if (inlineRefs.size === 0) return inlineRefs;
  const beforeKeys = collectPreparedInlineRefKeys(preparedOp);
  const afterKeys = collectPreparedInlineRefKeys(rewrittenOp);
  if (beforeKeys.length === 0 || beforeKeys.length !== afterKeys.length) {
    return inlineRefs;
  }
  let copied: Map<string, PreparedInlineBlobRefs> | null = null;
  for (let i = 0; i < beforeKeys.length; i += 1) {
    const prevKey = beforeKeys[i];
    const nextKey = afterKeys[i];
    if (!prevKey || !nextKey || prevKey === nextKey || inlineRefs.has(nextKey)) continue;
    const entry = inlineRefs.get(prevKey);
    if (!entry) continue;
    copied ??= new Map(inlineRefs);
    copied.set(nextKey, entry);
  }
  return copied ?? inlineRefs;
}

async function resolvePreparedStagedBody(
  runtime: SyncPushCommandRuntime,
  principal: Principal,
  input: SyncMutationCommandInput,
  op: SyncMutationOp,
): Promise<PreparedStagedBody> {
  const sha256 =
    op.op === "object.upsert" && op.entityType === "document"
      ? op.payload.contentBlobSha256
      : op.op === "prose.patch"
        ? op.contentBlobSha256
        : undefined;
  if (!sha256) return NO_PREPARED_STAGED_BODY;

  const replay =
    input.replay !== undefined
      ? input.replay
      : await runtime.loadReplayResult(
          principal.workspaceId,
          input.idempotencyClientKey,
          input.envelope.mutationId,
        );
  if (replay !== null) return { kind: "preflight_replayed" };

  const budget = input.preparedBytesBudget;
  if (budget !== undefined && budget.totalBytes >= budget.maxBytes) {
    return { kind: "budget_exceeded", sha256, maxBytes: budget.maxBytes };
  }
  const assembled = runtime.deps.blobReader
    ? await runtime.deps.blobReader.readAssembledUtf8(principal.workspaceId, sha256)
    : null;
  if (assembled === null) return { kind: "missing", sha256 };
  const byteLength = Buffer.byteLength(assembled, "utf8");
  if (budget !== undefined && budget.totalBytes + byteLength > budget.maxBytes) {
    return { kind: "budget_exceeded", sha256, maxBytes: budget.maxBytes };
  }
  if (sha256Hex(assembled).toLowerCase() !== sha256.toLowerCase()) {
    return { kind: "hash_mismatch", sha256 };
  }
  if (budget !== undefined) budget.totalBytes += byteLength;
  return { kind: "resolved", sha256, markdown: assembled, byteLength, consumed: false };
}

export function createSyncMutationCommand(runtime: SyncPushCommandRuntime) {
  return defineCommand<
    SyncMutationCommandInput,
    SyncMutationCommandPrepared,
    SyncPushMutationOutcome
  >({
    kind: "sync.push_mutation",
    pokeReason: "sync_push",
    // SyncPushService.push() enqueues ONE poke with its batch `affectedSpaceIds` instead: a
    // workspace-wide poke from the pipeline would leak cross-space activity to restricted tokens.
    mutatesSync: false,
    prepare: async ({ kernel, principal, input }) => {
      if (kernel.tx.isInTransaction()) {
        throw new InkadeError(
          "INTERNAL_ERROR",
          "Sync Push staged-body preparation must run outside the write lock",
        );
      }
      // Normalize persisted & pending group aliases before preparing staged bodies & inline blob refs.
      const rewrittenOp = await runtime.rewriteWithCurrentAliases(
        principal.workspaceId,
        input.aliasKey,
        input.envelope.op,
        input.groupContext?.pendingAliases,
      );
      const stagedBody = await resolvePreparedStagedBody(runtime, principal, input, rewrittenOp);
      if (stagedBody.kind === "preflight_replayed") {
        return { stagedBody, inlineRefs: new Map(), preparedOp: rewrittenOp };
      }
      const inlineRefs = await prepareSyncInlineRefs(runtime.deps, principal, rewrittenOp, {
        ...(stagedBody.kind === "resolved" ? { stagedMarkdown: stagedBody.markdown } : {}),
        ...(input.groupContext !== undefined ? { groupContext: input.groupContext } : {}),
      });
      return { stagedBody, inlineRefs, preparedOp: rewrittenOp };
    },
    commit: async ({ kernel, principal, input, prepared, execCtx }) => {
      // Never trust a preflight miss: a concurrent duplicate may have committed after `prepare`.
      const replay = await runtime.loadReplayResult(
        principal.workspaceId,
        input.idempotencyClientKey,
        input.envelope.mutationId,
      );
      if (replay !== null) return { result: replay, mutated: false };

      const rewrittenOp = await runtime.rewriteWithCurrentAliases(
        principal.workspaceId,
        input.aliasKey,
        input.envelope.op,
      );
      const inlineRefs = remapPreparedInlineRefs(
        prepared.inlineRefs,
        prepared.preparedOp,
        rewrittenOp,
      );
      let handled: SyncOpHandledResult;
      try {
        assertNoProtectedSyncFields(input.envelope.op);
        assertNoProtectedSyncFields(rewrittenOp);
        handled = await kernel.withTx(() =>
          dispatchOperation(
            {
              ...runtime.deps,
              preparedInlineRefs: inlineRefs,
              clientAliasKey: input.aliasKey,
              ...(input.isDailyRedirectSuperseded !== undefined
                ? { isDailyRedirectSuperseded: input.isDailyRedirectSuperseded }
                : {}),
            },
            principal,
            input.aliasKey,
            rewrittenOp,
            execCtx,
            prepared.stagedBody,
          ),
        );
      } catch (error) {
        const rejected = mapMutationErrorToRejectedResult(
          input.envelope.mutationId,
          rewrittenOp,
          error,
        );
        if (input.group !== undefined) {
          throw new GroupRollbackSignal(input.group.index, rejected);
        }
        return { result: rejected, mutated: false };
      }

      const result = await runtime.materializeHandledResult(
        principal.workspaceId,
        input.envelope,
        rewrittenOp,
        handled,
      );
      if (
        input.group !== undefined &&
        (result.status === "conflict" || result.status === "rejected")
      ) {
        throw new GroupRollbackSignal(input.group.index, result);
      }
      await runtime.persistAppliedOutcome(
        principal.workspaceId,
        input.idempotencyClientKey,
        input.envelope,
        result,
      );
      // Offline/Clipper writes bypass every REST handler: the post-commit reindex trigger is the
      // only path that puts this content into the semantic/vector index, and a rolled-back batch
      // drops it together with the queue.
      if (handled.mutated) {
        const documentId = resolveCommittedDocumentId(rewrittenOp, handled);
        if (documentId !== null) {
          execCtx.postCommit?.enqueueDocumentIndex(principal.workspaceId, documentId);
        }
      }
      const body = prepared.stagedBody;
      if (body.kind === "resolved" && body.consumed &&
          (result.status === "applied" || result.status === "merged" || result.status === "redirected")) {
        return { result, mutated: handled.mutated, consumedBlobSha256: body.sha256 };
      }
      return { result, mutated: handled.mutated };
    },
  });
}
