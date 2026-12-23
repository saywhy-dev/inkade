import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  workspaceBackupManifestSchema,
} from "@inkade/core";
import { createLocalVaultSession } from "../api/local-vault-session.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import type { LocalVaultFileSystem } from "./local-vault-blobs.ts";
import { createLocalVaultId } from "./local-vault-id.ts";
import { resetLocalVaultHandleCacheForTesting } from "./local-vault-store.ts";
import {
  exportLocalVaultBackupZip,
  LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX,
  LocalVaultArchiveBudgetError,
} from "./local-vault-zip-export.ts";
import { mobileZipArchiveCodec } from "./zip-archive-codec.ts";

const decoder = new TextDecoder();

function createMemoryFs(): {
  readonly fs: LocalVaultFileSystem;
  readonly files: Map<string, Uint8Array>;
} {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    fs: {
      ensureDir: () => Promise.resolve(),
      writeBytes: (rel, bytes) => {
        files.set(rel, bytes.slice());
        return Promise.resolve();
      },
      readBytes: (rel) => {
        const hit = files.get(rel);
        return Promise.resolve(hit ? hit.slice() : null);
      },
      getSize: (rel) => {
        const hit = files.get(rel);
        return Promise.resolve(hit ? hit.byteLength : null);
      },
      exists: (rel) => Promise.resolve(files.has(rel)),
      rename: (from, to) => {
        const hit = files.get(from);
        if (!hit) return Promise.reject(new Error(`ENOENT: ${from}`));
        files.set(to, hit);
        files.delete(from);
        return Promise.resolve();
      },
      deleteFile: (rel) => {
        files.delete(rel);
        return Promise.resolve();
      },
      listFiles: () => Promise.resolve([]),
    },
  };
}

function readJsonEntry(entries: Readonly<Record<string, Uint8Array>>, path: string): unknown {
  const bytes = entries[path];
  expect(bytes).toBeDefined();
  return JSON.parse(decoder.decode(bytes));
}

describe("local vault ZIP backup export (S4.2 · K08/K09)", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
  });

  beforeEach(() => {
    installExpoSqliteMock();
    resetMockSqliteDbs();
    resetLocalVaultHandleCacheForTesting();
  });

  afterEach(() => {
    resetLocalVaultHandleCacheForTesting();
    resetMockSqliteDbs();
  });

  test("exports complete ZIP passing workspaceBackupManifestSchema.strict() with all sections and outline DFS nodeIds", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_notes", slug: "notes", name: "Notes" });
      await session.writer.upsertDocument({
        id: "doc_art",
        spaceId: "spc_notes",
        kind: "article",
        title: "Architecture Guide",
        slug: "architecture-guide",
        contentMarkdown: "# Hello\n\nOffline content.",
        tags: ["guide"],
      });
      await session.writer.upsertDocument({
        id: "doc_out",
        spaceId: "spc_notes",
        kind: "outline",
        title: "Roadmap",
        slug: "roadmap",
      });
      await session.writer.patchOutlineNodes("doc_out", [
        { op: "upsert", node: { id: "nod_root", orderKey: "a0", contentMarkdown: "Root item" } },
        { op: "upsert", node: { id: "nod_child", parentNodeId: "nod_root", orderKey: "a1", contentMarkdown: "Child item" } },
      ]);
      await session.writer.upsertProject({ id: "prj_1", spaceId: "spc_notes", title: "Stage 4" });
      await session.writer.upsertTask({ id: "tsk_1", spaceId: "spc_notes", title: "Export ZIP", projectId: "prj_1" });
      await session.writer.upsertEntityLink({
        id: "lnk_1",
        srcType: "document",
        srcId: "doc_art",
        srcSpaceId: "spc_notes",
        dstType: "project",
        dstId: "prj_1",
        relationKind: "relates_to",
      });
      await session.writer.upsertCustomObject({
        entityType: "custom:book",
        id: "obj_1",
        spaceId: "spc_notes",
        title: "DDIA",
        data: { author: "Martin" },
      });

      const blobBytes = new TextEncoder().encode("binary attachment payload");
      const savedBlob = await session.blobs.putBlob({
        attachmentId: "att_1",
        documentId: "doc_art",
        filename: "note.txt",
        mimeType: "text/plain",
        bytes: blobBytes,
      });

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
        nowIso: "2026-12-23T01:00:00.000Z",
      });

      expect(exported.completeness).toBe("complete");
      expect(exported.missingBlobs).toEqual([]);
      expect(exported.sha256).toBe(sha256Hex(exported.bytes));

      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const manifestRaw = readJsonEntry(unzipped, INKADE_WORKSPACE_BACKUP_MANIFEST_PATH);
      const manifest = workspaceBackupManifestSchema.strict().parse(manifestRaw);
      expect(manifest).toEqual({
        manifestVersion: 1,
        syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        dbSchemaJournalIdx: LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX,
        exportedAt: "2026-12-23T01:00:00.000Z",
        completeness: "complete",
      });

      expect(readJsonEntry(unzipped, "_inkade/spaces.json")).toHaveLength(1);
      expect(decoder.decode(unzipped["notes/architecture-guide.md"])).toContain("Offline content.");
      expect(decoder.decode(unzipped["notes/roadmap.md"])).toContain("- Root item");

      const outlineNodes = readJsonEntry(unzipped, "_inkade/outline-nodes.json") as {
        readonly documents: Readonly<Record<string, readonly string[]>>;
      };
      expect(outlineNodes.documents["notes/roadmap.md"]).toEqual(["nod_root", "nod_child"]);

      expect(readJsonEntry(unzipped, "_inkade/document-schemas.json")).toEqual({ version: 1, schemas: [] });
      expect(readJsonEntry(unzipped, "_inkade/document-assets.json")).toEqual({ version: 1, assets: [] });

      const attManifest = readJsonEntry(unzipped, INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH) as {
        readonly completeness: string;
        readonly attachments: readonly { readonly entryPath: string; readonly sha256: string }[];
      };
      expect(attManifest.completeness).toBe("complete");
      expect(attManifest.attachments[0]?.sha256).toBe(savedBlob.sha256);
      expect(unzipped[attManifest.attachments[0]!.entryPath]).toEqual(blobBytes);

      const objManifest = readJsonEntry(unzipped, INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH) as {
        readonly objects: readonly { readonly objectId: string }[];
      };
      expect(objManifest.objects[0]?.objectId).toBe("obj_1");

      const tasks = readJsonEntry(unzipped, "_inkade/tasks.json") as {
        readonly projects: readonly unknown[];
        readonly tasks: readonly unknown[];
      };
      expect(tasks.projects).toHaveLength(1);
      expect(tasks.tasks).toHaveLength(1);

      const relations = readJsonEntry(unzipped, "_inkade/relations.json") as {
        readonly documentPathBySourceId: Readonly<Record<string, string>>;
        readonly links: readonly unknown[];
      };
      expect(relations.links).toHaveLength(1);
      expect(relations.documentPathBySourceId["doc_art"]).toBe("notes/architecture-guide.md");
      expect(relations.documentPathBySourceId["doc_out"]).toBe("notes/roadmap.md");
    } finally {
      await session.dispose();
    }
  });

  test("missing or corrupted sidecar blob downgrades backup completeness to partial", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_1", slug: "notes", name: "Notes" });
      await session.writer.upsertDocument({ id: "doc_1", spaceId: "spc_1", kind: "article", title: "Doc" });
      const blobMissing = await session.blobs.putBlob({
        attachmentId: "att_missing",
        documentId: "doc_1",
        filename: "gone.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([1, 2, 3]),
        createdAt: "2026-12-23T00:00:01.000Z",
      });
      const blobCorrupt = await session.blobs.putBlob({
        attachmentId: "att_corrupt",
        documentId: "doc_1",
        filename: "bad.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([4, 5, 6]),
        createdAt: "2026-12-23T00:00:00.000Z",
      });

      memFs.files.delete(`${session.blobs.paths.attachmentsDir}/${blobMissing.sha256}`);
      memFs.files.set(`${session.blobs.paths.attachmentsDir}/${blobCorrupt.sha256}`, new Uint8Array([9, 9, 9]));

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
      });
      expect(exported.completeness).toBe("partial");
      expect(exported.manifest.completeness).toBe("partial");
      expect(exported.missingBlobs).toEqual(["att_corrupt", "att_missing"]);
      expect(exported.warnings.length).toBe(2);

      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const parsedManifest = workspaceBackupManifestSchema
        .strict()
        .parse(readJsonEntry(unzipped, INKADE_WORKSPACE_BACKUP_MANIFEST_PATH));
      expect(parsedManifest.completeness).toBe("partial");
    } finally {
      await session.dispose();
    }
  });

  test("enforces ZIP entry and byte budgets fail-closed with ARCHIVE_BUDGET_EXCEEDED", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_1", slug: "notes", name: "Notes" });
      await session.writer.upsertDocument({
        id: "doc_1",
        spaceId: "spc_1",
        kind: "article",
        title: "Large",
        contentMarkdown: "x".repeat(512),
      });

      let entryBudgetErr: unknown = null;
      try {
        await exportLocalVaultBackupZip({
          vaultId,
          stores: session.stores,
          blobs: session.blobs,
          limits: { maxEntries: 3 },
        });
      } catch (err) {
        entryBudgetErr = err;
      }
      expect(entryBudgetErr).toBeInstanceOf(LocalVaultArchiveBudgetError);
      expect((entryBudgetErr as LocalVaultArchiveBudgetError).code).toBe("ARCHIVE_BUDGET_EXCEEDED");

      let totalBudgetErr: unknown = null;
      try {
        await exportLocalVaultBackupZip({
          vaultId,
          stores: session.stores,
          blobs: session.blobs,
          limits: { maxTotalBytes: 100 },
        });
      } catch (err) {
        totalBudgetErr = err;
      }
      expect(totalBudgetErr).toBeInstanceOf(LocalVaultArchiveBudgetError);
    } finally {
      await session.dispose();
    }
  });

  test("LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX matches latest drizzle journal idx (L6-P2-24)", async () => {
    const journalUrl = new URL("../../../../packages/db/drizzle/meta/_journal.json", import.meta.url);
    const journal = (await Bun.file(journalUrl).json()) as {
      readonly entries: readonly { readonly idx: number }[];
    };
    const latestIdx = Math.max(...journal.entries.map((entry) => entry.idx));
    expect(Number(LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX)).toBe(latestIdx);
  });

  test("exports orphaned/cyclic outline nodes, trashed docs with blob bindings, full metadata, objectTypes, objectLinks, and documentAssets (L6-P1-1/2/5, L6-P2-13, L6-P3-32)", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({
        id: "spc_a",
        slug: "notes",
        name: "Notes",
        parentId: "spc_b",
        guidanceDocId: "doc_art_meta",
        sortOrder: 2,
      });
      await session.writer.upsertSpace({
        id: "spc_b",
        slug: "notes",
        name: "Notes Duplicate",
        parentId: "spc_a",
        sortOrder: 1,
      });
      await session.writer.upsertDocument({
        id: "doc_art_meta",
        spaceId: "spc_a",
        kind: "article",
        title: "Trashed With Meta",
        slug: "trashed-meta",
        icon: "archive",
        pinned: true,
        visibility: "user",
        properties: { topic: "backup" },
        sourceMeta: { origin: "local" },
        trashedAt: "2026-12-20T00:00:00.000Z",
      });
      const attBytes = new TextEncoder().encode("trashed-doc-blob");
      await session.blobs.putBlob({
        attachmentId: "att_trashed",
        documentId: "doc_art_meta",
        filename: "caf\u0065\u0301.txt",
        mimeType: "text/plain",
        bytes: attBytes,
      });

      await session.writer.upsertDocument({
        id: "doc_cycle_out",
        spaceId: "spc_a",
        kind: "outline",
        title: "Cycle Outline",
      });
      await session.writer.patchOutlineNodes("doc_cycle_out", [
        { op: "upsert", node: { id: "nod_orphan", parentNodeId: "nod_missing", orderKey: "a1", contentMarkdown: "Orphan line" } },
        { op: "upsert", node: { id: "nod_cyc_a", parentNodeId: "nod_cyc_b", orderKey: "a2", contentMarkdown: "Cycle A" } },
        { op: "upsert", node: { id: "nod_cyc_b", parentNodeId: "nod_cyc_a", orderKey: "a3", contentMarkdown: "Cycle B" } },
      ]);

      await session.stores.executor.run(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json, oversize
        ) VALUES (?, 'object_type', 'custom:book', NULL, 'object_type', 'custom:book', 99, 1, '2026-12-23T00:00:00.000Z', ?, 0)`,
        [
          "object_type:custom:book",
          JSON.stringify({
            typeId: "custom:book",
            name: "Book",
            pluralName: "Books",
            icon: "book",
            description: "Library book",
            capabilities: ["tags"],
            defaultLayout: "table",
            allowAgentWrite: false,
          }),
        ],
      );
      await session.writer.upsertCustomObject({
        entityType: "custom:book",
        id: "obj_book_1",
        spaceId: "spc_a",
        title: "Book 1",
        data: {},
      });
      await session.writer.upsertCustomObject({
        entityType: "custom:book",
        id: "obj_book_2",
        spaceId: "spc_a",
        title: "Book 2",
        data: {},
      });
      await session.writer.upsertEntityLink({
        id: "lnk_obj_12",
        srcType: "custom:book",
        srcId: "obj_book_1",
        srcSpaceId: "spc_a",
        dstType: "custom:book",
        dstId: "obj_book_2",
        relationKind: "relates_to",
        label: "sequel",
      });
      await session.stores.executor.run(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json, oversize
        ) VALUES ('document_asset:ast_1', 'document_asset', 'ast_1', 'spc_a', 'document', 'doc_art_meta', 100, 1, '2026-12-23T00:00:00.000Z', ?, 0)`,
        [
          JSON.stringify({
            id: "ast_1",
            attachmentId: "att_trashed",
            companionDocumentId: "doc_art_meta",
            assetKind: "pdf",
            pageCount: 4,
          }),
        ],
      );

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
      });
      expect(exported.completeness).toBe("complete");
      expect(exported.warnings.some((w) => w.includes("orphaned or cyclic"))).toBe(true);
      expect(exported.warnings.some((w) => w.includes("cyclic space parent"))).toBe(true);

      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const spaces = readJsonEntry(unzipped, "_inkade/spaces.json") as readonly Record<string, unknown>[];
      expect(spaces).toHaveLength(2);
      expect(new Set(spaces.map((s) => s["slugPath"])).size).toBe(2);
      expect(spaces.find((s) => s["id"] === "spc_a")?.["guidanceDocId"]).toBe("doc_art_meta");

      const relations = readJsonEntry(unzipped, "_inkade/relations.json") as {
        readonly documentPathBySourceId: Readonly<Record<string, string>>;
      };
      const trashedPath = relations.documentPathBySourceId["doc_art_meta"];
      expect(trashedPath).toBeDefined();
      const trashedMd = decoder.decode(unzipped[trashedPath!]);
      expect(trashedMd).toContain("trashedAt: 2026-12-20T00:00:00.000Z");
      expect(trashedMd).toContain("icon: archive");
      expect(trashedMd).toContain("pinned: true");
      expect(trashedMd).toContain("slug: trashed-meta");

      const outlinePath = relations.documentPathBySourceId["doc_cycle_out"];
      const outlineMd = decoder.decode(unzipped[outlinePath!]);
      expect(outlineMd).toContain("Orphan line");
      expect(outlineMd).toContain("Cycle A");
      expect(outlineMd).toContain("Cycle B");

      const attManifest = readJsonEntry(unzipped, INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH) as {
        readonly attachments: readonly { readonly bindings: readonly { readonly documentPath: string }[] }[];
      };
      expect(attManifest.attachments[0]?.bindings[0]?.documentPath).toBe(trashedPath);

      const objManifest = readJsonEntry(unzipped, INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH) as {
        readonly objectTypes: readonly { readonly typeId: string }[];
        readonly objectLinks: readonly { readonly srcId: string; readonly dstId: string }[];
      };
      expect(objManifest.objectTypes.some((t) => t.typeId === "custom:book")).toBe(true);
      expect(objManifest.objectLinks).toHaveLength(1);

      const assets = readJsonEntry(unzipped, "_inkade/document-assets.json") as {
        readonly assets: readonly { readonly id: string; readonly companionDocumentPath: string }[];
      };
      expect(assets.assets[0]?.id).toBe("ast_1");
      expect(assets.assets[0]?.companionDocumentPath).toBe(trashedPath);
    } finally {
      await session.dispose();
    }
  });

  test("downgrades to partial on concurrent commitSeq mutation and rethrows TypeError from blob reader (L6-P2-6, L6-P3-33)", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_1", slug: "notes", name: "Notes" });
      await session.blobs.putBlob({
        attachmentId: "att_mut",
        filename: "a.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([1, 2, 3]),
      });

      const originalRead = session.blobs.readVerifiedBlob.bind(session.blobs);
      session.blobs.readVerifiedBlob = async (id) => {
        await session.writer.upsertDocument({ id: "doc_concurrent", spaceId: "spc_1", kind: "article", title: "Race" });
        return originalRead(id);
      };
      const raced = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
      });
      expect(raced.completeness).toBe("partial");
      expect(raced.warnings.some((w) => w.includes("changed during export"))).toBe(true);

      session.blobs.readVerifiedBlob = () => Promise.reject(new TypeError("programming bug"));
      let thrown: unknown = null;
      try {
        await exportLocalVaultBackupZip({
          vaultId,
          stores: session.stores,
          blobs: session.blobs,
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(TypeError);
    } finally {
      await session.dispose();
    }
  });

  test("EXT-34: exports task attachment binding with entityType 'task' and entityId instead of empty bindings", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_tasks", slug: "tasks", name: "Tasks" });
      await session.writer.upsertTask({ id: "tsk_with_file", spaceId: "spc_tasks", title: "Task with file" });
      await session.blobs.putBlob({
        attachmentId: "att_tsk_zip",
        filename: "task-note.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("task zip payload"),
      });
      await session.blobs.bindBlobToEntity("att_tsk_zip", "task", "tsk_with_file");

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
      });
      expect(exported.completeness).toBe("complete");
      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const attManifest = readJsonEntry(unzipped, INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH) as {
        readonly attachments: readonly {
          readonly attachmentId: string;
          readonly bindings: readonly Record<string, unknown>[];
        }[];
      };
      const entry = attManifest.attachments.find((item) => item.attachmentId === "att_tsk_zip");
      expect(entry?.bindings).toEqual([
        {
          entityType: "task",
          entityId: "tsk_with_file",
          source: "entity_attachment",
        },
      ]);
    } finally {
      await session.dispose();
    }
  });

  test("EXT-45: exports valid trustTier in mobile document frontmatter", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createMemoryFs();
    const session = await createLocalVaultSession({ vaultId, blobFs: memFs.fs });
    try {
      await session.writer.upsertSpace({ id: "spc_t", slug: "notes", name: "Notes" });
      await session.writer.upsertDocument({
        id: "doc_clip_no_url",
        spaceId: "spc_t",
        kind: "article",
        title: "Local Clip",
      });
      await session.stores.executor.run(
        "UPDATE local_replica_entities SET data_json = json_set(data_json, '$.trustTier', 'external_clip') WHERE entity_key = 'document:doc_clip_no_url'",
      );

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: session.stores,
        blobs: session.blobs,
      });
      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const relations = readJsonEntry(unzipped, "_inkade/relations.json") as {
        readonly documentPathBySourceId: Readonly<Record<string, string>>;
      };
      const md = decoder.decode(unzipped[relations.documentPathBySourceId["doc_clip_no_url"]!]);
      expect(md).toContain("trustTier: external_clip");
    } finally {
      await session.dispose();
    }
  });
});
