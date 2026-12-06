import {
  ID_PREFIXES,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  asAttachmentId,
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asSpacePropertySchemaId,
  asTemplateId,
  asWorkspaceId,
  createClientDeterministicId,
  isSystemSpaceId,
  isValidOrderKey,
  sha256Hex,
  type AttachmentId,
  type AttachmentRecord,
  type CreateDocumentHighlightInput,
  type CreateDocumentInput,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type CreateSpaceInput,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type DocumentTemplate,
  type HighlightComment,
  type OutlineNode,
  type OutlineNodeId,
  type PropertyFieldDefinition,
  type SavedView,
  type SavedViewFilter,
  type Space,
  type SpacePropertySchema,
  type SyncBlobChunkUploadResult,
  type SyncEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type UserPreferences,
  type Workspace,
  type WorkspaceId,
} from "@inkade/core";

export type LocalToRemoteMigrationMode = "blank_remote" | "merge_existing";

export type MigrationProgressPhase =
  | "pulling_local"
  | "inspecting_remote"
  | "remapping"
  | "uploading_blobs"
  | "pushing_entities"
  | "migrating_attachments"
  | "complete";

export interface MigrationProgressEvent {
  readonly phase: MigrationProgressPhase;
  readonly done: number;
  readonly total: number;
  readonly currentItem?: string | undefined;
}

export interface MigrationClientLike {
  readonly sync: {
    pull(input: SyncPullRequest): Promise<SyncPullResponse>;
    push(input: SyncPushRequest): Promise<SyncPushResponse>;
    uploadBlobChunk(
      sha256: string,
      chunkIndex: number,
      totalChunks: number,
      bytes: Uint8Array,
    ): Promise<SyncBlobChunkUploadResult>;
    getOversizeEntity(
      entityType: SyncEntityType,
      entityId: string,
    ): Promise<{
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly contentSha256: string;
      readonly data: unknown;
    }>;
  };
  readonly attachments: {
    download(attachmentId: AttachmentId): Promise<Uint8Array>;
    upload(input: {
      readonly id?: AttachmentId | undefined;
      readonly sha256?: string | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly data: Uint8Array;
      readonly extractedText?: string | undefined;
    }): Promise<{
      readonly attachment: AttachmentRecord;
      readonly downloadUrl: string;
    }>;
  };
  readonly auth?: {
    whoami(): Promise<{
      readonly workspaceId: WorkspaceId;
      readonly principalKind: "token" | "user";
      readonly tokenId: string | null;
      readonly userId: string | null;
    }>;
  } | undefined;
}

export interface MigrationCheckpoint {
  readonly mode: LocalToRemoteMigrationMode;
  readonly clientId: string;
  readonly targetWorkspaceId: WorkspaceId | null;
  readonly idMapEntries: readonly (readonly [string, string])[];
  readonly redirectedDocumentEntries: readonly (readonly [string, string])[];
  readonly completedBlobSha256s: readonly string[];
  readonly completedMutationIds: readonly string[];
  readonly completedAttachmentIds: readonly string[];
  readonly skippedAttachmentIds: readonly string[];
  readonly nextClientSeq: number;
}

export interface MigratedEntitiesBreakdown {
  readonly spaces: number;
  readonly propertySchemas: number;
  readonly templates: number;
  readonly documents: number;
  readonly outlineNodes: number;
  readonly highlights: number;
  readonly highlightComments: number;
  readonly savedViews: number;
  readonly preferences: number;
}

export interface MigrateLocalToRemoteInput {
  readonly mode: LocalToRemoteMigrationMode;
  readonly localClient: MigrationClientLike;
  readonly remoteClient: MigrationClientLike;
  readonly targetWorkspaceId?: WorkspaceId | undefined;
  readonly checkpoint?: Partial<MigrationCheckpoint> | undefined;
  readonly clientId?: string | undefined;
  readonly onProgress?: ((event: MigrationProgressEvent) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface MigrateLocalToRemoteResult {
  readonly mode: LocalToRemoteMigrationMode;
  readonly targetWorkspaceId: WorkspaceId;
  readonly remappedIdsCount: number;
  readonly migratedEntities: number;
  readonly migratedEntitiesByType: MigratedEntitiesBreakdown;
  readonly uploadedAttachments: number;
  readonly skippedAttachments: number;
  readonly warnings: readonly string[];
  readonly checkpoint: MigrationCheckpoint;
  readonly idMap: ReadonlyMap<string, string>;
}

export type MigrationErrorCode =
  | "REMOTE_WORKSPACE_NOT_EMPTY"
  | "SYNC_PULL_CURSOR_STALL"
  | "SYNC_MUTATION_REJECTED"
  | "MIGRATION_STEP_FAILED";

export class LocalToRemoteMigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly checkpoint: MigrationCheckpoint;

  constructor(
    code: MigrationErrorCode,
    message: string,
    checkpoint: MigrationCheckpoint,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "LocalToRemoteMigrationError";
    this.code = code;
    this.checkpoint = checkpoint;
  }
}

interface PulledPreferencesEntry {
  readonly principalKey: string;
  readonly preferences: UserPreferences;
  readonly updatedAt: string;
}

interface PulledWorkspaceBundle {
  readonly workspace: Workspace | null;
  readonly spaces: readonly Space[];
  readonly spacePropertySchemas: readonly SpacePropertySchema[];
  readonly templates: readonly DocumentTemplate[];
  readonly documents: readonly DocumentRecord[];
  readonly outlineNodes: readonly OutlineNode[];
  readonly highlights: readonly DocumentHighlight[];
  readonly highlightComments: readonly HighlightComment[];
  readonly savedViews: readonly SavedView[];
  readonly preferences: readonly PulledPreferencesEntry[];
  readonly attachments: readonly AttachmentRecord[];
}

interface MutableMigrationState {
  readonly mode: LocalToRemoteMigrationMode;
  readonly clientId: string;
  targetWorkspaceId: WorkspaceId | null;
  readonly idMap: Map<string, string>;
  readonly redirectedDocuments: Map<string, string>;
  readonly completedBlobSha256s: Set<string>;
  readonly completedMutationIds: Set<string>;
  readonly completedAttachmentIds: Set<string>;
  readonly skippedAttachmentIds: Set<string>;
  nextClientSeq: number;
}

const SAFE_PUSH_BATCH_BYTES = Math.min(SYNC_MAX_BATCH_BYTES, 440 * 1024);
const TEXT_ENCODER = new TextEncoder();
const ATTACHMENT_URL_PATTERN = /(\/api\/v1\/attachments\/)(att_[A-Za-z0-9_-]+)/g;

function createSnapshotCheckpoint(state: MutableMigrationState): MigrationCheckpoint {
  return {
    mode: state.mode,
    clientId: state.clientId,
    targetWorkspaceId: state.targetWorkspaceId,
    idMapEntries: Array.from(state.idMap.entries()),
    redirectedDocumentEntries: Array.from(state.redirectedDocuments.entries()),
    completedBlobSha256s: Array.from(state.completedBlobSha256s),
    completedMutationIds: Array.from(state.completedMutationIds),
    completedAttachmentIds: Array.from(state.completedAttachmentIds),
    skippedAttachmentIds: Array.from(state.skippedAttachmentIds),
    nextClientSeq: state.nextClientSeq,
  };
}

function asMutableState(input: MigrateLocalToRemoteInput): MutableMigrationState {
  const cp = input.checkpoint;
  return {
    mode: input.mode,
    clientId: cp?.clientId ?? input.clientId ?? `mig_${createClientDeterministicId(ID_PREFIXES.sandbox).slice(4)}`,
    targetWorkspaceId: input.targetWorkspaceId ?? cp?.targetWorkspaceId ?? null,
    idMap: new Map(cp?.idMapEntries ?? []),
    redirectedDocuments: new Map(cp?.redirectedDocumentEntries ?? []),
    completedBlobSha256s: new Set(cp?.completedBlobSha256s ?? []),
    completedMutationIds: new Set(cp?.completedMutationIds ?? []),
    completedAttachmentIds: new Set(cp?.completedAttachmentIds ?? []),
    skippedAttachmentIds: new Set(cp?.skippedAttachmentIds ?? []),
    nextClientSeq: cp?.nextClientSeq ?? 1,
  };
}

function emitProgress(
  onProgress: MigrateLocalToRemoteInput["onProgress"],
  event: MigrationProgressEvent,
): void {
  onProgress?.(event);
}

function isUserVisibleRemoteDocument(doc: DocumentRecord): boolean {
  if (doc.trashedAt !== null) return false;
  if (doc.visibility === "system_hidden") return false;
  if (isSystemSpaceId(doc.spaceId)) return false;
  return true;
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  return value.startsWith("http://") || value.startsWith("https://");
}

function rewriteAttachmentUrlsInText(
  text: string,
  idMap: ReadonlyMap<string, string>,
): string {
  if (!text || idMap.size === 0) return text;
  return text.replace(ATTACHMENT_URL_PATTERN, (_full, prefix: string, attId: string) => {
    const mapped = idMap.get(attId) ?? attId;
    return `${prefix}${mapped}`;
  });
}

function extractReferencedAttachmentIds(
  text: string,
  validAttachmentIds: ReadonlySet<string>,
): AttachmentId[] {
  if (!text) return [];
  const found = new Set<AttachmentId>();
  for (const match of text.matchAll(ATTACHMENT_URL_PATTERN)) {
    const rawId = match[2];
    if (rawId && validAttachmentIds.has(rawId)) {
      found.add(asAttachmentId(rawId));
    }
  }
  return Array.from(found);
}

async function pullBootstrapBundle(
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
    preferences: valuesOf<PulledPreferencesEntry>("user_preferences"),
    attachments: valuesOf<AttachmentRecord>("attachment_meta"),
  };
}

function allocateNonCollidingId<P extends (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES]>(
  prefix: P,
  usedIds: Set<string>,
): string {
  for (;;) {
    const candidate = createClientDeterministicId(prefix);
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

function resolveUniqueSpaceSlug(desiredSlug: string, usedSlugs: Set<string>): string {
  const base = desiredSlug.trim() || "space";
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-imported-${suffix}`;
    if (!usedSlugs.has(candidate)) {
      usedSlugs.add(candidate);
      return candidate;
    }
  }
  const fallback = `${base}-${Date.now()}`;
  usedSlugs.add(fallback);
  return fallback;
}

function topologicallySortSpaces(spaces: readonly Space[]): Space[] {
  const byId = new Map<string, Space>();
  for (const space of spaces) {
    byId.set(space.id, space);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: Space[] = [];

  const visit = (space: Space): void => {
    if (visited.has(space.id) || visiting.has(space.id)) return;
    visiting.add(space.id);
    if (space.parentId) {
      const parent = byId.get(space.parentId);
      if (parent) {
        visit(parent);
      }
    }
    visiting.delete(space.id);
    visited.add(space.id);
    sorted.push(space);
  };

  for (const space of spaces) {
    visit(space);
  }
  return sorted;
}

function topologicallySortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  const byId = new Map<string, OutlineNode>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: OutlineNode[] = [];

  const visit = (node: OutlineNode): void => {
    if (visited.has(node.id) || visiting.has(node.id)) return;
    visiting.add(node.id);
    if (node.parentNodeId) {
      const parent = byId.get(node.parentNodeId);
      if (parent) {
        visit(parent);
      }
    }
    if (node.mirrorOfNodeId) {
      const mirrorTarget = byId.get(node.mirrorOfNodeId);
      if (mirrorTarget) {
        visit(mirrorTarget);
      }
    }
    visiting.delete(node.id);
    visited.add(node.id);
    sorted.push(node);
  };

  for (const node of nodes) {
    visit(node);
  }
  return sorted;
}

function mapSavedViewFilter(
  filter: SavedViewFilter,
  idMap: ReadonlyMap<string, string>,
): SavedViewFilter {
  const remappedSpaceId = filter.spaceId
    ? asSpaceId(idMap.get(filter.spaceId) ?? filter.spaceId)
    : undefined;
  const remappedTaskFilter = filter.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.spaceId !== undefined
          ? { spaceId: asSpaceId(idMap.get(filter.taskFilter.spaceId) ?? filter.taskFilter.spaceId) }
          : {}),
      }
    : undefined;
  return {
    ...filter,
    ...(remappedSpaceId !== undefined ? { spaceId: remappedSpaceId } : {}),
    ...(remappedTaskFilter !== undefined ? { taskFilter: remappedTaskFilter } : {}),
  };
}

function mapSchemaFields(fields: readonly PropertyFieldDefinition[]): readonly PropertyFieldDefinition[] {
  return fields.map((field) => ({ ...field }));
}

async function resolveTargetWorkspaceId(
  input: MigrateLocalToRemoteInput,
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
): Promise<WorkspaceId> {
  if (state.targetWorkspaceId) {
    return state.targetWorkspaceId;
  }
  if (remoteBundle.workspace?.id) {
    state.targetWorkspaceId = remoteBundle.workspace.id;
    return remoteBundle.workspace.id;
  }
  if (input.remoteClient.auth) {
    const whoami = await input.remoteClient.auth.whoami();
    state.targetWorkspaceId = whoami.workspaceId;
    return whoami.workspaceId;
  }
  const fallback = localBundle.workspace?.id ?? asWorkspaceId("ws_migrated");
  state.targetWorkspaceId = fallback;
  return fallback;
}

async function resolveRemotePrincipalKey(
  client: MigrationClientLike,
  fallbackKey: string,
): Promise<string> {
  if (!client.auth) return fallbackKey;
  const whoami = await client.auth.whoami();
  if (whoami.principalKind === "user" && whoami.userId) {
    return `user:${whoami.userId}`;
  }
  if (whoami.tokenId) {
    return `token:${whoami.tokenId}`;
  }
  return fallbackKey;
}

function buildMergeCollisionIdMap(
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
  warnings: string[],
): {
  readonly spaceSlugByLocalId: Map<string, string>;
  readonly skipSpaceIds: Set<string>;
  readonly skipCreateDocumentIds: Set<string>;
} {
  const usedRemoteIds = new Set<string>();
  const registerRemoteIds = (items: readonly { readonly id: string }[]): void => {
    for (const item of items) {
      usedRemoteIds.add(item.id);
    }
  };
  registerRemoteIds(remoteBundle.spaces);
  registerRemoteIds(remoteBundle.spacePropertySchemas);
  registerRemoteIds(remoteBundle.templates);
  registerRemoteIds(remoteBundle.documents);
  registerRemoteIds(remoteBundle.outlineNodes);
  registerRemoteIds(remoteBundle.highlights);
  registerRemoteIds(remoteBundle.highlightComments);
  registerRemoteIds(remoteBundle.savedViews);
  registerRemoteIds(remoteBundle.attachments);

  const usedRemoteSpaceSlugs = new Set<string>(remoteBundle.spaces.map((s) => s.slug));
  const remoteSystemSpace = remoteBundle.spaces.find((s) => isSystemSpaceId(s.id));
  const remoteDailyByDate = new Map<string, DocumentRecord>();
  let remoteTasksInbox: DocumentRecord | null = null;

  for (const remoteDoc of remoteBundle.documents) {
    if (remoteDoc.trashedAt !== null) continue;
    if (remoteDoc.dailyDate) {
      remoteDailyByDate.set(remoteDoc.dailyDate, remoteDoc);
    }
    if (remoteDoc.visibility === "tasks_inbox") {
      remoteTasksInbox = remoteDoc;
    }
  }

  const spaceSlugByLocalId = new Map<string, string>();
  const skipSpaceIds = new Set<string>();
  const skipCreateDocumentIds = new Set<string>();

  const allocateIfColliding = <P extends (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES]>(
    oldId: string,
    prefix: P,
  ): string => {
    const existing = state.idMap.get(oldId);
    if (existing) {
      usedRemoteIds.add(existing);
      return existing;
    }
    if (usedRemoteIds.has(oldId)) {
      const freshId = allocateNonCollidingId(prefix, usedRemoteIds);
      state.idMap.set(oldId, freshId);
      return freshId;
    }
    usedRemoteIds.add(oldId);
    return oldId;
  };

  for (const space of localBundle.spaces) {
    if (isSystemSpaceId(space.id) && remoteSystemSpace) {
      if (space.id !== remoteSystemSpace.id) {
        state.idMap.set(space.id, remoteSystemSpace.id);
      }
      skipSpaceIds.add(space.id);
      spaceSlugByLocalId.set(space.id, remoteSystemSpace.slug);
      continue;
    }
    allocateIfColliding(space.id, ID_PREFIXES.space);
    spaceSlugByLocalId.set(space.id, resolveUniqueSpaceSlug(space.slug, usedRemoteSpaceSlugs));
  }

  for (const schema of localBundle.spacePropertySchemas) {
    allocateIfColliding(schema.id, ID_PREFIXES.spacePropertySchema);
  }
  for (const tpl of localBundle.templates) {
    allocateIfColliding(tpl.id, ID_PREFIXES.template);
  }

  for (const doc of localBundle.documents) {
    if (doc.trashedAt !== null) continue;
    const remoteDaily = doc.dailyDate ? remoteDailyByDate.get(doc.dailyDate) : undefined;
    const remoteSingleton =
      remoteDaily ?? (doc.visibility === "tasks_inbox" ? remoteTasksInbox ?? undefined : undefined);

    if (remoteSingleton) {
      state.redirectedDocuments.set(doc.id, remoteSingleton.id);
      if (doc.id !== remoteSingleton.id) {
        state.idMap.set(doc.id, remoteSingleton.id);
      }
      skipCreateDocumentIds.add(doc.id);
      warnings.push(
        `Colliding singleton document "${doc.title || doc.dailyDate || doc.id}" merged into existing remote document ${remoteSingleton.id}.`,
      );
      continue;
    }
    allocateIfColliding(doc.id, ID_PREFIXES.document);
  }

  for (const node of localBundle.outlineNodes) {
    if (node.deletedAt !== null) continue;
    allocateIfColliding(node.id, ID_PREFIXES.outlineNode);
  }
  for (const hl of localBundle.highlights) {
    allocateIfColliding(hl.id, ID_PREFIXES.highlight);
  }
  for (const comment of localBundle.highlightComments) {
    allocateIfColliding(comment.id, ID_PREFIXES.highlightComment);
  }
  for (const view of localBundle.savedViews) {
    allocateIfColliding(view.id, ID_PREFIXES.savedView);
  }
  for (const att of localBundle.attachments) {
    allocateIfColliding(att.id, ID_PREFIXES.attachment);
  }

  return {
    spaceSlugByLocalId,
    skipSpaceIds,
    skipCreateDocumentIds,
  };
}

function estimateEnvelopeBytes(envelope: SyncMutationEnvelope): number {
  return TEXT_ENCODER.encode(JSON.stringify(envelope)).byteLength;
}

async function pushTierEnvelopes(
  tierName: string,
  envelopes: readonly SyncMutationEnvelope[],
  remoteClient: MigrationClientLike,
  state: MutableMigrationState,
  onAfterEnvelopeApplied?: (envelope: SyncMutationEnvelope, result: SyncPushMutationResult) => void,
): Promise<number> {
  const pending = envelopes.filter((env) => !state.completedMutationIds.has(env.mutationId));
  if (pending.length === 0) {
    return 0;
  }

  let appliedCount = 0;
  let index = 0;
  while (index < pending.length) {
    const batch: SyncMutationEnvelope[] = [];
    let batchBytes = 128;

    while (index < pending.length && batch.length < SYNC_MAX_PUSH_BATCH_SIZE) {
      const nextEnv = pending[index];
      if (!nextEnv) break;
      const envBytes = estimateEnvelopeBytes(nextEnv);
      if (batch.length > 0 && batchBytes + envBytes > SAFE_PUSH_BATCH_BYTES) {
        break;
      }
      batch.push(nextEnv);
      batchBytes += envBytes + 2;
      index += 1;
    }

    let response: SyncPushResponse;
    try {
      response = await remoteClient.sync.push({
        clientId: state.clientId,
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mutations: batch,
      });
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed pushing tier "${tierName}": ${error instanceof Error ? error.message : String(error)}`,
        createSnapshotCheckpoint(state),
        error,
      );
    }

    const resultById = new Map<string, SyncPushMutationResult>();
    for (const res of response.results) {
      resultById.set(res.mutationId, res);
    }

    for (const sentEnv of batch) {
      const res = resultById.get(sentEnv.mutationId);
      if (res && (res.status === "rejected" || res.status === "conflict")) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${sentEnv.op.kind}) failed with status "${res.status}": ${
            res.errorMessage ?? res.errorCode ?? "unknown sync error"
          }`,
          createSnapshotCheckpoint(state),
        );
      }
      if (res) {
        onAfterEnvelopeApplied?.(sentEnv, res);
      }
      state.completedMutationIds.add(sentEnv.mutationId);
      appliedCount += 1;
    }
  }

  return appliedCount;
}

function makeEnvelope(
  state: MutableMigrationState,
  mutationId: string,
  partitionKey: string,
  nowIso: string,
  op: SyncMutationOp,
): SyncMutationEnvelope {
  const clientSeq = state.nextClientSeq;
  state.nextClientSeq += 1;
  return {
    mutationId,
    clientId: state.clientId,
    clientSeq,
    partitionKey,
    createdAt: nowIso,
    op,
  };
}

function groupConsecutiveNodesByDoc(
  sortedNodes: readonly OutlineNode[],
): Array<{ readonly documentId: DocumentId; readonly nodes: readonly OutlineNode[] }> {
  const groups: Array<{ documentId: DocumentId; nodes: OutlineNode[] }> = [];
  for (const node of sortedNodes) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup.documentId === node.documentId && lastGroup.nodes.length < 100) {
      lastGroup.nodes.push(node);
    } else {
      groups.push({ documentId: node.documentId, nodes: [node] });
    }
  }
  return groups;
}

function toOutlineBatchCreateOp(
  node: OutlineNode,
  mappedNodeId: OutlineNodeId,
  mappedParentId: OutlineNodeId | null,
  mappedMirrorId: OutlineNodeId | null,
  idMap: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  return {
    op: "create",
    id: mappedNodeId,
    parentNodeId: mappedParentId,
    contentMarkdown: rewriteAttachmentUrlsInText(node.contentMarkdown, idMap),
    ...(node.noteMarkdown
      ? { noteMarkdown: rewriteAttachmentUrlsInText(node.noteMarkdown, idMap) }
      : {}),
    ...(node.checked !== null ? { checked: node.checked } : {}),
    collapsed: node.collapsed,
    ...(isValidOrderKey(node.orderKey)
      ? { explicitOrderKey: node.orderKey, orderKey: node.orderKey }
      : {}),
    ...(node.priority !== null && node.priority !== undefined ? { priority: node.priority } : {}),
    ...(node.scheduledDate !== null && node.scheduledDate !== undefined
      ? { scheduledDate: node.scheduledDate }
      : {}),
    ...(node.scheduledSlot !== null && node.scheduledSlot !== undefined
      ? { scheduledSlot: node.scheduledSlot }
      : {}),
    ...(node.scheduledStartMin !== null && node.scheduledStartMin !== undefined
      ? { scheduledStartMin: node.scheduledStartMin }
      : {}),
    ...(node.dueDate !== null && node.dueDate !== undefined ? { dueDate: node.dueDate } : {}),
    ...(node.durationMin !== null && node.durationMin !== undefined
      ? { durationMin: node.durationMin }
      : {}),
    ...(node.recurrenceRule !== null && node.recurrenceRule !== undefined
      ? { recurrenceRule: node.recurrenceRule }
      : {}),
    ...(mappedMirrorId !== null ? { mirrorOfNodeId: mappedMirrorId } : {}),
  };
}

/**
 * Executes a resumable, causally-ordered Mode C Local -> Remote migration from a Desktop local
 * sidecar client into either a blank remote workspace (`blank_remote`) or an existing remote
 * workspace (`merge_existing`) with full workspace/entity/reference ID remapping.
 */
export async function migrateLocalToRemote(
  input: MigrateLocalToRemoteInput,
): Promise<MigrateLocalToRemoteResult> {
  const state = asMutableState(input);
  const nowIso = (input.nowIso ?? (() => new Date().toISOString()))();
  const warnings: string[] = [];
  const isResuming =
    state.completedMutationIds.size > 0 ||
    state.completedAttachmentIds.size > 0 ||
    state.completedBlobSha256s.size > 0;

  emitProgress(input.onProgress, {
    phase: "pulling_local",
    done: 0,
    total: 1,
  });
  const localBundle = await pullBootstrapBundle(input.localClient, state.clientId, state);
  emitProgress(input.onProgress, {
    phase: "pulling_local",
    done: 1,
    total: 1,
  });

  emitProgress(input.onProgress, {
    phase: "inspecting_remote",
    done: 0,
    total: 1,
  });
  const remoteBundle = await pullBootstrapBundle(input.remoteClient, state.clientId, state);
  const targetWorkspaceId = await resolveTargetWorkspaceId(input, localBundle, remoteBundle, state);
  emitProgress(input.onProgress, {
    phase: "inspecting_remote",
    done: 1,
    total: 1,
  });

  if (input.mode === "blank_remote" && !isResuming) {
    const existingRemoteUserDocs = remoteBundle.documents.filter(isUserVisibleRemoteDocument);
    if (existingRemoteUserDocs.length > 0) {
      throw new LocalToRemoteMigrationError(
        "REMOTE_WORKSPACE_NOT_EMPTY",
        `Target remote workspace ${targetWorkspaceId} already contains ${existingRemoteUserDocs.length} user document(s). Select "merge_existing" mode instead of "blank_remote".`,
        createSnapshotCheckpoint(state),
      );
    }
  }

  emitProgress(input.onProgress, {
    phase: "remapping",
    done: 0,
    total: 1,
  });

  let spaceSlugByLocalId = new Map<string, string>();
  let skipSpaceIds = new Set<string>();
  let skipCreateDocumentIds = new Set<string>();

  if (input.mode === "merge_existing") {
    const mergePlan = buildMergeCollisionIdMap(localBundle, remoteBundle, state, warnings);
    spaceSlugByLocalId = mergePlan.spaceSlugByLocalId;
    skipSpaceIds = mergePlan.skipSpaceIds;
    skipCreateDocumentIds = mergePlan.skipCreateDocumentIds;
  } else {
    const remoteSystemSpace = remoteBundle.spaces.find((s) => isSystemSpaceId(s.id));
    for (const space of localBundle.spaces) {
      spaceSlugByLocalId.set(space.id, space.slug);
      if (isSystemSpaceId(space.id) && remoteSystemSpace) {
        if (space.id !== remoteSystemSpace.id) {
          state.idMap.set(space.id, remoteSystemSpace.id);
        }
        skipSpaceIds.add(space.id);
      }
    }
  }

  emitProgress(input.onProgress, {
    phase: "remapping",
    done: 1,
    total: 1,
  });

  const activeLocalDocs = localBundle.documents.filter((doc) => doc.trashedAt === null);
  const activeLocalDocIdSet = new Set<string>(activeLocalDocs.map((doc) => doc.id));
  const mapId = (rawId: string): string => state.idMap.get(rawId) ?? rawId;

  const docBlobShaByLocalId = new Map<string, string>();
  const docContentByLocalId = new Map<string, string>();
  const oversizeDocs: Array<{ readonly localId: string; readonly bytes: Uint8Array; readonly sha256: string; readonly title: string }> = [];

  for (const doc of activeLocalDocs) {
    if (skipCreateDocumentIds.has(doc.id)) continue;
    const rewrittenContent = rewriteAttachmentUrlsInText(doc.contentMarkdown, state.idMap);
    docContentByLocalId.set(doc.id, rewrittenContent);
    const bytes = TEXT_ENCODER.encode(rewrittenContent);
    if (bytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
      const contentSha = sha256Hex(bytes);
      docBlobShaByLocalId.set(doc.id, contentSha);
      oversizeDocs.push({
        localId: doc.id,
        bytes,
        sha256: contentSha,
        title: doc.title || doc.id,
      });
    }
  }

  if (oversizeDocs.length > 0) {
    const totalChunks = oversizeDocs.reduce(
      (sum, item) => sum + Math.max(1, Math.ceil(item.bytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES)),
      0,
    );
    let uploadedChunks = 0;

    for (const docBlob of oversizeDocs) {
      const chunkCount = Math.max(1, Math.ceil(docBlob.bytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES));
      if (state.completedBlobSha256s.has(docBlob.sha256)) {
        uploadedChunks += chunkCount;
        emitProgress(input.onProgress, {
          phase: "uploading_blobs",
          done: uploadedChunks,
          total: totalChunks,
          currentItem: docBlob.title,
        });
        continue;
      }

      try {
        for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
          const start = chunkIndex * SYNC_BLOB_CHUNK_MAX_BYTES;
          const end = Math.min(docBlob.bytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES);
          await input.remoteClient.sync.uploadBlobChunk(
            docBlob.sha256,
            chunkIndex,
            chunkCount,
            docBlob.bytes.subarray(start, end),
          );
          uploadedChunks += 1;
          emitProgress(input.onProgress, {
            phase: "uploading_blobs",
            done: uploadedChunks,
            total: totalChunks,
            currentItem: docBlob.title,
          });
        }
        state.completedBlobSha256s.add(docBlob.sha256);
      } catch (error) {
        throw new LocalToRemoteMigrationError(
          "MIGRATION_STEP_FAILED",
          `Failed uploading chunked markdown blob for "${docBlob.title}": ${
            error instanceof Error ? error.message : String(error)
          }`,
          createSnapshotCheckpoint(state),
          error,
        );
      }
    }
  }

  const validMappedAttachmentIdSet = new Set<string>(
    localBundle.attachments.map((att) => mapId(att.id)),
  );
  const totalEntityTiers = 9;
  let completedEntityTiers = 0;
  const advanceEntityTierProgress = (label: string): void => {
    completedEntityTiers += 1;
    emitProgress(input.onProgress, {
      phase: "pushing_entities",
      done: completedEntityTiers,
      total: totalEntityTiers,
      currentItem: label,
    });
  };

  // Tier 1: space
  const sortedSpaces = topologicallySortSpaces(localBundle.spaces).filter(
    (space) => !skipSpaceIds.has(space.id),
  );
  const spaceEnvelopes: SyncMutationEnvelope[] = [];
  for (const space of sortedSpaces) {
    const mappedSpaceId = asSpaceId(mapId(space.id));
    const mappedParentId = space.parentId ? asSpaceId(mapId(space.parentId)) : null;
    const spaceInput: CreateSpaceInput = {
      name: space.name,
      slug: spaceSlugByLocalId.get(space.id) ?? space.slug,
      parentId: mappedParentId,
      ...(space.icon !== undefined ? { icon: space.icon } : {}),
      ...(space.color !== undefined ? { color: space.color } : {}),
      ...(space.defaultKind !== undefined ? { defaultKind: space.defaultKind } : {}),
      sortOrder: space.sortOrder,
    };
    spaceEnvelopes.push(
      makeEnvelope(state, `mig_spc_upsert_${mappedSpaceId}`, `space:${mappedSpaceId}`, nowIso, {
        kind: "space.upsert",
        entityId: mappedSpaceId,
        input: spaceInput,
      }),
    );
    if (space.archivedAt !== null) {
      spaceEnvelopes.push(
        makeEnvelope(state, `mig_spc_arch_${mappedSpaceId}`, `space:${mappedSpaceId}`, nowIso, {
          kind: "space.archive",
          entityId: mappedSpaceId,
          archived: true,
        }),
      );
    }
  }
  const migratedSpaces = await pushTierEnvelopes("space", spaceEnvelopes, input.remoteClient, state);
  advanceEntityTierProgress("space");

  // Tier 2: space_property_schema (space-bound immediately; template-bound after document_template)
  const spaceBoundSchemas = localBundle.spacePropertySchemas.filter((s) => s.templateId === null);
  const templateBoundSchemas = localBundle.spacePropertySchemas.filter((s) => s.templateId !== null);
  const buildSchemaEnvelope = (schema: SpacePropertySchema): SyncMutationEnvelope => {
    const mappedSchemaId = asSpacePropertySchemaId(mapId(schema.id));
    return makeEnvelope(
      state,
      `mig_sps_${mappedSchemaId}`,
      `schema:${mappedSchemaId}`,
      nowIso,
      {
        kind: "space_property_schema.upsert",
        entityId: mappedSchemaId,
        ...(schema.spaceId !== null ? { spaceId: asSpaceId(mapId(schema.spaceId)) } : {}),
        ...(schema.templateId !== null ? { templateId: asTemplateId(mapId(schema.templateId)) } : {}),
        fields: mapSchemaFields(schema.fields),
      },
    );
  };
  let migratedPropertySchemas = await pushTierEnvelopes(
    "space_property_schema",
    spaceBoundSchemas.map(buildSchemaEnvelope),
    input.remoteClient,
    state,
  );
  advanceEntityTierProgress("space_property_schema");

  // Tier 3: document_template
  const templateEnvelopes = localBundle.templates.map((tpl) => {
    const mappedTemplateId = asTemplateId(mapId(tpl.id));
    const tplInput: CreateDocumentTemplateInput = {
      name: tpl.name,
      kind: tpl.kind,
      description: tpl.description,
      contentMarkdown: rewriteAttachmentUrlsInText(tpl.contentMarkdown, state.idMap),
      isDefaultDaily: tpl.isDefaultDaily,
    };
    return makeEnvelope(
      state,
      `mig_tpl_${mappedTemplateId}`,
      `tpl:${mappedTemplateId}`,
      nowIso,
      {
        kind: "document_template.upsert",
        entityId: mappedTemplateId,
        input: tplInput,
      },
    );
  });
  const migratedTemplates = await pushTierEnvelopes(
    "document_template",
    templateEnvelopes,
    input.remoteClient,
    state,
  );
  if (templateBoundSchemas.length > 0) {
    migratedPropertySchemas += await pushTierEnvelopes(
      "space_property_schema_template",
      templateBoundSchemas.map(buildSchemaEnvelope),
      input.remoteClient,
      state,
    );
  }
  advanceEntityTierProgress("document_template");

  // Tier 4: document
  const docVersionByMappedDocId = new Map<string, number>();
  const documentEnvelopes: SyncMutationEnvelope[] = [];
  const docLocalIdByMutationId = new Map<string, string>();

  for (const doc of activeLocalDocs) {
    const mappedDocId = asDocumentId(mapId(doc.id));
    docVersionByMappedDocId.set(mappedDocId, Math.max(1, doc.version));

    if (skipCreateDocumentIds.has(doc.id)) {
      continue;
    }

    const mappedSpaceId = asSpaceId(mapId(doc.spaceId));
    const contentMarkdown = docContentByLocalId.get(doc.id) ?? "";
    const contentBlobSha256 = docBlobShaByLocalId.get(doc.id);
    const referencedAttachmentIds = extractReferencedAttachmentIds(
      contentMarkdown,
      validMappedAttachmentIdSet,
    );
    const docInput: CreateDocumentInput = {
      spaceId: mappedSpaceId,
      kind: doc.kind,
      title: doc.title,
      ...(doc.slug.trim() ? { slug: doc.slug } : {}),
      ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
      contentMarkdown: contentBlobSha256 ? "" : contentMarkdown,
      tags: [...doc.tags],
      ...(isHttpUrl(doc.sourceUrl) ? { sourceUrl: doc.sourceUrl } : {}),
      ...(doc.sourceMeta !== undefined ? { sourceMeta: doc.sourceMeta } : {}),
      ...(doc.properties !== undefined ? { properties: doc.properties } : {}),
      pinned: doc.pinned,
    };

    const createMutId = `mig_doc_create_${mappedDocId}`;
    docLocalIdByMutationId.set(createMutId, doc.id);
    documentEnvelopes.push(
      makeEnvelope(state, createMutId, `doc:${mappedDocId}`, nowIso, {
        kind: "document.create",
        entityId: mappedDocId,
        ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
        ...(doc.visibility === "tasks_inbox" ? { singletonKind: "tasks_inbox" as const } : {}),
        ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
        ...(contentBlobSha256 ? { contentBlobSha256 } : {}),
        input: docInput,
      }),
    );

    if (
      doc.triage &&
      (doc.triage.archived ||
        doc.triage.markedUnread ||
        doc.triage.snoozedUntil !== null ||
        (doc.triage.noteMarkdown !== undefined && doc.triage.noteMarkdown !== null))
    ) {
      documentEnvelopes.push(
        makeEnvelope(state, `mig_doc_triage_${mappedDocId}`, `doc:${mappedDocId}`, nowIso, {
          kind: "document.patch_meta",
          entityId: mappedDocId,
          patch: {
            triagePatch: {
              archived: doc.triage.archived,
              markedUnread: doc.triage.markedUnread,
              snoozedUntil: doc.triage.snoozedUntil,
              ...(doc.triage.noteMarkdown !== undefined
                ? { noteMarkdown: doc.triage.noteMarkdown }
                : {}),
            },
          },
        }),
      );
    }
  }

  const migratedDocuments = await pushTierEnvelopes(
    "document",
    documentEnvelopes,
    input.remoteClient,
    state,
    (env, result) => {
      if (result.status === "redirected" && result.canonicalDocumentId) {
        const localDocId = docLocalIdByMutationId.get(env.mutationId);
        if (localDocId && result.canonicalDocumentId !== localDocId) {
          state.idMap.set(localDocId, result.canonicalDocumentId);
          state.redirectedDocuments.set(localDocId, result.canonicalDocumentId);
          warnings.push(
            `Document ${localDocId} was redirected by server singleton rule to ${result.canonicalDocumentId}.`,
          );
        }
      }
    },
  );
  advanceEntityTierProgress("document");

  // Tier 5: outline_node
  const activeNodes = localBundle.outlineNodes.filter(
    (node) => node.deletedAt === null && activeLocalDocIdSet.has(node.documentId),
  );
  const activeNodeIdSet = new Set<string>(activeNodes.map((n) => n.id));
  const sortedNodes = topologicallySortOutlineNodes(activeNodes);
  const remappedNodes: OutlineNode[] = sortedNodes.map((node) => ({
    ...node,
    documentId: asDocumentId(mapId(node.documentId)),
  }));
  const nodeBatches = groupConsecutiveNodesByDoc(remappedNodes);
  const outlineEnvelopes = nodeBatches.map((group, batchIdx) => {
    const operations = group.nodes.map((node) => {
      const mappedNodeId = asOutlineNodeId(mapId(node.id));
      const mappedParentId =
        node.parentNodeId && activeNodeIdSet.has(node.parentNodeId)
          ? asOutlineNodeId(mapId(node.parentNodeId))
          : null;
      const mappedMirrorId =
        node.mirrorOfNodeId && activeNodeIdSet.has(node.mirrorOfNodeId)
          ? asOutlineNodeId(mapId(node.mirrorOfNodeId))
          : null;
      return toOutlineBatchCreateOp(
        node,
        mappedNodeId,
        mappedParentId,
        mappedMirrorId,
        state.idMap,
      );
    });
    const firstNodeId = operations[0]?.op === "create" ? operations[0].id : undefined;
    return makeEnvelope(
      state,
      `mig_outline_${group.documentId}_${firstNodeId ?? batchIdx}`,
      `doc:${group.documentId}`,
      nowIso,
      {
        kind: "outline.batch",
        entityId: group.documentId,
        operations,
      },
    );
  });
  await pushTierEnvelopes("outline_node", outlineEnvelopes, input.remoteClient, state);
  const migratedOutlineNodes = activeNodes.length;
  advanceEntityTierProgress("outline_node");

  // Tier 6: document_highlight
  const activeHighlights = localBundle.highlights.filter((h) => activeLocalDocIdSet.has(h.documentId));
  const activeHighlightIdSet = new Set<string>(activeHighlights.map((h) => h.id));
  const highlightEnvelopes: SyncMutationEnvelope[] = [];
  for (const hl of activeHighlights) {
    const mappedHlId = asHighlightId(mapId(hl.id));
    const mappedDocId = asDocumentId(mapId(hl.documentId));
    const hlInput: CreateDocumentHighlightInput = {
      quote: hl.quote,
      prefixContext: hl.prefixContext,
      suffixContext: hl.suffixContext,
      color: hl.color,
      noteMarkdown: rewriteAttachmentUrlsInText(hl.noteMarkdown, state.idMap),
    };
    highlightEnvelopes.push(
      makeEnvelope(state, `mig_hl_${mappedHlId}`, `doc:${mappedDocId}`, nowIso, {
        kind: "highlight.create",
        entityId: mappedHlId,
        documentId: mappedDocId,
        baseDocVersion: docVersionByMappedDocId.get(mappedDocId) ?? 1,
        input: hlInput,
      }),
    );
    if (hl.status === "resolved") {
      highlightEnvelopes.push(
        makeEnvelope(state, `mig_hl_res_${mappedHlId}`, `doc:${mappedDocId}`, nowIso, {
          kind: "highlight.patch",
          entityId: mappedHlId,
          documentId: mappedDocId,
          patch: {
            status: "resolved",
            ...(hl.resolvedAt !== null ? { resolvedAt: hl.resolvedAt } : {}),
            ...(hl.resolvedByType !== null ? { resolvedByType: hl.resolvedByType } : {}),
          },
        }),
      );
    }
  }
  await pushTierEnvelopes("document_highlight", highlightEnvelopes, input.remoteClient, state);
  const migratedHighlights = activeHighlights.length;
  advanceEntityTierProgress("document_highlight");

  // Tier 7: highlight_comment
  const activeComments = localBundle.highlightComments.filter(
    (c) => activeLocalDocIdSet.has(c.documentId) && activeHighlightIdSet.has(c.highlightId),
  );
  const commentEnvelopes = activeComments.map((comment) => {
    const mappedCommentId = asHighlightCommentId(mapId(comment.id));
    const mappedHlId = asHighlightId(mapId(comment.highlightId));
    const mappedDocId = asDocumentId(mapId(comment.documentId));
    return makeEnvelope(
      state,
      `mig_cmt_${mappedCommentId}`,
      `doc:${mappedDocId}`,
      nowIso,
      {
        kind: "highlight_comment.create",
        entityId: mappedCommentId,
        highlightId: mappedHlId,
        documentId: mappedDocId,
        bodyMarkdown: rewriteAttachmentUrlsInText(comment.bodyMarkdown, state.idMap),
      },
    );
  });
  const migratedHighlightComments = await pushTierEnvelopes(
    "highlight_comment",
    commentEnvelopes,
    input.remoteClient,
    state,
  );
  advanceEntityTierProgress("highlight_comment");

  // Tier 8: saved_view
  const viewEnvelopes = localBundle.savedViews.map((view) => {
    const mappedViewId = asSavedViewId(mapId(view.id));
    const viewInput: CreateSavedViewInput = {
      name: view.name,
      ...(view.icon !== undefined ? { icon: view.icon } : {}),
      ...(view.color !== undefined ? { color: view.color } : {}),
      filter: mapSavedViewFilter(view.filter, state.idMap),
      displayMode: view.displayMode,
      groupByField: view.groupByField,
      visibleColumns: view.visibleColumns ? [...view.visibleColumns] : null,
      columnWidths: view.columnWidths ? { ...view.columnWidths } : null,
      sortRules: view.sortRules ? [...view.sortRules] : null,
      sortOrder: view.sortOrder,
    };
    return makeEnvelope(
      state,
      `mig_view_${mappedViewId}`,
      `view:${mappedViewId}`,
      nowIso,
      {
        kind: "saved_view.upsert",
        entityId: mappedViewId,
        input: viewInput,
      },
    );
  });
  const migratedSavedViews = await pushTierEnvelopes(
    "saved_view",
    viewEnvelopes,
    input.remoteClient,
    state,
  );
  advanceEntityTierProgress("saved_view");

  // Tier 9: preferences
  let migratedPreferences = 0;
  if (localBundle.preferences.length > 0) {
    const latestPref = [...localBundle.preferences].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    )[0];
    if (latestPref) {
      const targetPrincipalKey = await resolveRemotePrincipalKey(
        input.remoteClient,
        latestPref.principalKey,
      );
      const prefEnvelopes = [
        makeEnvelope(state, `mig_pref_${targetPrincipalKey}`, `pref:${targetPrincipalKey}`, nowIso, {
          kind: "preferences.patch",
          entityId: targetPrincipalKey,
          patch: latestPref.preferences,
        }),
      ];
      migratedPreferences = await pushTierEnvelopes(
        "preferences",
        prefEnvelopes,
        input.remoteClient,
        state,
      );
    }
  }
  advanceEntityTierProgress("preferences");

  // Attachment transfer with resumable checkpoint state
  let uploadedAttachments = 0;
  let skippedAttachments = 0;
  const totalAttachments = localBundle.attachments.length;

  for (let idx = 0; idx < totalAttachments; idx += 1) {
    const att = localBundle.attachments[idx];
    if (!att) continue;
    const mappedAttachmentId = asAttachmentId(mapId(att.id));
    const mappedDocumentId = att.documentId ? asDocumentId(mapId(att.documentId)) : undefined;

    if (
      state.completedAttachmentIds.has(att.id) ||
      state.completedAttachmentIds.has(mappedAttachmentId)
    ) {
      skippedAttachments += 1;
      state.skippedAttachmentIds.add(att.id);
      emitProgress(input.onProgress, {
        phase: "migrating_attachments",
        done: idx + 1,
        total: totalAttachments,
        currentItem: att.filename,
      });
      continue;
    }

    try {
      const bytes = await input.localClient.attachments.download(asAttachmentId(att.id));
      const attachmentSha = att.sha256.trim() ? att.sha256 : sha256Hex(bytes);
      await input.remoteClient.attachments.upload({
        id: mappedAttachmentId,
        sha256: attachmentSha,
        ...(mappedDocumentId !== undefined ? { documentId: mappedDocumentId } : {}),
        filename: att.filename,
        ...(att.mimeType ? { mimeType: att.mimeType } : {}),
        data: bytes,
        ...(typeof att.extractedText === "string" ? { extractedText: att.extractedText } : {}),
      });
      state.completedAttachmentIds.add(att.id);
      uploadedAttachments += 1;
      emitProgress(input.onProgress, {
        phase: "migrating_attachments",
        done: idx + 1,
        total: totalAttachments,
        currentItem: att.filename,
      });
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed migrating attachment "${att.filename}" (${att.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(state),
        error,
      );
    }
  }

  emitProgress(input.onProgress, {
    phase: "complete",
    done: 1,
    total: 1,
  });

  const remappedIdsCount = Array.from(state.idMap.entries()).filter(
    ([oldId, newId]) => oldId !== newId,
  ).length;

  const migratedEntitiesByType: MigratedEntitiesBreakdown = {
    spaces: migratedSpaces,
    propertySchemas: migratedPropertySchemas,
    templates: migratedTemplates,
    documents: migratedDocuments,
    outlineNodes: migratedOutlineNodes,
    highlights: migratedHighlights,
    highlightComments: migratedHighlightComments,
    savedViews: migratedSavedViews,
    preferences: migratedPreferences,
  };
  const migratedEntities =
    migratedSpaces +
    migratedPropertySchemas +
    migratedTemplates +
    migratedDocuments +
    migratedOutlineNodes +
    migratedHighlights +
    migratedHighlightComments +
    migratedSavedViews +
    migratedPreferences;

  return {
    mode: input.mode,
    targetWorkspaceId,
    remappedIdsCount,
    migratedEntities,
    migratedEntitiesByType,
    uploadedAttachments,
    skippedAttachments,
    warnings,
    checkpoint: createSnapshotCheckpoint(state),
    idMap: new Map(state.idMap),
  };
}
