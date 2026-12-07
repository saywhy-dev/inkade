import { z } from "zod";
import {
  asDocumentId,
  asSpaceId,
  computeScopeHash,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  resolveAllowedSpaceIds,
  sha256Hex,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type DocumentId,
  type SpaceId,
  type SyncEntityType,
  type SyncPullCvrRoots,
  type SyncPullEntityRecord,
  type SyncPullOversizeMeta,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type {
  SpaceRepo,
  SyncBootstrapCandidate,
  SyncChangelogRow,
  SyncHydratedEntityItem,
  SyncRepo,
  SyncScopeFilter,
  SyncWorkspaceStateRecord,
} from "@inkade/db";
import type { Principal } from "../../types.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";

export interface SyncPullServiceDeps {
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly getServerInstanceId: () => string;
}

export interface SyncOversizeEntityResult {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

const HYDRATE_CHUNK_SIZE = 64;
const CHANGELOG_CHUNK_LIMIT = 200;
const MAX_CACHED_PLANS = 32;
const PLAN_TTL_MS = 15 * 60 * 1000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SYNC_ENTITY_TYPE_SET = new Set<string>(SYNC_ENTITY_TYPES);

const pullCursorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bootstrap"),
    mode: z.enum(["bootstrap_hot", "bootstrap_full"]),
    snapshotSeq: z.number().int().min(0),
    syncEpoch: z.string().min(1),
    offset: z.number().int().min(0),
    afterSeq: z.number().int().min(0).optional(),
  }),
  z.object({
    kind: z.literal("delta"),
    syncEpoch: z.string().min(1),
    afterSeq: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("bucket"),
    syncEpoch: z.string().min(1),
    entityType: z.enum(SYNC_ENTITY_TYPES),
    offset: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("cvr"),
    planId: z.string().min(1),
    syncEpoch: z.string().min(1),
    snapshotSeq: z.number().int().min(0),
    offset: z.number().int().min(0),
  }),
]);

type SyncPullCursor = z.infer<typeof pullCursorSchema>;

type PullPlanItem =
  | {
      readonly op: "put";
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
    }
  | {
      readonly op: "del";
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
      readonly spaceId: SpaceId | null;
      readonly documentId: DocumentId | null;
    };

interface CachedBootstrapPlan {
  readonly createdAt: number;
  readonly principalKey: string;
  readonly scopeHash: string;
  readonly candidates: readonly SyncBootstrapCandidate[];
}

interface CachedCvrPlan {
  readonly createdAt: number;
  readonly workspaceId: string;
  readonly principalKey: string;
  readonly scopeHash: string;
  readonly syncEpoch: string;
  readonly items: readonly PullPlanItem[];
}

/**
 * Returns `true` when the resolved scope allows zero workspace spaces (`spaceIds: []` or
 * empty resolved space set). Zero-space principals must not pull global/template entities.
 */
export function isZeroSpaceScope(scope: SyncScopeFilter): boolean {
  return scope.allowedSpaceIds !== "*" && scope.allowedSpaceIds.length === 0;
}

function buildBootstrapCacheKey(
  workspaceId: string,
  principalKey: string,
  scopeHash: string,
  mode: "bootstrap_hot" | "bootstrap_full",
  snapshotSeq: number,
  syncEpoch: string,
): string {
  return `${workspaceId}\0${principalKey}\0${scopeHash}\0${mode}\0${snapshotSeq}\0${syncEpoch}`;
}

function buildCvrCacheKey(
  workspaceId: string,
  principalKey: string,
  scopeHash: string,
  syncEpoch: string,
  planId: string,
): string {
  return `${workspaceId}\0${principalKey}\0${scopeHash}\0${syncEpoch}\0${planId}`;
}

/**
 * Resolves the database-level `SyncScopeFilter` from the authenticated `Principal`
 * and workspace space hierarchy so SQL queries and hydration enforce identical bounds.
 */
export async function resolveSyncScopeFilter(
  spaceRepo: SpaceRepo,
  principal: Principal,
): Promise<SyncScopeFilter> {
  const allSpaces = await spaceRepo.listSpaces(principal.workspaceId, {
    includeArchived: true,
  });
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  return {
    allowedSpaceIds: allowedSpaces === "*" ? "*" : [...allowedSpaces],
    ...(principal.scope.allowedKinds !== undefined
      ? { allowedKinds: principal.scope.allowedKinds }
      : {}),
    ...(principal.scope.tagAllowlist !== undefined
      ? { tagAllowlist: principal.scope.tagAllowlist }
      : {}),
    principalKey: resolvePrincipalActorKey(principal),
  };
}

function negotiateProtocolVersion(minVersion: number, maxVersion: number): number {
  if (!Number.isInteger(minVersion) || !Number.isInteger(maxVersion) || minVersion > maxVersion) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync protocol version range");
  }
  const overlapMin = Math.max(minVersion, SYNC_MIN_PROTOCOL_VERSION);
  const overlapMax = Math.min(maxVersion, SYNC_MAX_PROTOCOL_VERSION);
  if (overlapMin > overlapMax) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Unsupported sync protocol version range [${minVersion}, ${maxVersion}]`,
    );
  }
  return overlapMax;
}

function resolveMaxBatchBytes(requested: number | undefined): number {
  if (requested === undefined) return SYNC_MAX_BATCH_BYTES;
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new InkadeError("VALIDATION_ERROR", "maxBytes must be a positive number");
  }
  return Math.min(Math.floor(requested), SYNC_MAX_BATCH_BYTES);
}

function encodeCursor(cursor: SyncPullCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): SyncPullCursor {
  if (!BASE64URL_RE.test(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync pull cursor");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Malformed sync pull cursor");
  }
  const result = pullCursorSchema.safeParse(parsed);
  if (!result.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync pull cursor payload");
  }
  return result.data;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractOversizeMeta(data: unknown): SyncPullOversizeMeta | undefined {
  if (!isPlainRecord(data)) return undefined;
  const title = typeof data.title === "string" ? data.title : undefined;
  const version = typeof data.version === "number" ? data.version : undefined;
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : undefined;
  const kind = typeof data.kind === "string" ? data.kind : undefined;
  if (
    title === undefined &&
    version === undefined &&
    updatedAt === undefined &&
    kind === undefined
  ) {
    return undefined;
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(kind !== undefined ? { kind } : {}),
  };
}

function entityLookupKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}\0${entityId}`;
}

function toHydratedPullRecord(item: SyncHydratedEntityItem): SyncPullEntityRecord {
  const serialized = JSON.stringify(item.data) ?? "null";
  const byteSize = Buffer.byteLength(serialized, "utf8");
  if (byteSize > SYNC_OVERSIZE_ENTITY_BYTES) {
    const meta = extractOversizeMeta(item.data);
    return {
      entityType: item.entityType,
      entityId: item.entityId,
      op: "put",
      syncSeq: item.syncSeq,
      spaceId: item.spaceId,
      documentId: item.documentId,
      oversize: true,
      contentUrl: `/api/v1/sync/entities/${item.entityType}/${encodeURIComponent(item.entityId)}`,
      contentSha256: sha256Hex(serialized),
      byteSize,
      ...(meta ? { meta } : {}),
    };
  }
  return {
    entityType: item.entityType,
    entityId: item.entityId,
    op: "put",
    syncSeq: item.syncSeq,
    spaceId: item.spaceId,
    documentId: item.documentId,
    data: item.data,
  };
}

function measureRecordBytes(record: SyncPullEntityRecord): number {
  return Buffer.byteLength(JSON.stringify(record), "utf8");
}

function isChangelogDeleteVisible(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (isZeroSpaceScope(scope)) {
    return false;
  }
  if (row.entityType === "user_preferences") {
    return row.entityId === scope.principalKey;
  }
  if (scope.allowedSpaceIds !== "*") {
    if (row.spaceId === null) {
      return false;
    }
    if (!scope.allowedSpaceIds.includes(asSpaceId(row.spaceId))) {
      return false;
    }
  }
  if (
    row.entityType !== "space" &&
    (scope.allowedKinds !== undefined || scope.tagAllowlist !== undefined)
  ) {
    // SyncChangelogRow has no document kind or tags (and hard-deleted rows cannot be loaded);
    // fail closed on delta tombstones and let Mode C cvr_reconcile prune client roots safely.
    return false;
  }
  return true;
}

function cvrPutTierRank(entityType: SyncEntityType): number {
  if (entityType === "space") return 0;
  if (entityType === "space_property_schema") return 1;
  if (entityType === "document") return 2;
  return 3;
}

function setBoundedCacheEntry<T extends { readonly createdAt: number }>(
  cache: Map<string, T>,
  key: string,
  value: T,
  nowMs: number,
): void {
  for (const [k, v] of cache) {
    if (nowMs - v.createdAt > PLAN_TTL_MS) {
      cache.delete(k);
    }
  }
  if (cache.size >= MAX_CACHED_PLANS && !cache.has(key)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

/**
 * Server-authoritative Pull engine implementing SyncProtocolV1:
 * Mode A two-stage bootstrap with locked `bootstrapStartSeq`, Mode B delta & bucket repair,
 * Mode C lightweight root-container CVR reconciliation, and >400KB oversize streaming pointers.
 */
export class SyncPullService {
  private readonly bootstrapCache = new Map<string, CachedBootstrapPlan>();
  private readonly cvrPlanCache = new Map<string, CachedCvrPlan>();

  constructor(private readonly deps: SyncPullServiceDeps) {}

  async pull(principal: Principal, req: SyncPullRequest): Promise<SyncPullResponse> {
    const protocolVersion = negotiateProtocolVersion(
      req.minProtocolVersion,
      req.maxProtocolVersion,
    );
    const maxBytes = resolveMaxBatchBytes(req.maxBytes);
    if (!Number.isInteger(req.lastSyncSeq) || req.lastSyncSeq < 0) {
      throw new InkadeError("VALIDATION_ERROR", "lastSyncSeq must be a non-negative integer");
    }

    const scopeFilter = await resolveSyncScopeFilter(this.deps.spaceRepo, principal);
    const scopeHash = computeScopeHash(principal.scope);
    const serverInstanceId = this.deps.getServerInstanceId();

    if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
      return this.pullBootstrap(principal, req, req.mode, {
        protocolVersion,
        serverInstanceId,
        scopeFilter,
        scopeHash,
        maxBytes,
      });
    }
    if (req.mode === "cvr_reconcile") {
      return this.pullCvrReconcile(principal, req, {
        protocolVersion,
        serverInstanceId,
        scopeFilter,
        scopeHash,
        maxBytes,
      });
    }
    return this.pullDelta(principal, req, {
      protocolVersion,
      serverInstanceId,
      scopeFilter,
      scopeHash,
      maxBytes,
    });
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
    if (isZeroSpaceScope(scopeFilter)) {
      throw new InkadeError("NOT_FOUND", `Sync entity "${entityType}:${entityId}" not found`);
    }
    const hydrated = await this.deps.syncRepo.hydrateEntitiesForSync(
      principal.workspaceId,
      scopeFilter,
      [{ entityType, entityId, syncSeq: 0 }],
    );
    if (hydrated.length === 0) {
      throw new InkadeError("NOT_FOUND", `Sync entity "${entityType}:${entityId}" not found`);
    }
    const item = hydrated[0]!;
    const serialized = JSON.stringify(item.data) ?? "null";
    return {
      entityType: item.entityType,
      entityId: item.entityId,
      contentSha256: sha256Hex(serialized),
      data: item.data,
    };
  }

  private buildRebootstrapResponse(
    meta: {
      readonly protocolVersion: number;
      readonly serverInstanceId: string;
      readonly scopeHash: string;
    },
    state: SyncWorkspaceStateRecord,
    reason: "epoch_mismatch" | "seq_ahead_of_server" | "seq_pruned",
  ): SyncPullResponse {
    return {
      protocolVersion: meta.protocolVersion,
      serverInstanceId: meta.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      scopeHash: meta.scopeHash,
      rebootstrapRequired: true,
      rebootstrapReason: reason,
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: 0,
    };
  }

  private async indexHydratedPuts(
    workspaceId: string,
    scopeFilter: SyncScopeFilter,
    items: readonly { readonly entityType: SyncEntityType; readonly entityId: string; readonly syncSeq: number }[],
  ): Promise<Map<string, SyncHydratedEntityItem>> {
    const map = new Map<string, SyncHydratedEntityItem>();
    if (items.length === 0) return map;
    const hydrated = await this.deps.syncRepo.hydrateEntitiesForSync(
      workspaceId,
      scopeFilter,
      items,
    );
    for (const item of hydrated) {
      map.set(entityLookupKey(item.entityType, item.entityId), item);
    }
    return map;
  }

  private async packPlanItems(
    workspaceId: string,
    scopeFilter: SyncScopeFilter,
    items: readonly PullPlanItem[],
    startOffset: number,
    maxBytes: number,
  ): Promise<{
    readonly entries: SyncPullEntityRecord[];
    readonly nextOffset: number;
    readonly hasMore: boolean;
    readonly lastEmittedSyncSeq: number | undefined;
  }> {
    const entries: SyncPullEntityRecord[] = [];
    let accumulatedBytes = 0;
    let cursorIdx = startOffset;
    let lastEmittedSyncSeq: number | undefined;

    while (cursorIdx < items.length) {
      const chunk = items.slice(cursorIdx, cursorIdx + HYDRATE_CHUNK_SIZE);
      const putItems = chunk.filter(
        (item): item is Extract<PullPlanItem, { readonly op: "put" }> => item.op === "put",
      );
      const hydratedMap = await this.indexHydratedPuts(workspaceId, scopeFilter, putItems);

      for (const cand of chunk) {
        let record: SyncPullEntityRecord | null = null;
        if (cand.op === "del") {
          record = {
            entityType: cand.entityType,
            entityId: cand.entityId,
            op: "del",
            syncSeq: cand.syncSeq,
            spaceId: cand.spaceId,
            documentId: cand.documentId,
          };
        } else {
          const item = hydratedMap.get(entityLookupKey(cand.entityType, cand.entityId));
          if (item) {
            record = toHydratedPullRecord(item);
          }
        }

        if (!record) {
          cursorIdx += 1;
          continue;
        }

        const recordBytes = measureRecordBytes(record);
        // Guarantee at least 1 entry per page when candidates remain so clients never loop on 0-entry pages.
        if (entries.length > 0 && accumulatedBytes + recordBytes > maxBytes) {
          return {
            entries,
            nextOffset: cursorIdx,
            hasMore: true,
            lastEmittedSyncSeq,
          };
        }

        entries.push(record);
        accumulatedBytes += recordBytes;
        lastEmittedSyncSeq = cand.syncSeq;
        cursorIdx += 1;
      }
    }

    return {
      entries,
      nextOffset: cursorIdx,
      hasMore: false,
      lastEmittedSyncSeq,
    };
  }

  private async pullBootstrap(
    principal: Principal,
    req: SyncPullRequest,
    mode: "bootstrap_hot" | "bootstrap_full",
    ctx: {
      readonly protocolVersion: number;
      readonly serverInstanceId: string;
      readonly scopeFilter: SyncScopeFilter;
      readonly scopeHash: string;
      readonly maxBytes: number;
    },
  ): Promise<SyncPullResponse> {
    const wsId = principal.workspaceId;
    if (isZeroSpaceScope(ctx.scopeFilter)) {
      const state = await this.deps.syncRepo.ensureWorkspaceState(wsId);
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        bootstrapStartSeq: state.currentSeq,
        scopeHash: ctx.scopeHash,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 0,
      };
    }

    const nowMs = Date.now();
    let snapshotSeq: number;
    let state: SyncWorkspaceStateRecord;
    let candidates: readonly SyncBootstrapCandidate[];
    let startOffset = 0;

    if (!req.cursor) {
      const snapshot = await this.deps.syncRepo.getBootstrapSnapshot(wsId, ctx.scopeFilter, {
        mode,
        bucketFilter: req.bucketFilter,
      });
      state = snapshot.state;
      snapshotSeq = state.currentSeq;
      candidates = snapshot.candidates;
    } else {
      const cursor = decodeCursor(req.cursor);
      if (cursor.kind !== "bootstrap" || cursor.mode !== mode) {
        throw new InkadeError("VALIDATION_ERROR", "Cursor does not match bootstrap mode");
      }
      state = await this.deps.syncRepo.ensureWorkspaceState(wsId);
      const cacheKey = buildBootstrapCacheKey(
        wsId,
        ctx.scopeFilter.principalKey,
        ctx.scopeHash,
        mode,
        cursor.snapshotSeq,
        cursor.syncEpoch,
      );
      if (state.syncEpoch !== cursor.syncEpoch) {
        this.bootstrapCache.delete(cacheKey);
        return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
      }

      snapshotSeq = cursor.snapshotSeq;
      const cached = this.bootstrapCache.get(cacheKey);
      if (
        cached &&
        cached.principalKey === ctx.scopeFilter.principalKey &&
        cached.scopeHash === ctx.scopeHash &&
        nowMs - cached.createdAt <= PLAN_TTL_MS
      ) {
        candidates = cached.candidates;
        startOffset = cursor.offset;
      } else {
        const snapshot = await this.deps.syncRepo.getBootstrapSnapshot(wsId, ctx.scopeFilter, {
          mode,
          bucketFilter: req.bucketFilter,
        });
        if (mode === "bootstrap_full" && cursor.afterSeq !== undefined) {
          const afterSeq = cursor.afterSeq;
          candidates = snapshot.candidates.filter(
            (c) => c.syncSeq > afterSeq && c.syncSeq <= snapshotSeq,
          );
          startOffset = 0;
        } else {
          candidates = snapshot.candidates;
          startOffset = cursor.offset;
        }
      }
    }

    const planItems: PullPlanItem[] = candidates.map((c) => ({
      op: "put",
      entityType: c.entityType,
      entityId: c.entityId,
      syncSeq: c.syncSeq,
    }));

    const packed = await this.packPlanItems(
      wsId,
      ctx.scopeFilter,
      planItems,
      startOffset,
      ctx.maxBytes,
    );
    const cacheKey = buildBootstrapCacheKey(
      wsId,
      ctx.scopeFilter.principalKey,
      ctx.scopeHash,
      mode,
      snapshotSeq,
      state.syncEpoch,
    );

    if (packed.hasMore) {
      setBoundedCacheEntry(
        this.bootstrapCache,
        cacheKey,
        {
          createdAt: nowMs,
          principalKey: ctx.scopeFilter.principalKey,
          scopeHash: ctx.scopeHash,
          candidates,
        },
        nowMs,
      );
      const nextCursor = encodeCursor({
        kind: "bootstrap",
        mode,
        snapshotSeq,
        syncEpoch: state.syncEpoch,
        offset: packed.nextOffset,
        ...(mode === "bootstrap_full" && packed.lastEmittedSyncSeq !== undefined
          ? { afterSeq: packed.lastEmittedSyncSeq }
          : {}),
      });
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        bootstrapStartSeq: snapshotSeq,
        scopeHash: ctx.scopeHash,
        entries: packed.entries,
        hasMore: true,
        nextCursor,
        appliedSeq: 0,
      };
    }

    this.bootstrapCache.delete(cacheKey);
    return {
      protocolVersion: ctx.protocolVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      bootstrapStartSeq: snapshotSeq,
      scopeHash: ctx.scopeHash,
      entries: packed.entries,
      hasMore: false,
      nextCursor: null,
      appliedSeq: snapshotSeq,
    };
  }

  private async pullDelta(
    principal: Principal,
    req: SyncPullRequest,
    ctx: {
      readonly protocolVersion: number;
      readonly serverInstanceId: string;
      readonly scopeFilter: SyncScopeFilter;
      readonly scopeHash: string;
      readonly maxBytes: number;
    },
  ): Promise<SyncPullResponse> {
    const wsId = principal.workspaceId;
    const state = await this.deps.syncRepo.ensureWorkspaceState(wsId);

    if (req.lastSyncEpoch && req.lastSyncEpoch !== state.syncEpoch) {
      return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
    }
    if (req.lastSyncSeq > state.currentSeq) {
      return this.buildRebootstrapResponse(ctx, state, "seq_ahead_of_server");
    }
    if (req.lastSyncSeq < state.minRetainedSeq) {
      return this.buildRebootstrapResponse(ctx, state, "seq_pruned");
    }

    if (req.bucketFilter) {
      return this.pullBucketFilter(wsId, req, state, ctx);
    }

    let scanSeq = req.lastSyncSeq;
    if (req.cursor) {
      const cursor = decodeCursor(req.cursor);
      if (cursor.kind !== "delta") {
        throw new InkadeError("VALIDATION_ERROR", "Cursor does not match delta mode");
      }
      if (cursor.syncEpoch !== state.syncEpoch) {
        return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
      }
      if (cursor.afterSeq > state.currentSeq) {
        return this.buildRebootstrapResponse(ctx, state, "seq_ahead_of_server");
      }
      if (cursor.afterSeq < state.minRetainedSeq) {
        return this.buildRebootstrapResponse(ctx, state, "seq_pruned");
      }
      scanSeq = cursor.afterSeq;
    }

    if (isZeroSpaceScope(ctx.scopeFilter)) {
      const finalSeq = Math.max(state.currentSeq, scanSeq);
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: finalSeq,
        scopeHash: ctx.scopeHash,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: finalSeq,
      };
    }

    const entries: SyncPullEntityRecord[] = [];
    let accumulatedBytes = 0;

    while (true) {
      const rows = await this.deps.syncRepo.listChangelogSince(wsId, scanSeq, {
        limit: CHANGELOG_CHUNK_LIMIT,
      });
      if (rows.length === 0) {
        break;
      }

      const putItems = rows
        .filter((row) => row.op === "put")
        .map((row) => ({
          entityType: row.entityType,
          entityId: row.entityId,
          syncSeq: row.syncSeq,
        }));
      const hydratedMap = await this.indexHydratedPuts(wsId, ctx.scopeFilter, putItems);

      for (const row of rows) {
        let record: SyncPullEntityRecord | null = null;
        if (row.op === "del") {
          if (isChangelogDeleteVisible(row, ctx.scopeFilter)) {
            record = {
              entityType: row.entityType,
              entityId: row.entityId,
              op: "del",
              syncSeq: row.syncSeq,
              spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
              documentId: row.entityType === "document" ? asDocumentId(row.entityId) : null,
            };
          }
        } else {
          const item = hydratedMap.get(entityLookupKey(row.entityType, row.entityId));
          if (item) {
            record = toHydratedPullRecord(item);
          }
        }

        if (!record) {
          scanSeq = row.syncSeq;
          continue;
        }

        const recordBytes = measureRecordBytes(record);
        if (entries.length > 0 && accumulatedBytes + recordBytes > ctx.maxBytes) {
          const nextCursor = encodeCursor({
            kind: "delta",
            syncEpoch: state.syncEpoch,
            afterSeq: scanSeq,
          });
          return {
            protocolVersion: ctx.protocolVersion,
            serverInstanceId: ctx.serverInstanceId,
            syncEpoch: state.syncEpoch,
            serverCurrentSeq: Math.max(state.currentSeq, scanSeq),
            scopeHash: ctx.scopeHash,
            entries,
            hasMore: true,
            nextCursor,
            appliedSeq: scanSeq,
          };
        }

        entries.push(record);
        accumulatedBytes += recordBytes;
        scanSeq = row.syncSeq;
      }

      if (rows.length < CHANGELOG_CHUNK_LIMIT) {
        break;
      }
    }

    const finalSeq = Math.max(state.currentSeq, scanSeq);
    return {
      protocolVersion: ctx.protocolVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: finalSeq,
      scopeHash: ctx.scopeHash,
      entries,
      hasMore: false,
      nextCursor: null,
      appliedSeq: finalSeq,
    };
  }

  private async pullBucketFilter(
    wsId: string,
    req: SyncPullRequest,
    state: SyncWorkspaceStateRecord,
    ctx: {
      readonly protocolVersion: number;
      readonly serverInstanceId: string;
      readonly scopeFilter: SyncScopeFilter;
      readonly scopeHash: string;
      readonly maxBytes: number;
    },
  ): Promise<SyncPullResponse> {
    const filter = req.bucketFilter!;
    let startOffset = 0;
    if (req.cursor) {
      const cursor = decodeCursor(req.cursor);
      if (cursor.kind !== "bucket" || cursor.entityType !== filter.entityType) {
        throw new InkadeError("VALIDATION_ERROR", "Cursor does not match bucketFilter");
      }
      if (cursor.syncEpoch !== state.syncEpoch) {
        return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
      }
      startOffset = cursor.offset;
    }

    if (isZeroSpaceScope(ctx.scopeFilter)) {
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        scopeHash: ctx.scopeHash,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: Math.max(req.lastSyncSeq, state.currentSeq),
      };
    }

    const candidates = await this.deps.syncRepo.listEntityIdsInBuckets(wsId, ctx.scopeFilter, filter);
    const planItems: PullPlanItem[] = candidates.map((c) => ({
      op: "put",
      entityType: c.entityType,
      entityId: c.entityId,
      syncSeq: c.syncSeq,
    }));
    const packed = await this.packPlanItems(
      wsId,
      ctx.scopeFilter,
      planItems,
      startOffset,
      ctx.maxBytes,
    );

    if (packed.hasMore) {
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        scopeHash: ctx.scopeHash,
        entries: packed.entries,
        hasMore: true,
        nextCursor: encodeCursor({
          kind: "bucket",
          syncEpoch: state.syncEpoch,
          entityType: filter.entityType,
          offset: packed.nextOffset,
        }),
        appliedSeq: req.lastSyncSeq,
      };
    }

    return {
      protocolVersion: ctx.protocolVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      scopeHash: ctx.scopeHash,
      entries: packed.entries,
      hasMore: false,
      nextCursor: null,
      appliedSeq: Math.max(req.lastSyncSeq, state.currentSeq),
    };
  }

  private async buildCvrPlanItems(
    wsId: string,
    scopeFilter: SyncScopeFilter,
    snapshotSeq: number,
    cvrRoots: SyncPullCvrRoots,
  ): Promise<PullPlanItem[]> {
    const serverRoots = isZeroSpaceScope(scopeFilter)
      ? { spaceIds: [], documentIds: [] }
      : await this.deps.syncRepo.listVisibleRootIds(wsId, scopeFilter);
    const serverSpaceSet = new Set(serverRoots.spaceIds);
    const serverDocSet = new Set(serverRoots.documentIds);
    const clientSpaceSet = new Set(cvrRoots.spaceIds);
    const clientDocSet = new Set(cvrRoots.documentIds);

    const revokedSpaceIds = [...clientSpaceSet].filter((id) => !serverSpaceSet.has(id)).sort();
    const revokedDocIds = [...clientDocSet].filter((id) => !serverDocSet.has(id)).sort();

    const items: PullPlanItem[] = [];
    for (const spaceId of revokedSpaceIds) {
      items.push({
        op: "del",
        entityType: "space",
        entityId: spaceId,
        syncSeq: snapshotSeq,
        spaceId,
        documentId: null,
      });
    }
    for (const documentId of revokedDocIds) {
      items.push({
        op: "del",
        entityType: "document",
        entityId: documentId,
        syncSeq: snapshotSeq,
        spaceId: null,
        documentId,
      });
    }

    const addedSpaceSet = new Set(serverRoots.spaceIds.filter((id) => !clientSpaceSet.has(id)));
    const addedDocSet = new Set(serverRoots.documentIds.filter((id) => !clientDocSet.has(id)));

    if (addedSpaceSet.size > 0 || addedDocSet.size > 0) {
      const snapshot = await this.deps.syncRepo.getBootstrapSnapshot(wsId, scopeFilter, {
        mode: "bootstrap_full",
      });
      const addedCandidates = snapshot.candidates
        .filter((cand) => {
          if (cand.entityType === "space" && addedSpaceSet.has(asSpaceId(cand.entityId))) {
            return true;
          }
          if (
            cand.entityType === "space_property_schema" &&
            cand.spaceId !== null &&
            addedSpaceSet.has(asSpaceId(cand.spaceId))
          ) {
            return true;
          }
          if (cand.entityType === "document" && addedDocSet.has(asDocumentId(cand.entityId))) {
            return true;
          }
          return cand.documentId !== null && addedDocSet.has(asDocumentId(cand.documentId));
        })
        .sort((a, b) => {
          const rankDiff = cvrPutTierRank(a.entityType) - cvrPutTierRank(b.entityType);
          if (rankDiff !== 0) return rankDiff;
          if (a.syncSeq !== b.syncSeq) return a.syncSeq - b.syncSeq;
          return a.entityId.localeCompare(b.entityId);
        });

      for (const cand of addedCandidates) {
        items.push({
          op: "put",
          entityType: cand.entityType,
          entityId: cand.entityId,
          syncSeq: cand.syncSeq,
        });
      }
    }

    return items;
  }

  private async pullCvrReconcile(
    principal: Principal,
    req: SyncPullRequest,
    ctx: {
      readonly protocolVersion: number;
      readonly serverInstanceId: string;
      readonly scopeFilter: SyncScopeFilter;
      readonly scopeHash: string;
      readonly maxBytes: number;
    },
  ): Promise<SyncPullResponse> {
    const wsId = principal.workspaceId;
    const state = await this.deps.syncRepo.ensureWorkspaceState(wsId);
    if (req.lastSyncEpoch && req.lastSyncEpoch !== state.syncEpoch) {
      return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
    }

    const nowMs = Date.now();
    let planId: string;
    let planCacheKey: string;
    let snapshotSeq: number;
    let startOffset = 0;
    let planItems: readonly PullPlanItem[];

    if (req.cursor) {
      const cursor = decodeCursor(req.cursor);
      if (cursor.kind !== "cvr") {
        throw new InkadeError("VALIDATION_ERROR", "Cursor does not match cvr_reconcile mode");
      }
      planId = cursor.planId;
      planCacheKey = buildCvrCacheKey(
        wsId,
        ctx.scopeFilter.principalKey,
        ctx.scopeHash,
        state.syncEpoch,
        planId,
      );
      if (cursor.syncEpoch !== state.syncEpoch) {
        this.cvrPlanCache.delete(planCacheKey);
        return this.buildRebootstrapResponse(ctx, state, "epoch_mismatch");
      }
      snapshotSeq = cursor.snapshotSeq;
      startOffset = cursor.offset;

      const cached = this.cvrPlanCache.get(planCacheKey);
      if (
        cached &&
        cached.workspaceId === wsId &&
        cached.principalKey === ctx.scopeFilter.principalKey &&
        cached.scopeHash === ctx.scopeHash &&
        cached.syncEpoch === state.syncEpoch &&
        nowMs - cached.createdAt <= PLAN_TTL_MS
      ) {
        planItems = cached.items;
      } else if (req.cvrRoots) {
        planItems = await this.buildCvrPlanItems(wsId, ctx.scopeFilter, snapshotSeq, req.cvrRoots);
      } else {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "CVR pagination plan expired; retry without cursor",
        );
      }
    } else {
      planId = createClientDeterministicId(ID_PREFIXES.event);
      planCacheKey = buildCvrCacheKey(
        wsId,
        ctx.scopeFilter.principalKey,
        ctx.scopeHash,
        state.syncEpoch,
        planId,
      );
      snapshotSeq = state.currentSeq;
      planItems = await this.buildCvrPlanItems(
        wsId,
        ctx.scopeFilter,
        snapshotSeq,
        req.cvrRoots ?? { spaceIds: [], documentIds: [] },
      );
    }

    const packed = await this.packPlanItems(
      wsId,
      ctx.scopeFilter,
      planItems,
      startOffset,
      ctx.maxBytes,
    );

    if (packed.hasMore) {
      setBoundedCacheEntry(
        this.cvrPlanCache,
        planCacheKey,
        {
          createdAt: nowMs,
          workspaceId: wsId,
          principalKey: ctx.scopeFilter.principalKey,
          scopeHash: ctx.scopeHash,
          syncEpoch: state.syncEpoch,
          items: planItems,
        },
        nowMs,
      );
      return {
        protocolVersion: ctx.protocolVersion,
        serverInstanceId: ctx.serverInstanceId,
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        scopeHash: ctx.scopeHash,
        entries: packed.entries,
        hasMore: true,
        nextCursor: encodeCursor({
          kind: "cvr",
          planId,
          syncEpoch: state.syncEpoch,
          snapshotSeq,
          offset: packed.nextOffset,
        }),
        appliedSeq: req.lastSyncSeq,
      };
    }

    this.cvrPlanCache.delete(planCacheKey);
    return {
      protocolVersion: ctx.protocolVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      scopeHash: ctx.scopeHash,
      entries: packed.entries,
      hasMore: false,
      nextCursor: null,
      // Preserve lastSyncSeq so subsequent Mode B pulls catch concurrent updates to already-visible roots.
      appliedSeq: req.lastSyncSeq,
    };
  }
}
