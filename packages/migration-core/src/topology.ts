import {
  CORE_ENTITY_TYPES, ENTITY_REGISTRY, ENTITY_SYNC_CLASSES, SYNC_LOCAL_INBOX_SPACE_ID,
  createClientDeterministicId, getEntitySyncMetadata, isCustomEntityType,
  isKnownSyncEntityType, isPlainRecord, isSystemSpaceId, resolveSyncPushConflictRemap,
  type EntityDependencyTier, type IdPrefix,
} from "@inkade/core/pure";

export interface TopologicalEntityNode {
  readonly entityType: string; readonly id: string;
  readonly parentIds?: readonly string[] | undefined; readonly data?: Readonly<Record<string, unknown>> | undefined;
  readonly slug?: string | undefined; readonly keyPrefix?: string | undefined;
}
export class MigrationParentCycleError extends Error {
  readonly code = "INVALID_PARENT_CYCLE" as const;
  readonly entityType: string; readonly cyclePath: readonly string[];
  constructor(entityType: string, cyclePath: readonly string[]) {
    super(`Cyclic parent dependency detected in "${entityType}": ${cyclePath.join(" -> ")}`);
    this.name = "MigrationParentCycleError"; this.entityType = entityType; this.cyclePath = [...cyclePath];
  }
}
export class UnknownMigrationEntityTypeError extends Error {
  readonly code = "UNKNOWN_ENTITY_TYPE" as const;
  readonly entityType: string;
  constructor(entityType: string) {
    super(`Unknown or non-syncable entity type "${entityType}" encountered during migration topology resolution.`);
    this.name = "UnknownMigrationEntityTypeError"; this.entityType = entityType;
  }
}
export interface MergeCollisionPlanInput {
  readonly sourceEntities: readonly TopologicalEntityNode[]; readonly remoteEntities: readonly TopologicalEntityNode[];
  readonly existingIdMap?: ReadonlyMap<string, string> | undefined; readonly targetSystemSpaceId?: string | undefined;
  readonly targetInboxSpaceId?: string | undefined; readonly allocateId?: ((prefix: IdPrefix) => string) | undefined;
}
export interface MergeCollisionPlan {
  readonly idMap: Map<string, string>; readonly mappedExistingIdsByType: Map<string, Set<string>>;
  readonly skippedSourceIdsByType: Map<string, Set<string>>; readonly slugRemaps: Map<string, string>;
  readonly keyPrefixRemaps: Map<string, string>; readonly warnings: string[];
}

const PARENT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: ["parentId"],
  [CORE_ENTITY_TYPES.byKey.Task]: ["parentTaskId"],
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: ["parentNodeId", "mirrorOfNodeId"],
  [CORE_ENTITY_TYPES.byKey.EntityComment]: ["parentId"],
};

/** Resolves canonical `ENTITY_REGISTRY` dependency tier (0–6); fails closed on unknown/derived types. */
export function getEntityDependencyTier(entityType: string): EntityDependencyTier {
  const meta = getEntitySyncMetadata(entityType);
  if (!meta || !isKnownSyncEntityType(entityType) || meta.syncClass === ENTITY_SYNC_CLASSES.byKey.Derived) {
    throw new UnknownMigrationEntityTypeError(entityType);
  }
  return meta.dependencyTier;
}

/** Sorts unique entity types strictly by `ENTITY_REGISTRY` Tier 0 → Tier 6. */
export function getSortedEntityTypesByTier(entityTypes: readonly string[]): string[] {
  return [...new Set(entityTypes)].sort((a, b) => getEntityDependencyTier(a) - getEntityDependencyTier(b) || a.localeCompare(b));
}

function readDeps(node: TopologicalEntityNode): string[] {
  const deps: string[] = [];
  if (node.parentIds) {
    for (const pid of node.parentIds) if (pid.trim().length > 0) deps.push(pid.trim());
  }
  const fields = isCustomEntityType(node.entityType) ? (["parentId"] as const) : PARENT_FIELDS[node.entityType];
  if (fields && isPlainRecord(node.data)) {
    for (const f of fields) {
      const v = node.data[f];
      if (typeof v === "string" && v.trim().length > 0) deps.push(v.trim());
    }
  }
  return [...new Set(deps)].sort((a, b) => a.localeCompare(b));
}

function sortGroup<T extends TopologicalEntityNode>(entityType: string, group: readonly T[]): T[] {
  const sorted = [...group].sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(sorted.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const stack: string[] = [];
  const ordered: T[] = [];
  const visit = (node: T): void => {
    if (visited.has(node.id)) return;
    if (visiting.has(node.id)) {
      const idx = stack.indexOf(node.id);
      throw new MigrationParentCycleError(entityType, idx >= 0 ? [...stack.slice(idx), node.id] : [node.id, node.id]);
    }
    visiting.add(node.id); stack.push(node.id);
    for (const depId of readDeps(node)) {
      if (depId === node.id) throw new MigrationParentCycleError(entityType, [node.id, node.id]);
      const dep = byId.get(depId);
      if (dep) visit(dep);
    }
    stack.pop(); visiting.delete(node.id); visited.add(node.id); ordered.push(node);
  };
  for (const node of sorted) visit(node);
  return ordered;
}

/** Deterministically sorts entities by `ENTITY_REGISTRY` Tier 0–6 and parent dependencies, throwing on cycles. */
export function sortEntitiesTopologically<T extends TopologicalEntityNode>(entities: readonly T[]): T[] {
  const byType = new Map<string, T[]>();
  for (const entity of entities) {
    getEntityDependencyTier(entity.entityType);
    const list = byType.get(entity.entityType);
    if (list) list.push(entity); else byType.set(entity.entityType, [entity]);
  }
  const result: T[] = [];
  for (const entityType of getSortedEntityTypesByTier([...byType.keys()])) {
    const group = byType.get(entityType);
    if (group) result.push(...sortGroup(entityType, group));
  }
  return result;
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (set) set.add(value); else map.set(key, new Set([value]));
}
function allocateUnique(prefix: IdPrefix, used: Set<string>, alloc: (p: IdPrefix) => string): string {
  for (let i = 0; i < 1_000; i += 1) {
    const c = alloc(prefix);
    if (!used.has(c)) { used.add(c); return c; }
  }
  throw new Error(`Unable to allocate unique ID for prefix "${prefix}"`);
}
function uniqueSlug(desired: string, used: Set<string>, fallback: string): string {
  const base = desired.trim() || fallback;
  if (!used.has(base)) { used.add(base); return base; }
  for (let i = 1; i < 10_000; i += 1) {
    const c = `${base}-imported-${i}`;
    if (!used.has(c)) { used.add(c); return c; }
  }
  const fb = `${base}-${Date.now().toString(36)}`; used.add(fb); return fb;
}
function uniquePrefix(desired: string, used: Set<string>): string {
  const norm = desired.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const head = /^[A-Z][A-Z0-9]*$/.test(norm) ? norm.slice(0, 8) : "PRJ";
  const base = head.length >= 2 ? head : `${head}X`;
  if (!used.has(base)) { used.add(base); return base; }
  for (let i = 1; i < 9_999; i += 1) {
    const s = String(i);
    const c = `${base.slice(0, Math.max(1, 8 - s.length))}${s}`;
    if (!used.has(c)) { used.add(c); return c; }
  }
  const fb = `P${Date.now().toString(36).toUpperCase().slice(-5)}`; used.add(fb); return fb;
}

/** Computes a deterministic `merge_existing` collision plan reusing `resolveSyncPushConflictRemap`. */
export function buildMergeCollisionPlan(input: MergeCollisionPlanInput): MergeCollisionPlan {
  const alloc = input.allocateId ?? ((p: IdPrefix) => createClientDeterministicId(p));
  const idMap = input.existingIdMap ? new Map<string, string>(input.existingIdMap) : new Map<string, string>();
  const mappedExistingIdsByType = new Map<string, Set<string>>();
  const skippedSourceIdsByType = new Map<string, Set<string>>();
  const slugRemaps = new Map<string, string>();
  const keyPrefixRemaps = new Map<string, string>();
  const warnings: string[] = [];
  const usedIds = new Set<string>();
  const usedSpaceSlugs = new Set<string>();
  const usedProjectSlugs = new Set<string>();
  const usedPrefixes = new Set<string>();
  let sysSpaceId = input.targetSystemSpaceId;
  let inboxSpaceId = input.targetInboxSpaceId;

  for (const r of input.remoteEntities) {
    usedIds.add(r.id);
    if (r.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      if (r.slug) usedSpaceSlugs.add(r.slug);
      if (!sysSpaceId && isSystemSpaceId(r.id)) sysSpaceId = r.id;
      if (!inboxSpaceId && r.slug === "inbox") inboxSpaceId = r.id;
    } else if (r.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      if (r.slug) usedProjectSlugs.add(r.slug);
      if (r.keyPrefix) usedPrefixes.add(r.keyPrefix.toUpperCase());
    }
  }

  for (const src of sortEntitiesTopologically(input.sourceEntities)) {
    const meta = getEntitySyncMetadata(src.entityType);
    if (!meta || !isKnownSyncEntityType(src.entityType)) throw new UnknownMigrationEntityTypeError(src.entityType);
    if (src.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      const targetSpace = (isSystemSpaceId(src.id) && sysSpaceId) || (src.id === SYNC_LOCAL_INBOX_SPACE_ID && inboxSpaceId) || null;
      if (targetSpace !== null) {
        idMap.set(src.id, targetSpace);
        addToSetMap(mappedExistingIdsByType, src.entityType, targetSpace);
        addToSetMap(skippedSourceIdsByType, src.entityType, src.id);
        warnings.push(`Mapped ${src.entityType} "${src.id}" to existing remote space "${targetSpace}".`);
        continue;
      }
    }
    const hadPersisted = input.existingIdMap?.has(src.id) === true;
    const resolved = resolveSyncPushConflictRemap({ entityType: src.entityType, localEntityId: src.id, idMap, targetSystemSpaceId: sysSpaceId, targetInboxSpaceId: inboxSpaceId, localInboxSpaceId: SYNC_LOCAL_INBOX_SPACE_ID });
    if (hadPersisted || resolved.reason === "id_map") {
      usedIds.add(resolved.resolvedEntityId); idMap.set(src.id, resolved.resolvedEntityId);
    } else if (meta.idPrefix !== null && usedIds.has(src.id)) {
      const fresh = allocateUnique(meta.idPrefix, usedIds, alloc);
      idMap.set(src.id, fresh); warnings.push(`Remapped colliding ${src.entityType} ID "${src.id}" -> "${fresh}".`);
    } else {
      usedIds.add(src.id); idMap.set(src.id, src.id);
    }
    if (src.slug !== undefined && src.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      const s = uniqueSlug(src.slug, usedSpaceSlugs, "space"); if (s !== src.slug) slugRemaps.set(src.id, s);
    } else if (src.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      if (src.slug !== undefined) { const s = uniqueSlug(src.slug, usedProjectSlugs, "project"); if (s !== src.slug) slugRemaps.set(src.id, s); }
      if (src.keyPrefix !== undefined) { const p = uniquePrefix(src.keyPrefix, usedPrefixes); if (p !== src.keyPrefix.toUpperCase()) keyPrefixRemaps.set(src.id, p); }
    }
  }
  return { idMap, mappedExistingIdsByType, skippedSourceIdsByType, slugRemaps, keyPrefixRemaps, warnings };
}

export { ENTITY_REGISTRY };
