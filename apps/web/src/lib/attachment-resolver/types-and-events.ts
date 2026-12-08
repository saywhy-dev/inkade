import {
  asAttachmentId,
  isPrefixedId,
  type AttachmentId,
  type DocumentId,
} from "@inkade/core";
import type { FetchLike } from "@inkade/sdk";
import type { AttachmentResolver, LocalOutboxStore } from "@inkade/sync-engine";

export type AttachmentReadyListener = (attachmentId: AttachmentId) => void;

export interface CreateInkadeAttachmentResolverOptions {
  readonly outboxStore?: LocalOutboxStore | null | undefined;
  readonly getBaseUrl?: (() => string) | undefined;
  readonly getBearerToken?: (() => string | undefined) | undefined;
  readonly getSidecarSecret?: (() => string | null) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly createObjectUrl?: ((blob: Blob) => string) | undefined;
  readonly revokeObjectUrl?: ((url: string) => void) | undefined;
  readonly subscribeAttachmentReady?:
    | ((listener: AttachmentReadyListener) => () => void)
    | undefined;
}

export interface InkadeAttachmentResolver extends AttachmentResolver {
  subscribeReady(listener: AttachmentReadyListener): () => void;
}

export interface StageOfflineImageAttachmentInput {
  readonly documentId: DocumentId | null;
  readonly file: {
    readonly name: string;
    readonly type: string;
    arrayBuffer(): Promise<ArrayBuffer>;
  };
}

export interface StageOfflineImageAttachmentResult {
  readonly attachmentId: AttachmentId;
  readonly url: string;
  readonly filename: string;
  readonly sha256: string;
}

export type ResolvedAttachmentState =
  | { readonly status: "idle"; readonly url: null }
  | { readonly status: "loading"; readonly url: null }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "uploading"; readonly url: null }
  | { readonly status: "unavailable"; readonly url: null; readonly reason: string };

export interface CachedBlobEntry {
  readonly attachmentId: AttachmentId;
  readonly url: string;
  refCount: number;
  revoked: boolean;
}

export type LoadedOutcome =
  | { readonly status: "ready"; readonly blob: Blob }
  | { readonly status: "cached"; readonly entry: CachedBlobEntry }
  | { readonly status: "uploading" }
  | { readonly status: "unavailable"; readonly reason: string };

export interface InFlightTask {
  readonly promise: Promise<LoadedOutcome>;
  readonly controller: AbortController;
  readonly isSettled: () => boolean;
  waiters: number;
}

export interface AttachmentFetchDeps {
  readonly outboxStore: LocalOutboxStore | null;
  readonly activeCache: Map<AttachmentId, CachedBlobEntry>;
  readonly getBaseUrl: () => string;
  readonly getBearerToken: () => string | undefined;
  readonly getSidecarSecret: () => string | null;
  readonly fetchFn: FetchLike;
}

export interface ResolverState {
  readonly activeCache: Map<AttachmentId, CachedBlobEntry>;
  readonly liveEntries: Set<CachedBlobEntry>;
  readonly inFlight: Map<AttachmentId, InFlightTask>;
  readonly idEpochs: Map<AttachmentId, number>;
  readonly fetchDeps: AttachmentFetchDeps;
  readonly createObjectUrl: (blob: Blob) => string;
  readonly revokeObjectUrl: (url: string) => void;
  globalEpoch: number;
  disposed: boolean;
}

const attachmentMetaReadyListeners = new Set<AttachmentReadyListener>();

/** Subscribes to `attachment_meta` readiness events for hot-reloading `"uploading"` attachments. */
export function subscribeAttachmentMetaReady(listener: AttachmentReadyListener): () => void {
  attachmentMetaReadyListeners.add(listener);
  return () => {
    attachmentMetaReadyListeners.delete(listener);
  };
}

/** Broadcasts that `attachmentId` metadata/bytes are ready on the server (e.g. Sync Pull `attachment_meta put`). */
export function notifyAttachmentMetaReady(attachmentId: AttachmentId): void {
  for (const listener of [...attachmentMetaReadyListeners]) listener(attachmentId);
}

export function attachmentErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const ATTACHMENT_DOWNLOAD_RE = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download(?:[?#]|$)/;

/** Extracts canonical `att_<id>` from an Inkade attachment download URL, or returns `null`. */
export function extractAttachmentIdFromDownloadUrl(
  rawUrl: string | null | undefined,
): AttachmentId | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return null;
  const match = ATTACHMENT_DOWNLOAD_RE.exec(trimmed);
  const candidate = match?.[1];
  if (!candidate || !isPrefixedId("att", candidate)) return null;
  return asAttachmentId(candidate);
}
