import {
  ASSET_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  ENTITY_SYNC_CLASSES,
  ENTITY_TYPE_MANIFEST_HASH,
  getEntitySyncMetadata,
  isCustomEntityType,
  isKnownSyncEntityType,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  type CustomEntityType,
  type OpenEntityType,
  type SyncEntityType,
} from "@inkade/core";
import { pullBootstrapBundle } from "./pull.ts";
import { createSnapshotCheckpoint } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type EntityTypeReconciliationEntry,
  type MigratedEntitiesBreakdown,
  type MigrationContext,
  type MigrationReconciliationReport,
  type PulledWorkspaceBundle,
  type ReconciliationByEntityTypeMap,
} from "./types.ts";

const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();

const STRICT_CLASS_B_TYPES: ReadonlySet<SyncEntityType> = new Set([
  CORE_ENTITY_TYPES.byKey.AttachmentMeta,
  CORE_ENTITY_TYPES.byKey.DocumentAsset,
  CORE_ENTITY_TYPES.byKey.DocumentArtifact,
  CORE_ENTITY_TYPES.byKey.TaskReminder,
]);

const CLASS_A_SET: ReadonlySet<string> = new Set<string>(SYNC_CLASS_A_ENTITY_TYPES.values);
const BUILTIN_SYNC_SET: ReadonlySet<string> = new Set<string>(SYNC_ENTITY_TYPES.values);

const SOURCE_ACTIVE_COUNTER: Readonly<Record<SyncEntityType, (bundle: PulledWorkspaceBundle) => number>> = {
  workspace: (bundle) => (bundle.workspace ? 1 : 0),
  object_type: (bundle) =>
    bundle.objectTypes.filter(
      (ot) => !ot.builtIn && ot.deletedAt === null && isCustomEntityType(ot.typeId),
    ).length,
  space: (bundle) => bundle.spaces.length,
  workflow_state: (bundle) => bundle.workflowStates.length,
  project: (bundle) => bundle.projects.filter((p) => p.archivedAt === null).length,
  project_milestone: (bundle) => bundle.projectMilestones.length,
  document: (bundle) => bundle.documents.filter((d) => d.trashedAt === null).length,
  outline_node: (bundle) => bundle.outlineNodes.filter((n) => n.deletedAt === null).length,
  task: (bundle) => bundle.tasks.filter((t) => t.trashedAt === null).length,
  entity_tag: (bundle) => bundle.entityTags.filter((et) => et.deletedAt === null).length,
  entity_comment: (bundle) => bundle.entityComments.filter((c) => c.deletedAt === null).length,
  entity_link: (bundle) => bundle.entityLinks.length,
  object_blob: (bundle) => bundle.objectBlobs.filter((ob) => ob.deletedAt === null).length,
  entity_property_schema: (bundle) => bundle.entityPropertySchemas.length,
  document_template: (bundle) => bundle.templates.length,
  saved_view: (bundle) => bundle.savedViews.length,
  workspace_tag: (bundle) => bundle.workspaceTags.length,
  user_preferences: (bundle) => (bundle.preferences.length > 0 ? 1 : 0),
  attachment_meta: (bundle) => bundle.attachments.length,
  document_asset: (bundle) => bundle.documentAssets.length,
  document_artifact: (bundle) => bundle.documentArtifacts.filter((a) => a.deletedAt === null).length,
  thread_binding: (bundle) => bundle.threadBindings.length,
  calendar_event: (bundle) => bundle.calendarEvents.length,
  context_pack: (bundle) => bundle.contextPacks.length,
  task_reminder: (bundle) => bundle.taskReminders.filter((r) => r.firedAt === null).length,
  focus_session: (bundle) => bundle.focusSessions.length,
};

function countSourceActive(bundle: PulledWorkspaceBundle, entityType: OpenEntityType): number {
  if (isCustomEntityType(entityType)) {
    const items = bundle.customObjectsByType.get(entityType) ?? [];
    return items.filter((obj) => obj.deletedAt === null && obj.visibility === DOCUMENT_VISIBILITIES.byKey.User).length;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return 0;
  return SOURCE_ACTIVE_COUNTER[entityType](bundle);
}

const PUSHED_COUNT_GETTER: Readonly<Record<SyncEntityType, (b: MigratedEntitiesBreakdown) => number>> = {
  workspace: () => 0,
  object_type: (b) => b.objectTypes,
  space: (b) => b.spaces,
  workflow_state: (b) => b.workflowStates,
  project: (b) => b.projects,
  project_milestone: (b) => b.projectMilestones,
  document: (b) => b.documents,
  outline_node: (b) => b.outlineNodes,
  task: (b) => b.tasks,
  entity_tag: (b) => b.entityTags,
  entity_comment: (b) => b.entityComments,
  entity_link: (b) => b.entityLinks,
  object_blob: (b) => b.objectBlobs,
  entity_property_schema: (b) => b.entityPropertySchemas,
  document_template: (b) => b.documentTemplates,
  saved_view: (b) => b.savedViews,
  workspace_tag: (b) => b.workspaceTags,
  user_preferences: (b) => b.userPreferences,
  attachment_meta: (b) => b.attachments ?? 0,
  document_asset: (b) => b.documentAssets ?? 0,
  document_artifact: (b) => b.documentArtifacts ?? 0,
  thread_binding: () => 0,
  calendar_event: () => 0,
  context_pack: () => 0,
  task_reminder: (b) => b.taskReminders ?? 0,
  focus_session: () => 0,
};

function getPushedCount(
  ctx: MigrationContext,
  breakdown: MigratedEntitiesBreakdown,
  entityType: OpenEntityType,
): number {
  if (isCustomEntityType(entityType)) {
    return ctx.state.pushedCountByType.get(entityType) ?? 0;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return 0;
  return PUSHED_COUNT_GETTER[entityType](breakdown);
}

const MAPPED_EXISTING_GETTER: Readonly<Partial<Record<SyncEntityType, (ctx: MigrationContext) => number>>> = {
  workspace: (ctx) => (ctx.localBundle.workspace ? 1 : 0),
  space: (ctx) => ctx.remapPlan.skipSpaceIds.size,
  workflow_state: (ctx) => ctx.remapPlan.skipWorkflowStateIds.size,
  document: (ctx) => ctx.remapPlan.skipCreateDocumentIds.size,
  document_asset: (ctx) =>
    ctx.localBundle.documentAssets.filter((a) => a.assetKind === ASSET_KINDS.byKey.Audio).length,
};

function getMappedExistingCount(ctx: MigrationContext, entityType: OpenEntityType): number {
  if (isCustomEntityType(entityType)) {
    return ctx.state.mappedExistingIdsByType.get(entityType)?.size ?? 0;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return 0;
  return MAPPED_EXISTING_GETTER[entityType]?.(ctx) ?? 0;
}

function isStrictlyTrackedType(entityType: OpenEntityType): boolean {
  if (isCustomEntityType(entityType)) return true;
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return false;
  return CLASS_A_SET.has(entityType) || STRICT_CLASS_B_TYPES.has(entityType);
}

function buildEntryForType(
  ctx: MigrationContext,
  remoteAfterBundle: PulledWorkspaceBundle,
  breakdown: MigratedEntitiesBreakdown,
  entityType: OpenEntityType,
): EntityTypeReconciliationEntry {
  const meta = getEntitySyncMetadata(entityType);
  if (!meta || !isKnownSyncEntityType(entityType)) {
    throw new LocalToRemoteMigrationError(
      "UNKNOWN_ENTITY_TYPE",
      `Encountered unknown or non-syncable entityType "${String(entityType)}" during reconciliation.`,
      createSnapshotCheckpoint(ctx.state),
    );
  }
  const syncClass = meta.syncClass === ENTITY_SYNC_CLASSES.byKey.A ? "A" : "B";
  const sourcePulled = (ctx.localBundle.idsByType.get(entityType) ?? EMPTY_ID_SET).size;
  const sourceActive = countSourceActive(ctx.localBundle, entityType);

  if (!isStrictlyTrackedType(entityType)) {
    return {
      entityType,
      syncClass,
      sourcePulled,
      sourceActive,
      mappedToExisting: 0,
      targetExpected: 0,
      targetPushed: 0,
      targetVerified: 0,
      matched: true,
      ...(sourceActive > 0 ? { detail: "ephemeral_or_local_only_class_b" } : {}),
    };
  }

  const mappedToExisting = getMappedExistingCount(ctx, entityType);
  const targetExpected = Math.max(0, sourceActive - mappedToExisting);
  const targetPushed = getPushedCount(ctx, breakdown, entityType);
  const expectedIds = ctx.state.expectedRemoteIdsByType.get(entityType) ?? EMPTY_ID_SET;
  const remoteAfterIds = remoteAfterBundle.idsByType.get(entityType) ?? EMPTY_ID_SET;

  const skipPullCheck =
    (entityType === CORE_ENTITY_TYPES.byKey.Workspace && ctx.remoteBundle.workspace === null) ||
    (entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset && mappedToExisting === sourceActive);

  const missingIds: string[] = [];
  const unexpectedIds: string[] = [];
  const preExistingRemoteIds = ctx.remoteBundle.idsByType.get(entityType) ?? EMPTY_ID_SET;
  if (!skipPullCheck) {
    for (const id of expectedIds) {
      if (!remoteAfterIds.has(id)) {
        missingIds.push(id);
      }
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.EntityLink) {
      for (const id of remoteAfterIds) {
        if (!expectedIds.has(id) && !preExistingRemoteIds.has(id)) {
          unexpectedIds.push(id);
        }
      }
    }
  }

  const targetVerified = skipPullCheck ? expectedIds.size : expectedIds.size - missingIds.length;
  const countsMatch =
    sourceActive === mappedToExisting + targetExpected &&
    targetPushed === targetExpected &&
    missingIds.length === 0 &&
    unexpectedIds.length === 0;

  return {
    entityType,
    syncClass,
    sourcePulled,
    sourceActive,
    mappedToExisting,
    targetExpected,
    targetPushed,
    targetVerified,
    matched: countsMatch,
    ...(missingIds.length > 0 ? { missingIds } : {}),
    ...(!countsMatch
      ? {
          detail: `sourceActive=${sourceActive}, mapped=${mappedToExisting}, expected=${targetExpected}, pushed=${targetPushed}, verified=${targetVerified}, missing=${missingIds.length}, unexpected=${unexpectedIds.length}`,
        }
      : {}),
  };
}

function collectDiscoveredCustomTypes(
  ctx: MigrationContext,
  remoteAfterBundle: PulledWorkspaceBundle,
): CustomEntityType[] {
  const seen = new Set<CustomEntityType>();
  const sources: readonly Iterable<string>[] = [
    ctx.localBundle.idsByType.keys(),
    ctx.remoteBundle.idsByType.keys(),
    remoteAfterBundle.idsByType.keys(),
    ctx.localBundle.customObjectsByType.keys(),
    remoteAfterBundle.customObjectsByType.keys(),
    ctx.state.expectedRemoteIdsByType.keys(),
    ctx.state.pushedCountByType.keys(),
  ];
  for (const keys of sources) {
    for (const key of keys) {
      if (BUILTIN_SYNC_SET.has(key)) continue;
      if (!isCustomEntityType(key) || !isKnownSyncEntityType(key)) {
        throw new LocalToRemoteMigrationError(
          "UNKNOWN_ENTITY_TYPE",
          `Encountered unknown or invalid entityType "${String(key)}" during reconciliation.`,
          createSnapshotCheckpoint(ctx.state),
        );
      }
      seen.add(key);
    }
  }
  return [...seen].sort();
}

export async function reconcileMigrationCounts(
  ctx: MigrationContext,
  breakdown: MigratedEntitiesBreakdown,
): Promise<MigrationReconciliationReport> {
  const remoteAfterBundle = await pullBootstrapBundle(
    ctx.input.remoteClient,
    ctx.state.clientId,
    ctx.state,
  );

  const customTypes = collectDiscoveredCustomTypes(ctx, remoteAfterBundle);
  const mismatched: EntityTypeReconciliationEntry[] = [];
  let totalSourceActive = 0;
  let totalTargetExpected = 0;
  let totalTargetPushed = 0;
  let totalTargetVerified = 0;

  const track = (entry: EntityTypeReconciliationEntry): EntityTypeReconciliationEntry => {
    if (isStrictlyTrackedType(entry.entityType)) {
      totalSourceActive += entry.sourceActive;
      totalTargetExpected += entry.targetExpected;
      totalTargetPushed += entry.targetPushed;
      totalTargetVerified += entry.targetVerified;
    }
    if (!entry.matched) {
      mismatched.push(entry);
    }
    return entry;
  };

  const entry = (t: SyncEntityType): EntityTypeReconciliationEntry =>
    track(buildEntryForType(ctx, remoteAfterBundle, breakdown, t));

  const builtInByType: Record<SyncEntityType, EntityTypeReconciliationEntry> = {
    workspace: entry("workspace"),
    object_type: entry("object_type"),
    space: entry("space"),
    workflow_state: entry("workflow_state"),
    project: entry("project"),
    project_milestone: entry("project_milestone"),
    document: entry("document"),
    outline_node: entry("outline_node"),
    task: entry("task"),
    entity_tag: entry("entity_tag"),
    entity_comment: entry("entity_comment"),
    entity_link: entry("entity_link"),
    object_blob: entry("object_blob"),
    entity_property_schema: entry("entity_property_schema"),
    document_template: entry("document_template"),
    saved_view: entry("saved_view"),
    workspace_tag: entry("workspace_tag"),
    user_preferences: entry("user_preferences"),
    attachment_meta: entry("attachment_meta"),
    document_asset: entry("document_asset"),
    document_artifact: entry("document_artifact"),
    thread_binding: entry("thread_binding"),
    calendar_event: entry("calendar_event"),
    context_pack: entry("context_pack"),
    task_reminder: entry("task_reminder"),
    focus_session: entry("focus_session"),
  };

  const customByType: Partial<Record<CustomEntityType, EntityTypeReconciliationEntry>> = {};
  for (const customType of customTypes) {
    customByType[customType] = track(
      buildEntryForType(ctx, remoteAfterBundle, breakdown, customType),
    );
  }

  const byEntityType: ReconciliationByEntityTypeMap = {
    ...builtInByType,
    ...customByType,
  };

  if (mismatched.length > 0) {
    const summary = mismatched
      .map((m) => `${m.entityType} (${m.detail ?? "count mismatch"})`)
      .join("; ");
    throw new LocalToRemoteMigrationError(
      "RECONCILIATION_MISMATCH",
      `Bidirectional source/target reconciliation failed for: ${summary}`,
      createSnapshotCheckpoint(ctx.state),
    );
  }

  return {
    verified: true,
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    totalSourceActive,
    totalTargetExpected,
    totalTargetPushed,
    totalTargetVerified,
    byEntityType,
  };
}
