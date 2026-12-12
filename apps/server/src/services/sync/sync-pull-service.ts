/**
 * Public entry for the server-authoritative Sync Pull engine. Cohesive stages live under `./pull/`;
 * this module owns the pull engine itself plus its public deps/result surface.
 */
import {
  computeScopeHash,
  InkadeError,
  sha256Hex,
  type SyncEntityType,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  isEmptySyncScope,
  negotiateProtocolVersion,
  redactPullEntityData,
  resolveMaxBatchBytes,
  resolveSyncScopeFilter,
} from "./pull/scope.ts";
import type {
  BootstrapCaches,
  CachedBootstrapPlan,
  CachedCvrPlan,
  PullRequestContext,
  SyncOversizeEntityResult,
  SyncPullServiceDeps,
} from "./pull/types.ts";
import { SYNC_ENTITY_TYPE_SET } from "./pull/types.ts";
import { pullBootstrapCore } from "./pull/bootstrap.ts";
import { pullDeltaCore } from "./pull/delta.ts";
import { pullCvrReconcileCore } from "./pull/cvr.ts";

/**
 * Server-authoritative Pull engine implementing SyncProtocolV2:
 * Mode A two-stage bootstrap with locked `bootstrapStartSeq`, Mode B delta & bucket repair,
 * Mode C lightweight root-container CVR reconciliation across `CVR_ROOT_ENTITY_TYPES`,
 * and >400KB oversize streaming pointers.
 */
export class SyncPullService {
  private readonly caches: BootstrapCaches = {
    bootstrapCache: new Map<string, CachedBootstrapPlan>(),
    cvrPlanCache: new Map<string, CachedCvrPlan>(),
  };

  constructor(private readonly deps: SyncPullServiceDeps) {}

  async pull(principal: Principal, req: SyncPullRequest): Promise<SyncPullResponse> {
    const protocolVersion = negotiateProtocolVersion(req.minProtocolVersion, req.maxProtocolVersion);
    const maxBytes = resolveMaxBatchBytes(req.maxBytes);
    if (!Number.isInteger(req.lastSyncSeq) || req.lastSyncSeq < 0) {
      throw new InkadeError("VALIDATION_ERROR", "lastSyncSeq must be a non-negative integer");
    }

    const scopeFilter = await resolveSyncScopeFilter(this.deps.spaceRepo, principal);
    const ctx: PullRequestContext = {
      protocolVersion,
      serverInstanceId: this.deps.getServerInstanceId(),
      scopeFilter,
      scopeHash: computeScopeHash(principal.scope),
      maxBytes,
    };

    if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
      return pullBootstrapCore(this.deps, this.caches, principal, req, req.mode, ctx);
    }
    if (req.mode === "cvr_reconcile") {
      return pullCvrReconcileCore(this.deps, this.caches, principal, req, ctx);
    }
    return pullDeltaCore(this.deps, principal, req, ctx);
  }

  async getOversizeEntity(
    principal: Principal,
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<SyncOversizeEntityResult> {
    if (!SYNC_ENTITY_TYPE_SET.has(entityType) || entityId.trim().length === 0) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid sync entity locator");
    }
    const scopeFilter = await resolveSyncScopeFilter(this.deps.spaceRepo, principal);
    if (isEmptySyncScope(scopeFilter)) {
      throw new InkadeError("NOT_FOUND", `Sync entity "${entityType}:${entityId}" not found`);
    }
    const hydrated = await this.deps.syncRepo.hydrateEntitiesForSync(
      principal.workspaceId,
      scopeFilter,
      [{ entityType, entityId, syncSeq: 0 }],
    );
    const item = hydrated[0];
    if (!item) {
      throw new InkadeError("NOT_FOUND", `Sync entity "${entityType}:${entityId}" not found`);
    }
    const safeData = redactPullEntityData(item.entityType, item.data, scopeFilter);
    const serialized = JSON.stringify(safeData) ?? "null";
    return {
      entityType: item.entityType,
      entityId: item.entityId,
      contentSha256: sha256Hex(serialized),
      data: safeData,
    };
  }
}

export { isEmptySyncScope, resolveSyncScopeFilter } from "./pull/scope.ts";
export type { SyncPullServiceDeps, SyncOversizeEntityResult } from "./pull/types.ts";
