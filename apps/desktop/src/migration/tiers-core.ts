import {
  asEntityPropertySchemaId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkflowStateId,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type CreateSpaceInput,
  type CreateWorkflowStateInput,
  type EntityPropertySchema,
  type SyncMutationEnvelope,
  type WorkflowStateRecord,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import { mapSavedViewFilter, mapSchemaFields, topologicallySortSpaces } from "./remap.ts";
import {
  makeEnvelope,
  recordExpectedTargetEntity,
  replaceExpectedTargetEntity,
  resolveRemotePrincipalKey,
} from "./state.ts";
import type { MigrationContext } from "./types.ts";

export type AdvanceTierProgress = (label: string) => void;

function countConfirmed(
  ctx: MigrationContext,
  mutationIds: readonly string[],
): number {
  let count = 0;
  for (const id of mutationIds) {
    if (ctx.state.completedMutationIds.has(id)) count += 1;
  }
  return count;
}

export async function pushSpaceTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const sorted = topologicallySortSpaces(ctx.localBundle.spaces).filter(
    (s) => !ctx.remapPlan.skipSpaceIds.has(s.id),
  );
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const space of sorted) {
    const mappedSpaceId = asSpaceId(mapId(space.id));
    recordExpectedTargetEntity(ctx.state, "space", mappedSpaceId);
    const mappedParentId = space.parentId ? asSpaceId(mapId(space.parentId)) : null;
    const spaceInput: CreateSpaceInput = {
      name: space.name,
      slug: ctx.remapPlan.spaceSlugByLocalId.get(space.id) ?? space.slug,
      parentId: mappedParentId,
      ...(space.icon !== undefined ? { icon: space.icon } : {}),
      ...(space.color !== undefined ? { color: space.color } : {}),
      ...(space.defaultKind !== undefined ? { defaultKind: space.defaultKind } : {}),
      sortOrder: space.sortOrder,
    };
    const mutId = `mig_spc_upsert_${mappedSpaceId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `space:${mappedSpaceId}`, ctx.nowIso, {
        kind: "space.upsert",
        entityId: mappedSpaceId,
        input: spaceInput,
      }),
    );
    if (space.archivedAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_spc_arch_${mappedSpaceId}`, `space:${mappedSpaceId}`, ctx.nowIso, {
          kind: "space.archive",
          entityId: mappedSpaceId,
          archived: true,
        }),
      );
    }
  }

  await pushTierEnvelopes("space", envelopes, ctx.input.remoteClient, ctx.state);
  advance("space");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushWorkflowStatesSubset(
  ctx: MigrationContext,
  tierLabel: string,
  states: readonly WorkflowStateRecord[],
  advance?: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const pendingStates = states.filter((ws) => !ctx.remapPlan.skipWorkflowStateIds.has(ws.id));
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const ws of pendingStates) {
    const mappedId = asWorkflowStateId(mapId(ws.id));
    recordExpectedTargetEntity(ctx.state, "workflow_state", mappedId);
    const mappedScopeId = ws.scopeId ? mapId(ws.scopeId) : null;
    const wsInput: CreateWorkflowStateInput = {
      scopeType: ws.scopeType,
      scopeId: mappedScopeId as CreateWorkflowStateInput["scopeId"],
      name: ctx.remapPlan.workflowStateNameByLocalId.get(ws.id) ?? ws.name,
      category: ws.category,
      color: ws.color,
      position: ctx.remapPlan.workflowStatePositionByLocalId.get(ws.id) ?? ws.position,
      isDefault: ctx.remapPlan.workflowStateIsDefaultByLocalId.get(ws.id) ?? ws.isDefault,
    };
    const mutId = `mig_wst_${mappedId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `wst:${mappedId}`, ctx.nowIso, {
        kind: "workflow_state.upsert",
        entityId: mappedId,
        input: wsInput,
      }),
    );
  }

  await pushTierEnvelopes(tierLabel, envelopes, ctx.input.remoteClient, ctx.state);
  advance?.(tierLabel);
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushPropertySchemasSubset(
  ctx: MigrationContext,
  tierLabel: string,
  schemas: readonly EntityPropertySchema[],
  advance?: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];
  const localIdByMutationId = new Map<string, string>();
  const sentIdByMutationId = new Map<string, string>();

  for (const schema of schemas) {
    const mappedSchemaId = asEntityPropertySchemaId(mapId(schema.id));
    recordExpectedTargetEntity(ctx.state, "entity_property_schema", mappedSchemaId);
    const mappedScopeId = schema.scopeId ? mapId(schema.scopeId) : null;
    const fields = ctx.remapPlan.mergedSchemaFieldsByLocalId.get(schema.id) ?? schema.fields;
    const mutId = `mig_eps_${mappedSchemaId}`;
    primaryMutationIds.push(mutId);
    localIdByMutationId.set(mutId, schema.id);
    sentIdByMutationId.set(mutId, mappedSchemaId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `eps:${mappedSchemaId}`, ctx.nowIso, {
        kind: "entity_property_schema.upsert",
        entityId: mappedSchemaId,
        entityType: schema.entityType,
        scopeType: schema.scopeType,
        scopeId: mappedScopeId,
        fields: mapSchemaFields(fields),
      }),
    );
  }

  await pushTierEnvelopes(tierLabel, envelopes, ctx.input.remoteClient, ctx.state, (env, res) => {
    if (res.canonicalEntityId) {
      const sentId = sentIdByMutationId.get(env.mutationId);
      const localId = localIdByMutationId.get(env.mutationId);
      if (sentId && res.canonicalEntityId !== sentId) {
        replaceExpectedTargetEntity(ctx.state, "entity_property_schema", sentId, res.canonicalEntityId);
      }
      if (localId) {
        ctx.state.idMap.set(localId, res.canonicalEntityId);
      }
    }
  });
  advance?.(tierLabel);
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushTemplateTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const primaryMutationIds: string[] = [];
  const envelopes = ctx.localBundle.templates.map((tpl) => {
    const mappedId = asTemplateId(mapId(tpl.id));
    recordExpectedTargetEntity(ctx.state, "document_template", mappedId);
    const tplInput: CreateDocumentTemplateInput = {
      name: tpl.name,
      kind: tpl.kind,
      description: tpl.description,
      contentMarkdown: rewriteMarkdownReferences(tpl.contentMarkdown, ctx.state.idMap),
      isDefaultDaily: tpl.isDefaultDaily,
    };
    const mutId = `mig_tpl_${mappedId}`;
    primaryMutationIds.push(mutId);
    return makeEnvelope(ctx.state, mutId, `tpl:${mappedId}`, ctx.nowIso, {
      kind: "document_template.upsert",
      entityId: mappedId,
      input: tplInput,
    });
  });

  await pushTierEnvelopes("document_template", envelopes, ctx.input.remoteClient, ctx.state);
  advance("document_template");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushSavedViewTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const primaryMutationIds: string[] = [];
  const envelopes = ctx.localBundle.savedViews.map((view) => {
    const mappedViewId = asSavedViewId(mapId(view.id));
    recordExpectedTargetEntity(ctx.state, "saved_view", mappedViewId);
    const viewInput: CreateSavedViewInput = {
      targetEntityType: view.targetEntityType,
      name: view.name,
      ...(view.icon !== undefined ? { icon: view.icon } : {}),
      ...(view.color !== undefined ? { color: view.color } : {}),
      filter: mapSavedViewFilter(view.filter, ctx.state.idMap),
      displayMode: view.displayMode,
      groupByField: view.groupByField,
      visibleColumns: view.visibleColumns ? [...view.visibleColumns] : null,
      columnWidths: view.columnWidths ? { ...view.columnWidths } : null,
      sortRules: view.sortRules ? [...view.sortRules] : null,
      sortOrder: view.sortOrder,
    };
    const mutId = `mig_view_${mappedViewId}`;
    primaryMutationIds.push(mutId);
    return makeEnvelope(ctx.state, mutId, `view:${mappedViewId}`, ctx.nowIso, {
      kind: "saved_view.upsert",
      entityId: mappedViewId,
      input: viewInput,
    });
  });

  await pushTierEnvelopes("saved_view", envelopes, ctx.input.remoteClient, ctx.state);
  advance("saved_view");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushWorkspaceTagTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const primaryMutationIds: string[] = [];
  const envelopes = ctx.localBundle.workspaceTags.map((tag) => {
    recordExpectedTargetEntity(ctx.state, "workspace_tag", tag.tagKey);
    const mutId = `mig_tag_${tag.tagKey}`;
    primaryMutationIds.push(mutId);
    return makeEnvelope(ctx.state, mutId, `tag:${tag.tagKey}`, ctx.nowIso, {
      kind: "tag.upsert_meta",
      entityId: tag.tagKey,
      input: {
        displayName: tag.displayName,
        color: tag.color,
        icon: tag.icon,
        description: tag.description,
      },
    });
  });

  await pushTierEnvelopes("workspace_tag", envelopes, ctx.input.remoteClient, ctx.state);
  advance("workspace_tag");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushPreferencesTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  if (ctx.localBundle.preferences.length === 0) {
    advance("user_preferences");
    return 0;
  }
  const latestPref = [...ctx.localBundle.preferences].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )[0];
  if (!latestPref) {
    advance("user_preferences");
    return 0;
  }
  const targetPrincipalKey = await resolveRemotePrincipalKey(
    ctx.input.remoteClient,
    latestPref.principalKey,
  );
  recordExpectedTargetEntity(ctx.state, "user_preferences", targetPrincipalKey);
  const mutId = `mig_pref_${targetPrincipalKey}`;
  await pushTierEnvelopes(
    "user_preferences",
    [
      makeEnvelope(ctx.state, mutId, `pref:${targetPrincipalKey}`, ctx.nowIso, {
        kind: "preferences.patch",
        entityId: targetPrincipalKey,
        patch: latestPref.preferences,
      }),
    ],
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("user_preferences");
  return countConfirmed(ctx, [mutId]);
}
