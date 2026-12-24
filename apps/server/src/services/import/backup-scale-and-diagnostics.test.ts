import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { unzipSync, zipSync, type Zippable } from "fflate";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  decodeBoundCursor,
  type BoundCursorSortEntry,
  type DocumentSummary,
  type SpaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { iterateDocumentSummaryBatches } from "../scope-guard.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

interface DiagnosticRecord {
  readonly manifestPath: string;
  readonly severity: string;
  readonly code: string;
  readonly message: string;
  readonly entryPath?: string;
  readonly itemId?: string;
}

interface ImportResponseBody {
  readonly createdDocumentIds?: readonly string[];
  readonly updatedDocumentIds?: readonly string[];
  readonly attachmentIds?: readonly string[];
  readonly warnings?: readonly string[];
  readonly completeness?: string;
  readonly manifestDiagnostics?: readonly DiagnosticRecord[];
  readonly attachmentRestore?: {
    readonly completeness?: string;
    readonly restoredCount?: number;
    readonly missingAttachments?: readonly { readonly attachmentId: string; readonly reason: string }[];
  };
  readonly objectImport?: {
    readonly deniedLinks?: readonly { readonly srcId: string; readonly dstId: string; readonly reason: string }[];
  };
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly details?: {
      readonly manifestDiagnostics?: readonly DiagnosticRecord[];
    };
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeSummary(index: number): DocumentSummary {
  const id = asDocumentId(`doc_scale_${String(index).padStart(5, "0")}`);
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id,
    workspaceId: asWorkspaceId(DEFAULT_WORKSPACE_ID),
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    kind: "article",
    title: `Scale ${index}`,
    slug: `scale-${index}`,
    dailyDate: null,
    excerpt: "",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trustTier: "owner_authored",
    visibility: "user",
    createdAt: now,
    updatedAt: now,
    trashedAt: null,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
  };
}

async function postImportZipJson(
  baseUrl: string,
  zipBytes: Uint8Array,
  filename = "backup.zip",
  targetSpaceId?: SpaceId,
): Promise<{ readonly status: number; readonly body: ImportResponseBody }> {
  const res = await fetch(`${baseUrl}/api/v1/import/commit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      format: "obsidian",
      filename,
      payloadBase64: Buffer.from(zipBytes).toString("base64"),
      conflictPolicy: "rename",
      ...(targetSpaceId ? { targetSpaceId } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as ImportResponseBody };
}

async function postImportZipMultipart(
  baseUrl: string,
  zipBytes: Uint8Array,
  filename = "backup.zip",
): Promise<{ readonly status: number; readonly body: ImportResponseBody }> {
  const form = new FormData();
  form.set("format", "obsidian");
  form.set("conflictPolicy", "rename");
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  form.set("file", new File([copy], filename, { type: "application/zip" }));
  const res = await fetch(`${baseUrl}/api/v1/import/commit`, {
    method: "POST",
    body: form,
  });
  return { status: res.status, body: (await res.json()) as ImportResponseBody };
}

describe("Backup/import scale closure (#6) and manifest diagnostics", () => {
  test("iterateDocumentSummaryBatches supports unbounded scan only when maxDocuments is null", async () => {
    const totalDocs = 10_005;
    const rows = Array.from({ length: totalDocs }, (_, i) => makeSummary(i));
    const cursorSort: readonly BoundCursorSortEntry[] = [
      { field: "pinned", dir: "desc" },
      { field: "updated_at", dir: "desc" },
      { field: "id", dir: "asc" },
    ];
    const cursorFingerprint = computeDocumentListFingerprint({
      scopeHash: computeBoundCursorScopeHash({
        workspaceId: asWorkspaceId(DEFAULT_WORKSPACE_ID),
        includeSystem: false,
      }),
      includeTrashed: false,
      sort: cursorSort,
    });
    const store = {
      listDocumentSummaries(
        _workspaceId: ReturnType<typeof asWorkspaceId>,
        options?: { readonly limit?: number | null; readonly cursor?: string },
      ) {
        let start = 0;
        if (options?.cursor) {
          const decoded = decodeBoundCursor(options.cursor, {
            domain: "documents",
            fingerprint: cursorFingerprint,
            sort: cursorSort,
            keyLength: 3,
          });
          const lastId = decoded.key[2];
          if (typeof lastId === "string") {
            const idx = rows.findIndex((r) => r.id === lastId);
            start = idx >= 0 ? idx + 1 : rows.length;
          }
        }
        const limit = options?.limit ?? totalDocs;
        return Promise.resolve(rows.slice(start, start + limit));
      },
    };

    let defaultCount = 0;
    for await (const batch of iterateDocumentSummaryBatches(
      store,
      asWorkspaceId(DEFAULT_WORKSPACE_ID),
      { batchSize: 500 },
    )) {
      defaultCount += batch.length;
    }
    expect(defaultCount).toBe(10_000);

    let unboundedCount = 0;
    for await (const batch of iterateDocumentSummaryBatches(
      store,
      asWorkspaceId(DEFAULT_WORKSPACE_ID),
      { batchSize: 500, maxDocuments: null },
    )) {
      unboundedCount += batch.length;
    }
    expect(unboundedCount).toBe(totalDocs);
  });

  test("exports and re-imports 2004 documents with attachments and links over HTTP without 2000-entry truncation", async () => {
    const source = await startTestServer({ prefix: "inkade-scale-export-src-" });
    const target = await startTestServer({ prefix: "inkade-scale-import-dst-" });
    const sourceClient = createInkadeClient({ baseUrl: source.baseUrl });
    const targetClient = createInkadeClient({ baseUrl: target.baseUrl });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const totalDocs = 2004;

    const sourceBaseline = (
      await source.instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;
    const targetBaseline = (
      await target.instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;
    const expectedExportCount = sourceBaseline + totalDocs;

    const boundBytes = encoder.encode("scale-bound-attachment-payload-2004");
    const boundHash = sha256(boundBytes);
    const boundUpload = await sourceClient.attachments.upload({
      filename: "scale-bound.txt",
      mimeType: "text/plain",
      data: boundBytes,
    });
    const imgHash = sha256(TINY_PNG_BYTES);
    const imgUpload = await sourceClient.attachments.upload({
      filename: "scale-edge.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });

    const createdDocIds: string[] = [];
    await source.instance.kernel.tx.runInTx(async () => {
      for (let i = 1; i <= totalDocs; i += 1) {
        let body = `# Scale Doc ${i}\n\nUnique body token SCALE_TOKEN_${i}.\n`;
        if (i === 1) {
          body += `\nLink to tail: [[Scale Doc ${totalDocs}]]\n`;
          body += `\n![Edge](/api/v1/attachments/${imgUpload.attachment.id}/download)\n`;
        } else if (i === 1000) {
          body += `\nMiddle cross link: [[Scale Doc 1]]\n`;
        } else if (i === 2001) {
          body += `\nPast 2000 link: [[Scale Doc 1000]]\n`;
        } else if (i === totalDocs) {
          body += `\nTail back link: [[Scale Doc 1]]\n`;
        }
        const doc = await source.instance.kernel.proseTree.createDocument(
          owner.workspaceId,
          {
            spaceId,
            kind: "article",
            title: `Scale Doc ${i}`,
            slug: `scale-doc-${i}`,
            contentMarkdown: body,
            tags: i === 2004 ? ["scale-tail"] : [],
          },
          { actorType: "human", actorId: owner.actorId, trustTier: "owner_authored" },
        );
        createdDocIds.push(doc.id);
        if (i === 2004) {
          await source.instance.kernel.blob.bindEntityAttachment(owner.workspaceId, {
            spaceId,
            entityType: "document",
            entityId: doc.id,
            attachmentId: boundUpload.attachment.id,
            role: "inline",
          });
        }
      }
    });

    const exportRes = await fetch(`${source.baseUrl}/api/v1/export/zip`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("X-Inkade-Export-Completeness")).toBe("complete");
    expect(Number(exportRes.headers.get("X-Inkade-Export-Documents-Count"))).toBe(expectedExportCount);
    const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
    const entries = unzipSync(zipBytes);
    expect(Object.keys(entries).length).toBeGreaterThan(totalDocs);

    const previewRes = await fetch(`${target.baseUrl}/api/v1/import/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "scale-2004.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
      }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      readonly documentsToCreate?: number;
      readonly completeness?: string;
    };
    expect(preview.documentsToCreate).toBe(expectedExportCount);
    expect(preview.completeness).toBe("complete");

    const imported = await postImportZipMultipart(target.baseUrl, zipBytes, "scale-2004.zip");
    expect(imported.status).toBe(201);
    expect(imported.body.createdDocumentIds).toHaveLength(expectedExportCount);
    expect(imported.body.completeness).toBe("complete");
    expect(
      (imported.body.manifestDiagnostics ?? []).filter((d) => d.severity === "error"),
    ).toEqual([]);

    const targetSummaries = await target.instance.kernel.proseTree.listDocumentSummaries(
      owner.workspaceId,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    expect(targetSummaries.length).toBe(targetBaseline + expectedExportCount);

    for (const n of [1, 1000, 2001, 2004]) {
      const summary = targetSummaries.find((doc) => doc.title === `Scale Doc ${n}`);
      expect(summary).toBeDefined();
      const full = await targetClient.documents.get(summary!.id);
      expect(full.contentMarkdown).toContain(`SCALE_TOKEN_${n}`);
      if (n === 1) {
        expect(full.contentMarkdown).toContain(`[[Scale Doc ${totalDocs}]]`);
      }
      if (n === 2004) {
        expect(full.contentMarkdown).toContain("[[Scale Doc 1]]");
        const bindings = await target.instance.kernel.blob.listBindingsForEntity(
          owner.workspaceId,
          { entityType: "document", entityId: full.id },
        );
        expect(bindings.length).toBeGreaterThan(0);
        const downloaded = await targetClient.attachments.download(bindings[0]!.attachmentId);
        expect(sha256(downloaded)).toBe(boundHash);
        expect(downloaded).toEqual(boundBytes);
      }
    }

    const imgDoc = targetSummaries.find((doc) => doc.title === "Scale Doc 1")!;
    const imgFull = await targetClient.documents.get(imgDoc.id);
    const attMatch = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/.exec(
      imgFull.contentMarkdown,
    );
    expect(attMatch?.[1]).toBeTruthy();
    const downloadedImg = await targetClient.attachments.download(
      attMatch![1]! as Parameters<typeof targetClient.attachments.download>[0],
    );
    expect(sha256(downloadedImg)).toBe(imgHash);
    expect(downloadedImg).toEqual(TINY_PNG_BYTES);
    expect(createdDocIds).toHaveLength(totalDocs);
  }, 60_000);

  test("preserves itemized diagnostics across all five manifest classes and never reports partial restores as complete", async () => {
    const server = await startTestServer({ prefix: "inkade-manifest-diagnostics-" });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const caseOneFiles: Zippable = {
      "research/ok.md": encoder.encode("---\ntitle: Good Doc\nkind: article\n---\n\nok body\n"),
      "_inkade/attachments.json": encoder.encode("{not-json"),
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([
          { id: "spc_bad", slugPath: "", name: "" },
          { id: "spc_orphan", slugPath: "missing-root/child", name: "Orphan", slug: "child" },
          {
            id: "spc_bad_kind",
            slugPath: "bad-kind",
            name: "Bad Kind",
            slug: "bad-kind",
            defaultKind: "not-a-kind",
          },
        ]),
      ),
      "_inkade/document-schemas.json": encoder.encode(
        JSON.stringify({
          version: 1,
          schemas: [
            { scopeType: "space", fields: [] },
            {
              scopeType: "space",
              spaceSlugPath: "research",
              fields: [{ key: "bad-field-missing-type" }],
            },
          ],
        }),
      ),
      "_inkade/document-assets.json": encoder.encode(
        JSON.stringify({
          version: 1,
          assets: [
            { attachmentId: "att_x" },
            {
              attachmentId: "att_y",
              documentPath: "research/ok.md",
              assetKind: "pdf",
              pageCount: -2,
              annotations: "invalid-annotations",
              extractedPages: "invalid-pages",
            },
          ],
        }),
      ),
      "_inkade/outline-nodes.json": encoder.encode(
        JSON.stringify({
          version: 1,
          documents: {
            "research/ok.md": ["nod_ok", 42, ""],
            "research/bad.md": "not-an-array",
          },
        }),
      ),
    };
    const res1 = await postImportZipJson(server.baseUrl, zipSync(caseOneFiles), "diag-1.zip", spaceId);
    expect(res1.status).toBe(201);
    expect(res1.body.completeness).toBe("partial");
    expect(res1.body.attachmentRestore?.completeness).toBe("partial");
    const diags1 = res1.body.manifestDiagnostics ?? [];
    const hasDiag = (path: string, code: string) =>
      diags1.some((d) => d.manifestPath === path && d.code === code && d.severity === "error");
    expect(hasDiag("_inkade/attachments.json", "malformed_manifest")).toBe(true);
    expect(hasDiag("_inkade/spaces.json", "invalid_entry")).toBe(true);
    expect(hasDiag("_inkade/spaces.json", "missing_parent_space")).toBe(true);
    expect(
      diags1.some(
        (d) =>
          d.manifestPath === "_inkade/spaces.json" &&
          d.code === "invalid_entry" &&
          d.message.includes("defaultKind"),
      ),
    ).toBe(true);
    expect(
      diags1.filter(
        (d) =>
          d.manifestPath === "_inkade/spaces.json" &&
          d.code === "missing_parent_space" &&
          d.entryPath === "missing-root/child",
      ),
    ).toHaveLength(1);
    expect(
      (res1.body.warnings ?? []).filter((w) =>
        w.includes('Space manifest entry "missing-root/child" references missing parent'),
      ),
    ).toHaveLength(1);
    expect(hasDiag("_inkade/document-schemas.json", "invalid_entry")).toBe(true);
    expect(hasDiag("_inkade/document-assets.json", "invalid_entry")).toBe(true);
    expect(hasDiag("_inkade/outline-nodes.json", "invalid_entry")).toBe(true);

    const validAttBytes = encoder.encode("valid-attachment");
    const wrongSizeBytes = encoder.encode("wrong-size");
    const wrongHashBytes = encoder.encode("wrong-hash-bytes");
    const caseTwoFiles: Zippable = {
      "research/present.md": encoder.encode("---\ntitle: Present Doc\nkind: article\n---\n\npresent\n"),
      "_attachments/att_good.txt": validAttBytes,
      "_attachments/att_size.txt": wrongSizeBytes,
      "_attachments/att_hash.txt": wrongHashBytes,
      "_inkade/attachments.json": encoder.encode(
        JSON.stringify({
          version: 99,
          completeness: "complete",
          attachments: [
            { broken: true },
            {
              attachmentId: "att_missing",
              entryPath: "_attachments/att_missing.txt",
              filename: "missing.txt",
              mimeType: "text/plain",
              byteSize: 5,
              sha256: sha256(encoder.encode("hello")),
              bindings: [],
            },
            {
              attachmentId: "att_size",
              entryPath: "_attachments/att_size.txt",
              filename: "size.txt",
              mimeType: "text/plain",
              byteSize: wrongSizeBytes.byteLength + 10,
              sha256: sha256(wrongSizeBytes),
              bindings: [],
            },
            {
              attachmentId: "att_hash",
              entryPath: "_attachments/att_hash.txt",
              filename: "hash.txt",
              mimeType: "text/plain",
              byteSize: wrongHashBytes.byteLength,
              sha256: "0".repeat(64),
              bindings: [],
            },
            {
              attachmentId: "att_good",
              entryPath: "_attachments/att_good.txt",
              filename: "good.txt",
              mimeType: "text/plain",
              byteSize: validAttBytes.byteLength,
              sha256: sha256(validAttBytes),
              bindings: [
                {
                  documentPath: "research/absent.md",
                  documentId: "doc_absent",
                  source: "entity_attachment",
                  role: "inline",
                },
                {
                  documentPath: "research/present.md",
                  documentId: "doc_present",
                  source: "entity_attachment",
                  role: "inline",
                  entityType: "outline_node",
                  nodeId: "nod_absent",
                },
              ],
            },
          ],
          missingAttachments: [{ attachmentId: "att_prev_missing", reason: "missing_file" }],
        }),
      ),
    };
    const res2 = await postImportZipJson(server.baseUrl, zipSync(caseTwoFiles), "diag-2.zip", spaceId);
    expect(res2.status).toBe(201);
    expect(res2.body.completeness).toBe("partial");
    expect(res2.body.attachmentRestore?.completeness).toBe("partial");
    const diags2 = res2.body.manifestDiagnostics ?? [];
    const hasDiag2 = (code: string) =>
      diags2.some((d) => d.manifestPath === "_inkade/attachments.json" && d.code === code && d.severity === "error");
    expect(hasDiag2("unsupported_version")).toBe(true);
    expect(hasDiag2("export_partial")).toBe(true);
    expect(hasDiag2("invalid_entry")).toBe(true);
    expect(hasDiag2("missing_file")).toBe(true);
    expect(hasDiag2("byte_size_mismatch")).toBe(true);
    expect(hasDiag2("hash_mismatch")).toBe(true);
    expect(hasDiag2("missing_document")).toBe(true);
    expect(hasDiag2("missing_outline_node")).toBe(true);
    const missingReasons = new Map(
      (res2.body.attachmentRestore?.missingAttachments ?? []).map((item) => [
        item.attachmentId,
        item.reason,
      ]),
    );
    expect(missingReasons.get("att_size")).toBe("byte_size_mismatch");
    expect(missingReasons.get("att_hash")).toBe("hash_mismatch");
    expect(missingReasons.get("att_missing")).toBe("missing_file");
    expect(owner.workspaceId).toBe(DEFAULT_WORKSPACE_ID);

    // Denied link in `_inkade/objects.json` must also mark restore partial with an itemized diagnostic.
    const objTypeId = "custom:diag_item" as const;
    const objId = "obj_diag_source_001";
    const objManifest = {
      version: 1,
      completeness: "complete",
      objectTypes: [
        {
          typeId: objTypeId,
          name: "Diag item",
          pluralName: "Diag items",
          icon: null,
          description: "",
          capabilities: [],
          defaultLayout: "table",
          allowAgentWrite: true,
          fields: [],
        },
      ],
      objects: [
        {
          objectId: objId,
          typeId: objTypeId,
          spacePath: "research",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Diag Source",
          summary: "",
          icon: null,
          trustTier: "owner_authored",
          visibility: "user",
          data: {},
          tags: [],
          coverBlobId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          files: [],
        },
      ],
      objectLinks: [
        {
          srcType: objTypeId,
          srcId: objId,
          dstType: objTypeId,
          dstId: "obj_diag_missing_dst",
          relationKind: "relates_to",
        },
      ],
      missingFiles: [],
    };
    const res3 = await postImportZipJson(
      server.baseUrl,
      zipSync({ "_inkade/objects.json": encoder.encode(JSON.stringify(objManifest)) }),
      "diag-3.zip",
      spaceId,
    );
    expect(res3.status).toBe(201);
    expect(res3.body.completeness).toBe("partial");
    expect(res3.body.objectImport?.deniedLinks).toHaveLength(1);
    expect(
      (res3.body.manifestDiagnostics ?? []).some(
        (d) => d.manifestPath === "_inkade/objects.json" && d.code === "denied_link" && d.severity === "error",
      ),
    ).toBe(true);
  });

  test("planImportPreview and commitImport scan past 10,000 existing documents without silent truncation", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-import-10k-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const tailDoc = await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId,
        kind: "article",
        title: "Past Ten Thousand",
        slug: "past-ten-thousand",
        contentMarkdown: "existing tail body",
      },
      { actorType: "human", actorId: owner.actorId, trustTier: "owner_authored" },
    );
    const tailSummary: DocumentSummary = {
      ...makeSummary(10_004),
      id: tailDoc.id,
      title: tailDoc.title,
      slug: tailDoc.slug,
      spaceId: tailDoc.spaceId,
    };
    const syntheticDocs = [
      ...Array.from({ length: 10_004 }, (_, i) => makeSummary(i)),
      tailSummary,
    ];
    const origList = instance.kernel.proseTree.listDocumentSummaries.bind(instance.kernel.proseTree);
    instance.kernel.proseTree.listDocumentSummaries = (_wsId, options) => {
      let start = 0;
      if (options?.cursor) {
        const raw = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as { readonly key: readonly unknown[] };
        const lastId = raw.key[raw.key.length - 1];
        const idx = syntheticDocs.findIndex((d) => d.id === lastId);
        start = idx >= 0 ? idx + 1 : syntheticDocs.length;
      }
      const limit = options?.limit ?? syntheticDocs.length;
      return Promise.resolve(syntheticDocs.slice(start, start + limit));
    };

    try {
      const archive = zipSync({
        "past-ten-thousand.md": encoder.encode(
          "---\ntitle: Past Ten Thousand\nkind: article\n---\n\nupdated tail body\n",
        ),
      });
      const payloadBase64 = Buffer.from(archive).toString("base64");

      const previewSkip = await instance.services.importHub.previewImport(owner, {
        format: "obsidian",
        filename: "tail.zip",
        payloadBase64,
        targetSpaceId: spaceId,
        conflictPolicy: "skip",
      });
      expect(previewSkip.documentsSkipped).toBe(1);
      expect(previewSkip.documentsToCreate).toBe(0);
      expect(previewSkip.items[0]?.dedupeMatchedDocId).toBe(tailDoc.id);

      const previewOverwrite = await instance.services.importHub.previewImport(owner, {
        format: "obsidian",
        filename: "tail.zip",
        payloadBase64,
        targetSpaceId: spaceId,
        conflictPolicy: "overwrite",
      });
      expect(previewOverwrite.documentsToUpdate).toBe(1);
      expect(previewOverwrite.documentsToCreate).toBe(0);

      const commitSkip = await instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "tail.zip",
        payloadBase64,
        targetSpaceId: spaceId,
        conflictPolicy: "skip",
      });
      expect(commitSkip.skippedCount).toBe(1);
      expect(commitSkip.createdDocumentIds).toHaveLength(0);

      const commitOverwrite = await instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "tail.zip",
        payloadBase64,
        targetSpaceId: spaceId,
        conflictPolicy: "overwrite",
      });
      expect(commitOverwrite.updatedDocumentIds).toEqual([tailDoc.id]);
      expect(commitOverwrite.createdDocumentIds).toHaveLength(0);
    } finally {
      instance.kernel.proseTree.listDocumentSummaries = origList;
    }
  });

  test("planImportPreview reports malformed, partial, and corrupted _inkade/objects.json diagnostics without writing", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-preview-objects-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const malformedZip = zipSync({
      "_inkade/objects.json": encoder.encode("{broken"),
    });
    const malformedPreview = await instance.services.importHub.previewImport(owner, {
      format: "obsidian",
      filename: "bad-obj.zip",
      payloadBase64: Buffer.from(malformedZip).toString("base64"),
      targetSpaceId: spaceId,
    });
    expect(malformedPreview.completeness).toBe("partial");
    expect(
      (malformedPreview.manifestDiagnostics ?? []).some(
        (d) =>
          d.manifestPath === "_inkade/objects.json" &&
          d.code === "malformed_manifest" &&
          d.severity === "error",
      ),
    ).toBe(true);

    const wrongSizeBytes = encoder.encode("bad-len");
    const partialZip = zipSync({
      "objects/blobs/size.bin": wrongSizeBytes,
      "objects/blobs/hash.bin": encoder.encode("actual-bytes"),
      "_inkade/objects.json": encoder.encode(
        JSON.stringify({
          version: 1,
          completeness: "partial",
          objectTypes: [
            {
              typeId: "custom:preview_diag",
              name: "Preview diag",
              pluralName: "Preview diags",
              icon: null,
              description: "",
              capabilities: ["attachments"],
              defaultLayout: "table",
              allowAgentWrite: true,
              fields: [],
            },
          ],
          objects: [
            {
              objectId: "obj_preview_diag_1",
              typeId: "custom:preview_diag",
              spacePath: "research",
              spaceId: DEFAULT_SPACE_IDS.research,
              title: "Preview diag item",
              summary: "",
              icon: null,
              trustTier: "owner_authored",
              visibility: "user",
              data: {},
              tags: [],
              coverBlobId: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              files: [
                {
                  blobId: "att_missing_obj",
                  archivePath: "objects/blobs/missing.bin",
                  filename: "missing.bin",
                  mimeType: "application/octet-stream",
                  byteSize: 4,
                  sha256: "0".repeat(64),
                  role: "primary",
                  source: "explicit",
                  sourceRefId: "",
                },
                {
                  blobId: "att_size_obj",
                  archivePath: "objects/blobs/size.bin",
                  filename: "size.bin",
                  mimeType: "application/octet-stream",
                  byteSize: wrongSizeBytes.byteLength + 5,
                  sha256: sha256(wrongSizeBytes),
                  role: "attachment",
                  source: "explicit",
                  sourceRefId: "",
                },
                {
                  blobId: "att_hash_obj",
                  archivePath: "objects/blobs/hash.bin",
                  filename: "hash.bin",
                  mimeType: "application/octet-stream",
                  byteSize: 12,
                  sha256: "f".repeat(64),
                  role: "attachment",
                  source: "explicit",
                  sourceRefId: "",
                },
              ],
            },
          ],
          objectLinks: [],
          missingFiles: [
            {
              objectId: "obj_preview_diag_1",
              blobId: "att_exported_missing",
              reason: "missing_file",
            },
          ],
        }),
      ),
    });
    const partialPreview = await instance.services.importHub.previewImport(owner, {
      format: "obsidian",
      filename: "partial-obj.zip",
      payloadBase64: Buffer.from(partialZip).toString("base64"),
      targetSpaceId: spaceId,
    });
    expect(partialPreview.completeness).toBe("partial");
    const previewDiags = partialPreview.manifestDiagnostics ?? [];
    const hasPreviewDiag = (code: string) =>
      previewDiags.some(
        (d) =>
          d.manifestPath === "_inkade/objects.json" &&
          d.code === code &&
          d.severity === "error",
      );
    expect(hasPreviewDiag("export_partial")).toBe(true);
    expect(hasPreviewDiag("missing_file")).toBe(true);
    expect(hasPreviewDiag("byte_size_mismatch")).toBe(true);
    expect(hasPreviewDiag("hash_mismatch")).toBe(true);

    // Preview is strictly read-only: no custom object type was created.
    expect(
      await instance.kernel.object.getObjectType(owner.workspaceId, "custom:preview_diag"),
    ).toBeNull();
  });

  test("emits _inkade/backup-manifest.json on export and rejects future or malformed manifests without writing", async () => {
    const server = await startTestServer({ prefix: "inkade-backup-manifest-" });
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const exportRes = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("X-Inkade-Export-Completeness")).toBe("complete");
    const exportedBytes = new Uint8Array(await exportRes.arrayBuffer());
    const entries = unzipSync(exportedBytes);
    const rawManifestBytes = entries["_inkade/backup-manifest.json"];
    expect(rawManifestBytes).toBeDefined();
    const manifest = JSON.parse(new TextDecoder().decode(rawManifestBytes)) as {
      readonly manifestVersion: number;
      readonly syncProtocolVersion: number;
      readonly dbSchemaJournalIdx: number;
      readonly exportedAt: string;
      readonly completeness: string;
    };
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.syncProtocolVersion).toBe(4);
    expect(manifest.dbSchemaJournalIdx).toBe(
      INLINE_MIGRATION_JOURNAL.entries.at(-1)?.idx ?? -1,
    );
    expect(manifest.completeness).toBe("complete");
    expect(Number.isNaN(Date.parse(manifest.exportedAt))).toBe(false);

    const roundtrip = await postImportZipJson(
      server.baseUrl,
      exportedBytes,
      "manifest-roundtrip.zip",
      spaceId,
    );
    expect(roundtrip.status).toBe(201);
    expect(roundtrip.body.completeness).toBe("complete");
    expect(
      (roundtrip.body.manifestDiagnostics ?? []).filter((d) => d.severity === "error"),
    ).toEqual([]);

    const docCountBeforeBadCases = (
      await server.instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;

    const badCases: ReadonlyArray<{
      readonly name: string;
      readonly content: string;
      readonly expectedCode: string;
      readonly shouldRejectWrite: boolean;
    }> = [
      {
        name: "future-manifest-version",
        content: JSON.stringify({ ...manifest, manifestVersion: 99 }),
        expectedCode: "unsupported_version",
        shouldRejectWrite: true,
      },
      {
        name: "future-sync-protocol",
        content: JSON.stringify({ ...manifest, syncProtocolVersion: 99 }),
        expectedCode: "unsupported_version",
        shouldRejectWrite: true,
      },
      {
        name: "future-db-journal-idx",
        content: JSON.stringify({ ...manifest, dbSchemaJournalIdx: 99 }),
        expectedCode: "unsupported_version",
        shouldRejectWrite: true,
      },
      {
        name: "zero-sync-protocol",
        content: JSON.stringify({ ...manifest, syncProtocolVersion: 0 }),
        expectedCode: "malformed_manifest",
        shouldRejectWrite: true,
      },
      {
        name: "negative-sync-protocol",
        content: JSON.stringify({ ...manifest, syncProtocolVersion: -1 }),
        expectedCode: "malformed_manifest",
        shouldRejectWrite: true,
      },
      {
        name: "negative-db-journal-idx",
        content: JSON.stringify({ ...manifest, dbSchemaJournalIdx: -1 }),
        expectedCode: "malformed_manifest",
        shouldRejectWrite: true,
      },
      {
        name: "partial-export",
        content: JSON.stringify({ ...manifest, completeness: "partial" }),
        expectedCode: "export_partial",
        shouldRejectWrite: false,
      },
      {
        name: "malformed-json",
        content: "{not-valid-json",
        expectedCode: "malformed_manifest",
        shouldRejectWrite: true,
      },
    ];

    let expectedDocCount = docCountBeforeBadCases;
    for (const tc of badCases) {
      const zip = zipSync({
        "research/ok.md": encoder.encode(`---\ntitle: Doc ${tc.name}\nkind: article\n---\n\nbody\n`),
        "_inkade/backup-manifest.json": encoder.encode(tc.content),
      });
      const res = await postImportZipJson(server.baseUrl, zip, `${tc.name}.zip`, spaceId);
      if (tc.shouldRejectWrite) {
        expect(res.status, tc.name).toBe(400);
        expect(res.body.error?.code, tc.name).toBe("VALIDATION_ERROR");
        const diags = res.body.error?.details?.manifestDiagnostics ?? [];
        expect(
          diags.some(
            (d) =>
              d.manifestPath === "_inkade/backup-manifest.json" &&
              d.code === tc.expectedCode &&
              d.severity === "error",
          ),
          tc.name,
        ).toBe(true);
      } else {
        expectedDocCount += 1;
        expect(res.status, tc.name).toBe(201);
        expect(res.body.completeness, tc.name).toBe("partial");
        const diags = res.body.manifestDiagnostics ?? [];
        expect(
          diags.some(
            (d) =>
              d.manifestPath === "_inkade/backup-manifest.json" &&
              d.code === tc.expectedCode &&
              d.severity === "error",
          ),
          tc.name,
        ).toBe(true);
      }
      const docCountAfter = (
        await server.instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
          includeTrashed: false,
          includeSystem: false,
          limit: null,
        })
      ).length;
      expect(docCountAfter, tc.name).toBe(expectedDocCount);
    }
  });

  test("F-P3-13: missing backup-manifest with other _inkade metadata marks partial while pure Obsidian stays complete", async () => {
    const server = await startTestServer({ prefix: "inkade-missing-manifest-" });
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const tasksOnlyZip = zipSync({
      "research/tasks-only.md": encoder.encode("---\ntitle: Tasks Only Doc\nkind: article\n---\n\nbody\n"),
      "_inkade/tasks.json": encoder.encode(JSON.stringify({ version: 1, projects: [], tasks: [] })),
    });
    const tasksOnly = await postImportZipJson(server.baseUrl, tasksOnlyZip, "tasks-only.zip", spaceId);
    expect(tasksOnly.status).toBe(201);
    expect(tasksOnly.body.completeness).toBe("partial");
    expect(
      (tasksOnly.body.manifestDiagnostics ?? []).some(
        (d) =>
          d.manifestPath === "_inkade/backup-manifest.json" &&
          d.severity === "error" &&
          d.code === "missing_manifest",
      ),
    ).toBe(true);

    const pureObsidianZip = zipSync({
      "research/pure-vault.md": encoder.encode("---\ntitle: Pure Vault Doc\nkind: article\n---\n\nbody\n"),
    });
    const pureObsidian = await postImportZipJson(server.baseUrl, pureObsidianZip, "pure.zip", spaceId);
    expect(pureObsidian.status).toBe(201);
    expect(pureObsidian.body.completeness).toBe("complete");
    expect(
      (pureObsidian.body.manifestDiagnostics ?? []).some((d) => d.code === "missing_manifest"),
    ).toBe(false);

    const warningsOnlyZip = zipSync({
      "research/warnings-only.md": encoder.encode("---\ntitle: Warnings Only Doc\nkind: article\n---\n\nbody\n"),
      "_inkade/warnings.json": encoder.encode(JSON.stringify(["legacy warning"])),
    });
    const warningsOnly = await postImportZipJson(
      server.baseUrl,
      warningsOnlyZip,
      "warnings-only.zip",
      spaceId,
    );
    expect(warningsOnly.status).toBe(201);
    expect(warningsOnly.body.completeness).toBe("partial");
    expect(
      (warningsOnly.body.manifestDiagnostics ?? []).some(
        (d) => d.manifestPath === "_inkade/backup-manifest.json" && d.code === "missing_manifest",
      ),
    ).toBe(true);
  });
});
