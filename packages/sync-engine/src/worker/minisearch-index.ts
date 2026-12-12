import MiniSearch, {
  type Options as MiniSearchOptions,
  type Query as MiniSearchQuery,
  type SearchResult,
} from "minisearch";
import { asDocumentId, asSpaceId, type DocumentId } from "@inkade/core/worker-safe";
import type {
  SyncSearchDocInput,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "../types/index.ts";
import { utf8Length } from "../core/utf8.ts";
import { parseSearchQueryChunks, tokenizeSyncText } from "./tokenizer.ts";

const DEFAULT_MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const DEFAULT_SEARCH_LIMIT = 20;
const MIN_CHUNK_BYTES = 4;
const LATIN_FUZZY_REGEX = /^[a-z0-9_-]{4,}$/i;

interface MiniSearchIndexedDocument {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly tagsText: string;
  readonly contentText: string;
  readonly updatedAt: string;
}

export interface MiniSearchSyncIndexOptions {
  readonly disableIntlSegmenter?: boolean | undefined;
}

export function createAbortError(message = "Search operation aborted"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function utf8ByteLength(text: string): number {
  return utf8Length(text);
}

/**
 * Splits a string into UTF-8 byte-bounded chunks without splitting surrogate pairs
 * or multi-byte UTF-8 sequences. Concatenating the output restores `input` identically.
 */
export function splitUtf8SafeStringChunks(
  input: string,
  maxChunkBytes = DEFAULT_MAX_CHUNK_BYTES,
): string[] {
  const safeMaxBytes = Math.floor(maxChunkBytes);
  if (!Number.isFinite(safeMaxBytes) || safeMaxBytes < MIN_CHUNK_BYTES) {
    throw new RangeError(`maxChunkBytes must be at least ${MIN_CHUNK_BYTES}, got ${maxChunkBytes}`);
  }
  if (input.length === 0) {
    return [""];
  }
  // Upper bound: every UTF-16 code unit encodes to at most 3 UTF-8 bytes
  // (surrogate pairs are 2 code units = 4 bytes = 2 bytes/unit).
  if (input.length * 3 <= safeMaxBytes) {
    return [input];
  }

  const chunks: string[] = [];
  let chunkStart = 0;
  let chunkBytes = 0;
  let i = 0;

  while (i < input.length) {
    const code = input.charCodeAt(i);
    let unitLength = 1;
    let charBytes: number;

    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        unitLength = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }

    if (chunkBytes + charBytes > safeMaxBytes && i > chunkStart) {
      chunks.push(input.slice(chunkStart, i));
      chunkStart = i;
      chunkBytes = 0;
    }

    chunkBytes += charBytes;
    i += unitLength;
  }

  if (chunkStart < input.length) {
    chunks.push(input.slice(chunkStart));
  }

  return chunks;
}

function toIndexedRecord(doc: SyncSearchDocInput): MiniSearchIndexedDocument {
  return {
    id: doc.id,
    spaceId: doc.spaceId,
    title: doc.title,
    tagsText: doc.tags.join(" "),
    contentText: doc.contentText,
    updatedAt: doc.updatedAt,
  };
}

function measureDocInputBytes(doc: SyncSearchDocInput): number {
  return (
    utf8ByteLength(doc.title) +
    utf8ByteLength(doc.tags.join(" ")) +
    utf8ByteLength(doc.contentText) +
    128
  );
}

function buildMiniSearchQuery(
  rawQuery: string,
  disableIntlSegmenter: boolean,
): MiniSearchQuery | null {
  const chunks = parseSearchQueryChunks(rawQuery, disableIntlSegmenter);
  if (chunks.length === 0) {
    return null;
  }

  const chunkQueries: MiniSearchQuery[] = [];
  for (const chunk of chunks) {
    if (chunk.kind === "code") {
      if (
        chunk.parts.length === 0 ||
        (chunk.parts.length === 1 && chunk.parts[0] === chunk.full)
      ) {
        chunkQueries.push(chunk.full);
      } else {
        chunkQueries.push({
          combineWith: "OR",
          queries: [
            chunk.full,
            {
              combineWith: "AND",
              queries: [...chunk.parts],
            },
          ],
        });
      }
      continue;
    }

    // CJK run: if a >=3 char word emitted [word, bigram1, bigram2...], allow either the
    // segmented word OR all its overlapping bigrams so title/fallback indexes match seamlessly.
    const cjkChars = Array.from(chunk.full);
    if (chunk.parts.length === 1) {
      const only = chunk.parts[0];
      if (only) chunkQueries.push(only);
    } else if (
      cjkChars.length >= 3 &&
      chunk.parts[0] === chunk.full &&
      chunk.parts.length > 1
    ) {
      chunkQueries.push({
        combineWith: "OR",
        queries: [
          chunk.full,
          {
            combineWith: "AND",
            queries: chunk.parts.slice(1),
          },
        ],
      });
    } else {
      chunkQueries.push({
        combineWith: "AND",
        queries: [...chunk.parts],
      });
    }
  }

  if (chunkQueries.length === 0) return null;
  if (chunkQueries.length === 1) {
    return chunkQueries[0] ?? null;
  }
  return {
    combineWith: "AND",
    queries: chunkQueries,
  };
}

function toSearchHit(result: SearchResult): SyncSearchHit {
  const spaceRaw = typeof result["spaceId"] === "string" ? result["spaceId"] : "";
  const updatedRaw = typeof result["updatedAt"] === "string" ? result["updatedAt"] : "";
  return {
    id: asDocumentId(String(result.id)),
    spaceId: asSpaceId(spaceRaw),
    updatedAt: updatedRaw,
    score: result.score,
    terms: result.terms,
  };
}

/**
 * In-memory (or Web Worker hosted) MiniSearch full-text index implementing `SyncSearchIndex`.
 * Never stores `title`, `tags`, or `contentText` inside `storeFields`, keeping 20k-doc RAM lean.
 */
export class MiniSearchSyncIndex implements SyncSearchIndex {
  private readonly disableIntlSegmenter: boolean;
  private miniSearch: MiniSearch<MiniSearchIndexedDocument>;
  private readonly docByteSizes = new Map<string, number>();
  private baseImportedBytes = 0;

  constructor(options?: MiniSearchSyncIndexOptions) {
    this.disableIntlSegmenter = options?.disableIntlSegmenter === true;
    this.miniSearch = new MiniSearch<MiniSearchIndexedDocument>(this.createOptions());
  }

  private createOptions(): MiniSearchOptions<MiniSearchIndexedDocument> {
    const disableIntlSegmenter = this.disableIntlSegmenter;
    return {
      fields: ["title", "tagsText", "contentText"],
      storeFields: ["id", "spaceId", "updatedAt"],
      tokenize: (text: string, fieldName?: string) =>
        tokenizeSyncText(text, {
          isTitleOrTag: fieldName === "title" || fieldName === "tagsText",
          disableIntlSegmenter,
        }),
      processTerm: (term: string) => (term.length > 0 ? term : false),
      searchOptions: {
        boost: { title: 3, tagsText: 2, contentText: 1 },
        prefix: true,
        combineWith: "AND",
        fuzzy: (term: string) => (LATIN_FUZZY_REGEX.test(term) ? 0.15 : false),
      },
    };
  }

  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void> {
    for (const doc of docs) {
      const record = toIndexedRecord(doc);
      if (this.miniSearch.has(doc.id)) {
        this.miniSearch.replace(record);
      } else {
        this.miniSearch.add(record);
      }
      this.docByteSizes.set(doc.id, measureDocInputBytes(doc));
    }
    return Promise.resolve();
  }

  removeDocuments(docIds: readonly DocumentId[]): Promise<void> {
    const existingIds: DocumentId[] = [];
    for (const id of docIds) {
      if (this.miniSearch.has(id)) {
        existingIds.push(id);
      }
      this.docByteSizes.delete(id);
    }
    if (existingIds.length > 0) {
      this.miniSearch.discardAll(existingIds);
    }
    return Promise.resolve();
  }

  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void> {
    this.miniSearch.removeAll();
    this.docByteSizes.clear();
    this.baseImportedBytes = 0;

    if (docs.length === 0) {
      return Promise.resolve();
    }

    const deduped = new Map<string, SyncSearchDocInput>();
    for (const doc of docs) {
      deduped.set(doc.id, doc);
    }

    const records: MiniSearchIndexedDocument[] = [];
    for (const doc of deduped.values()) {
      records.push(toIndexedRecord(doc));
      this.docByteSizes.set(doc.id, measureDocInputBytes(doc));
    }
    this.miniSearch.addAll(records);
    return Promise.resolve();
  }

  search(query: string, options?: SyncSearchQueryOptions): Promise<SyncSearchHit[]> {
    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    if (options?.spaceIds !== undefined && options.spaceIds.length === 0) {
      return Promise.resolve([]);
    }

    const limit = Math.max(0, Math.floor(options?.limit ?? DEFAULT_SEARCH_LIMIT));
    if (limit === 0) {
      return Promise.resolve([]);
    }

    const structuredQuery = buildMiniSearchQuery(query, this.disableIntlSegmenter);
    if (!structuredQuery) {
      return Promise.resolve([]);
    }

    const allowedSpaces =
      options?.spaceIds !== undefined ? new Set<string>(options.spaceIds) : null;

    const rawResults = this.miniSearch.search(structuredQuery, {
      boost: { title: 3, tagsText: 2, contentText: 1 },
      prefix: true,
      combineWith: "AND",
      fuzzy: (term: string) => (LATIN_FUZZY_REGEX.test(term) ? 0.15 : false),
      ...(allowedSpaces
        ? {
            filter: (result: SearchResult) =>
              typeof result["spaceId"] === "string" && allowedSpaces.has(result["spaceId"]),
          }
        : {}),
    });

    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    return Promise.resolve(rawResults.slice(0, limit).map(toSearchHit));
  }

  exportChunks(maxChunkBytes = DEFAULT_MAX_CHUNK_BYTES): Promise<readonly string[]> {
    const serialized = JSON.stringify(this.miniSearch.toJSON());
    return Promise.resolve(splitUtf8SafeStringChunks(serialized, maxChunkBytes));
  }

  async importChunks(chunks: readonly string[]): Promise<void> {
    if (chunks.length === 0) {
      throw new Error("Cannot import empty search index chunks");
    }
    const json = chunks.join("");
    if (json.trim().length === 0) {
      throw new Error("Cannot import blank search index JSON");
    }

    const loaded = await MiniSearch.loadJSONAsync<MiniSearchIndexedDocument>(
      json,
      this.createOptions(),
    );
    this.miniSearch = loaded;
    this.docByteSizes.clear();
    this.baseImportedBytes = utf8ByteLength(json);
  }

  clear(): Promise<void> {
    this.miniSearch.removeAll();
    this.docByteSizes.clear();
    this.baseImportedBytes = 0;
    return Promise.resolve();
  }

  getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }> {
    let trackedBytes = this.baseImportedBytes;
    for (const size of this.docByteSizes.values()) {
      trackedBytes += size;
    }
    return Promise.resolve({
      docCount: this.miniSearch.documentCount,
      estimatedBytes: trackedBytes,
    });
  }

  getStoredFieldsForDebug(docId: string): Record<string, unknown> | undefined {
    return this.miniSearch.getStoredFields(docId);
  }
}

export function createInProcessSearchIndex(
  options?: MiniSearchSyncIndexOptions,
): MiniSearchSyncIndex {
  return new MiniSearchSyncIndex(options);
}
