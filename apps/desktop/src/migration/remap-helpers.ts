import { type PropertyFieldDefinition, type WorkflowStateRecord } from "@inkade/core";
import { mapSchemaFields } from "./remap.ts";
import { recordMappedExistingEntity } from "./state.ts";
import type { MutableMigrationState } from "./types.ts";

export function createIdMapper(
  idMap: ReadonlyMap<string, string>,
): (raw: string) => string {
  return (raw) => idMap.get(raw) ?? raw;
}

function workflowScopeKey(scopeType: string, scopeId: string | null): string {
  return `${scopeType}:${scopeId ?? ""}`;
}

export function planWorkflowStates(
  localStates: readonly WorkflowStateRecord[],
  remoteStates: readonly WorkflowStateRecord[],
  state: MutableMigrationState,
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
