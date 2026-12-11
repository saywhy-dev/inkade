import {
  ENTITY_TYPE_MANIFEST_HASH,
  InkadeError,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  asWorkspaceId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { ClientAliasLookup } from "./sync-push-alias-lookup.ts";
import { rewriteOpWithAliases } from "./sync-push-alias-rewrite.ts";
import {
  GroupRollbackSignal,
  RESULT_ENTITY_TYPE_BY_OP_KIND,
  buildScopedIdempotencyClientKey,
  extractOpEntityId,
  mapMutationErrorToRejectedResult,
  partitionMutationsIntoUnits,
} from "./sync-push-aliases.ts";
import { handleDocumentSyncOp } from "./sync-push-document.ts";
import { handleEntitySyncOp } from "./sync-push-entities.ts";
import type {
  SyncOpHandledResult,
  SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import { handleOutlineSyncOp } from "./sync-push-outline.ts";

export type { SyncPushServiceDeps };

const APPLIED_MUTATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const APPLIED_MUTATION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export class SyncPushService {
  private readonly deps: SyncPushServiceDeps;
  private readonly lastPrunedAtByWorkspace = new Map<string, number>();
  private attachmentUnboundHook?: SyncPushServiceDeps["onAttachmentUnbound"];

  constructor(deps: SyncPushServiceDeps) {
    this.deps = deps;
  }

  /** Connects host-side attachment FTS cleanup without coupling Sync wiring to search services. */
  setOnAttachmentUnbound(hook: SyncPushServiceDeps["onAttachmentUnbound"]): void {
    this.attachmentUnboundHook = hook;
  }

  private async maybePruneExpiredAppliedMutations(workspaceId: string): Promise<void> {
    const now = Date.now();
    const lastPrunedAt = this.lastPrunedAtByWorkspace.get(workspaceId) ?? 0;
    if (now - lastPrunedAt < APPLIED_MUTATION_PRUNE_INTERVAL_MS) return;
    this.lastPrunedAtByWorkspace.set(workspaceId, now);
    const cutoffIso = new Date(now - APPLIED_MUTATION_RETENTION_MS).toISOString();
    await this.deps.syncRepo.pruneAppliedMutationsOlderThan(asWorkspaceId(workspaceId), cutoffIso);
  }

  async push(principal: Principal, req: SyncPushRequest): Promise<SyncPushResponse> {
    const protocolVersion = req.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION;
    if (
      protocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      protocolVersion > SYNC_MAX_PROTOCOL_VERSION
    ) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported sync protocolVersion ${protocolVersion}`,
      );
    }
    if (req.mutations.length > SYNC_MAX_PUSH_BATCH_SIZE) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Sync push batch exceeds max size ${SYNC_MAX_PUSH_BATCH_SIZE}`,
      );
    }

    const workspaceId = principal.workspaceId;
    await this.maybePruneExpiredAppliedMutations(workspaceId);
    const idempotencyClientKey = buildScopedIdempotencyClientKey(principal, req.clientId);
    const units = partitionMutationsIntoUnits(req.mutations);
    const results: SyncPushMutationResult[] = new Array<SyncPushMutationResult>(req.mutations.length);
    let batchMutated = false;

    for (const unit of units) {
      if (unit.kind === "single") {
        const slot = unit.slots[0];
        if (!slot) continue;
        const outcome = await this.processSingleMutation(
          principal,
          idempotencyClientKey,
          slot.envelope,
        );
        if (outcome.mutated) batchMutated = true;
        results[slot.index] = outcome.result;
      } else {
        const groupId = unit.groupId;
        if (!groupId) {
          throw new InkadeError("INTERNAL_ERROR", "Atomic sync push group is missing groupId");
        }
        const groupOutcome = await this.processAtomicGroup(
          principal,
          idempotencyClientKey,
          groupId,
          unit.slots.map((s) => s.envelope),
        );
        if (groupOutcome.mutated) batchMutated = true;
        unit.slots.forEach((slot, localIdx) => {
          const groupResult = groupOutcome.results[localIdx];
          if (groupResult) results[slot.index] = groupResult;
        });
      }
    }

    const finalState = await this.deps.syncRepo.ensureWorkspaceState(workspaceId);
    if (batchMutated) {
      this.deps.sseHub.publish({
        type: "sync.poke",
        workspaceId,
        spaceId: null,
        actorType: principal.actorType,
        payload: {
          syncSeq: finalState.currentSeq,
          syncEpoch: finalState.syncEpoch,
          reason: "sync_push",
        },
      });
    }

    return {
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      serverCurrentSeq: finalState.currentSeq,
      syncEpoch: finalState.syncEpoch,
      results,
    };
  }

  private async processSingleMutation(
    principal: Principal,
    idempotencyClientKey: string,
    envelope: SyncMutationEnvelope,
  ): Promise<{ result: SyncPushMutationResult; mutated: boolean }> {
    const workspaceId = principal.workspaceId;
    return this.deps.tx.runInTx(async () => {
      const cached = await this.getReplayResult(workspaceId, idempotencyClientKey, envelope.mutationId);
      if (cached) return { result: cached, mutated: false };

      const rewrittenOp = await this.rewriteWithCurrentAliases(
        workspaceId,
        idempotencyClientKey,
        envelope.op,
      );
      let handled: SyncOpHandledResult;
      try {
        handled = await this.deps.tx.runInTx(async () =>
          this.dispatchOperation(principal, idempotencyClientKey, rewrittenOp),
        );
      } catch (err) {
        // intentional-fallback: map mutation error to a rejected structured result
        return {
          result: mapMutationErrorToRejectedResult(envelope.mutationId, rewrittenOp, err),
          mutated: false,
        };
      }

      const result = await this.materializeHandledResult(workspaceId, envelope, rewrittenOp, handled);
      await this.persistAppliedOutcome(workspaceId, idempotencyClientKey, envelope, result);
      return { result, mutated: handled.mutated };
    });
  }

  private async processAtomicGroup(
    principal: Principal,
    idempotencyClientKey: string,
    groupId: string,
    envelopes: readonly SyncMutationEnvelope[],
  ): Promise<{ results: readonly SyncPushMutationResult[]; mutated: boolean }> {
    const workspaceId = principal.workspaceId;
    const cachedAll = await Promise.all(
      envelopes.map((env) => this.getReplayResult(workspaceId, idempotencyClientKey, env.mutationId)),
    );
    if (cachedAll.every((entry): entry is SyncPushMutationResult => entry !== null)) {
      return { results: cachedAll, mutated: false };
    }

    try {
      return await this.deps.tx.runInTx(async () => {
        const groupResults: SyncPushMutationResult[] = [];
        const pendingPersist: Array<{ env: SyncMutationEnvelope; res: SyncPushMutationResult }> = [];
        let groupMutated = false;

        for (let idx = 0; idx < envelopes.length; idx += 1) {
          const envelope = envelopes[idx];
          if (!envelope) continue;
          const cached = cachedAll[idx] ?? null;
          if (cached) {
            groupResults.push(cached);
            continue;
          }
          const rewrittenOp = await this.rewriteWithCurrentAliases(
            workspaceId,
            idempotencyClientKey,
            envelope.op,
          );
          let handled: SyncOpHandledResult;
          try {
            handled = await this.dispatchOperation(principal, idempotencyClientKey, rewrittenOp);
          } catch (err) {
            throw new GroupRollbackSignal(
              idx,
              mapMutationErrorToRejectedResult(envelope.mutationId, rewrittenOp, err),
            );
          }
          const result = await this.materializeHandledResult(workspaceId, envelope, rewrittenOp, handled);
          if (result.status === "conflict" || result.status === "rejected") {
            throw new GroupRollbackSignal(idx, result);
          }
          if (handled.mutated) groupMutated = true;
          groupResults.push(result);
          pendingPersist.push({ env: envelope, res: result });
        }

        for (const item of pendingPersist) {
          await this.persistAppliedOutcome(workspaceId, idempotencyClientKey, item.env, item.res);
        }
        return { results: groupResults, mutated: groupMutated };
      });
    } catch (err) {
      if (err instanceof GroupRollbackSignal) {
        const failedEnv = envelopes[err.failingIndex];
        const failedMutationId = failedEnv?.mutationId ?? err.failedResult.mutationId;
        const rolledBackResults = envelopes.map((env, idx) =>
          idx === err.failingIndex
            ? err.failedResult
            : {
                mutationId: env.mutationId,
                status: "rejected" as const,
                entityType: RESULT_ENTITY_TYPE_BY_OP_KIND[env.op.kind],
                entityId: extractOpEntityId(env.op),
                errorCode: err.failedResult.errorCode ?? "CONFLICT",
                errorMessage: `Atomic group "${groupId}" rolled back due to failed mutation ${failedMutationId}`,
              },
        );
        return { results: rolledBackResults, mutated: false };
      }
      throw err;
    }
  }

  private async getReplayResult(
    workspaceId: Principal["workspaceId"],
    idempotencyClientKey: string,
    mutationId: string,
  ): Promise<SyncPushMutationResult | null> {
    const cached = await this.deps.syncRepo.getAppliedMutation(
      workspaceId,
      idempotencyClientKey,
      mutationId,
    );
    if (!cached || cached.status === "conflict" || cached.status === "rejected") {
      return null;
    }
    const parsed = JSON.parse(cached.resultJson) as SyncPushMutationResult;
    return { ...parsed, idempotentReplay: true };
  }

  private async rewriteWithCurrentAliases(
    workspaceId: Principal["workspaceId"],
    idempotencyClientKey: string,
    op: SyncMutationOp,
  ): Promise<SyncMutationOp> {
    const aliasRecords = await this.deps.syncRepo.listClientAliases(workspaceId, idempotencyClientKey);
    return rewriteOpWithAliases(op, new ClientAliasLookup(aliasRecords));
  }

  private async materializeHandledResult(
    workspaceId: Principal["workspaceId"],
    envelope: SyncMutationEnvelope,
    rewrittenOp: SyncMutationOp,
    handled: SyncOpHandledResult,
  ): Promise<SyncPushMutationResult> {
    const postMutationState = await this.deps.syncRepo.ensureWorkspaceState(workspaceId);
    const resultSyncSeq = await this.resolveResultSyncSeq(
      workspaceId,
      rewrittenOp,
      handled,
      postMutationState.currentSeq,
    );
    return {
      mutationId: envelope.mutationId,
      status: handled.status,
      entityType: RESULT_ENTITY_TYPE_BY_OP_KIND[rewrittenOp.kind],
      entityId: extractOpEntityId(rewrittenOp),
      ...(handled.canonicalEntityId !== undefined
        ? { canonicalEntityId: handled.canonicalEntityId }
        : {}),
      ...(handled.newVersion !== undefined ? { newVersion: handled.newVersion } : {}),
      ...(handled.status === "applied" || handled.status === "merged"
        ? { syncSeq: resultSyncSeq }
        : {}),
      ...(handled.assignedFields !== undefined ? { assignedFields: handled.assignedFields } : {}),
      ...(handled.conflict !== undefined ? { conflict: handled.conflict } : {}),
      ...(handled.mergeReview !== undefined ? { mergeReview: handled.mergeReview } : {}),
      ...(handled.entity !== undefined ? { entity: handled.entity } : {}),
      ...(handled.warnings && handled.warnings.length > 0 ? { warnings: handled.warnings } : {}),
    };
  }

  private async persistAppliedOutcome(
    workspaceId: Principal["workspaceId"],
    idempotencyClientKey: string,
    envelope: SyncMutationEnvelope,
    result: SyncPushMutationResult,
  ): Promise<void> {
    if (result.status !== "applied" && result.status !== "merged" && result.status !== "redirected") {
      return;
    }
    await this.deps.syncRepo.saveAppliedMutation(workspaceId, {
      clientId: idempotencyClientKey,
      mutationId: envelope.mutationId,
      clientSeq: envelope.clientSeq,
      status: result.status,
      resultJson: JSON.stringify(result),
    });
  }

  private async resolveResultSyncSeq(
    workspaceId: string,
    op: SyncMutationOp,
    handled: SyncOpHandledResult,
    fallbackCurrentSeq: number,
  ): Promise<number> {
    const entityType = RESULT_ENTITY_TYPE_BY_OP_KIND[op.kind];
    const entityId = handled.canonicalEntityId ?? handled.canonicalDocumentId;
    if (entityId !== undefined) {
      const entitySeq = await this.deps.syncRepo.getEntityChecksumSeq(
        asWorkspaceId(workspaceId),
        entityType,
        entityId,
      );
      if (entitySeq !== null) return entitySeq;
      if (entityType !== "document" && handled.canonicalDocumentId !== undefined) {
        const documentSeq = await this.deps.syncRepo.getEntityChecksumSeq(
          asWorkspaceId(workspaceId),
          "document",
          handled.canonicalDocumentId,
        );
        if (documentSeq !== null) return documentSeq;
      }
    }
    return fallbackCurrentSeq;
  }

  private dispatchOperation(
    principal: Principal,
    clientId: string,
    op: SyncMutationOp,
  ): Promise<SyncOpHandledResult> {
    const effectiveDeps =
      this.attachmentUnboundHook && !this.deps.onAttachmentUnbound
        ? { ...this.deps, onAttachmentUnbound: this.attachmentUnboundHook }
        : this.deps;
    switch (op.kind) {
      case "document.create":
      case "document.update_content":
      case "document.patch_meta":
      case "document.trash":
      case "document.restore":
        return handleDocumentSyncOp(effectiveDeps, principal, clientId, op);
      case "outline.batch":
      case "daily.append":
        return handleOutlineSyncOp(effectiveDeps, principal, op);
      default:
        return handleEntitySyncOp(effectiveDeps, principal, op);
    }
  }
}
