import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "./client.ts";
import { createInkadeDbKernel, DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, seedDefaultWorkspace } from "./index.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-wal-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("SQLite WAL checkpoint & cache_size configuration", () => {
  test("file-backed DB applies wal_autocheckpoint=1000, journal_size_limit=128MiB, default cache_size=-16000", () => {
    const dbPath = join(makeTempDir(), "file.db");
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    try {
      const autoCkpt = bundle.sqlite
        .query<{ wal_autocheckpoint: number }, []>("PRAGMA wal_autocheckpoint;")
        .get();
      const sizeLimit = bundle.sqlite
        .query<{ journal_size_limit: number }, []>("PRAGMA journal_size_limit;")
        .get();
      const cacheSize = bundle.sqlite
        .query<{ cache_size: number }, []>("PRAGMA cache_size;")
        .get();

      expect(autoCkpt?.wal_autocheckpoint).toBe(1_000);
      expect(sizeLimit?.journal_size_limit).toBe(134_217_728);
      expect(cacheSize?.cache_size).toBe(-16_000);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("cacheSizeKiB option and INKADE_SQLITE_CACHE_KB env override file DB cache_size while :memory: stays -8000", () => {
    const prevEnv = process.env.INKADE_SQLITE_CACHE_KB;
    try {
      process.env.INKADE_SQLITE_CACHE_KB = "24000";
      const envDbPath = join(makeTempDir(), "env.db");
      const envBundle = createSqliteDatabase(envDbPath, { useInlineMigrations: true });
      try {
        expect(
          envBundle.sqlite.query<{ cache_size: number }, []>("PRAGMA cache_size;").get()?.cache_size,
        ).toBe(-24_000);
      } finally {
        envBundle.sqlite.close();
      }

      const optDbPath = join(makeTempDir(), "opt.db");
      const optBundle = createSqliteDatabase(optDbPath, {
        useInlineMigrations: true,
        cacheSizeKiB: 12_000,
      });
      try {
        expect(
          optBundle.sqlite.query<{ cache_size: number }, []>("PRAGMA cache_size;").get()?.cache_size,
        ).toBe(-12_000);
      } finally {
        optBundle.sqlite.close();
      }

      const memBundle = createSqliteDatabase(":memory:", {
        useInlineMigrations: true,
        cacheSizeKiB: 32_000,
      });
      try {
        expect(
          memBundle.sqlite.query<{ cache_size: number }, []>("PRAGMA cache_size;").get()?.cache_size,
        ).toBe(-8_000);
      } finally {
        memBundle.sqlite.close();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.INKADE_SQLITE_CACHE_KB;
      else process.env.INKADE_SQLITE_CACHE_KB = prevEnv;
    }
  });

  test("file: URI resolves real parent directory via fileURLToPath without creating literal ./file: in cwd", () => {
    const dir = makeTempDir();
    const realFilePath = join(dir, "nested", "space name.db");
    const fileUri = `file:${encodeURI(realFilePath)}?mode=rwc`;
    const bundle = createSqliteDatabase(fileUri, { useInlineMigrations: true });
    try {
      expect(existsSync(dirname(realFilePath))).toBe(true);
      expect(existsSync(realFilePath)).toBe(true);
      expect(existsSync(join(process.cwd(), "file:"))).toBe(false);
    } finally {
      bundle.sqlite.close();
    }

    const memUriPath = join(dir, "mem-only-dir", "mem.db");
    const memUri = `file:${encodeURI(memUriPath)}?mode=memory&cache=shared`;
    const memBundle = createSqliteDatabase(memUri, { useInlineMigrations: true });
    try {
      expect(existsSync(dirname(memUriPath))).toBe(false);
      expect(existsSync(join(process.cwd(), "file:"))).toBe(false);
    } finally {
      memBundle.sqlite.close();
    }
  });
});

describe("ProseTree batch summaries, freshness meta & chunked FTS5 snippets", () => {
  test("getDocumentSummariesByIds and getDocumentIndexFreshnessMeta omit full body and batch >500 IDs", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const ws = asWorkspaceId(DEFAULT_WORKSPACE_ID);
      const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

      const emptyMap = await kernel.proseTree.getDocumentSummariesByIds(ws, []);
      expect(emptyMap.size).toBe(0);

      const created = await kernel.proseTree.createDocument(ws, {
        spaceId,
        kind: "article",
        title: "Meta Probe",
        contentMarkdown: "body payload ".repeat(1_000),
        tags: ["alpha", "beta"],
      });

      const summaryMap = await kernel.proseTree.getDocumentSummariesByIds(ws, [
        created.id,
        created.id,
        asDocumentId("doc_nonexistent"),
      ]);
      expect(summaryMap.size).toBe(1);
      const summary = summaryMap.get(created.id);
      expect(summary?.title).toBe("Meta Probe");
      expect(summary?.tags).toEqual(["alpha", "beta"]);
      expect("contentMarkdown" in (summary ?? {})).toBe(false);
      expect("contentText" in (summary ?? {})).toBe(false);

      // Batch >500 IDs must not hit SQLite variable limits
      const manyIds = Array.from({ length: 650 }, (_, idx) =>
        idx === 600 ? created.id : asDocumentId(`doc_missing_${idx}`),
      );
      const batchMap = await kernel.proseTree.getDocumentSummariesByIds(ws, manyIds);
      expect(batchMap.size).toBe(1);
      expect(batchMap.has(created.id)).toBe(true);

      const meta = await kernel.proseTree.getDocumentIndexFreshnessMeta(ws, created.id);
      expect(meta).not.toBeNull();
      expect(meta?.id).toBe(created.id);
      expect(meta?.spaceId).toBe(spaceId);
      expect(meta?.version).toBe(created.version);
      expect(meta?.updatedAt).toBe(created.updatedAt);
      expect(meta?.tags).toEqual(["alpha", "beta"]);
      expect("contentMarkdown" in (meta ?? {})).toBe(false);
      expect(await kernel.proseTree.getDocumentIndexFreshnessMeta(ws, asDocumentId("doc_missing"))).toBeNull();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("searchFts finds bounded snippets for 2 MiB tail-only and cross-64KiB-boundary case-insensitive matches", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const ws = asWorkspaceId(DEFAULT_WORKSPACE_ID);
      const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

      // Match near exact 64 KiB boundary + match at 2 MiB tail with mixed casing
      const fillerHead = "a".repeat(65_530);
      const boundaryBody = `${fillerHead} CrossBoundaryNeedle ${"b".repeat(128)}`;
      const tailBody = `${"x".repeat(2 * 1024 * 1024 - 128)} UniqueTailMarkerCase end.`;

      const boundaryDoc = await kernel.proseTree.createDocument(ws, {
        spaceId,
        kind: "article",
        title: "Boundary Doc",
        contentMarkdown: boundaryBody,
      });
      const tailDoc = await kernel.proseTree.createDocument(ws, {
        spaceId,
        kind: "article",
        title: "Tail Doc",
        contentMarkdown: tailBody,
      });

      const boundaryHits = await kernel.searchRag.searchFts(ws, "crossboundaryneedle");
      const hitBoundary = boundaryHits.find((h) => h.entityId === boundaryDoc.id);
      expect(hitBoundary).toBeDefined();
      expect(hitBoundary?.snippet.toLowerCase()).toContain("crossboundaryneedle");
      expect(hitBoundary?.snippet.length ?? 0).toBeLessThanOrEqual(400);

      const tailHits = await kernel.searchRag.searchFts(ws, "uniquetailmarkercase");
      const hitTail = tailHits.find((h) => h.entityId === tailDoc.id);
      expect(hitTail).toBeDefined();
      expect(hitTail?.snippet.toLowerCase()).toContain("uniquetailmarkercase");
      expect(hitTail?.snippet.length ?? 0).toBeLessThanOrEqual(400);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("listEntityChunkVectors / listEntityChunks support keyset paging and getEntityChunksByIds hydrates subsets", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const ws = asWorkspaceId(DEFAULT_WORKSPACE_ID);
      const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

      const doc = await kernel.proseTree.createDocument(ws, {
        spaceId,
        kind: "article",
        title: "Paged Chunks",
        contentMarkdown: "paged chunks body",
      });
      const chunks = await kernel.searchRag.replaceEntityChunks(
        ws,
        spaceId,
        { entityType: "document", entityId: doc.id },
        Array.from({ length: 5 }, (_, i) => ({
          entityType: "document" as const,
          entityId: doc.id,
          scopeRootType: "document" as const,
          scopeRootId: doc.id,
          trustTier: "owner_authored" as const,
          chunkIndex: i,
          headingPath: `Section ${i}`,
          nodeId: null,
          tokenCount: 5,
          snippet: `snip ${i}`,
          contentText: `content ${i}`,
          contentHash: `hash_${i}`,
        })),
      );
      await kernel.searchRag.upsertChunkEmbeddings(
        ws,
        chunks.map((c, i) => ({ chunkId: c.id, modelKey: "local:p", dimensions: 2, vector: [i + 1, 0] })),
      );

      const seenChunkIds: string[] = [];
      let afterChunkId: string | undefined;
      let pages = 0;
      while (pages < 10) {
        pages += 1;
        const page = await kernel.searchRag.listEntityChunkVectors(ws, {
          modelKey: "local:p",
          limit: 2,
          afterChunkId,
        });
        if (page.length === 0) break;
        seenChunkIds.push(...page.map((p) => p.chunkId));
        afterChunkId = page[page.length - 1]?.chunkId;
        if (page.length < 2) break;
      }
      expect(pages).toBeLessThanOrEqual(4);
      expect(seenChunkIds).toHaveLength(5);
      expect(new Set(seenChunkIds).size).toBe(5);

      const typedPage = await kernel.searchRag.listEntityChunkVectorsTyped(ws, {
        modelKey: "local:p",
        kind: "article",
        limit: 3,
      });
      expect(typedPage).toHaveLength(3);
      expect(typedPage[0]?.vector).toBeInstanceOf(Float32Array);
      expect(typedPage[0]?.kind).toBe("article");
      expect(typedPage[0]?.vector.byteLength).toBe(typedPage[0]!.vector.buffer.byteLength);

      const outlineOnly = await kernel.searchRag.listEntityChunkVectorsTyped(ws, {
        modelKey: "local:p",
        kind: "outline",
      });
      expect(outlineOnly).toHaveLength(0);

      const authKeys = await kernel.searchRag.listAuthorizedVectorEntityKeys(ws, {
        modelKey: "local:p",
        kind: "article",
      });
      expect(authKeys.entityKeys).toEqual([`document:${doc.id}`]);
      expect(authKeys.dimensions).toBe(2);

      const countMatch = await kernel.searchRag.countEntityChunkVectors(ws, {
        modelKey: "local:p",
        dimensions: 2,
        includeSystem: false,
      });
      expect(countMatch).toBe(5);
      expect(
        await kernel.searchRag.countEntityChunkVectors(ws, {
          modelKey: "local:p",
          dimensions: 4,
          includeSystem: false,
        }),
      ).toBe(0);

      const byId = await kernel.searchRag.getEntityChunksByIds(ws, [chunks[1]!.id, chunks[3]!.id]);
      expect(byId.size).toBe(2);
      expect(byId.get(chunks[1]!.id)?.contentText).toBe("content 1");
      expect(byId.get(chunks[3]!.id)?.headingPath).toBe("Section 3");
      expect((await kernel.searchRag.getEntityChunksByIds(ws, [])).size).toBe(0);
    } finally {
      bundle.sqlite.close();
    }
  });
});
