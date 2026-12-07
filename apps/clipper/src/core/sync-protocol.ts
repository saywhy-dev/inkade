import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  isPrefixedId,
  markdownToPlainText,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type AttachmentId,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushResponse,
} from "@inkade/core";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { derivePartitionKey, utf8ByteLength } from "@inkade/sync-engine";
import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "../shared/storage/area.ts";

export interface ClipperQueuedSyncMeta {
  readonly clientId: string;
  readonly clientSeq: number;
  readonly mutationId: string;
  readonly entityId: string;
  readonly documentId?: DocumentId | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly partitionKey: string;
  readonly dailyDate?: string | undefined;
  readonly dailyNodeMutationId?: string | undefined;
  readonly baseVersion?: number | undefined;
}

interface PersistedSyncClientState {
  readonly clientId: string;
  readonly nextSeq: number;
}

const SYNC_CLIENT_STATE_KEY = `${CLIPPER_OFFLINE_QUEUE_KEY}:sync-client`;
const textEncoder = new TextEncoder();

let syncClientChain: Promise<void> = Promise.resolve();
let memoryFallbackClientState: PersistedSyncClientState | null = null;
const attemptedSyncMetaByError = new WeakMap<object, Partial<ClipperQueuedSyncMeta>>();

export function createClipperDocumentId(): DocumentId {
  return createClientDeterministicId(ID_PREFIXES.document);
}

export function createClipperAttachmentId(): AttachmentId {
  return createClientDeterministicId(ID_PREFIXES.attachment);
}

export function createClipperOutlineNodeId(): OutlineNodeId {
  return createClientDeterministicId(ID_PREFIXES.outlineNode);
}

export function createClipperHighlightId() {
  return createClientDeterministicId(ID_PREFIXES.highlight);
}

export function createClipperMutationId(): string {
  return `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(ID_PREFIXES.event.length + 1)}`;
}

export function createClipperClientId(): string {
  return `cli_${createClientDeterministicId(ID_PREFIXES.event).slice(ID_PREFIXES.event.length + 1)}`;
}

export function buildDeterministicAttachmentDownloadUrl(attachmentId: AttachmentId): string {
  return `/api/v1/attachments/${attachmentId}/download`;
}

export function hasSyncPushSupport(client: InkadeClient | null | undefined): boolean {
  return typeof client?.sync?.push === "function";
}

export function hasSyncBlobChunkSupport(client: InkadeClient | null | undefined): boolean {
  return typeof client?.sync?.uploadBlobChunk === "function";
}

function parseSyncClientState(raw: unknown): PersistedSyncClientState | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.clientId !== "string" || !raw.clientId.trim()) return null;
  if (typeof raw.nextSeq !== "number" || !Number.isInteger(raw.nextSeq) || raw.nextSeq < 1) {
    return null;
  }
  return {
    clientId: raw.clientId.trim(),
    nextSeq: raw.nextSeq,
  };
}

function withSyncClientLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = syncClientChain.then(operation, operation);
  syncClientChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Returns Clipper's persistent sync `clientId` and allocates a monotonically increasing `clientSeq`.
 * Uses `shared/storage/area.ts` when extension or localStorage storage exists and falls back to
 * an in-memory sequence in headless unit test environments.
 */
export function allocateClipperSyncIdentity(preferredClientId?: string): Promise<{
  readonly clientId: string;
  readonly clientSeq: number;
}> {
  return withSyncClientLock(async () => {
    const area = getLocalOnlyArea();
    const canPersist = area !== null || typeof globalThis.localStorage !== "undefined";
    const stored = canPersist
      ? await readStored(area, SYNC_CLIENT_STATE_KEY, parseSyncClientState)
      : memoryFallbackClientState;

    const clientId =
      preferredClientId?.trim() || stored?.clientId || createClipperClientId();
    const clientSeq = stored?.nextSeq ?? 1;
    const nextState: PersistedSyncClientState = {
      clientId,
      nextSeq: clientSeq + 1,
    };

    memoryFallbackClientState = nextState;
    if (canPersist) {
      try {
        await writeStored(area, SYNC_CLIENT_STATE_KEY, nextState);
      } catch {
        /* Best-effort client sequence persistence; never fail caller on storage quota */
      }
    }
    return { clientId, clientSeq };
  });
}

export async function getClipperSyncClientId(): Promise<string> {
  return withSyncClientLock(async () => {
    const area = getLocalOnlyArea();
    const canPersist = area !== null || typeof globalThis.localStorage !== "undefined";
    const stored = canPersist
      ? await readStored(area, SYNC_CLIENT_STATE_KEY, parseSyncClientState)
      : memoryFallbackClientState;
    if (stored) {
      return stored.clientId;
    }
    const created: PersistedSyncClientState = {
      clientId: createClipperClientId(),
      nextSeq: 1,
    };
    memoryFallbackClientState = created;
    if (canPersist) {
      try {
        await writeStored(area, SYNC_CLIENT_STATE_KEY, created);
      } catch {
        /* Best-effort clientId persistence */
      }
    }
    return created.clientId;
  });
}

export function recordAttemptedSyncMeta(
  error: unknown,
  meta: Partial<ClipperQueuedSyncMeta>,
): void {
  if (typeof error === "object" && error !== null) {
    attemptedSyncMetaByError.set(error, meta);
  }
}

export function consumeAttemptedSyncMeta(
  error: unknown,
): Partial<ClipperQueuedSyncMeta> | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const found = attemptedSyncMetaByError.get(error);
  if (found) {
    attemptedSyncMetaByError.delete(error);
  }
  return found;
}

export function mapSyncPushErrorCodeToStatus(errorCode: string | undefined): number {
  switch (errorCode) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "VALIDATION_ERROR":
    case "PROTOCOL_VERSION_MISMATCH":
      return 400;
    case "CONFLICT":
      return 409;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "BLOB_NOT_FOUND":
      return 503;
    default:
      return 500;
  }
}

export function toClipperApiErrorFromPushResult(
  result: SyncPushMutationResult,
): InkadeApiError {
  if (result.status === "conflict") {
    return new InkadeApiError(
      409,
      "VERSION_CONFLICT",
      result.conflict?.reason ?? "Document version conflict during sync push",
      result.conflict ? { conflict: result.conflict } : undefined,
    );
  }
  const code = result.errorCode ?? "INTERNAL_ERROR";
  const status = mapSyncPushErrorCodeToStatus(result.errorCode);
  return new InkadeApiError(
    status,
    code,
    result.errorMessage ?? `Sync mutation rejected (${code})`,
  );
}

async function uploadOversizeMarkdownChunks(
  client: InkadeClient,
  sha256: string,
  rawBytes: Uint8Array,
): Promise<void> {
  if (!hasSyncBlobChunkSupport(client)) {
    throw new InkadeApiError(
      413,
      "PAYLOAD_TOO_LARGE",
      "Sync client does not support chunked blob upload for >400KB payloads",
    );
  }
  const totalChunks = Math.max(1, Math.ceil(rawBytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES));
  for (let index = 0; index < totalChunks; index += 1) {
    const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
    const end = Math.min(rawBytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES);
    const chunk = rawBytes.subarray(start, end);
    await client.sync.uploadBlobChunk(sha256, index, totalChunks, chunk);
  }
}

/**
 * Splits `>400KB` document markdown payloads into `<=384KB` `/api/v1/sync/blobs/:sha256/chunks/:index`
 * uploads before pushing the lightweight `contentBlobSha256` reference in `/api/v1/sync/push`.
 */
export async function prepareSyncOpWithBlobChunking(
  client: InkadeClient,
  op: SyncMutationOp,
  uploadedBlobShas?: Set<string>,
): Promise<SyncMutationOp> {
  if (op.kind === "document.create") {
    const markdown = op.input.contentMarkdown ?? "";
    if (utf8ByteLength(markdown) <= SYNC_OVERSIZE_ENTITY_BYTES) {
      return op;
    }
    const rawBytes = textEncoder.encode(markdown);
    const sha256 = sha256Hex(rawBytes);
    if (!uploadedBlobShas?.has(sha256)) {
      await uploadOversizeMarkdownChunks(client, sha256, rawBytes);
      uploadedBlobShas?.add(sha256);
    }
    return {
      ...op,
      contentBlobSha256: sha256,
      input: {
        ...op.input,
        contentMarkdown: "",
      },
    };
  }

  if (op.kind === "document.update_content" && op.contentMarkdown !== undefined) {
    if (utf8ByteLength(op.contentMarkdown) <= SYNC_OVERSIZE_ENTITY_BYTES) {
      return op;
    }
    const rawBytes = textEncoder.encode(op.contentMarkdown);
    const sha256 = op.contentSha256 || sha256Hex(rawBytes);
    if (!uploadedBlobShas?.has(sha256)) {
      await uploadOversizeMarkdownChunks(client, sha256, rawBytes);
      uploadedBlobShas?.add(sha256);
    }
    return {
      kind: "document.update_content",
      entityId: op.entityId,
      baseVersion: op.baseVersion,
      contentBlobSha256: sha256,
      contentSha256: sha256,
      ...(op.referencedAttachmentIds !== undefined
        ? { referencedAttachmentIds: op.referencedAttachmentIds }
        : {}),
    };
  }

  return op;
}

export function buildClipperSyncEnvelope(params: {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly createdAt?: string | undefined;
  readonly dependsOn?: readonly string[] | undefined;
  readonly op: SyncMutationOp;
}): SyncMutationEnvelope {
  return {
    mutationId: params.mutationId,
    clientId: params.clientId,
    clientSeq: params.clientSeq,
    partitionKey: derivePartitionKey(params.op),
    ...(params.dependsOn && params.dependsOn.length > 0 ? { dependsOn: params.dependsOn } : {}),
    createdAt: params.createdAt ?? new Date().toISOString(),
    op: params.op,
  };
}

export interface PushSingleMutationResult {
  readonly response: SyncPushResponse;
  readonly result: SyncPushMutationResult;
  readonly envelope: SyncMutationEnvelope;
}

export async function pushSingleSyncMutation(
  client: InkadeClient,
  params: {
    readonly op: SyncMutationOp;
    readonly mutationId?: string | undefined;
    readonly clientId?: string | undefined;
    readonly clientSeq?: number | undefined;
    readonly createdAt?: string | undefined;
    readonly metaForRetry?: Partial<ClipperQueuedSyncMeta> | undefined;
  },
): Promise<PushSingleMutationResult> {
  const identity =
    params.clientId !== undefined && params.clientSeq !== undefined
      ? { clientId: params.clientId, clientSeq: params.clientSeq }
      : await allocateClipperSyncIdentity(params.clientId);
  const mutationId = params.mutationId ?? createClipperMutationId();
  const partitionKey = derivePartitionKey(params.op);
  const retryMeta: Partial<ClipperQueuedSyncMeta> = {
    clientId: identity.clientId,
    clientSeq: identity.clientSeq,
    mutationId,
    partitionKey,
    ...(params.metaForRetry ?? {}),
  };

  try {
    const wireOp = await prepareSyncOpWithBlobChunking(client, params.op);
    const envelope = buildClipperSyncEnvelope({
      mutationId,
      clientId: identity.clientId,
      clientSeq: identity.clientSeq,
      createdAt: params.createdAt,
      op: wireOp,
    });
    const response = await client.sync.push({
      clientId: identity.clientId,
      protocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      mutations: [envelope],
    });
    const result = response.results.find((r) => r.mutationId === mutationId) ?? response.results[0];
    if (!result) {
      throw new InkadeApiError(500, "INTERNAL_ERROR", "Missing mutation result from /api/v1/sync/push");
    }
    if (result.status === "conflict" || result.status === "rejected") {
      throw toClipperApiErrorFromPushResult(result);
    }
    return { response, result, envelope };
  } catch (err) {
    recordAttemptedSyncMeta(err, retryMeta);
    throw err;
  }
}

export function isDocumentRecord(value: unknown): value is DocumentRecord {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.spaceId === "string" &&
    typeof value.kind === "string" &&
    typeof value.title === "string" &&
    typeof value.version === "number"
  );
}

export async function resolveDocumentFromSyncResult(
  client: InkadeClient,
  result: SyncPushMutationResult,
  fallbackDocumentId: DocumentId,
): Promise<DocumentRecord> {
  if (isDocumentRecord(result.entity)) {
    return result.entity;
  }
  const candidateId =
    result.canonicalDocumentId ??
    (result.canonicalEntityId && isPrefixedId(ID_PREFIXES.document, result.canonicalEntityId)
      ? asDocumentId(result.canonicalEntityId)
      : fallbackDocumentId);
  return client.documents.get(candidateId);
}

export function resolveDailyNodeFromSyncResult(
  result: SyncPushMutationResult,
  params: {
    readonly nodeId: OutlineNodeId;
    readonly date: string;
    readonly contentMarkdown: string;
  },
): OutlineNode {
  const entityDocId =
    isPlainRecord(result.entity) &&
    typeof result.entity.id === "string" &&
    isPrefixedId(ID_PREFIXES.document, result.entity.id)
      ? asDocumentId(result.entity.id)
      : undefined;
  const canonicalDocId =
    result.canonicalDocumentId ??
    (result.canonicalEntityId && isPrefixedId(ID_PREFIXES.document, result.canonicalEntityId)
      ? asDocumentId(result.canonicalEntityId)
      : undefined);
  const documentId = canonicalDocId ?? entityDocId ?? asDocumentId(`doc_daily_${params.date}`);
  const nowIso = new Date().toISOString();

  return {
    id: params.nodeId,
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: params.contentMarkdown,
    contentText: markdownToPlainText(params.contentMarkdown),
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
}
