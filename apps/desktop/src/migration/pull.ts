import {
  assertRegistryComplete,
  DOCUMENT_VISIBILITIES,
  ENTITY_TYPE_MANIFEST_HASH,
  isCustomEntityType,
  isKnownSyncEntityType,
  isSystemSpaceId,
  SYNC_CHANGELOG_OPS,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type AdeThreadBinding,
  type AttachmentRecord,
  type CalendarEventCacheRecord,
  type ContextPack,
  type CustomEntityType,
  type DocumentArtifact,
  type DocumentAsset,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type FocusSessionRecord,
  type ObjectBlobRecord,
  type ObjectRecord,
  type ObjectTypeRecord,
  type OpenEntityType,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SavedView,
  type Space,
  type TaskRecord,
  type TaskReminderRecord,
  type WorkflowStateRecord,
  type Workspace,
  type WorkspaceTagMeta,
  SYNC_PULL_MODES,
} from "@inkade/core";
import { createSnapshotCheckpoint } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MutableMigrationState,
  type PulledPreferencesEntry,
  type PulledWorkspaceBundle,
} from "./types.ts";

export function isUserVisibleRemoteDocument(doc: DocumentRecord): boolean {
  if (doc.trashedAt !== null) return false;
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return false;
  if (isSystemSpaceId(doc.spaceId)) return false;
  return true;
}

function buildEmptyIdsByType(): Map<OpenEntityType, Set<string>> {
  const map = new Map<OpenEntityType, Set<string>>();
  for (const entityType of SYNC_ENTITY_TYPES.values) {
    map.set(entityType, new Set<string>());
  }
  return map;
}

export async function pullBootstrapBundle(
  client: MigrationClientLike,
  clientId: string,
  state: MutableMigrationState,
): Promise<PulledWorkspaceBundle> {
  assertRegistryComplete();
  const byType = new Map<OpenEntityType, Map<string, unknown>>();
  let cursor: string | null = null;
  const seenCursors = new Set<string>();
  let workspaceSchemaVersion = 0;

  for (;;) {
    const response = await client.sync.pull({
      clientId,
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: SYNC_PULL_MODES.byKey.BootstrapFull,
      lastSyncSeq: 0,
      ...(cursor !== null ? { cursor } : {}),
    });

    if (response.protocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        `Sync pull protocolVersion ${String(response.protocolVersion)} !== required V${SYNC_MAX_PROTOCOL_VERSION}.`,
        createSnapshotCheckpoint(state),
      );
    }
    if (response.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        `Sync pull entityTypeManifestHash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}, got ${String(response.entityTypeManifestHash)}.`,
        createSnapshotCheckpoint(state),
      );
    }
    if (!Number.isInteger(response.workspaceSchemaVersion) || response.workspaceSchemaVersion < 0) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        `Sync pull missing or invalid workspaceSchemaVersion: ${String(response.workspaceSchemaVersion)}.`,
        createSnapshotCheckpoint(state),
      );
    }
    workspaceSchemaVersion = response.workspaceSchemaVersion;
    state.workspaceSchemaVersion = response.workspaceSchemaVersion;

    for (const entry of response.entries) {
      if (!isKnownSyncEntityType(entry.entityType)) {
        throw new LocalToRemoteMigrationError(
          "UNKNOWN_ENTITY_TYPE",
          `Received unknown entityType "${String(entry.entityType)}" (${entry.entityId}) during bootstrap_full pull.`,
          createSnapshotCheckpoint(state),
        );
      }

      let bucket = byType.get(entry.entityType);
      if (!bucket) {
        bucket = new Map<string, unknown>();
        byType.set(entry.entityType, bucket);
      }
      if (entry.op === SYNC_CHANGELOG_OPS.byKey.Del) {
        bucket.delete(entry.entityId);
        continue;
      }
      if (entry.oversize === true) {
        const oversizePayload = await client.sync.getOversizeEntity(
          entry.entityType,
          entry.entityId,
        );
        if (
          oversizePayload.contentSha256.toLowerCase() !== entry.contentSha256.toLowerCase()
        ) {
          throw new LocalToRemoteMigrationError(
            "MIGRATION_STEP_FAILED",
            `Oversize entity SHA-256 mismatch for ${entry.entityType}:${entry.entityId}.`,
            createSnapshotCheckpoint(state),
          );
        }
        bucket.set(entry.entityId, oversizePayload.data);
      } else {
        bucket.set(entry.entityId, entry.data);
      }
    }

    if (!response.hasMore) {
      break;
    }
    if (!response.nextCursor || seenCursors.has(response.nextCursor)) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PULL_CURSOR_STALL",
        "Sync bootstrap_full pull stalled without advancing nextCursor.",
        createSnapshotCheckpoint(state),
      );
    }
    seenCursors.add(response.nextCursor);
    cursor = response.nextCursor;
  }

  const idsByType = buildEmptyIdsByType();
  for (const [entityType, bucket] of byType.entries()) {
    let idSet = idsByType.get(entityType);
    if (!idSet) {
      idSet = new Set<string>();
      idsByType.set(entityType, idSet);
    }
    for (const entityId of bucket.keys()) {
      idSet.add(entityId);
    }
  }

  const valuesOf = <T>(entityType: OpenEntityType): T[] => {
    const bucket = byType.get(entityType);
    return bucket ? (Array.from(bucket.values()) as T[]) : [];
  };

  const customObjects: ObjectRecord[] = [];
  const customObjectsByType = new Map<CustomEntityType, ObjectRecord[]>();
  for (const entityType of byType.keys()) {
    if (!isCustomEntityType(entityType)) continue;
    const objects = valuesOf<ObjectRecord>(entityType);
    customObjectsByType.set(entityType, objects);
    customObjects.push(...objects);
  }

  const workspaces = valuesOf<Workspace>("workspace");
  return {
    workspaceSchemaVersion,
    workspace: workspaces[0] ?? null,
    objectTypes: valuesOf<ObjectTypeRecord>("object_type"),
    spaces: valuesOf<Space>("space"),
    workflowStates: valuesOf<WorkflowStateRecord>("workflow_state"),
    projects: valuesOf<ProjectRecord>("project"),
    projectMilestones: valuesOf<ProjectMilestoneRecord>("project_milestone"),
    documents: valuesOf<DocumentRecord>("document"),
    customObjects,
    customObjectsByType,
    outlineNodes: valuesOf<OutlineNode>("outline_node"),
    tasks: valuesOf<TaskRecord>("task"),
    entityTags: valuesOf<EntityTagRecord>("entity_tag"),
    entityComments: valuesOf<EntityCommentRecord>("entity_comment"),
    entityLinks: valuesOf<EntityLinkRecord>("entity_link"),
    objectBlobs: valuesOf<ObjectBlobRecord>("object_blob"),
    entityPropertySchemas: valuesOf<EntityPropertySchema>("entity_property_schema"),
    templates: valuesOf<DocumentTemplate>("document_template"),
    savedViews: valuesOf<SavedView>("saved_view"),
    workspaceTags: valuesOf<WorkspaceTagMeta>("workspace_tag"),
    preferences: valuesOf<PulledPreferencesEntry>("user_preferences"),
    attachments: valuesOf<AttachmentRecord>("attachment_meta"),
    documentAssets: valuesOf<DocumentAsset>("document_asset"),
    documentArtifacts: valuesOf<DocumentArtifact>("document_artifact"),
    threadBindings: valuesOf<AdeThreadBinding>("thread_binding"),
    calendarEvents: valuesOf<CalendarEventCacheRecord>("calendar_event"),
    contextPacks: valuesOf<ContextPack>("context_pack"),
    taskReminders: valuesOf<TaskReminderRecord>("task_reminder"),
    focusSessions: valuesOf<FocusSessionRecord>("focus_session"),
    idsByType,
  };
}
