import type {
  DocumentId,
  DocumentKind,
  DocumentRecord,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import {
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  MemoryOfflineCacheBackend,
  type FlushOfflineQueueOptions,
  type FlushOfflineQueueResult,
  type OfflineCacheBackend,
  type OfflineMutationGateway,
  type OfflineMutationPayload,
  type OfflineQueuedMutation,
} from "./offline-queue.ts";

export interface SyncAdapter {
  readonly kind: "sse-optimistic" | "yjs-indexeddb";
  connect(workspaceId: WorkspaceId): Promise<void>;
  disconnect(): Promise<void>;
}

/**
 * Pure runtime-agnostic offline document cache & mutation queue adapter (zero DOM / Yjs / IDB).
 */
export class InkadeOfflineSyncAdapter implements SyncAdapter {
  readonly kind = "yjs-indexeddb" as const;
  private workspaceId: WorkspaceId | null = null;
  private mutationSeq = 0;

  constructor(private readonly backend: OfflineCacheBackend = new MemoryOfflineCacheBackend()) {}

  connect(workspaceId: WorkspaceId): Promise<void> {
    this.workspaceId = workspaceId;
    return Promise.resolve();
  }

  disconnect(): Promise<void> {
    this.workspaceId = null;
    return Promise.resolve();
  }

  get connectedWorkspaceId(): WorkspaceId | null {
    return this.workspaceId;
  }

  async cacheDocument(doc: DocumentRecord): Promise<void> {
    await this.backend.putDocument(doc);
  }

  async cacheDocuments(docs: readonly DocumentRecord[]): Promise<void> {
    for (const doc of docs) {
      await this.backend.putDocument(doc);
    }
  }

  getCachedDocument(documentId: DocumentId): Promise<DocumentRecord | null> {
    return this.backend.getDocument(documentId);
  }

  async listCachedDocuments(filter?: {
    readonly workspaceId?: WorkspaceId | undefined;
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
  }): Promise<readonly DocumentRecord[]> {
    const docs = await this.backend.listDocuments();
    return docs.filter((doc) => {
      if (filter?.workspaceId && doc.workspaceId !== filter.workspaceId) return false;
      if (filter?.spaceId && doc.spaceId !== filter.spaceId) return false;
      if (filter?.kind && doc.kind !== filter.kind) return false;
      return true;
    });
  }

  removeCachedDocument(documentId: DocumentId): Promise<void> {
    return this.backend.deleteDocument(documentId);
  }

  enqueueMutation(payload: OfflineMutationPayload): Promise<OfflineQueuedMutation> {
    return enqueueOfflineMutationWithCache(
      this.backend,
      payload,
      `mut_${Date.now()}_${String(++this.mutationSeq).padStart(6, "0")}`,
    );
  }

  listQueuedMutations(): Promise<readonly OfflineQueuedMutation[]> {
    return this.backend.listMutations();
  }

  clearQueuedMutations(): Promise<void> {
    return this.backend.clearMutations();
  }

  flushOfflineQueue(
    client: OfflineMutationGateway,
    options?: FlushOfflineQueueOptions,
  ): Promise<FlushOfflineQueueResult> {
    return flushOfflineMutationQueue(this.backend, client, options);
  }
}
