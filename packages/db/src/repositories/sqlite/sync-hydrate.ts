import type { SyncEntityType } from "@inkade/core";
import type { SyncHydratedEntityItem, SyncScopeFilter } from "../ports/sync.port.ts";
import type { SqliteRepoContext } from "./helpers.ts";
import {
  groupItemsByEntityType,
  hydrateSpaceEntities,
  hydrateWorkspaceEntity,
} from "./sync-hydrate-core.ts";
import {
  hydrateAttachmentEntities,
  hydrateArtifactEntities,
  hydrateDocumentAssetEntities,
  hydrateDocumentEntities,
  hydrateHighlightCommentEntities,
  hydrateHighlightEntities,
  hydrateOutlineNodeEntities,
  hydrateThreadBindingEntities,
} from "./sync-hydrate-documents.ts";
import {
  hydrateCalendarEventEntities,
  hydrateContextPackEntities,
  hydrateSavedViewEntities,
  hydrateSpacePropertySchemaEntities,
  hydrateTemplateEntities,
  hydrateUserPreferencesEntity,
  hydrateWorkspaceTagEntities,
} from "./sync-hydrate-metadata.ts";
import type { SyncHydrateContext } from "./sync-hydrate-core.ts";

type EntityHydrator = (
  hydrate: SyncHydrateContext,
  map: Map<string, number> | undefined,
) => SyncHydratedEntityItem[];

/**
 * Entity families in wire order. Every hydrator is scope-aware and side-effect free, so the
 * main entry stays a pure dispatch table instead of one 550-line branching function.
 */
const ENTITY_HYDRATORS: Readonly<Record<SyncEntityType, EntityHydrator | null>> = {
  workspace: hydrateWorkspaceEntity,
  space: hydrateSpaceEntities,
  document: hydrateDocumentEntities,
  outline_node: hydrateOutlineNodeEntities,
  document_highlight: hydrateHighlightEntities,
  highlight_comment: hydrateHighlightCommentEntities,
  document_template: hydrateTemplateEntities,
  saved_view: hydrateSavedViewEntities,
  workspace_tag: hydrateWorkspaceTagEntities,
  space_property_schema: hydrateSpacePropertySchemaEntities,
  user_preferences: hydrateUserPreferencesEntity,
  attachment_meta: hydrateAttachmentEntities,
  document_asset: hydrateDocumentAssetEntities,
  document_artifact: hydrateArtifactEntities,
  thread_binding: hydrateThreadBindingEntities,
  calendar_event: hydrateCalendarEventEntities,
  context_pack: hydrateContextPackEntities,
};

/**
 * Hydrates sync entities for Pull responses while enforcing Server-Enforced Scope,
 * stripping server-only `extractedPagesJson` on `document_asset`, and isolating `user_preferences`.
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
