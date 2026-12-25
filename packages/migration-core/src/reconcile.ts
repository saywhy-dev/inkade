import {
  CORE_ENTITY_TYPES, ENTITY_SYNC_CLASSES, ENTITY_TYPE_MANIFEST_HASH, SYNC_MAX_PROTOCOL_VERSION,
  getEntitySyncMetadata, isKnownSyncEntityType, resolveSyncPushConflictRemap, type EntitySyncClass,
} from "@inkade/core/pure";

export interface ReconcileEntitySnapshot { readonly entityType: string; readonly id: string; }
export interface ReconcileMigrationCountsInput {
  readonly sourceEntities: readonly ReconcileEntitySnapshot[];
  readonly targetBeforeEntities?: readonly ReconcileEntitySnapshot[] | undefined;
  readonly targetAfterEntities: readonly ReconcileEntitySnapshot[];
  readonly idMap?: ReadonlyMap<string, string> | undefined;
  readonly mappedExistingIdsByType?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  readonly pushedCountByType?: ReadonlyMap<string, number> | undefined;
  readonly entityTypeManifestHash?: string | undefined; readonly protocolVersion?: number | undefined;
  readonly ignoreEntityTypes?: ReadonlySet<string> | undefined; readonly strictExtraEntities?: boolean | undefined;
  readonly extraToleratedEntityTypes?: ReadonlySet<string> | undefined;
}
export interface EntityTypeReconciliationEntry {
  readonly entityType: string; readonly syncClass: Exclude<EntitySyncClass, "derived">;
  readonly sourceCount: number; readonly mappedToExistingCount: number; readonly targetExpectedCount: number;
  readonly targetPushedCount: number | null; readonly targetBeforeCount: number; readonly targetAfterCount: number;
  readonly targetVerifiedCount: number; readonly missingIds: readonly string[]; readonly extraIds: readonly string[];
  readonly collapsedSourceIds: readonly string[]; readonly matched: boolean; readonly detail?: string | undefined;
}
export interface MigrationReconciliationReport {
  readonly verified: boolean; readonly protocolVersion: number; readonly entityTypeManifestHash: string;
  readonly totalSourceCount: number; readonly totalMappedExistingCount: number; readonly totalTargetExpectedCount: number;
  readonly totalTargetVerifiedCount: number; readonly totalMissingCount: number; readonly totalExtraCount: number;
  readonly totalDiff: number; readonly byEntityType: Readonly<Record<string, EntityTypeReconciliationEntry>>;
}

function groupIds(entities: readonly ReconcileEntitySnapshot[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const e of entities) {
    const set = map.get(e.entityType);
    if (set) set.add(e.id); else map.set(e.entityType, new Set([e.id]));
  }
  return map;
}
function collectTypes(input: ReconcileMigrationCountsInput): string[] {
  const seen = new Set<string>();
  const add = (items: Iterable<string> | undefined): void => { if (items) for (const x of items) seen.add(x); };
  add(input.sourceEntities.map((e) => e.entityType));
  add(input.targetBeforeEntities?.map((e) => e.entityType));
  add(input.targetAfterEntities.map((e) => e.entityType));
  add(input.mappedExistingIdsByType?.keys());
  add(input.pushedCountByType?.keys());
  if (input.ignoreEntityTypes) for (const ignored of input.ignoreEntityTypes) seen.delete(ignored);
  seen.delete(CORE_ENTITY_TYPES.byKey.EntityPropertyIndex);
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** Symmetric bidirectional reconciliation derived strictly from observed source/target entity types. */
export function reconcileMigrationCounts(input: ReconcileMigrationCountsInput): MigrationReconciliationReport {
  const strictExtra = input.strictExtraEntities ?? true;
  const sourceByType = groupIds(input.sourceEntities);
  const beforeList: readonly ReconcileEntitySnapshot[] = input.targetBeforeEntities === undefined ? [] : input.targetBeforeEntities;
  const beforeByType = groupIds(beforeList);
  const afterByType = groupIds(input.targetAfterEntities);
  const byEntityType: Record<string, EntityTypeReconciliationEntry> = {};
  let totalSourceCount = 0; let totalMappedExistingCount = 0; let totalTargetExpectedCount = 0;
  let totalTargetVerifiedCount = 0; let totalMissingCount = 0; let totalExtraCount = 0; let totalDiff = 0; let allMatched = true;

  for (const entityType of collectTypes(input)) {
    const meta = getEntitySyncMetadata(entityType);
    if (!meta || !isKnownSyncEntityType(entityType)) throw new Error(`Unknown or non-syncable entityType "${entityType}" encountered during reconciliation.`);
    const syncClass = meta.syncClass === ENTITY_SYNC_CLASSES.byKey.A ? "A" : "B";
    const sourceIds = sourceByType.get(entityType) ?? new Set<string>();
    const beforeIds = beforeByType.get(entityType) ?? new Set<string>();
    const afterIds = afterByType.get(entityType) ?? new Set<string>();
    const mappedExistingIds = input.mappedExistingIdsByType?.get(entityType) ?? new Set<string>();

    const expectedIds = new Set<string>();
    const collapsedSourceIds: string[] = [];
    for (const sourceId of [...sourceIds].sort((a, b) => a.localeCompare(b))) {
      const resolved = resolveSyncPushConflictRemap({ entityType, localEntityId: sourceId, idMap: input.idMap });
      if (expectedIds.has(resolved.resolvedEntityId)) collapsedSourceIds.push(sourceId);
      else expectedIds.add(resolved.resolvedEntityId);
    }
    let mappedToExistingCount = 0;
    for (const id of mappedExistingIds) if (expectedIds.has(id)) mappedToExistingCount += 1;
    const missingIds = [...expectedIds].sort((a, b) => a.localeCompare(b)).filter((id) => !afterIds.has(id));
    const allowExtra = !strictExtra || (input.extraToleratedEntityTypes?.has(entityType) ?? false);
    const extraIds = allowExtra ? [] : [...afterIds].sort((a, b) => a.localeCompare(b)).filter((id) => !expectedIds.has(id) && !beforeIds.has(id));
    const targetExpectedCount = Math.max(0, expectedIds.size - mappedToExistingCount);
    const targetVerifiedCount = expectedIds.size - missingIds.length;
    const rawPushed = input.pushedCountByType?.get(entityType);
    const targetPushedCount = rawPushed === undefined ? null : rawPushed;
    const pushedOk = targetPushedCount === null || targetPushedCount === targetExpectedCount;
    const matched = missingIds.length === 0 && extraIds.length === 0 && collapsedSourceIds.length === 0 && pushedOk;
    const detail = matched ? undefined : `source=${sourceIds.size}, mapped=${mappedToExistingCount}, expected=${targetExpectedCount}, pushed=${String(targetPushedCount)}, verified=${targetVerifiedCount}, missing=${missingIds.length}, extra=${extraIds.length}, collapsed=${collapsedSourceIds.length}`;

    byEntityType[entityType] = {
      entityType, syncClass, sourceCount: sourceIds.size, mappedToExistingCount, targetExpectedCount,
      targetPushedCount, targetBeforeCount: beforeIds.size, targetAfterCount: afterIds.size,
      targetVerifiedCount, missingIds, extraIds, collapsedSourceIds, matched, ...(detail !== undefined ? { detail } : {}),
    };
    totalSourceCount += sourceIds.size; totalMappedExistingCount += mappedToExistingCount;
    totalTargetExpectedCount += targetExpectedCount; totalTargetVerifiedCount += targetVerifiedCount;
    totalMissingCount += missingIds.length; totalExtraCount += extraIds.length;
    totalDiff += missingIds.length + extraIds.length + collapsedSourceIds.length + (pushedOk ? 0 : Math.abs((targetPushedCount ?? 0) - targetExpectedCount));
    if (!matched) allMatched = false;
  }
  return {
    verified: allMatched, protocolVersion: input.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: input.entityTypeManifestHash ?? ENTITY_TYPE_MANIFEST_HASH,
    totalSourceCount, totalMappedExistingCount, totalTargetExpectedCount, totalTargetVerifiedCount,
    totalMissingCount, totalExtraCount, totalDiff, byEntityType,
  };
}
