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
import {
  reconcileMigrationCounts as reconcileCoreMigrationCounts,
  type ReconcileEntitySnapshot,
} from "@inkade/migration-core";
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

const SOURCE_ACTIVE_IDS: Readonly<Record<SyncEntityType, (b: PulledWorkspaceBundle) => string[]>> = {
  workspace: (b) => (b.workspace ? [b.workspace.id] : []),
  object_type: (b) =>
    b.objectTypes
      .filter((ot) => !ot.builtIn && ot.deletedAt === null && isCustomEntityType(ot.typeId))
      .map((ot) => ot.typeId),
  space: (b) => b.spaces.map((x) => x.id),
  workflow_state: (b) => b.workflowStates.map((x) => x.id),
  project: (b) => b.projects.filter((p) => p.archivedAt === null).map((p) => p.id),
  project_milestone: (b) => b.projectMilestones.map((x) => x.id),
  document: (b) => b.documents.filter((d) => d.trashedAt === null).map((d) => d.id),
  outline_node: (b) => b.outlineNodes.filter((n) => n.deletedAt === null).map((n) => n.id),
  task: (b) => b.tasks.filter((t) => t.trashedAt === null).map((t) => t.id),
  entity_tag: (b) => b.entityTags.filter((et) => et.deletedAt === null).map((et) => et.id),
  entity_comment: (b) => b.entityComments.filter((c) => c.deletedAt === null).map((c) => c.id),
  entity_link: (b) => b.entityLinks.map((x) => x.id),
  object_blob: (b) => b.objectBlobs.filter((ob) => ob.deletedAt === null).map((ob) => ob.id),
  entity_property_schema: (b) => b.entityPropertySchemas.map((x) => x.id),
  document_template: (b) => b.templates.map((x) => x.id),
  saved_view: (b) => b.savedViews.map((x) => x.id),
  workspace_tag: (b) => b.workspaceTags.map((x) => x.tagKey),
  user_preferences: (b) => {
    const latest = [...b.preferences].sort((a, c) => c.updatedAt.localeCompare(a.updatedAt))[0];
    return latest ? [latest.principalKey] : [];
  },
  attachment_meta: (b) => b.attachments.map((x) => x.id),
  document_asset: (b) => b.documentAssets.map((x) => x.id),
  document_artifact: (b) => b.documentArtifacts.filter((a) => a.deletedAt === null).map((a) => a.id),
  thread_binding: (b) => b.threadBindings.map((x) => x.id),
  calendar_event: (b) => b.calendarEvents.map((x) => x.id),
  context_pack: (b) => b.contextPacks.map((x) => x.id),
  task_reminder: (b) => b.taskReminders.filter((r) => r.firedAt === null).map((r) => r.id),
  focus_session: (b) => b.focusSessions.map((x) => x.id),
};

function isStrictlyTrackedType(entityType: OpenEntityType): boolean {
  if (isCustomEntityType(entityType)) return true;
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return false;
  return CLASS_A_SET.has(entityType) || STRICT_CLASS_B_TYPES.has(entityType);
}

function orZero(value: number | undefined): number {
  return value === undefined ? 0 : value;
}

function getSourceActiveIds(bundle: PulledWorkspaceBundle, entityType: OpenEntityType): string[] {
  if (isCustomEntityType(entityType)) {
    const items = bundle.customObjectsByType.get(entityType);
    if (!items) return [];
    return items
      .filter((obj) => obj.deletedAt === null && obj.visibility === DOCUMENT_VISIBILITIES.byKey.User)
      .map((obj) => obj.id);
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return [];
  return SOURCE_ACTIVE_IDS[entityType](bundle);
}

function buildPushedCountMap(
  ctx: MigrationContext,
  b: MigratedEntitiesBreakdown,
  customTypes: readonly CustomEntityType[],
): Map<string, number> {
  const map = new Map<string, number>([
    ["object_type", b.objectTypes], ["space", b.spaces], ["workflow_state", b.workflowStates],
    ["project", b.projects], ["project_milestone", b.projectMilestones], ["document", b.documents],
    ["outline_node", b.outlineNodes], ["task", b.tasks], ["entity_tag", b.entityTags],
    ["entity_comment", b.entityComments], ["entity_link", b.entityLinks], ["object_blob", b.objectBlobs],
    ["entity_property_schema", b.entityPropertySchemas], ["document_template", b.documentTemplates],
    ["saved_view", b.savedViews], ["workspace_tag", b.workspaceTags], ["user_preferences", b.userPreferences],
    ["attachment_meta", orZero(b.attachments)], ["document_asset", orZero(b.documentAssets)],
    ["document_artifact", orZero(b.documentArtifacts)], ["task_reminder", orZero(b.taskReminders)],
  ]);
  for (const ct of customTypes) map.set(ct, orZero(ctx.state.pushedCountByType.get(ct)));
  return map;
}

function collectDiscoveredCustomTypes(
  ctx: MigrationContext,
  remoteAfterBundle: PulledWorkspaceBundle,
): CustomEntityType[] {
  const seen = new Set<CustomEntityType>();
  const sources: readonly Iterable<string>[] = [
    ctx.localBundle.idsByType.keys(), ctx.remoteBundle.idsByType.keys(),
    remoteAfterBundle.idsByType.keys(), ctx.localBundle.customObjectsByType.keys(),
    remoteAfterBundle.customObjectsByType.keys(), ctx.state.expectedRemoteIdsByType.keys(),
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

function bundleSnapshots(bundle: PulledWorkspaceBundle, types: readonly OpenEntityType[]): ReconcileEntitySnapshot[] {
  const out: ReconcileEntitySnapshot[] = [];
  for (const t of types) {
    for (const id of bundle.idsByType.get(t) ?? EMPTY_ID_SET) out.push({ entityType: t, id });
  }
  return out;
}

function sourceSnapshots(ctx: MigrationContext, types: readonly OpenEntityType[]): ReconcileEntitySnapshot[] {
  const out: ReconcileEntitySnapshot[] = [];
  for (const t of types) {
    for (const id of getSourceActiveIds(ctx.localBundle, t)) out.push({ entityType: t, id });
  }
  return out;
}

function buildMappedExistingMap(ctx: MigrationContext): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [k, v] of ctx.state.mappedExistingIdsByType.entries()) out.set(k, new Set(v));
  const add = (entityType: OpenEntityType, ids: Iterable<string>): void => {
    const existing = out.get(entityType);
    const set = existing === undefined ? new Set<string>() : existing;
    for (const id of ids) set.add(id);
    if (set.size > 0) out.set(entityType, set);
  };
  if (ctx.localBundle.workspace) add("workspace", [ctx.targetWorkspaceId]);
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  add("space", [...ctx.remapPlan.skipSpaceIds].map(mapId));
  add("workflow_state", [...ctx.remapPlan.skipWorkflowStateIds].map(mapId));
  add("document", [...ctx.remapPlan.skipCreateDocumentIds].map(mapId));
  add(
    "document_asset",
    ctx.localBundle.documentAssets
      .filter((a) => a.assetKind === ASSET_KINDS.byKey.Audio)
      .map((a) => mapId(a.id)),
  );
  return out;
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
  const trackedTypes: OpenEntityType[] = [
    ...SYNC_ENTITY_TYPES.values.filter((t) => isStrictlyTrackedType(t)),
    ...customTypes,
  ];
  const srcSnaps = sourceSnapshots(ctx, trackedTypes);
  const beforeSnaps = bundleSnapshots(ctx.remoteBundle, trackedTypes);
  const afterSnaps = bundleSnapshots(remoteAfterBundle, trackedTypes);
  const mappedExisting = buildMappedExistingMap(ctx);
  const pushedCounts = buildPushedCountMap(ctx, breakdown, customTypes);

  const coreReport = reconcileCoreMigrationCounts({
    sourceEntities: srcSnaps,
    targetBeforeEntities: beforeSnaps,
    targetAfterEntities: afterSnaps,
    idMap: ctx.state.idMap,
    mappedExistingIdsByType: mappedExisting,
    pushedCountByType: pushedCounts,
    strictExtraEntities: false,
  });
  const linkStrict = reconcileCoreMigrationCounts({
    sourceEntities: srcSnaps.filter((s) => s.entityType === CORE_ENTITY_TYPES.byKey.EntityLink),
    targetBeforeEntities: beforeSnaps.filter((s) => s.entityType === CORE_ENTITY_TYPES.byKey.EntityLink),
    targetAfterEntities: afterSnaps.filter((s) => s.entityType === CORE_ENTITY_TYPES.byKey.EntityLink),
    idMap: ctx.state.idMap,
    strictExtraEntities: true,
  });

  const mismatched: EntityTypeReconciliationEntry[] = [];
  let totalSourceActive = 0;
  let totalTargetExpected = 0;
  let totalTargetPushed = 0;
  let totalTargetVerified = 0;
  const entries = new Map<OpenEntityType, EntityTypeReconciliationEntry>();

  for (const entityType of [...SYNC_ENTITY_TYPES.values, ...customTypes]) {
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
    if (!isStrictlyTrackedType(entityType)) {
      const sourceActive = getSourceActiveIds(ctx.localBundle, entityType).length;
      entries.set(entityType, {
        entityType, syncClass, sourcePulled, sourceActive,
        mappedToExisting: 0, targetExpected: 0, targetPushed: 0, targetVerified: 0, matched: true,
        ...(sourceActive > 0 ? { detail: "ephemeral_or_local_only_class_b" } : {}),
      });
      continue;
    }

    const core = coreReport.byEntityType[entityType];
    const sourceActive = core === undefined ? 0 : core.sourceCount;
    const mappedToExisting = core === undefined ? 0 : core.mappedToExistingCount;
    const targetExpected = core === undefined ? 0 : core.targetExpectedCount;
    const targetPushed = orZero(pushedCounts.get(entityType));
    const skipPullCheck =
      (entityType === CORE_ENTITY_TYPES.byKey.Workspace && ctx.remoteBundle.workspace === null) ||
      (entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset && mappedToExisting === sourceActive);
    const missingIds: readonly string[] = skipPullCheck || core === undefined ? [] : core.missingIds;
    const linkEntry = linkStrict.byEntityType[entityType];
    const extraIds: readonly string[] =
      entityType === CORE_ENTITY_TYPES.byKey.EntityLink && !skipPullCheck && linkEntry !== undefined
        ? linkEntry.extraIds
        : [];
    let targetVerified = 0;
    if (skipPullCheck) {
      targetVerified = targetExpected + mappedToExisting;
    } else if (core !== undefined) {
      targetVerified = core.targetVerifiedCount;
    }
    const matched =
      targetPushed === targetExpected &&
      missingIds.length === 0 &&
      extraIds.length === 0 &&
      (core === undefined || core.collapsedSourceIds.length === 0);
    const entry: EntityTypeReconciliationEntry = {
      entityType, syncClass, sourcePulled, sourceActive, mappedToExisting,
      targetExpected, targetPushed, targetVerified, matched,
      ...(missingIds.length > 0 ? { missingIds } : {}),
      ...(!matched
        ? {
            detail: `sourceActive=${sourceActive}, mapped=${mappedToExisting}, expected=${targetExpected}, pushed=${targetPushed}, verified=${targetVerified}, missing=${missingIds.length}, unexpected=${extraIds.length}`,
          }
        : {}),
    };
    entries.set(entityType, entry);
    totalSourceActive += sourceActive;
    totalTargetExpected += targetExpected;
    totalTargetPushed += targetPushed;
    totalTargetVerified += targetVerified;
    if (!matched) mismatched.push(entry);
  }

  if (mismatched.length > 0) {
    throw new LocalToRemoteMigrationError(
      "RECONCILIATION_MISMATCH",
      `Bidirectional source/target reconciliation failed for: ${mismatched.map((m) => `${m.entityType} (${m.detail ?? "count mismatch"})`).join("; ")}`,
      createSnapshotCheckpoint(ctx.state),
    );
  }

  const byEntityType = Object.fromEntries(entries.entries()) as ReconciliationByEntityTypeMap;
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
