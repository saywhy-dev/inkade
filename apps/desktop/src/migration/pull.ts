import { SYNC_MAX_PROTOCOL_VERSION, SYNC_MIN_PROTOCOL_VERSION } from "@inkade/core";
import type {
  AttachmentRecord,
  DocumentHighlight,
  DocumentRecord,
  DocumentTemplate,
  HighlightComment,
  OutlineNode,
  SavedView,
  Space,
  SpacePropertySchema,
  SyncEntityType,
  Workspace,
  WorkspaceTagMeta,
} from "@inkade/core";
import { LocalToRemoteMigrationError } from "./types.ts";
import type {
  MigrationClientLike,
  MutableMigrationState,
  PulledPreferencesEntry,
  PulledWorkspaceBundle,
} from "./types.ts";
import { createSnapshotCheckpoint } from "./state.ts";
import { isSystemSpaceId } from "@inkade/core";

export function isUserVisibleRemoteDocument(doc: DocumentRecord): boolean {
  if (doc.trashedAt !== null) return false;
  if (doc.visibility === "system_hidden") return false;
  if (isSystemSpaceId(doc.spaceId)) return false;
  return true;
}

export async function pullBootstrapBundle(
  client: MigrationClientLike,
  clientId: string,
  state: MutableMigrationState,
): Promise<PulledWorkspaceBundle> {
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

    for (const entry of response.entries) {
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

  const valuesOf = <T>(entityType: SyncEntityType): T[] => {
    const bucket = byType.get(entityType);
    return bucket ? (Array.from(bucket.values()) as T[]) : [];
  };

  const workspaces = valuesOf<Workspace>("workspace");
  return {
    workspace: workspaces[0] ?? null,
    spaces: valuesOf<Space>("space"),
    spacePropertySchemas: valuesOf<SpacePropertySchema>("space_property_schema"),
    templates: valuesOf<DocumentTemplate>("document_template"),
    documents: valuesOf<DocumentRecord>("document"),
    outlineNodes: valuesOf<OutlineNode>("outline_node"),
    highlights: valuesOf<DocumentHighlight>("document_highlight"),
    highlightComments: valuesOf<HighlightComment>("highlight_comment"),
    savedViews: valuesOf<SavedView>("saved_view"),
    workspaceTags: valuesOf<WorkspaceTagMeta>("workspace_tag"),
    preferences: valuesOf<PulledPreferencesEntry>("user_preferences"),
    attachments: valuesOf<AttachmentRecord>("attachment_meta"),
  };
}
