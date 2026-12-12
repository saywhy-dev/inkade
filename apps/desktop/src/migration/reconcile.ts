import {
  ENTITY_REGISTRY,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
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
} from "./types.ts";

const STRICT_CLASS_B_TYPES: ReadonlySet<SyncEntityType> = new Set([
  "attachment_meta",
  "document_asset",
  "document_artifact",
  "task_reminder",
]);

const CLASS_A_SET: ReadonlySet<SyncEntityType> = new Set(SYNC_CLASS_A_ENTITY_TYPES);

function countSourceActive(bundle: PulledWorkspaceBundle, entityType: SyncEntityType): number {
  switch (entityType) {
    case "workspace":
      return bundle.workspace ? 1 : 0;
    case "space":
      return bundle.spaces.length;
    case "workflow_state":
      return bundle.workflowStates.length;
    case "project":
      return bundle.projects.filter((p) => p.archivedAt === null).length;
    case "project_milestone":
      return bundle.projectMilestones.length;
    case "document":
      return bundle.documents.filter((d) => d.trashedAt === null).length;
    case "outline_node":
      return bundle.outlineNodes.filter((n) => n.deletedAt === null).length;
    case "task":
      return bundle.tasks.filter((t) => t.trashedAt === null).length;
    case "entity_tag":
      return bundle.entityTags.filter((et) => et.deletedAt === null).length;
    case "entity_comment":
      return bundle.entityComments.filter((c) => c.deletedAt === null).length;
    case "entity_link":
      return bundle.entityLinks.length;
    case "entity_attachment":
      return bundle.entityAttachments.filter((ea) => ea.deletedAt === null).length;
    case "entity_property_schema":
      return bundle.entityPropertySchemas.length;
    case "document_template":
      return bundle.templates.length;
    case "saved_view":
      return bundle.savedViews.length;
    case "workspace_tag":
      return bundle.workspaceTags.length;
    case "user_preferences":
      return bundle.preferences.length > 0 ? 1 : 0;
    case "attachment_meta":
      return bundle.attachments.length;
    case "document_asset":
      return bundle.documentAssets.length;
    case "document_artifact":
      return bundle.documentArtifacts.filter((a) => a.deletedAt === null).length;
    case "thread_binding":
      return bundle.threadBindings.length;
    case "calendar_event":
      return bundle.calendarEvents.length;
    case "context_pack":
      return bundle.contextPacks.length;
    case "task_reminder":
      return bundle.taskReminders.filter((r) => r.firedAt === null).length;
    case "focus_session":
      return bundle.focusSessions.length;
  }
}

function getPushedCount(
  breakdown: MigratedEntitiesBreakdown,
  entityType: SyncEntityType,
): number {
  switch (entityType) {
    case "workspace":
      return 0;
    case "space":
      return breakdown.spaces;
    case "workflow_state":
      return breakdown.workflowStates;
    case "project":
      return breakdown.projects;
    case "project_milestone":
      return breakdown.projectMilestones;
    case "document":
      return breakdown.documents;
    case "outline_node":
      return breakdown.outlineNodes;
    case "task":
      return breakdown.tasks;
    case "entity_tag":
      return breakdown.entityTags;
    case "entity_comment":
      return breakdown.entityComments;
    case "entity_link":
      return breakdown.entityLinks;
    case "entity_attachment":
      return breakdown.entityAttachments;
    case "entity_property_schema":
      return breakdown.entityPropertySchemas;
    case "document_template":
      return breakdown.documentTemplates;
    case "saved_view":
      return breakdown.savedViews;
    case "workspace_tag":
      return breakdown.workspaceTags;
    case "user_preferences":
      return breakdown.userPreferences;
    case "attachment_meta":
      return breakdown.attachments ?? 0;
    case "task_reminder":
      return breakdown.taskReminders ?? 0;
    case "document_asset":
      return breakdown.documentAssets ?? 0;
    case "document_artifact":
      return breakdown.documentArtifacts ?? 0;
    default:
      return 0;
  }
}

function getMappedExistingCount(ctx: MigrationContext, entityType: SyncEntityType): number {
  switch (entityType) {
    case "workspace":
      return ctx.localBundle.workspace ? 1 : 0;
    case "space":
      return ctx.remapPlan.skipSpaceIds.size;
    case "workflow_state":
      return ctx.remapPlan.skipWorkflowStateIds.size;
    case "document":
      return ctx.remapPlan.skipCreateDocumentIds.size;
    case "document_asset":
      return ctx.localBundle.documentAssets.filter((a) => a.assetKind === "audio").length;
    default:
      return 0;
  }
}

function buildEntryForType(
  ctx: MigrationContext,
  remoteAfterBundle: PulledWorkspaceBundle,
  breakdown: MigratedEntitiesBreakdown,
  entityType: SyncEntityType,
): EntityTypeReconciliationEntry {
  const syncClass = ENTITY_REGISTRY[entityType].syncClass === "A" ? "A" : "B";
  const sourcePulled = ctx.localBundle.idsByType[entityType].size;
  const sourceActive = countSourceActive(ctx.localBundle, entityType);
  const isStrictlyTracked = CLASS_A_SET.has(entityType) || STRICT_CLASS_B_TYPES.has(entityType);

  if (!isStrictlyTracked) {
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
  const targetPushed = getPushedCount(breakdown, entityType);
  const expectedIds = ctx.state.expectedRemoteIdsByType.get(entityType) ?? new Set<string>();
  const remoteAfterIds = remoteAfterBundle.idsByType[entityType];

  const skipPullCheck =
    (entityType === "workspace" && ctx.remoteBundle.workspace === null) ||
    (entityType === "document_asset" && mappedToExisting === sourceActive);

  const missingIds: string[] = [];
  const unexpectedIds: string[] = [];
  const preExistingRemoteIds = ctx.remoteBundle.idsByType[entityType];
  if (!skipPullCheck) {
    for (const id of expectedIds) {
      if (!remoteAfterIds.has(id)) {
        missingIds.push(id);
      }
    }
    if (entityType === "entity_link") {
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

export async function reconcileMigrationCounts(
  ctx: MigrationContext,
  breakdown: MigratedEntitiesBreakdown,
): Promise<MigrationReconciliationReport> {
  const remoteAfterBundle = await pullBootstrapBundle(
    ctx.input.remoteClient,
    ctx.state.clientId,
    ctx.state,
  );

  const byEntityType = {} as Record<SyncEntityType, EntityTypeReconciliationEntry>;
  const mismatched: EntityTypeReconciliationEntry[] = [];
  let totalSourceActive = 0;
  let totalTargetExpected = 0;
  let totalTargetPushed = 0;
  let totalTargetVerified = 0;

  for (const entityType of SYNC_ENTITY_TYPES) {
    const entry = buildEntryForType(ctx, remoteAfterBundle, breakdown, entityType);
    byEntityType[entityType] = entry;
    if (CLASS_A_SET.has(entityType) || STRICT_CLASS_B_TYPES.has(entityType)) {
      totalSourceActive += entry.sourceActive;
      totalTargetExpected += entry.targetExpected;
      totalTargetPushed += entry.targetPushed;
      totalTargetVerified += entry.targetVerified;
    }
    if (!entry.matched) {
      mismatched.push(entry);
    }
  }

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
