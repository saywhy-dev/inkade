import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { unzipSync, zipSync, type Zippable } from "fflate";
import {
  asAttachmentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  workspaceBackupManifestSchema,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "../app.ts";

const encoder = new TextEncoder();
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

interface ProbeDiagnostic {
  readonly manifestPath: string;
  readonly severity: string;
  readonly code: string;
}

interface ProbeImportBody {
  readonly createdDocumentIds?: readonly string[];
  readonly completeness?: string;
  readonly manifestDiagnostics?: readonly ProbeDiagnostic[];
  readonly attachmentRestore?: { readonly completeness?: string };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function withIsolatedServer<T>(
  rootDir: string,
  name: string,
  fn: (ctx: {
    readonly instance: ReturnType<typeof createInkadeApp>;
    readonly baseUrl: string;
    readonly client: ReturnType<typeof createInkadeClient>;
  }) => Promise<T>,
): Promise<T> {
  const dataDir = join(rootDir, name);
  mkdirSync(dataDir, { recursive: false, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, http) => instance.fetch(req, http),
    });
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      return await fn({ instance, baseUrl, client: createInkadeClient({ baseUrl }) });
    } finally {
      await server.stop(true);
    }
  } finally {
    await instance.shutdown();
  }
}

async function exportWorkspaceZip(baseUrl: string): Promise<{
  readonly bytes: Uint8Array;
  readonly documentsCount: number;
  readonly completeness: string | null;
}> {
  const res = await fetch(`${baseUrl}/api/v1/export/zip`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) throw new Error("Export ZIP failed");
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    documentsCount: Number(res.headers.get("X-Inkade-Export-Documents-Count") ?? "0"),
    completeness: res.headers.get("X-Inkade-Export-Completeness"),
  };
}

async function importZipMultipart(
  baseUrl: string,
  zipBytes: Uint8Array,
  filename: string,
): Promise<{ readonly status: number; readonly body: ProbeImportBody }> {
  const form = new FormData();
  form.set("format", "obsidian");
  form.set("conflictPolicy", "rename");
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  form.set("file", new File([copy], filename, { type: "application/zip" }));
  const res = await fetch(`${baseUrl}/api/v1/import/commit`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  return { status: res.status, body: (await res.json()) as ProbeImportBody };
}

async function importZipJson(
  baseUrl: string,
  zipBytes: Uint8Array,
  filename: string,
): Promise<{ readonly status: number; readonly body: ProbeImportBody }> {
  const res = await fetch(`${baseUrl}/api/v1/import/commit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      format: "obsidian",
      filename,
      payloadBase64: Buffer.from(zipBytes).toString("base64"),
      conflictPolicy: "rename",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, body: (await res.json()) as ProbeImportBody };
}

const PROBE_WORKSPACE_ID = asWorkspaceId(DEFAULT_WORKSPACE_ID);
const PROBE_OWNER_ID = asUserId("usr_owner");

async function checkSmallRoundTrip(rootDir: string): Promise<boolean> {
  const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
  const boundBytes = encoder.encode("release-small-bound-bytes");
  const nodeAttBytes = encoder.encode("release-small-node-bytes");

  const exported = await withIsolatedServer(rootDir, "backup-small-src", async (src) => {
    const img = await src.client.attachments.upload({
      filename: "small-img.png",
      mimeType: "image/png",
      data: TINY_PNG,
    });
    const bound = await src.client.attachments.upload({
      filename: "small-bound.txt",
      mimeType: "text/plain",
      data: boundBytes,
    });
    const nodeAtt = await src.client.attachments.upload({
      filename: "small-node.txt",
      mimeType: "text/plain",
      data: nodeAttBytes,
    });
    const article = await src.client.documents.create({
      spaceId,
      kind: "article",
      title: "Small Article",
      contentMarkdown: `# Small Article\n\nLink: [[Small Outline]]\n\n![Img](/api/v1/attachments/${img.attachment.id}/download)\n`,
    });
    await src.instance.kernel.blob.bindEntityAttachment(PROBE_WORKSPACE_ID, {
      spaceId,
      entityType: "document",
      entityId: article.id,
      attachmentId: asAttachmentId(bound.attachment.id),
      role: "inline",
    });
    const outline = await src.client.documents.create({
      spaceId,
      kind: "outline",
      title: "Small Outline",
      contentMarkdown: "",
    });
    const node = await src.instance.kernel.proseTree.createOutlineNode(PROBE_WORKSPACE_ID, {
      documentId: outline.id,
      parentNodeId: null,
      contentMarkdown: "Small outline root",
    });
    await src.instance.kernel.blob.bindEntityAttachment(PROBE_WORKSPACE_ID, {
      spaceId,
      entityType: "outline_node",
      entityId: node.id,
      attachmentId: asAttachmentId(nodeAtt.attachment.id),
      role: "inline",
    });
    return exportWorkspaceZip(src.baseUrl);
  });

  if (exported.completeness !== "complete" || exported.documentsCount < 2) {
    throw new Error("Small export control failed");
  }
  const exportedEntries = unzipSync(exported.bytes);
  const rawBackupManifest = exportedEntries["_inkade/backup-manifest.json"];
  if (!rawBackupManifest) {
    throw new Error("Small export is missing _inkade/backup-manifest.json");
  }
  const parsedBackupManifest = workspaceBackupManifestSchema.safeParse(
    JSON.parse(new TextDecoder().decode(rawBackupManifest)),
  );
  const expectedJournalIdx =
    INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? -1;
  if (
    !parsedBackupManifest.success ||
    parsedBackupManifest.data.manifestVersion !== 1 ||
    parsedBackupManifest.data.syncProtocolVersion !== 4 ||
    parsedBackupManifest.data.dbSchemaJournalIdx !== expectedJournalIdx ||
    parsedBackupManifest.data.completeness !== "complete"
  ) {
    throw new Error("Small export _inkade/backup-manifest.json failed validation");
  }

  return withIsolatedServer(rootDir, "backup-small-dst", async (dst) => {
    const imported = await importZipJson(dst.baseUrl, exported.bytes, "small.zip");
    if (
      imported.status !== 201 ||
      imported.body.completeness !== "complete" ||
      (imported.body.manifestDiagnostics ?? []).some((d) => d.severity === "error")
    ) {
      return false;
    }
    const summaries = await dst.instance.kernel.proseTree.listDocumentSummaries(
      DEFAULT_WORKSPACE_ID,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    const articleSum = summaries.find((d) => d.title === "Small Article");
    const outlineSum = summaries.find((d) => d.title === "Small Outline");
    if (!articleSum || !outlineSum) return false;
    const article = await dst.client.documents.get(articleSum.id);
    if (!article.contentMarkdown.includes("[[Small Outline]]")) return false;
    const attMatch = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/.exec(
      article.contentMarkdown,
    );
    if (!attMatch?.[1]) return false;
    const downloadedImg = await dst.client.attachments.download(asAttachmentId(attMatch[1]));
    if (sha256Hex(downloadedImg) !== sha256Hex(TINY_PNG)) return false;

    const docBindings = await dst.instance.kernel.blob.listBindingsForEntity(
      DEFAULT_WORKSPACE_ID,
      { entityType: "document", entityId: article.id },
    );
    const boundHashes = await Promise.all(
      docBindings.map(async (b) => sha256Hex(await dst.client.attachments.download(b.attachmentId))),
    );
    if (!boundHashes.includes(sha256Hex(boundBytes))) return false;

    const nodes = (await dst.instance.kernel.proseTree.listOutlineNodes(outlineSum.id)).filter(
      (n) => n.deletedAt === null,
    );
    if (nodes.length !== 1) return false;
    const nodeBindings = await dst.instance.kernel.blob.listBindingsForEntity(
      DEFAULT_WORKSPACE_ID,
      { entityType: "outline_node", entityId: nodes[0]!.id },
    );
    if (nodeBindings.length === 0) return false;
    const downloadedNodeAtt = await dst.client.attachments.download(nodeBindings[0]!.attachmentId);
    return sha256Hex(downloadedNodeAtt) === sha256Hex(nodeAttBytes);
  });
}

async function checkScale2004RoundTrip(rootDir: string): Promise<boolean> {
  const totalDocs = 2004;
  const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
  const tailBytes = encoder.encode("release-scale-2004-bound-bytes");
  const tailHash = sha256Hex(tailBytes);
  const imgHash = sha256Hex(TINY_PNG);

  const exported = await withIsolatedServer(rootDir, "backup-scale-src", async (src) => {
    const img = await src.client.attachments.upload({
      filename: "scale-img.png",
      mimeType: "image/png",
      data: TINY_PNG,
    });
    const tailAtt = await src.client.attachments.upload({
      filename: "scale-tail.txt",
      mimeType: "text/plain",
      data: tailBytes,
    });
    await src.instance.kernel.tx.runInTx(async () => {
      for (let i = 1; i <= totalDocs; i += 1) {
        let body = `# Scale Probe ${i}\n\nTOKEN_SP_${i}.\n`;
        if (i === 1) {
          body += `\n[[Scale Probe ${totalDocs}]]\n![P](/api/v1/attachments/${img.attachment.id}/download)\n`;
        } else if (i === 1000) {
          body += `\n[[Scale Probe 1]]\n`;
        } else if (i === 2001) {
          body += `\n[[Scale Probe 1000]]\n`;
        } else if (i === totalDocs) {
          body += `\n[[Scale Probe 1]]\n`;
        }
        const doc = await src.instance.kernel.proseTree.createDocument(
          PROBE_WORKSPACE_ID,
          {
            spaceId,
            kind: "article",
            title: `Scale Probe ${i}`,
            slug: `scale-probe-${i}`,
            contentMarkdown: body,
          },
          { actorType: "human", actorId: PROBE_OWNER_ID, trustTier: "owner_authored" },
        );
        if (i === totalDocs) {
          await src.instance.kernel.blob.bindEntityAttachment(PROBE_WORKSPACE_ID, {
            spaceId,
            entityType: "document",
            entityId: doc.id,
            attachmentId: asAttachmentId(tailAtt.attachment.id),
            role: "inline",
          });
        }
      }
    });
    return exportWorkspaceZip(src.baseUrl);
  });

  if (
    exported.completeness !== "complete" ||
    exported.documentsCount < totalDocs ||
    Object.keys(unzipSync(exported.bytes)).length <= totalDocs
  ) {
    return false;
  }

  return withIsolatedServer(rootDir, "backup-scale-dst", async (dst) => {
    const imported = await importZipMultipart(dst.baseUrl, exported.bytes, "scale-2004.zip");
    if (
      imported.status !== 201 ||
      (imported.body.createdDocumentIds?.length ?? 0) < totalDocs ||
      imported.body.completeness !== "complete" ||
      (imported.body.manifestDiagnostics ?? []).some((d) => d.severity === "error")
    ) {
      return false;
    }
    const summaries = await dst.instance.kernel.proseTree.listDocumentSummaries(
      DEFAULT_WORKSPACE_ID,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    if (summaries.length < totalDocs) return false;
    for (const n of [1, 1000, 2001, totalDocs]) {
      const sum = summaries.find((d) => d.title === `Scale Probe ${n}`);
      if (!sum) return false;
      const full = await dst.client.documents.get(sum.id);
      if (!full.contentMarkdown.includes(`TOKEN_SP_${n}`)) return false;
      if (n === 1) {
        if (!full.contentMarkdown.includes(`[[Scale Probe ${totalDocs}]]`)) return false;
        const attMatch = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/.exec(
          full.contentMarkdown,
        );
        if (!attMatch?.[1]) return false;
        const imgBytes = await dst.client.attachments.download(asAttachmentId(attMatch[1]));
        if (sha256Hex(imgBytes) !== imgHash) return false;
      }
      if (n === totalDocs) {
        if (!full.contentMarkdown.includes("[[Scale Probe 1]]")) return false;
        const bindings = await dst.instance.kernel.blob.listBindingsForEntity(
          DEFAULT_WORKSPACE_ID,
          { entityType: "document", entityId: full.id },
        );
        if (bindings.length === 0) return false;
        const dl = await dst.client.attachments.download(bindings[0]!.attachmentId);
        if (sha256Hex(dl) !== tailHash) return false;
      }
    }
    return true;
  });
}

async function checkDiagnosticsRejectPartial(rootDir: string): Promise<boolean> {
  return withIsolatedServer(rootDir, "backup-diag-dst", async (dst) => {
    const partialEntries: Zippable = {
      "research/doc.md": encoder.encode("---\ntitle: Diag Doc\nkind: article\n---\n\nbody\n"),
      "_inkade/attachments.json": encoder.encode(
        JSON.stringify({
          version: 1,
          completeness: "complete",
          attachments: [
            {
              attachmentId: "att_missing_probe",
              entryPath: "_attachments/att_missing_probe.txt",
              filename: "missing.txt",
              mimeType: "text/plain",
              byteSize: 4,
              sha256: sha256Hex(encoder.encode("test")),
              bindings: [],
            },
          ],
          missingAttachments: [],
        }),
      ),
      "_inkade/spaces.json": encoder.encode(JSON.stringify([{ slugPath: "", name: "" }])),
      "_inkade/document-schemas.json": encoder.encode("{broken"),
    };
    const partialRes = await importZipJson(dst.baseUrl, zipSync(partialEntries), "partial.zip");
    const diags = partialRes.body.manifestDiagnostics ?? [];
    const partialFlagged =
      partialRes.status === 201 &&
      partialRes.body.completeness === "partial" &&
      partialRes.body.attachmentRestore?.completeness === "partial" &&
      diags.some((d) => d.manifestPath === "_inkade/attachments.json" && d.code === "missing_file") &&
      diags.some((d) => d.manifestPath === "_inkade/spaces.json" && d.code === "invalid_entry") &&
      diags.some((d) => d.manifestPath === "_inkade/document-schemas.json" && d.code === "malformed_manifest");

    const beforeCount = (
      await dst.instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;
    const corruptObjRes = await importZipJson(
      dst.baseUrl,
      zipSync({
        "research/blocked.md": encoder.encode("---\ntitle: Blocked\nkind: article\n---\n\nnope\n"),
        "_inkade/objects.json": encoder.encode("{\"version\":1,"),
      }),
      "corrupt-objects.zip",
    );
    const futureManifestRes = await importZipJson(
      dst.baseUrl,
      zipSync({
        "research/blocked-future.md": encoder.encode(
          "---\ntitle: Blocked Future\nkind: article\n---\n\nnope\n",
        ),
        "_inkade/backup-manifest.json": encoder.encode(
          JSON.stringify({
            manifestVersion: 99,
            syncProtocolVersion: 4,
            dbSchemaJournalIdx: 0,
            exportedAt: new Date().toISOString(),
            completeness: "complete",
          }),
        ),
      }),
      "future-manifest.zip",
    );
    const futureProtocolRes = await importZipJson(
      dst.baseUrl,
      zipSync({
        "research/blocked-proto.md": encoder.encode(
          "---\ntitle: Blocked Proto\nkind: article\n---\n\nnope\n",
        ),
        "_inkade/backup-manifest.json": encoder.encode(
          JSON.stringify({
            manifestVersion: 1,
            syncProtocolVersion: 99,
            dbSchemaJournalIdx: 0,
            exportedAt: new Date().toISOString(),
            completeness: "complete",
          }),
        ),
      }),
      "future-protocol.zip",
    );
    const corruptManifestRes = await importZipJson(
      dst.baseUrl,
      zipSync({
        "research/blocked-manifest.md": encoder.encode(
          "---\ntitle: Blocked Manifest\nkind: article\n---\n\nnope\n",
        ),
        "_inkade/backup-manifest.json": encoder.encode("{broken"),
      }),
      "corrupt-manifest.zip",
    );
    const afterCount = (
      await dst.instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;
    return (
      partialFlagged &&
      corruptObjRes.status === 400 &&
      futureManifestRes.status === 400 &&
      futureProtocolRes.status === 400 &&
      corruptManifestRes.status === 400 &&
      afterCount === beforeCount
    );
  });
}

export async function verifyBackupImport(rootDir: string) {
  const smallRoundTrip = await checkSmallRoundTrip(rootDir);
  if (!smallRoundTrip) {
    throw new Error("Small backup/import round-trip control failed");
  }
  const scale2004RoundTrip = await checkScale2004RoundTrip(rootDir);
  const diagnosticsRejectPartial = await checkDiagnosticsRejectPartial(rootDir);
  return {
    control: true,
    surface: "server-http",
    checks: {
      smallRoundTrip,
      scale2004RoundTrip,
      diagnosticsRejectPartial,
    },
  };
}
