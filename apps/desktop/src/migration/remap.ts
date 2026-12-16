import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  isPlainRecord,
  OBJECT_DATA_MAX_DEPTH,
  type CanonicalFilterRule,
  type EntityCommentRecord,
  type ObjectRecord,
  type OutlineNode,
  type PropertyFieldDefinition,
  type SavedViewFilter,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import { rewriteAttachmentTokens } from "./attachments-refs.ts";

function topologicallySortByParent<T>(
  items: readonly T[],
  getId: (item: T) => string,
  getDeps: (item: T) => readonly (string | null | undefined)[],
): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(getId(item), item);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: T[] = [];

  const visit = (item: T): void => {
    const id = getId(item);
    if (visited.has(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const depId of getDeps(item)) {
      if (!depId) continue;
      const dep = byId.get(depId);
      if (dep) {
        visit(dep);
      }
    }
    visiting.delete(id);
    visited.add(id);
    sorted.push(item);
  };

  for (const item of items) {
    visit(item);
  }
  return sorted;
}

export function topologicallySortSpaces(spaces: readonly Space[]): Space[] {
  return topologicallySortByParent(
    spaces,
    (s) => s.id,
    (s) => [s.parentId],
  );
}

export function topologicallySortTasks(tasks: readonly TaskRecord[]): TaskRecord[] {
  return topologicallySortByParent(
    tasks,
    (t) => t.id,
    (t) => [t.parentTaskId],
  );
}

export function topologicallySortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  return topologicallySortByParent(
    nodes,
    (n) => n.id,
    (n) => [n.parentNodeId, n.mirrorOfNodeId],
  );
}

export function topologicallySortEntityComments(
  comments: readonly EntityCommentRecord[],
): EntityCommentRecord[] {
  return topologicallySortByParent(
    comments,
    (c) => c.id,
    (c) => [c.parentId],
  );
}

export function topologicallySortCustomObjects(objects: readonly ObjectRecord[]): ObjectRecord[] {
  return topologicallySortByParent(
    objects,
    (o) => o.id,
    (o) => [o.parentId],
  );
}

const REMAPPABLE_FILTER_DIMS = new Set<string>([
  "space",
  "spaceId",
  "project",
  "projectId",
  "statusId",
  "status",
]);

function mapFilterRulesIds(
  rules: readonly CanonicalFilterRule[] | undefined,
  idMap: ReadonlyMap<string, string>,
): CanonicalFilterRule[] | undefined {
  if (!rules) return undefined;
  return rules.map((rule) =>
    REMAPPABLE_FILTER_DIMS.has(rule.dimId)
      ? { ...rule, values: rule.values.map((val) => idMap.get(val) ?? val) }
      : rule,
  );
}

export function mapSavedViewFilter(
  filter: SavedViewFilter,
  idMap: ReadonlyMap<string, string>,
): SavedViewFilter {
  const remappedSpaceId = filter.spaceId
    ? asSpaceId(idMap.get(filter.spaceId) ?? filter.spaceId)
    : undefined;
  const remappedProjectId = filter.projectId
    ? asProjectId(idMap.get(filter.projectId) ?? filter.projectId)
    : undefined;
  const remappedRules = mapFilterRulesIds(filter.rules, idMap);
  const remappedTaskRules = mapFilterRulesIds(filter.taskFilter?.rules, idMap);
  const remappedTaskFilter = filter.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.spaceId !== undefined
          ? { spaceId: asSpaceId(idMap.get(filter.taskFilter.spaceId) ?? filter.taskFilter.spaceId) }
          : {}),
        ...(filter.taskFilter.projectId !== undefined
          ? {
              projectId: asProjectId(
                idMap.get(filter.taskFilter.projectId) ?? filter.taskFilter.projectId,
              ),
            }
          : {}),
        ...(filter.taskFilter.statusId !== undefined
          ? {
              statusId: asWorkflowStateId(
                idMap.get(filter.taskFilter.statusId) ?? filter.taskFilter.statusId,
              ),
            }
          : {}),
        ...(remappedTaskRules !== undefined ? { rules: remappedTaskRules } : {}),
      }
    : undefined;
  return {
    ...filter,
    ...(remappedSpaceId !== undefined ? { spaceId: remappedSpaceId } : {}),
    ...(remappedProjectId !== undefined ? { projectId: remappedProjectId } : {}),
    ...(remappedRules !== undefined ? { rules: remappedRules } : {}),
    ...(remappedTaskFilter !== undefined ? { taskFilter: remappedTaskFilter } : {}),
  };
}

export function mapSchemaFields(
  fields: readonly PropertyFieldDefinition[],
): readonly PropertyFieldDefinition[] {
  return fields.map((field) => ({ ...field }));
}

function remapStringValue(value: string, idMap: ReadonlyMap<string, string>): string {
  const exact = idMap.get(value);
  if (exact !== undefined) return exact;
  return rewriteAttachmentTokens(value, idMap);
}

function remapCustomDataValue(
  value: unknown,
  idMap: ReadonlyMap<string, string>,
  depth: number,
): unknown {
  if (depth > OBJECT_DATA_MAX_DEPTH) return value;
  if (typeof value === "string") return remapStringValue(value, idMap);
  if (Array.isArray(value)) {
    return value.map((item) => remapCustomDataValue(item, idMap, depth + 1));
  }
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = remapCustomDataValue(entry, idMap, depth + 1);
  }
  return out;
}

export function remapCustomObjectData(
  data: Readonly<Record<string, unknown>>,
  idMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  if (idMap.size === 0) return { ...data };
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(data)) {
    out[key] = remapCustomDataValue(entry, idMap, 1);
  }
  return out;
}

export function remapPropertiesRecord(
  properties: Readonly<Record<string, unknown>> | null | undefined,
  idMap: ReadonlyMap<string, string>,
): Record<string, unknown> | undefined {
  if (!properties || idMap.size === 0) {
    return properties ? { ...properties } : undefined;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === "string") {
      out[key] = remapStringValue(value, idMap);
    } else if (Array.isArray(value)) {
      out[key] = value.map((item): unknown =>
        typeof item === "string" ? remapStringValue(item, idMap) : item,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}
