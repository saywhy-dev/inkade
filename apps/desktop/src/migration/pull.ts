import {
  assertRegistryComplete,
  ENTITY_TYPE_MANIFEST_HASH,
  isSystemSpaceId,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type AdeThreadBinding,
  type AttachmentRecord,
  type CalendarEventCacheRecord,
  type ContextPack,
  type DocumentArtifact,
  type DocumentAsset,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityAttachmentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type FocusSessionRecord,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SavedView,
  type Space,
  type SyncEntityType,
  type TaskRecord,
  type TaskReminderRecord,
  type WorkflowStateRecord,
  type Workspace,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { createSnapshotCheckpoint } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MutableMigrationState,
  type PulledPreferencesEntry,
  type PulledWorkspaceBundle,
} from "./types.ts";

const SYNC_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(SYNC_ENTITY_TYPES);

export function isUserVisibleRemoteDocument(doc: DocumentRecord): boolean {
  if (doc.trashedAt !== null) return false;
  if (doc.visibility === "system_hidden") return false;
  if (isSystemSpaceId(doc.spaceId)) return false;
  return true;
}

function buildEmptyIdsByType(): Record<SyncEntityType, Set<string>> {
  const map = {} as Record<SyncEntityType, Set<string>>;
  for (const entityType of SYNC_ENTITY_TYPES) {
    map[entityType] = new Set<string>();
  }
  return map;
}

export async function pullBootstrapBundle(
  client: MigrationClientLike,
  clientId: string,
  state: MutableMigrationState,
): Promise<PulledWorkspaceBundle> {
  assertRegistryComplete();
  const byType = new Map<SyncEntityType, Map<string, unknown>>();
  let cursor: string | null = null;
  const seenCursors = new Set<string>();

  for (;;) {
    const response = await client.sync.pull({
      clientId,
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "bootstrap_full",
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

    for (const entry of response.entries) {
      if (!SYNC_ENTITY_TYPE_SET.has(entry.entityType)) {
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
      if (entry.op === "del") {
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
    const idSet = idsByType[entityType];
    for (const entityId of bucket.keys()) {
      idSet.add(entityId);
    }
  }

  const valuesOf = <T>(entityType: SyncEntityType): T[] => {
    const bucket = byType.get(entityType);
    return bucket ? (Array.from(bucket.values()) as T[]) : [];
  };

  const workspaces = valuesOf<Workspace>("workspace");
  return {
    workspace: workspaces[0] ?? null,
    spaces: valuesOf<Space>("space"),
    workflowStates: valuesOf<WorkflowStateRecord>("workflow_state"),
    projects: valuesOf<ProjectRecord>("project"),
    projectMilestones: valuesOf<ProjectMilestoneRecord>("project_milestone"),
    documents: valuesOf<DocumentRecord>("document"),
    outlineNodes: valuesOf<OutlineNode>("outline_node"),
    tasks: valuesOf<TaskRecord>("task"),
    entityTags: valuesOf<EntityTagRecord>("entity_tag"),
    entityComments: valuesOf<EntityCommentRecord>("entity_comment"),
    entityLinks: valuesOf<EntityLinkRecord>("entity_link"),
    entityAttachments: valuesOf<EntityAttachmentRecord>("entity_attachment"),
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
