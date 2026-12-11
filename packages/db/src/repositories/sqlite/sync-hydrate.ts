import type { SyncEntityType } from "@inkade/core";
import type { SyncHydratedEntityItem, SyncScopeFilter } from "../ports/sync.port.ts";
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
  hydrateEntityAttachmentEntities,
  hydrateEntityCommentEntities,
  hydrateEntityLinkEntities,
  hydrateEntityTagEntities,
  hydrateOutlineNodeEntities,
} from "./sync-hydrate-documents.ts";
import {
  hydrateCalendarEventEntities,
  hydrateContextPackEntities,
  hydrateEntityPropertySchemaEntities,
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

const ENTITY_HYDRATORS: Readonly<Record<SyncEntityType, EntityHydrator>> = {
  workspace: hydrateWorkspaceEntity,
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
  entity_attachment: hydrateEntityAttachmentEntities,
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

/**
 * Hydrates sync entities across all 25 SyncEntityTypes while enforcing Server-Enforced Scope,
 * stripping server-only `extractedPages` on `document_asset`, and isolating `user_preferences`.
 */
export function hydrateEntitiesForSyncSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  scope: SyncScopeFilter,
  items: readonly {
    readonly entityType: SyncEntityType;
    readonly entityId: string;
    readonly syncSeq: number;
  }[],
): SyncHydratedEntityItem[] {
  const byType = groupItemsByEntityType(items);
  const hydrate: SyncHydrateContext = { ctx, workspaceId, scope };
  const results: SyncHydratedEntityItem[] = [];
  for (const [entityType, map] of byType.entries()) {
    const hydrator = ENTITY_HYDRATORS[entityType];
    if (hydrator) results.push(...hydrator(hydrate, map));
  }
  return results;
}
