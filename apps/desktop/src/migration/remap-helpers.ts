import {
  type PropertyFieldDefinition,
  type WorkflowStateRecord,
} from "@inkade/core";
import { mapSchemaFields } from "./remap.ts";
import { recordMappedExistingEntity } from "./state.ts";
import type { MigrationContext, MutableMigrationState } from "./types.ts";

export function createIdMapper(
  idMap: ReadonlyMap<string, string>,
): (raw: string) => string {
  return (raw) => idMap.get(raw) ?? raw;
}

export function countConfirmed(
  ctx: MigrationContext,
  mutationIds: readonly string[],
): number {
  let count = 0;
  for (const id of mutationIds) {
    if (ctx.state.completedMutationIds.has(id)) count += 1;
  }
  return count;
}

export function resolveUniqueSlug(
  desiredSlug: string,
  usedSlugs: Set<string>,
  fallback: string,
): string {
  const base = desiredSlug.trim() || fallback;
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-imported-${suffix}`;
    if (!usedSlugs.has(candidate)) {
      usedSlugs.add(candidate);
      return candidate;
    }
  }
  const uniqueFallback = `${base}-${Date.now().toString(36)}`;
  usedSlugs.add(uniqueFallback);
  return uniqueFallback;
}

export function resolveUniqueProjectKeyPrefix(
  desiredPrefix: string,
  usedPrefixes: Set<string>,
): string {
  const normalized = desiredPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const safeBase = /^[A-Z][A-Z0-9]*$/.test(normalized) ? normalized.slice(0, 8) : "PRJ";
  const base = safeBase.length >= 2 ? safeBase : `${safeBase}X`;
  if (!usedPrefixes.has(base)) {
    usedPrefixes.add(base);
    return base;
  }
  for (let suffix = 1; suffix < 9_999; suffix += 1) {
    const suffixStr = String(suffix);
    const maxHead = Math.max(1, 8 - suffixStr.length);
    const candidate = `${base.slice(0, maxHead)}${suffixStr}`;
    if (!usedPrefixes.has(candidate)) {
      usedPrefixes.add(candidate);
      return candidate;
    }
  }
  const fallback = `P${Date.now().toString(36).toUpperCase().slice(-5)}`;
  usedPrefixes.add(fallback);
  return fallback;
}

function workflowScopeKey(scopeType: string, scopeId: string | null): string {
  return `${scopeType}:${scopeId ?? ""}`;
}

export function planWorkflowStates(
  localStates: readonly WorkflowStateRecord[],
  remoteStates: readonly WorkflowStateRecord[],
  state: MutableMigrationState,
  allocateWorkflowId: ((oldId: string) => string) | null,
): {
  readonly skipIds: Set<string>;
  readonly nameByLocalId: Map<string, string>;
  readonly positionByLocalId: Map<string, number>;
  readonly isDefaultByLocalId: Map<string, boolean>;
} {
  const skipIds = new Set<string>();
  const nameByLocalId = new Map<string, string>();
  const positionByLocalId = new Map<string, number>();
  const isDefaultByLocalId = new Map<string, boolean>();
  const mapId = createIdMapper(state.idMap);

  const remoteByScope = new Map<string, WorkflowStateRecord[]>();
  for (const rs of remoteStates) {
    const key = workflowScopeKey(rs.scopeType, rs.scopeId);
    const list = remoteByScope.get(key) ?? [];
    list.push(rs);
    remoteByScope.set(key, list);
  }

  for (const ls of localStates) {
    const mappedScopeId = ls.scopeId ? mapId(ls.scopeId) : null;
    const key = workflowScopeKey(ls.scopeType, mappedScopeId);
    const siblings = remoteByScope.get(key) ?? [];
    const equivalent = siblings.find(
      (rs) =>
        rs.id === ls.id ||
        (rs.name.trim().toLowerCase() === ls.name.trim().toLowerCase() &&
          rs.category === ls.category),
    );
    if (equivalent) {
      if (ls.id !== equivalent.id) {
        state.idMap.set(ls.id, equivalent.id);
      }
      skipIds.add(ls.id);
      recordMappedExistingEntity(state, "workflow_state", equivalent.id);
      continue;
    }

    if (allocateWorkflowId) {
      allocateWorkflowId(ls.id);
    }
    const usedNames = new Set(siblings.map((s) => s.name.trim().toLowerCase()));
    const usedPositions = new Set(siblings.map((s) => s.position));
    const hasDefault = siblings.some((s) => s.isDefault);

    let nextName = ls.name;
    let suffix = 1;
    while (usedNames.has(nextName.trim().toLowerCase())) {
      nextName = `${ls.name} (${suffix++})`;
    }
    usedNames.add(nextName.trim().toLowerCase());

    let nextPos = ls.position;
    if (usedPositions.has(nextPos)) {
      const maxPos = siblings.reduce((acc, s) => Math.max(acc, s.position), 0);
      nextPos = maxPos + 10;
      while (usedPositions.has(nextPos)) nextPos += 10;
    }
    usedPositions.add(nextPos);

    const nextDefault = ls.isDefault && !hasDefault;
    nameByLocalId.set(ls.id, nextName);
    positionByLocalId.set(ls.id, nextPos);
    isDefaultByLocalId.set(ls.id, nextDefault);
    siblings.push({
      ...ls,
      name: nextName,
      position: nextPos,
      isDefault: nextDefault,
    });
    remoteByScope.set(key, siblings);
  }

  return { skipIds, nameByLocalId, positionByLocalId, isDefaultByLocalId };
}

export function mergeSchemaFieldLists(
  remoteFields: readonly PropertyFieldDefinition[],
  localFields: readonly PropertyFieldDefinition[],
): readonly PropertyFieldDefinition[] {
  const merged = mapSchemaFields(remoteFields) as PropertyFieldDefinition[];
  const existingKeys = new Set(merged.map((f) => f.key));
  for (const field of localFields) {
    if (!existingKeys.has(field.key)) {
      merged.push({ ...field });
      existingKeys.add(field.key);
    }
  }
  return merged;
}
