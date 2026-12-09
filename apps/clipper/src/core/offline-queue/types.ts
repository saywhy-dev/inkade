import type {
  AttachmentId,
  DocumentId,
  SpaceId,
  SyncMutationEnvelope,
} from "@inkade/core";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import type { PreparedClipImage } from "../image-mirror.ts";
import type { ClipperOfflineActionKind } from "../offline-action-registry.ts";
import type { ClipperQueuedSyncMeta } from "../sync-protocol.ts";

export type EnqueueOfflineActionInput = {
  readonly [K in ClipperOfflineActionKind]: {
    readonly kind: K;
    readonly payload: Extract<ClipperOfflineQueueItem, { readonly kind: K }>["payload"];
  };
}[ClipperOfflineActionKind] & {
  readonly label: string;
  readonly error?: unknown;
  readonly syncMeta?: Partial<ClipperQueuedSyncMeta> | undefined;
};

export type ClipperQueuedSyncItem = ClipperOfflineQueueItem & {
  readonly syncMeta: ClipperQueuedSyncMeta;
  readonly mutationId: string;
  readonly entityId: string;
  readonly partitionKey: string;
  readonly clientId: string;
};

export interface PreparedSyncReplayEntry {
  readonly item: ClipperOfflineQueueItem;
  readonly syncMeta: ClipperQueuedSyncMeta;
  readonly primaryMutationId: string;
  readonly companionMutationIds: readonly string[];
  readonly envelopes: readonly SyncMutationEnvelope[];
  readonly docId?: DocumentId | undefined;
  readonly snapshotBytes?: Uint8Array | undefined;
  readonly snapshotSha256?: string | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly preparedImages: readonly PreparedClipImage[];
}

export interface ReplayPrepState {
  defaultSpaceId?: SpaceId | undefined;
  readonly createdByUrl: Map<string, { readonly documentId: DocumentId; readonly mutationId: string }>;
  readonly uploadedBlobShas: Set<string>;
}

export interface PushBatchOutcome {
  readonly synced: number;
  readonly remaining: ClipperOfflineQueueItem[];
  readonly lastError?: string | undefined;
  readonly stoppedOnRetryWait: boolean;
}

export const textEncoder = new TextEncoder();
