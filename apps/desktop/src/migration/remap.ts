import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  OBJECT_DATA_MAX_DEPTH,
  type CanonicalFilterRule,
  type PropertyFieldDefinition,
  type SavedViewFilter,
} from "@inkade/core";
import { remapSyncEntityReferences } from "@inkade/core/pure";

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

export function remapCustomObjectData(
  data: Readonly<Record<string, unknown>>,
  idMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  if (idMap.size === 0) return { ...data };
  return remapSyncEntityReferences({ ...data }, idMap, {
    maxDepth: OBJECT_DATA_MAX_DEPTH,
    rewriteAttachmentTokens: true,
  });
}

export function remapPropertiesRecord(
  properties: Readonly<Record<string, unknown>> | null | undefined,
  idMap: ReadonlyMap<string, string>,
): Record<string, unknown> | undefined {
  if (!properties || idMap.size === 0) {
    return properties ? { ...properties } : undefined;
  }
  return remapSyncEntityReferences({ ...properties }, idMap, {
    maxDepth: 2,
    rewriteAttachmentTokens: true,
  });
}
