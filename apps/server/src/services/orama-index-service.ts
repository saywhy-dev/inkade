import {
  create,
  insertMultiple,
  removeMultiple,
  search,
  type Tokenizer,
  type WhereCondition,
} from "@orama/orama";
import {
  tokenizeForSearch,
  type DocumentChunkId,
  type DocumentChunkRecord,
  type DocumentId,
  type DocumentKind,
  type OutlineNodeId,
  type SemanticSearchMode,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";

export interface OramaChunkEntry {
  readonly chunk: DocumentChunkRecord;
  readonly title: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly tags: readonly string[];
  readonly vector: readonly number[];
}

export interface OramaChunkHit {
  readonly chunkId: DocumentChunkId;
  readonly docId: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly snippet: string;
  readonly contentText: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly score: number;
}

function createChunkOramaDb(dimensions: number) {
  const vectorType: `vector[${number}]` = `vector[${dimensions}]`;
  return create({
    schema: {
      chunkId: "string",
      docId: "enum",
      spaceId: "enum",
      kind: "enum",
      tags: "enum[]",
      title: "string",
      headingPath: "string",
      nodeId: "string",
      snippet: "string",
      contentText: "string",
      updatedAt: "string",
      embedding: vectorType,
    } as const,
    components: {
      tokenizer: createCjkTokenizer(),
    },
  });
}

type OramaChunkDb = ReturnType<typeof createChunkOramaDb>;
type OramaChunkSchema = OramaChunkDb["schema"];

interface OramaDocShape {
  readonly id: string;
  readonly chunkId: string;
  readonly docId: string;
  readonly spaceId: string;
  readonly kind: string;
  readonly tags: string[];
  readonly title: string;
  readonly headingPath: string;
  readonly nodeId: string;
  readonly snippet: string;
  readonly contentText: string;
  readonly updatedAt: string;
  readonly embedding: number[];
}

interface OramaBucket {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly db: OramaChunkDb;
  readonly docChunkIds: Map<string, string[]>;
  hydrated: boolean;
}

interface BufferedOramaWrite {
  readonly type: "upsert" | "remove";
  readonly docId: DocumentId;
  readonly entries?: readonly OramaChunkEntry[] | undefined;
}

interface OramaBucketSlot {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  liveBucket: OramaBucket | null;
  opTail: Promise<void>;
  rebuildTail: Promise<void>;
  readonly activeRebuildBuffers: Set<BufferedOramaWrite[]>;
  /** LRU stamp: a slot keeps every chunk text + vector resident until it goes cold. */
  lastUsedAt: number;
}

/** Bounded slot count: idle workspaces / superseded models are dropped instead of leaking memory. */
const MAX_ORAMA_SLOT_COUNT = 16;

function createCjkTokenizer(): Tokenizer {
  return {
    language: "english",
    normalizationCache: new Map<string, string>(),
    tokenize(raw: string): string[] {
      if (!raw || typeof raw !== "string") return [];
      const tokenized = tokenizeForSearch(raw);
      return tokenized ? tokenized.split(/\s+/).filter(Boolean) : [];
    },
  };
}

function toOramaDocShape(entry: OramaChunkEntry): OramaDocShape {
  return {
    id: entry.chunk.id,
    chunkId: entry.chunk.id,
    docId: entry.chunk.docId,
    spaceId: entry.spaceId,
    kind: entry.kind,
    tags: [...entry.tags],
    title: entry.title,
    headingPath: entry.chunk.headingPath ?? "",
    nodeId: entry.chunk.nodeId ?? "",
    snippet: entry.chunk.snippet,
    contentText: entry.chunk.contentText,
    updatedAt: entry.chunk.updatedAt,
    embedding: [...entry.vector],
  };
}

/**
 * Pure-TS `@orama/orama` hybrid BM25 + dense vector index partitioned by
 * `(workspaceId, modelKey, dimensions)`. Works cleanly on macOS/Linux/Windows
 * with zero native SQLite loadExtension requirements.
 */
export class OramaIndexService {
  private readonly slots = new Map<string, OramaBucketSlot>();

  private bucketKey(workspaceId: WorkspaceId, modelKey: string, dimensions: number): string {
    return `${workspaceId}::${modelKey}::${Math.max(1, Math.floor(dimensions))}`;
  }

  clearAll(): void {
    this.slots.clear();
  }

  private createEmptyBucket(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): OramaBucket {
    const dim = Math.max(1, Math.floor(dimensions));
    const db = createChunkOramaDb(dim);
    const key = this.bucketKey(workspaceId, modelKey, dim);
    return {
      key,
      workspaceId,
      modelKey,
      dimensions: dim,
      db,
      docChunkIds: new Map<string, string[]>(),
      hydrated: false,
    };
  }

  private getOrCreateSlot(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): OramaBucketSlot {
    const dim = Math.max(1, Math.floor(dimensions));
    const key = this.bucketKey(workspaceId, modelKey, dim);
    const existing = this.slots.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const slot: OramaBucketSlot = {
      key,
      workspaceId,
      modelKey,
      dimensions: dim,
      liveBucket: null,
      opTail: Promise.resolve(),
      rebuildTail: Promise.resolve(),
      activeRebuildBuffers: new Set<BufferedOramaWrite[]>(),
      lastUsedAt: Date.now(),
    };
    this.slots.set(key, slot);
    this.evictColdSlots(key);
    return slot;
  }

  /**
   * Drops the least-recently-used slots once the cap is exceeded. In-flight operations keep their
   * own slot reference, so eviction only releases the retained chunk text and vectors.
   */
  private evictColdSlots(protectedKey: string): void {
    while (this.slots.size > MAX_ORAMA_SLOT_COUNT) {
      let oldestKey: string | null = null;
      let oldestUsedAt = Number.POSITIVE_INFINITY;
      for (const [key, slot] of this.slots) {
        if (key === protectedKey) continue;
        if (slot.lastUsedAt < oldestUsedAt) {
          oldestUsedAt = slot.lastUsedAt;
          oldestKey = key;
        }
      }
      if (oldestKey === null) return;
      this.slots.delete(oldestKey);
    }
  }

  /** A hydrated bucket for a new model key supersedes every other model bucket of that workspace. */
  private evictSupersededModelSlots(workspaceId: WorkspaceId, modelKey: string): void {
    for (const [key, slot] of this.slots) {
      if (slot.workspaceId === workspaceId && slot.modelKey !== modelKey) {
        this.slots.delete(key);
      }
    }
  }

  private runOnSlotOpTail<T>(slot: OramaBucketSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.opTail.then(fn, fn);
    slot.opTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private runOnSlotRebuildTail<T>(slot: OramaBucketSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.rebuildTail.then(fn, fn);
    slot.rebuildTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async removeDocFromBucket(bucket: OramaBucket, docId: DocumentId): Promise<void> {
    const oldIds = bucket.docChunkIds.get(docId);
    if (oldIds && oldIds.length > 0) {
      await removeMultiple(bucket.db, oldIds);
      bucket.docChunkIds.delete(docId);
    }
  }

  private async applyUpsertToBucket(
    bucket: OramaBucket,
    docId: DocumentId,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    await this.removeDocFromBucket(bucket, docId);
    const valid = entries.filter((e) => e.vector.length === bucket.dimensions);
    if (valid.length > 0) {
      const docs = valid.map(toOramaDocShape);
      await insertMultiple(bucket.db, docs, 100);
      bucket.docChunkIds.set(
        docId,
        valid.map((e) => e.chunk.id),
      );
    }
  }

  isBucketHydrated(workspaceId: WorkspaceId, modelKey: string, dimensions: number): boolean {
    const key = this.bucketKey(workspaceId, modelKey, dimensions);
    return this.slots.get(key)?.liveBucket?.hydrated ?? false;
  }

  hasAnyHydratedForModel(workspaceId: WorkspaceId, modelKey: string): boolean {
    const prefix = `${workspaceId}::${modelKey}::`;
    for (const [key, slot] of this.slots) {
      if (key.startsWith(prefix) && slot.liveBucket?.hydrated) {
        return true;
      }
    }
    return false;
  }

  getActiveDimensionsForModel(workspaceId: WorkspaceId, modelKey: string): number | null {
    const prefix = `${workspaceId}::${modelKey}::`;
    for (const [key, slot] of this.slots) {
      if (key.startsWith(prefix) && slot.liveBucket?.hydrated) {
        return slot.dimensions;
      }
    }
    return null;
  }

  async replaceWorkspaceIndex(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    const slot = this.getOrCreateSlot(workspaceId, modelKey, dimensions);
    this.evictSupersededModelSlots(workspaceId, modelKey);
    await this.runOnSlotRebuildTail(slot, async () => {
      // Capture any concurrent upserts/removals arriving while the staging index hydrates off-line.
      const writeBuffer: BufferedOramaWrite[] = [];
      slot.activeRebuildBuffers.add(writeBuffer);
      try {
        const stagingBucket = this.createEmptyBucket(workspaceId, modelKey, slot.dimensions);
        const valid = entries.filter((e) => e.vector.length === stagingBucket.dimensions);
        if (valid.length > 0) {
          const docs: OramaDocShape[] = valid.map(toOramaDocShape);
          await insertMultiple(stagingBucket.db, docs, 250);
          for (const e of valid) {
            const list = stagingBucket.docChunkIds.get(e.chunk.docId);
            if (list) list.push(e.chunk.id);
            else stagingBucket.docChunkIds.set(e.chunk.docId, [e.chunk.id]);
          }
        }

        await this.runOnSlotOpTail(slot, async () => {
          while (writeBuffer.length > 0) {
            const batch = writeBuffer.splice(0, writeBuffer.length);
            for (const op of batch) {
              if (op.type === "remove") {
                await this.removeDocFromBucket(stagingBucket, op.docId);
              } else {
                await this.applyUpsertToBucket(stagingBucket, op.docId, op.entries ?? []);
              }
            }
          }
          stagingBucket.hydrated = true;
          slot.liveBucket = stagingBucket;
          slot.activeRebuildBuffers.delete(writeBuffer);
        });
      } finally {
        slot.activeRebuildBuffers.delete(writeBuffer);
      }
    });
  }

  async upsertDocumentEntries(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    docId: DocumentId,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    const dim = Math.max(1, Math.floor(dimensions));
    // Remove stale doc entries across any other dimension slots for this workspace+model
    const staleSlotTasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (
        slot.workspaceId === workspaceId &&
        slot.modelKey === modelKey &&
        slot.dimensions !== dim
      ) {
        staleSlotTasks.push(this.removeFromSlot(slot, docId));
      }
    }
    if (staleSlotTasks.length > 0) {
      await Promise.all(staleSlotTasks);
    }

    const slot = this.getOrCreateSlot(workspaceId, modelKey, dim);
    await this.runOnSlotOpTail(slot, async () => {
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "upsert", docId, entries });
      }
      const bucket =
        slot.liveBucket ??
        (slot.liveBucket = this.createEmptyBucket(workspaceId, modelKey, dim));
      await this.applyUpsertToBucket(bucket, docId, entries);
    });
  }

  private async removeFromSlot(slot: OramaBucketSlot, docId: DocumentId): Promise<void> {
    await this.runOnSlotOpTail(slot, async () => {
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "remove", docId });
      }
      if (slot.liveBucket) {
        await this.removeDocFromBucket(slot.liveBucket, docId);
      }
    });
  }

  async removeDocument(workspaceId: WorkspaceId, docId: DocumentId): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (slot.workspaceId === workspaceId) {
        tasks.push(this.removeFromSlot(slot, docId));
      }
    }
    await Promise.all(tasks);
  }

  async searchChunks(params: {
    readonly workspaceId: WorkspaceId;
    readonly modelKey: string;
    readonly dimensions: number;
    readonly mode: SemanticSearchMode;
    readonly queryText: string;
    readonly queryVector: readonly number[];
    readonly authorizedDocIds: readonly DocumentId[];
    readonly spaceIds?: readonly SpaceId[] | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly tag?: string | undefined;
    readonly limit: number;
  }): Promise<readonly OramaChunkHit[]> {
    if (params.authorizedDocIds.length === 0) {
      return [];
    }

    const slot = this.slots.get(
      this.bucketKey(params.workspaceId, params.modelKey, params.dimensions),
    );
    if (!slot) {
      return [];
    }
    slot.lastUsedAt = Date.now();

    return this.runOnSlotOpTail(slot, async () => {
      const bucket = slot.liveBucket;
      if (!bucket || bucket.docChunkIds.size === 0) {
        return [];
      }
      const where: WhereCondition<OramaChunkSchema> = {
        docId: { in: [...params.authorizedDocIds] },
        ...(params.spaceIds && params.spaceIds.length > 0
          ? { spaceId: { in: [...params.spaceIds] } }
          : {}),
        ...(params.kind ? { kind: { eq: params.kind } } : {}),
        ...(params.tag ? { tags: { containsAny: [params.tag] } } : {}),
      };

      const hasTokens = tokenizeForSearch(params.queryText).length > 0;
      const effectiveMode: SemanticSearchMode =
        params.mode === "hybrid" && !hasTokens ? "semantic" : params.mode;

      if (effectiveMode === "keyword" && !hasTokens) {
        return [];
      }

      const limit = Math.max(1, Math.min(params.limit, 100));
      let result;

      if (effectiveMode === "hybrid") {
        result = await search(bucket.db, {
          mode: "hybrid",
          term: params.queryText,
          vector: {
            value: [...params.queryVector],
            property: "embedding",
          },
          where,
          limit,
          similarity: 0.01,
          threshold: 0,
          hybridWeights: { text: 0.45, vector: 0.55 },
          boost: {
            title: 2,
            headingPath: 1.5,
          },
        });
      } else if (effectiveMode === "semantic") {
        result = await search(bucket.db, {
          mode: "vector",
          vector: {
            value: [...params.queryVector],
            property: "embedding",
          },
          where,
          limit,
          similarity: 0.01,
        });
      } else {
        result = await search(bucket.db, {
          mode: "fulltext",
          term: params.queryText,
          where,
          limit,
          threshold: 0,
          boost: {
            title: 2,
            headingPath: 1.5,
          },
        });
      }

      return result.hits.map((hit) => {
        const doc = hit.document as unknown as OramaDocShape;
        return {
          chunkId: doc.chunkId as DocumentChunkId,
          docId: doc.docId as DocumentId,
          spaceId: doc.spaceId as SpaceId,
          kind: doc.kind as DocumentKind,
          title: doc.title,
          headingPath: doc.headingPath || null,
          nodeId: (doc.nodeId || null) as OutlineNodeId | null,
          snippet: doc.snippet,
          contentText: doc.contentText,
          tags: Array.isArray(doc.tags) ? doc.tags : [],
          updatedAt: doc.updatedAt,
          score: hit.score,
        };
      });
    });
  }
}
