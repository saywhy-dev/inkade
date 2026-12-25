/**
 * Public entry for the server-authoritative Sync Pull engine. Cohesive stages live under `./pull/`;
 * this module owns the pull engine itself plus its public deps/result surface.
 */
import {
  InkadeError,
  isKnownSyncEntityType,
  isPlainRecord,
  sha256Hex,
  SYNC_PULL_MODES,
  syncPullRequestSchema,
  type OpenEntityType,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { assertCompatibleSyncPullProtocolHeader } from "./protocol-mismatch.ts";
import {
  computePullScopeHash,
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

  async pullRaw(principal: Principal, rawBody: unknown): Promise<SyncPullResponse> {
    if (!isPlainRecord(rawBody)) {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: "json",
      });
    }
    assertCompatibleSyncPullProtocolHeader(rawBody);
    const parsed = syncPullRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: "json",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code,
        })),
      });
    }
    return this.pull(principal, parsed.data);
  }

  async pull(principal: Principal, req: SyncPullRequest): Promise<SyncPullResponse> {
    const protocolVersion = negotiateProtocolVersion(req.minProtocolVersion, req.maxProtocolVersion);
    const maxBytes = resolveMaxBatchBytes(req.maxBytes);
    if (!Number.isInteger(req.lastSyncSeq) || req.lastSyncSeq < 0) {
      throw new InkadeError("VALIDATION_ERROR", "lastSyncSeq must be a non-negative integer");
    }

    const scopeFilter = await resolveSyncScopeFilter(this.deps.kernel, principal);
    const ctx: PullRequestContext = {
      protocolVersion,
      serverInstanceId: this.deps.getServerInstanceId(),
      scopeFilter,
      scopeHash: computePullScopeHash(principal.scope),
      maxBytes,
    };

    if (req.mode === SYNC_PULL_MODES.byKey.BootstrapHot || req.mode === SYNC_PULL_MODES.byKey.BootstrapFull) {
      return pullBootstrapCore(this.deps, this.caches, principal, req, req.mode, ctx);
    }
    if (req.mode === SYNC_PULL_MODES.byKey.CvrReconcile) {
      return pullCvrReconcileCore(this.deps, this.caches, principal, req, ctx);
    }
    return pullDeltaCore(this.deps, principal, req, ctx);
  }

  async getOversizeEntity(
    principal: Principal,
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<SyncOversizeEntityResult> {
    if (!isKnownSyncEntityType(entityType) || entityId.trim().length === 0) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid sync entity locator");
    }
    const scopeFilter = await resolveSyncScopeFilter(this.deps.kernel, principal);
    if (isEmptySyncScope(scopeFilter)) {
      throw new InkadeError("NOT_FOUND", `Sync entity "${entityType}:${entityId}" not found`);
    }
    const hydrated = await this.deps.kernel.syncAudit.hydrateEntitiesForSync(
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
