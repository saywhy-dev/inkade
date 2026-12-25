import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, spyOn, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import {
  asSpaceId,
  DOCX_MIME_TYPE,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
  type AttachmentId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { safeUnzipEntries } from "../../lib/safe-unzip.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
  waitForCondition,
} from "../../test/harness.ts";
import { ComputeJobError } from "../compute/compute-job-runner.ts";
import { COMPUTE_ERROR_CODES } from "../compute/job-protocol.ts";
import { StreamingZipWriter } from "./streaming-zip-writer.ts";
import {
  createPrivateExportTempPath,
  createTempFileReadableStream,
  resolveExportTempDir,
} from "./temp-file-stream.ts";
import { withReadonlyWalSnapshot } from "./wal-snapshot.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Deterministic pseudo-random incompressible payload so DEFLATE cannot shrink it. */
function makeIncompressibleBytes(byteLength: number, seed = 0x9e3779b9): Uint8Array {
  const bytes = new Uint8Array(byteLength);
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, Math.floor(byteLength / 4));
  let x = seed >>> 0;
  for (let i = 0; i < words.length; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    words[i] = x >>> 0;
  }
  for (let i = words.length * 4; i < byteLength; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x & 0xff;
  }
  return bytes;
}

/** Reads ZIP local-file-header compression method (`0` = Store, `8` = Deflate) per entry name. */
function readZipEntryCompressionMethods(zipBytes: Uint8Array): Map<string, number> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const methods = new Map<string, number>();
  let offset = 0;
  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      offset += 1;
      continue;
    }
    const method = view.getUint16(offset + 10, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const name = new TextDecoder().decode(zipBytes.subarray(offset + 46, offset + 46 + nameLen));
    methods.set(name, method);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return methods;
}

function listFilesInDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

async function uploadBinaryAttachment(
  baseUrl: string,
  filename: string,
  mimeType: string,
  bytes: Uint8Array,
): Promise<{ readonly id: AttachmentId; readonly downloadUrl: string }> {
  const form = new FormData();
  const payload = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) as BlobPart;
  form.set("file", new Blob([payload], { type: mimeType }), filename);
  const res = await fetch(`${baseUrl}/api/v1/attachments`, {
    method: "POST",
    body: form,
  });
  expect(res.status).toBe(201);
  const json = (await res.json()) as {
    readonly attachment: { readonly id: AttachmentId };
    readonly downloadUrl: string;
  };
  return { id: json.attachment.id, downloadUrl: json.downloadUrl };
}

describe("Phase 2 Lane 2B: streaming ZIP export, WAL snapshot, cancel cleanup & exportDocx", () => {
  test("1. streams 54 MiB Store-only attachments + deflated docs with exact SHA-256 and enforces 64 MiB compressed ceiling with temp cleanup", async () => {
    const server = await startTestServer({ prefix: "inkade-stream-zip-54m-" });
    const owner = makeOwnerPrincipal();
    const tmpDir = join(server.dataDir, "tmp");

    // 3 incompressible .png binaries (20 + 20 + 14 = 54 MiB, each <= 25 MiB upload limit) use
    // Store-only (method 0) so the ZIP archive fits under 64 MiB without deflate CPU/heap bloat.
    const specs = [
      { name: "chunk-a.png", bytes: makeIncompressibleBytes(20 * 1024 * 1024, 0x12345678) },
      { name: "chunk-b.png", bytes: makeIncompressibleBytes(20 * 1024 * 1024, 0x23456789) },
      { name: "chunk-c.png", bytes: makeIncompressibleBytes(14 * 1024 * 1024, 0x3456789a) },
    ] as const;
    const uploadedParts: Array<{
      readonly id: AttachmentId;
      readonly downloadUrl: string;
      readonly sha: string;
      readonly size: number;
    }> = [];
    for (const spec of specs) {
      const uploaded = await uploadBinaryAttachment(server.baseUrl, spec.name, "image/png", spec.bytes);
      uploadedParts.push({
        id: uploaded.id,
        downloadUrl: uploaded.downloadUrl,
        sha: sha256Hex(spec.bytes),
        size: spec.bytes.byteLength,
      });
    }
    await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Large Binary Export Doc",
      contentMarkdown: [
        "# Large Binary Export",
        "",
        ...uploadedParts.map((part, idx) => `![Part ${idx + 1}](${part.downloadUrl})`),
      ].join("\n"),
    });

    const response = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Inkade-Export-Completeness")).toBe("complete");
    const zipBytes = new Uint8Array(await response.arrayBuffer());
    expect(zipBytes.byteLength).toBeGreaterThan(54 * 1024 * 1024);
    expect(zipBytes.byteLength).toBeLessThanOrEqual(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES);

    // Verify exact Content-Length is emitted at the Hono response boundary before Bun HTTP chunking.
    const directRes = await server.instance.app.request("http://localhost/api/v1/export/zip");
    expect(directRes.status).toBe(200);
    const declaredLength = Number(directRes.headers.get("Content-Length"));
    const directBytes = new Uint8Array(await directRes.arrayBuffer());
    expect(declaredLength).toBe(directBytes.byteLength);

    // Hybrid compression: .png is Store-only (0) while .md and .json use Deflate (8).
    const methods = readZipEntryCompressionMethods(zipBytes);
    expect(methods.get("_inkade/backup-manifest.json")).toBe(8);

    const unzipped = unzipSync(zipBytes);
    const safeEntries = safeUnzipEntries(zipBytes, {
      maxEntries: 16_000,
      maxTotalBytes: IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
      maxCompressedBytes: IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
    });
    for (const part of uploadedParts) {
      const pngEntryName = [...methods.keys()].find((k) => k.startsWith(`_attachments/${part.id}-`));
      expect(pngEntryName).toBeDefined();
      expect(methods.get(pngEntryName!)).toBe(0);
      expect(unzipped[pngEntryName!]!.byteLength).toBe(part.size);
      expect(sha256Hex(unzipped[pngEntryName!]!)).toBe(part.sha);
      const safePng = safeEntries.find((entry) => entry.path === pngEntryName);
      expect(safePng?.bytes.byteLength).toBe(part.size);
    }

    const backupManifest = JSON.parse(strFromU8(unzipped["_inkade/backup-manifest.json"]!)) as {
      readonly completeness: string;
    };
    expect(backupManifest.completeness).toBe("complete");
    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "temp directory cleanup after 54 MiB export",
    });

    // Adding a fourth 14 MiB incompressible binary pushes compressed ZIP > 64 MiB -> explicit 400 + zero temp leak.
    const extra14M = makeIncompressibleBytes(14 * 1024 * 1024, 0x87654321);
    const extraUpload = await uploadBinaryAttachment(server.baseUrl, "overflow.png", "image/png", extra14M);
    await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Overflow Export Doc",
      contentMarkdown: `# Overflow\n\n![Overflow](${extraUpload.downloadUrl})\n`,
    });

    const overRes = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(overRes.status).toBe(400);
    const overBody = (await overRes.json()) as { readonly error?: { readonly code?: string } };
    expect(overBody.error?.code).toBe("VALIDATION_ERROR");
    expect(listFilesInDir(tmpDir)).toEqual([]);

    // StreamingZipWriter also cleans up on explicit maxTotalBytes / maxEntries budget failures.
    const budgetPath = createPrivateExportTempPath(resolveExportTempDir(server.dataDir), "budget", ".zip");
    const smallBudgetWriter = await StreamingZipWriter.create({
      filePath: budgetPath,
      maxEntries: 1,
    });
    try {
      await smallBudgetWriter.addTextEntry("a.txt", "first");
      let entryErr: unknown = null;
      try {
        await smallBudgetWriter.addTextEntry("b.txt", "second");
      } catch (err) {
        entryErr = err;
      }
      expect(entryErr).toBeInstanceOf(Error);
    } finally {
      await smallBudgetWriter.abortAndCleanup();
    }
    expect(listFilesInDir(tmpDir)).toEqual([]);
  });

  test("2. downstream stream cancel closes file handles and deletes temp ZIP files deterministically", async () => {
    const server = await startTestServer({ prefix: "inkade-stream-cancel-" });
    const owner = makeOwnerPrincipal();
    const tmpDir = join(server.dataDir, "tmp");

    const payload = makeIncompressibleBytes(2 * 1024 * 1024, 0xabcdef01);
    const upload = await uploadBinaryAttachment(server.baseUrl, "cancel-probe.png", "image/png", payload);
    await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Cancel Probe Doc",
      contentMarkdown: `# Cancel Probe\n\n![Cancel](${upload.downloadUrl})\n`,
    });

    const response = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(response.status).toBe(200);
    expect(response.body).not.toBeNull();
    const reader = response.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(firstChunk.value?.byteLength ?? 0).toBeGreaterThan(0);
    await reader.cancel("client aborted export");

    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "HTTP export cancel deletes temp ZIP",
    });

    // Direct unit check on createTempFileReadableStream cancel vs EOF cleanup.
    const exportedFile = await server.instance.services.export.exportWorkspaceZipToFile(owner);
    expect(listFilesInDir(tmpDir)).toHaveLength(1);
    const directStream = exportedFile.openStream();
    const directReader = directStream.getReader();
    const chunk1 = await directReader.read();
    expect(chunk1.done).toBe(false);
    await directReader.cancel();
    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "direct stream cancel deletes temp ZIP",
    });

    // Also verify createTempFileReadableStream cleans up on EOF as well.
    const eofTempPath = createPrivateExportTempPath(resolveExportTempDir(server.dataDir), "eof-probe", ".bin");
    await Bun.write(eofTempPath, new Uint8Array(100_000));
    const eofReader = createTempFileReadableStream(eofTempPath, { chunkSize: 16 * 1024 }).getReader();
    let eofTotal = 0;
    for (;;) {
      const step = await eofReader.read();
      if (step.done) break;
      eofTotal += step.value.byteLength;
    }
    expect(eofTotal).toBe(100_000);
    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "EOF stream cleanup deletes temp file",
    });
  });

  test("3. WAL readonly snapshot isolates concurrent writes/deletes in Phase 1 and releases checkpoint before Phase 2 I/O", async () => {
    const app = await createTestApp({ prefix: "inkade-wal-snapshot-", inMemory: false });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = app.instance;

    const docA = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Snapshot Doc A",
      contentMarkdown: "Body A before concurrent delete",
    });
    const docB = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Snapshot Doc B",
      contentMarkdown: "Body B",
    });
    const att = await services.attachment.uploadAttachment(owner, {
      filename: "wal-note.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("wal-attachment-payload"),
    });
    await kernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      entityType: "document",
      entityId: docB.id,
      attachmentId: att.attachment.id,
      role: "inline",
    });

    // Direct Phase 1 WAL isolation check: concurrent delete + insert on primary kernel is invisible inside snapshot.
    const snapshotResult = await withReadonlyWalSnapshot(kernel, app.dbPath, async (snapshotKernel) => {
      const before = await snapshotKernel.proseTree.getDocumentById(owner.workspaceId, docA.id);
      await services.document.trashDocument(owner, docA.id);
      const docC = await services.document.createDocument(owner, {
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        kind: "article",
        title: "Concurrent Doc C",
        contentMarkdown: "Created after snapshot began",
      });
      const afterDeleteInSnapshot = await snapshotKernel.proseTree.getDocumentById(owner.workspaceId, docA.id);
      const afterCreateInSnapshot = await snapshotKernel.proseTree.getDocumentById(owner.workspaceId, docC.id);
      return { before, afterDeleteInSnapshot, afterCreateInSnapshot, docCId: docC.id };
    });

    expect(snapshotResult.before?.trashedAt).toBeNull();
    expect(snapshotResult.afterDeleteInSnapshot?.trashedAt).toBeNull();
    expect(snapshotResult.afterCreateInSnapshot).toBeNull();

    // End-to-end Phase 2 checkpoint check: pause attachment resolution in Phase 2 and verify WAL checkpoint succeeds (busy === 0).
    let enterPhase2!: () => void;
    const phase2Entered = new Promise<void>((resolve) => {
      enterPhase2 = resolve;
    });
    let releasePhase2!: () => void;
    const phase2Released = new Promise<void>((resolve) => {
      releasePhase2 = resolve;
    });
    const origResolve = services.attachment.resolveDownloadBlob.bind(services.attachment);
    services.attachment.resolveDownloadBlob = async (principal, attachmentId) => {
      enterPhase2();
      await phase2Released;
      return await origResolve(principal, attachmentId);
    };

    const exportPromise = services.export.exportWorkspaceZip(owner);
    let exported: Awaited<typeof exportPromise> | undefined;
    try {
      await phase2Entered;

      // WAL checkpoint(TRUNCATE) on an independent writer connection must NOT be blocked by any
      // lingering Phase 1 WAL read-only snapshot while Phase 2 attachment streaming is paused.
      const ckptConn = new Database(app.dbPath);
      try {
        ckptConn.exec("PRAGMA busy_timeout = 5000;");
        const checkpoint = ckptConn.query("PRAGMA wal_checkpoint(TRUNCATE);").all() as readonly {
          readonly busy: number;
        }[];
        expect(checkpoint[0]?.busy).toBe(0);
      } finally {
        ckptConn.close();
      }

      // Concurrent write while Phase 2 is in flight must not appear in the exported archive.
      await services.document.createDocument(owner, {
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        kind: "article",
        title: "Phase 2 Concurrent Doc D",
        contentMarkdown: "Must not appear in Phase 1 snapshot export",
      });

      releasePhase2();
      exported = await exportPromise;
      const entries = unzipSync(exported.bytes);
      const allMd = Object.entries(entries)
        .filter(([path]) => path.endsWith(".md"))
        .map(([, bytes]) => strFromU8(bytes))
        .join("\n");
      expect(allMd).toContain("Snapshot Doc B");
      expect(allMd).toContain("Concurrent Doc C");
      expect(allMd).not.toContain("Phase 2 Concurrent Doc D");
    } finally {
      releasePhase2();
      services.attachment.resolveDownloadBlob = origResolve;
      if (!exported) {
        await exportPromise.catch(() => undefined);
      }
    }
  });

  test("4. supports :memory: databases cleanly and degrades to partial without corrupting ZIP when attachment streams fail mid-read", async () => {
    const server = await startTestServer({ prefix: "inkade-mem-partial-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const doc = await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "In-Memory Export Doc",
      contentMarkdown: "# In-Memory\n\nBody text.",
    });

    // Clean :memory: export succeeds with completeness=complete.
    const cleanRes = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(cleanRes.status).toBe(200);
    expect(cleanRes.headers.get("X-Inkade-Export-Completeness")).toBe("complete");
    const cleanEntries = unzipSync(new Uint8Array(await cleanRes.arrayBuffer()));
    const cleanBackup = JSON.parse(strFromU8(cleanEntries["_inkade/backup-manifest.json"]!)) as {
      readonly completeness: string;
    };
    expect(cleanBackup.completeness).toBe("complete");

    // Inject mid-stream error on an attachment; ZIP must remain valid, contain no half-written attachment entry, and mark partial.
    const payload = encoder.encode("stream-will-fail-midway-0123456789");
    const uploaded = await server.instance.services.attachment.uploadAttachment(owner, {
      filename: "flaky.txt",
      mimeType: "text/plain",
      bytes: payload,
    });
    await server.instance.kernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      entityType: "document",
      entityId: doc.id,
      attachmentId: uploaded.attachment.id,
      role: "inline",
    });

    const origResolve = server.instance.services.attachment.resolveDownloadBlob.bind(
      server.instance.services.attachment,
    );
    server.instance.services.attachment.resolveDownloadBlob = async (principal, attachmentId) => {
      const resolved = await origResolve(principal, attachmentId);
      if (attachmentId !== uploaded.attachment.id) return resolved;
      return {
        ...resolved,
        store: {
          ...resolved.store,
          openReadStream: () =>
            Promise.resolve({
              totalBytes: payload.byteLength,
              start: 0,
              end: payload.byteLength - 1,
              stream: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(payload.subarray(0, 8));
                  controller.error(new Error("Simulated S3 mid-stream socket reset"));
                },
              }),
            }),
        },
      };
    };

    try {
      const partialRes = await fetch(`${server.baseUrl}/api/v1/export/zip`);
      expect(partialRes.status).toBe(200);
      expect(partialRes.headers.get("X-Inkade-Export-Completeness")).toBe("partial");
      expect(partialRes.headers.get("X-Inkade-Export-Missing-Attachments-Count")).toBe("1");

      const partialZip = new Uint8Array(await partialRes.arrayBuffer());
      const parsedEntries = safeUnzipEntries(partialZip, {
        maxEntries: 16_000,
        maxTotalBytes: IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
      });
      expect(parsedEntries.some((e) => e.path.startsWith("_attachments/"))).toBe(false);

      const attManifestRaw = parsedEntries.find((e) => e.path === "_inkade/attachments.json")?.bytes;
      expect(attManifestRaw).toBeDefined();
      const attManifest = JSON.parse(strFromU8(attManifestRaw!)) as {
        readonly completeness: string;
        readonly missingAttachments: readonly { readonly attachmentId: string; readonly reason: string }[];
      };
      expect(attManifest.completeness).toBe("partial");
      expect(attManifest.missingAttachments).toEqual([
        { attachmentId: uploaded.attachment.id, reason: "read_error" },
      ]);

      const backupRaw = parsedEntries.find((e) => e.path === "_inkade/backup-manifest.json")?.bytes;
      const backup = JSON.parse(strFromU8(backupRaw!)) as { readonly completeness: string };
      expect(backup.completeness).toBe("partial");
    } finally {
      server.instance.services.attachment.resolveDownloadBlob = origResolve;
    }
  });

  test("5. routes GET /api/v1/documents/:id/export?format=docx through computeJobRunner.exportDocx and propagates ComputeJobError", async () => {
    const server = await startTestServer({ prefix: "inkade-docx-runner-" });
    const owner = makeOwnerPrincipal();
    const img = await uploadBinaryAttachment(server.baseUrl, "chart.png", "image/png", TINY_PNG_BYTES);
    const doc = await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Subprocess DOCX Report",
      contentMarkdown: [
        "Paragraph with [Inkade Site](https://inkade.dev).",
        "",
        `![Chart](${img.downloadUrl})`,
      ].join("\n"),
    });

    const spy = spyOn(server.instance.services.computeJobRunner, "exportDocx");
    const res = await fetch(`${server.baseUrl}/api/v1/documents/${doc.id}/export?format=docx`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
    const docxBytes = new Uint8Array(await res.arrayBuffer());
    expect(Number(res.headers.get("content-length"))).toBe(docxBytes.byteLength);

    expect(spy).toHaveBeenCalledTimes(1);
    const [payload, opts] = spy.mock.calls[0]!;
    expect(payload.title).toBe("Subprocess DOCX Report");
    expect(payload.media).toHaveLength(1);
    expect(payload.media?.[0]?.url).toBe(img.downloadUrl);
    expect(opts).toEqual({ priority: "export" });

    const unzipped = unzipSync(docxBytes);
    expect(unzipped["word/media/image1.png"]).toEqual(TINY_PNG_BYTES);
    const docXml = strFromU8(unzipped["word/document.xml"]!);
    const relsXml = strFromU8(unzipped["word/_rels/document.xml.rels"]!);
    expect(docXml).toContain("Subprocess DOCX Report");
    expect(docXml).toContain("Inkade Site");
    expect(relsXml).toContain("https://inkade.dev");

    // ComputeJobError must propagate through the HTTP error boundary rather than being swallowed.
    spy.mockRejectedValueOnce(
      new ComputeJobError(COMPUTE_ERROR_CODES.ExecTimeout, "docx worker timed out", {
        retryable: true,
      }),
    );
    const errRes = await fetch(`${server.baseUrl}/api/v1/documents/${doc.id}/export?format=docx`);
    expect(errRes.status).toBe(503);
    const errJson = (await errRes.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(errJson.error?.code).toBe("SERVICE_UNAVAILABLE");
    spy.mockRestore();
  });
});
