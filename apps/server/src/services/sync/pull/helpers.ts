import type { SyncHydratedEntityItem, SyncScopeFilter, SyncWorkspaceStateRecord } from "@inkade/db";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_CHANGELOG_OPS,
  type OpenEntityType,
  type SyncPullEntityRecord,
  type SyncPullResponse,
  type SyncRebootstrapReason,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncPullServiceDeps } from "./types.ts";
import { HYDRATE_CHUNK_SIZE } from "./types.ts";
import { entityLookupKey as lookupKey, measureRecordBytes, toHydratedPullRecord } from "./scope.ts";
import type { PullPlanItem } from "./types.ts";

export function buildRebootstrapResponse(
  meta: {
    readonly protocolVersion: number;
    readonly serverInstanceId: string;
    readonly scopeHash: string;
  },
  state: SyncWorkspaceStateRecord,
  reason: SyncRebootstrapReason,
): SyncPullResponse {
  return {
    protocolVersion: meta.protocolVersion,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: state.schemaVersion,
    serverInstanceId: meta.serverInstanceId,
    syncEpoch: state.syncEpoch,
    serverCurrentSeq: state.currentSeq,
    bootstrapStartSeq: null,
    scopeHash: meta.scopeHash,
    rebootstrapRequired: true,
    rebootstrapReason: reason,
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 0,
  };
}

export async function indexHydratedPuts(
  deps: SyncPullServiceDeps,
  workspaceId: WorkspaceId,
  scopeFilter: SyncScopeFilter,
  items: readonly { readonly entityType: OpenEntityType; readonly entityId: string; readonly syncSeq: number }[],
): Promise<Map<string, SyncHydratedEntityItem>> {
  const map = new Map<string, SyncHydratedEntityItem>();
  if (items.length === 0) return map;
  const hydrated = await deps.kernel.syncAudit.hydrateEntitiesForSync(workspaceId, scopeFilter, items);
  for (const item of hydrated) {
    map.set(lookupKey(item.entityType, item.entityId), item);
  }
  return map;
}

export async function packPlanItems(
  deps: SyncPullServiceDeps,
  workspaceId: WorkspaceId,
  scopeFilter: SyncScopeFilter,
  items: readonly PullPlanItem[],
  startOffset: number,
  maxBytes: number,
): Promise<{
  readonly entries: SyncPullEntityRecord[];
  readonly nextOffset: number;
  readonly hasMore: boolean;
}> {
  const entries: SyncPullEntityRecord[] = [];
  let accumulatedBytes = 0;
  let cursorIdx = startOffset;

  for (; cursorIdx < items.length; ) {
    const chunk = items.slice(cursorIdx, cursorIdx + HYDRATE_CHUNK_SIZE);
    const putItems = chunk.filter(
      (item): item is Extract<PullPlanItem, { readonly op: "put" }> => item.op === SYNC_CHANGELOG_OPS.byKey.Put,
    );
    const hydratedMap = await indexHydratedPuts(deps, workspaceId, scopeFilter, putItems);

    for (const cand of chunk) {
      let record: SyncPullEntityRecord | null = null;
      if (cand.op === SYNC_CHANGELOG_OPS.byKey.Del) {
        record = {
          entityType: cand.entityType,
          entityId: cand.entityId,
          op: "del",
          syncSeq: cand.syncSeq,
          scopeRootType: cand.scopeRootType,
          scopeRootId: cand.scopeRootId,
          spaceId: cand.spaceId,
        };
      } else {
        const item = hydratedMap.get(lookupKey(cand.entityType, cand.entityId));
        if (item) {
          record = toHydratedPullRecord(item, scopeFilter);
        }
      }

      if (!record) {
        cursorIdx += 1;
        continue;
      }

      const recordBytes = measureRecordBytes(record);
      if (entries.length > 0 && accumulatedBytes + recordBytes > maxBytes) {
        return { entries, nextOffset: cursorIdx, hasMore: true };
      }

      entries.push(record);
      accumulatedBytes += recordBytes;
      cursorIdx += 1;
    }
  }

  return { entries, nextOffset: cursorIdx, hasMore: false };
}
