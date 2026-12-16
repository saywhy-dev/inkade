import { isCustomEntityType, type OpenEntityType, type SyncEntityType } from "@inkade/core";
import type { SyncHydratedEntityItem, SyncScopeFilter } from "./stores/sync-audit/types.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import {
  groupItemsByEntityType,
  hydrateSpaceEntities,
  hydrateWorkspaceEntity,
  type SyncHydrateContext,
} from "./sync-hydrate-core.ts";
import {
  hydrateAttachmentEntities,
  hydrateDocumentArtifactEntities,
  hydrateDocumentAssetEntities,
  hydrateDocumentEntities,
  hydrateEntityCommentEntities,
  hydrateEntityLinkEntities,
  hydrateEntityTagEntities,
  hydrateObjectBlobEntities,
  hydrateOutlineNodeEntities,
} from "./sync-hydrate-documents.ts";
import {
  hydrateCalendarEventEntities,
  hydrateContextPackEntities,
  hydrateCustomObjectEntities,
  hydrateEntityPropertySchemaEntities,
  hydrateObjectTypeEntities,
  hydrateSavedViewEntities,
  hydrateTemplateEntities,
  hydrateUserPreferencesEntity,
  hydrateWorkspaceTagEntities,
} from "./sync-hydrate-metadata.ts";
import {
  hydrateFocusSessionEntities,
  hydrateProjectEntities,
  hydrateProjectMilestoneEntities,
  hydrateTaskEntities,
  hydrateTaskReminderEntities,
  hydrateThreadBindingEntities,
  hydrateWorkflowStateEntities,
} from "./sync-hydrate-work.ts";

type EntityHydrator = (
  hydrate: SyncHydrateContext,
  map: Map<string, number> | undefined,
) => SyncHydratedEntityItem[];

const SYNC_ENTITY_HYDRATORS: Readonly<Record<SyncEntityType, EntityHydrator>> = {
  workspace: hydrateWorkspaceEntity,
  object_type: hydrateObjectTypeEntities,
  space: hydrateSpaceEntities,
  workflow_state: hydrateWorkflowStateEntities,
  project: hydrateProjectEntities,
  project_milestone: hydrateProjectMilestoneEntities,
  document: hydrateDocumentEntities,
  outline_node: hydrateOutlineNodeEntities,
  task: hydrateTaskEntities,
  entity_tag: hydrateEntityTagEntities,
  entity_comment: hydrateEntityCommentEntities,
  entity_link: hydrateEntityLinkEntities,
  object_blob: hydrateObjectBlobEntities,
  entity_property_schema: hydrateEntityPropertySchemaEntities,
  document_template: hydrateTemplateEntities,
  saved_view: hydrateSavedViewEntities,
  workspace_tag: hydrateWorkspaceTagEntities,
  user_preferences: hydrateUserPreferencesEntity,
  attachment_meta: hydrateAttachmentEntities,
  document_asset: hydrateDocumentAssetEntities,
  document_artifact: hydrateDocumentArtifactEntities,
  thread_binding: hydrateThreadBindingEntities,
  calendar_event: hydrateCalendarEventEntities,
  context_pack: hydrateContextPackEntities,
  task_reminder: hydrateTaskReminderEntities,
  focus_session: hydrateFocusSessionEntities,
};

const ENTITY_HYDRATORS: Readonly<Record<string, EntityHydrator | undefined>> = SYNC_ENTITY_HYDRATORS;

/**
 * Hydrates sync entities across all 26 built-in SyncEntityTypes and dynamic `custom:*` open types
 * while enforcing Server-Enforced Scope, stripping server-only `extractedPages` on `document_asset`,
 * and isolating `user_preferences`.
 */
export function hydrateEntitiesForSyncSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  scope: SyncScopeFilter,
  items: readonly {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly syncSeq: number;
  }[],
): SyncHydratedEntityItem[] {
  const byType = groupItemsByEntityType(items);
  const hydrate: SyncHydrateContext = { ctx, workspaceId, scope };
  const results: SyncHydratedEntityItem[] = [];
  for (const [entityType, map] of byType.entries()) {
    if (isCustomEntityType(entityType)) {
      results.push(...hydrateCustomObjectEntities(hydrate, entityType, map));
      continue;
    }
    const hydrator = ENTITY_HYDRATORS[entityType];
    if (hydrator) results.push(...hydrator(hydrate, map));
  }
  return results;
}
