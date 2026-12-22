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
      });
      const blobCorrupt = await session.blobs.putBlob({
        attachmentId: "att_corrupt",
        documentId: "doc_1",
        filename: "bad.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([4, 5, 6]),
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
});
