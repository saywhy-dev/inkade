import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { DocumentId, DocumentRecord } from "@inkade/core";
import {
  compareOfflineQueuedMutations,
  MemoryOfflineCacheBackend,
  type OfflineCacheBackend,
  type OfflineQueuedMutation,
} from "./offline-queue.ts";

interface InkadeOfflineDbSchema extends DBSchema {
  documents: {
    key: DocumentId;
    value: DocumentRecord;
  };
  mutations: {
    key: string;
    value: OfflineQueuedMutation;
  };
}

/** Browser IndexedDB-backed `OfflineCacheBackend` (excluded from `@inkade/sdk/offline`). */
export class IndexedDbOfflineCacheBackend implements OfflineCacheBackend {
  private dbPromise: Promise<IDBPDatabase<InkadeOfflineDbSchema>> | null = null;

  constructor(private readonly dbName = "inkade-offline-cache") {}

  private openDb(): Promise<IDBPDatabase<InkadeOfflineDbSchema>> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = openDB<InkadeOfflineDbSchema>(this.dbName, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("documents")) {
          db.createObjectStore("documents", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("mutations")) {
          db.createObjectStore("mutations", { keyPath: "id" });
        }
      },
    });
    return this.dbPromise;
  }

  async getDocument(documentId: DocumentId): Promise<DocumentRecord | null> {
    const db = await this.openDb();
    return (await db.get("documents", documentId)) ?? null;
  }

  async putDocument(document: DocumentRecord): Promise<void> {
    const db = await this.openDb();
    await db.put("documents", document);
  }

  async listDocuments(): Promise<readonly DocumentRecord[]> {
    const db = await this.openDb();
    return db.getAll("documents");
  }

  async deleteDocument(documentId: DocumentId): Promise<void> {
    const db = await this.openDb();
    await db.delete("documents", documentId);
  }

  async listMutations(): Promise<readonly OfflineQueuedMutation[]> {
    const db = await this.openDb();
    const res = await db.getAll("mutations");
    return res.sort(compareOfflineQueuedMutations);
  }

  async putMutation(mutation: OfflineQueuedMutation): Promise<void> {
    const db = await this.openDb();
    await db.put("mutations", mutation);
  }

  async deleteMutation(mutationId: string): Promise<void> {
    const db = await this.openDb();
    await db.delete("mutations", mutationId);
  }

  async clearMutations(): Promise<void> {
    const db = await this.openDb();
    await db.clear("mutations");
  }
}

export function createDefaultOfflineCacheBackend(dbName?: string): OfflineCacheBackend {
  if (typeof globalThis.indexedDB !== "undefined") {
    return new IndexedDbOfflineCacheBackend(dbName);
  }
  return new MemoryOfflineCacheBackend();
}
