import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, spyOn, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import {
  asAttachmentId,
  asSpaceId,
  DOCX_MIME_TYPE,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
  InkadeError,
  type AttachmentId,
} from "@inkade/core";
import { createInkadeDbKernel, createSqliteDatabase, DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, seedDefaultWorkspace } from "@inkade/db";
import { safeUnzipEntries } from "../../lib/safe-unzip.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
  waitForCondition,
} from "../../test/harness.ts";
import type { ResolvedBlobHandle } from "../blob/object-store.ts";
import { ComputeJobError } from "../compute/compute-job-runner.ts";
import { COMPUTE_ERROR_CODES } from "../compute/job-protocol.ts";
import { AttachmentStageSession, StreamingZipWriter } from "./streaming-zip-writer.ts";
import {
  createPrivateExportTempPath,
  createTempFileReadableStream,
  resolveExportTempDir,
} from "./temp-file-stream.ts";
import { withReadonlyWalSnapshot } from "./wal-snapshot.ts";
import { rewriteExportedAttachmentUrls } from "./workspace-planner.ts";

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

/**
 * Captures `lsof -p <pid>` output via a temp file instead of a pipe so shared jsdom test shards
 * on macOS Bun 1.3.14 never drop child stdout to 0 bytes.
 */
async function listProcessOpenFdsMatching(needle: string): Promise<string[]> {
  const outPath = join(tmpdir(), `inkade-lsof-${process.pid}-${crypto.randomUUID()}.txt`);
  try {
    Bun.spawnSync(["lsof", "-p", String(process.pid)], {
      stdout: Bun.file(outPath),
      stderr: "ignore",
    });
    const output = await Bun.file(outPath).text();
    return output.split("\n").filter((line) => line.includes(needle));
  } finally {
    rmSync(outPath, { force: true });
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

  test("6. HEAD /api/v1/export/zip returns Content-Length + receipt headers with zero temp residue, and raw TCP GET completes or cleans up on destroy", async () => {
    const server = await startTestServer({ prefix: "inkade-head-zip-" });
    const owner = makeOwnerPrincipal();
    const tmpDir = join(server.dataDir, "tmp");
    const payload = makeIncompressibleBytes(512 * 1024, 0x55aa1234);
    const upload = await uploadBinaryAttachment(server.baseUrl, "head-probe.png", "image/png", payload);
    await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "HEAD Probe Doc",
      contentMarkdown: `# HEAD Probe\n\n![img](${upload.downloadUrl})\n`,
    });

    const countExportAudits = async (): Promise<number> => {
      const logs = await server.instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, {
        limit: 100,
      });
      return logs.filter((entry) => entry.action === "workspace.export.zip").length;
    };

    const auditsBeforeHead = await countExportAudits();
    const headRes = await fetch(`${server.baseUrl}/api/v1/export/zip`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    const headLen = Number(headRes.headers.get("content-length"));
    expect(headLen).toBeGreaterThan(512 * 1024);
    expect(headRes.headers.get("x-inkade-export-completeness")).toBe("complete");
    expect(headRes.headers.get("x-inkade-export-attachments-count")).toBe("1");
    expect(headRes.headers.get("x-inkade-export-missing-attachments-count")).toBe("0");
    expect(Number(headRes.headers.get("x-inkade-export-documents-count"))).toBeGreaterThanOrEqual(1);
    expect(headRes.headers.get("access-control-expose-headers")).toContain("X-Inkade-Export-Completeness");
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    expect(listFilesInDir(tmpDir)).toEqual([]);
    // Idempotent HEAD probe must not mutate audit_logs.
    expect(await countExportAudits()).toBe(auditsBeforeHead);

    const getRes = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-length")).toBe(String(headLen));
    const getBytes = new Uint8Array(await getRes.arrayBuffer());
    // Stationary snapshots produce byte-for-byte identical lengths across HEAD and GET.
    expect(getBytes.byteLength).toBe(headLen);
    expect(await countExportAudits()).toBe(auditsBeforeHead + 1);
    const unpackedGet = unzipSync(getBytes);
    const extractedEntry = Object.entries(unpackedGet).find(([key]) =>
      key.startsWith("_attachments/") && key.endsWith("-head-probe.png"),
    );
    expect(extractedEntry).toBeDefined();
    expect(sha256Hex(extractedEntry![1])).toBe(sha256Hex(payload));
    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "GET cleanup after HEAD",
    });

    // Raw TCP socket.destroy() mid-transfer also deletes the temp ZIP deterministically.
    const parsedUrl = new URL(server.baseUrl);
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(
        { host: parsedUrl.hostname, port: Number(parsedUrl.port) },
        () => {
          socket.write(
            `GET /api/v1/export/zip HTTP/1.1\r\nHost: ${parsedUrl.host}\r\nConnection: close\r\n\r\n`,
          );
        },
      );
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });
    await waitForCondition(() => listFilesInDir(tmpDir).length === 0, {
      label: "TCP socket.destroy() deletes temp ZIP",
    });
  });

  test("6b. GET /api/v1/export/zip preserves Content-Length, X-Request-Id, dynamic CSP, CORS, sameSite headers, and HTTP/1.1 Connection: close TCP FIN for >= 2 MiB ZIPs", async () => {
    const prevSameSite = process.env["INKADE_SANDBOX_SAME_SITE"];
    const prevFrameAncestors = process.env["INKADE_FRAME_ANCESTORS"];
    process.env["INKADE_SANDBOX_SAME_SITE"] = "true";
    process.env["INKADE_FRAME_ANCESTORS"] = "https://embed.example.com";
    try {
      const server = await startTestServer({ prefix: "inkade-zip-headers-fin-" });
      const owner = makeOwnerPrincipal();
      const tmpDir = join(server.dataDir, "tmp");
      const largePayload = makeIncompressibleBytes(2 * 1024 * 1024 + 128 * 1024, 0x77cc1122);
      const upload = await uploadBinaryAttachment(
        server.baseUrl,
        "large-fin-probe.bin",
        "application/octet-stream",
        largePayload,
      );
      await server.instance.services.document.createDocument(owner, {
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        kind: "article",
        title: "Large FIN Probe Doc",
        contentMarkdown: `# Large FIN\n\n![bin](${upload.downloadUrl})\n`,
      });

      const parsedUrl = new URL(server.baseUrl);
      const rawHttp = (method: "HEAD" | "GET", extraHeaders: string) =>
        new Promise<{
          readonly statusLine: string;
          readonly headers: Readonly<Record<string, string>>;
          readonly bodyLength: number;
          readonly ended: boolean;
          readonly timedOut: boolean;
        }>((resolve, reject) => {
          const chunks: Buffer[] = [];
          let ended = false;
          let timedOut = false;
          let settled = false;
          const socket = net.connect(
            { host: parsedUrl.hostname, port: Number(parsedUrl.port) },
            () => {
              socket.write(
                `${method} /api/v1/export/zip HTTP/1.1\r\nHost: ${parsedUrl.host}\r\nOrigin: http://localhost:3000\r\n${extraHeaders}Connection: close\r\n\r\n`,
              );
            },
          );
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            timedOut = true;
            socket.destroy();
            finish();
          }, 5000);
          const finish = () => {
            clearTimeout(timer);
            const raw = Buffer.concat(chunks);
            const sep = raw.indexOf("\r\n\r\n");
            const headText = sep >= 0 ? raw.subarray(0, sep).toString("utf8") : raw.toString("utf8");
            const bodyLength = sep >= 0 ? raw.length - sep - 4 : 0;
            const lines = headText.split("\r\n");
            const headers: Record<string, string> = {};
            for (const line of lines.slice(1)) {
              const colon = line.indexOf(":");
              if (colon > 0) {
                headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
              }
            }
            resolve({ statusLine: lines[0] ?? "", headers, bodyLength, ended, timedOut });
          };
          socket.on("data", (chunk) =>
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk),
          );
          socket.on("end", () => {
            if (settled) return;
            settled = true;
            ended = true;
            finish();
          });
          socket.on("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          });
        });

      const head = await rawHttp("HEAD", "");
      expect(head.statusLine).toContain("200");
      expect(head.ended).toBe(true);
      expect(head.timedOut).toBe(false);
      const headLen = Number(head.headers["content-length"]);
      expect(headLen).toBeGreaterThan(2 * 1024 * 1024);
      expect(head.headers["x-request-id"]).toBeTruthy();
      expect(head.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
      expect(head.headers["vary"]?.toLowerCase()).toContain("origin");
      expect(head.headers["content-security-policy"]).toBe(
        "frame-ancestors https://embed.example.com",
      );
      expect(head.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(head.headers["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
      expect(head.headers["origin-agent-cluster"]).toBe("?1");

      const get = await rawHttp("GET", "");
      expect(get.statusLine).toContain("200");
      expect(get.timedOut).toBe(false);
      expect(get.ended).toBe(true);
      expect(get.headers["transfer-encoding"]).toBeUndefined();
      expect(get.headers["content-length"]).toBe(String(headLen));
      expect(get.bodyLength).toBe(headLen);
      expect(get.headers["x-request-id"]).toBeTruthy();
      expect(get.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
      expect(get.headers["vary"]?.toLowerCase()).toContain("origin");
      expect(get.headers["content-security-policy"]).toBe(
        "frame-ancestors https://embed.example.com",
      );
      expect(get.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(get.headers["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
      expect(get.headers["origin-agent-cluster"]).toBe("?1");
      expect(listFilesInDir(tmpDir)).toEqual([]);
    } finally {
      if (prevSameSite === undefined) {
        delete process.env["INKADE_SANDBOX_SAME_SITE"];
      } else {
        process.env["INKADE_SANDBOX_SAME_SITE"] = prevSameSite;
      }
      if (prevFrameAncestors === undefined) {
        delete process.env["INKADE_FRAME_ANCESTORS"];
      } else {
        process.env["INKADE_FRAME_ANCESTORS"] = prevFrameAncestors;
      }
    }
  });

  test("7. WAL snapshot closes all fds (+0 delta across 10 runs, busy=0 checkpoint), handles throw cleanup, and parses file: URIs", async () => {
    const app = await createTestApp({ prefix: "inkade-wal-fds-", inMemory: false });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = app.instance;
    const dbBase = realpathSync(app.dbPath);

    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "WAL FD Probe",
      contentMarkdown: "WAL body",
    });

    const listProcessDbFds = (targetBase: string) => listProcessOpenFdsMatching(targetBase);

    const runSnapshotPlan = async () =>
      await withReadonlyWalSnapshot(kernel, app.dbPath, async (snapshotKernel) => {
        const listed = await snapshotKernel.proseTree.listDocuments(owner.workspaceId, { limit: 20 });
        return listed.some((item) => item.id === doc.id);
      });

    // Warm 1st connection slot (SQLite POSIX fcntl lock cache), then assert +0 fd delta over 10 runs without GC.
    expect(await runSnapshotPlan()).toBe(true);
    const fdsAfterWarm = await listProcessDbFds(dbBase);
    const walFdsBefore = fdsAfterWarm.filter((line) => line.includes(`${dbBase}-wal`)).length;

    for (let i = 0; i < 10; i += 1) {
      expect(await runSnapshotPlan()).toBe(true);
    }
    const fdsAfter10 = await listProcessDbFds(dbBase);
    const walFdsAfter = fdsAfter10.filter((line) => line.includes(`${dbBase}-wal`)).length;
    expect(walFdsAfter).toBe(walFdsBefore);
    expect(fdsAfter10.length).toBe(fdsAfterWarm.length);

    // Phase 2 pause + concurrent write + PRAGMA wal_checkpoint(TRUNCATE) must immediately return busy=0, wal=0.
    const att = await services.attachment.uploadAttachment(owner, {
      filename: "wal-ckpt.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("checkpoint-payload"),
    });
    await kernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      entityType: "document",
      entityId: doc.id,
      attachmentId: att.attachment.id,
      role: "inline",
    });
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
    try {
      await phase2Entered;
      await services.document.createDocument(owner, {
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        kind: "article",
        title: "Concurrent Write Before Truncate",
        contentMarkdown: "concurrent",
      });
      await Promise.all([
        services.semanticSearch.drainPendingJobs(),
        services.blobProcessors.drainPendingJobs(),
      ]);
      const ckptConn = new Database(app.dbPath);
      try {
        ckptConn.exec("PRAGMA busy_timeout = 5000;");
        const started = performance.now();
        const ckpt = ckptConn.query("PRAGMA wal_checkpoint(TRUNCATE);").all() as readonly {
          readonly busy: number;
          readonly log: number;
        }[];
        const elapsedMs = performance.now() - started;
        expect(ckpt[0]?.busy).toBe(0);
        expect(ckpt[0]?.log).toBe(0);
        expect(elapsedMs).toBeLessThan(1_000);
        expect(statSync(`${app.dbPath}-wal`).size).toBe(0);
      } finally {
        ckptConn.close(true);
      }
      releasePhase2();
      await exportPromise;
    } finally {
      releasePhase2();
      services.attachment.resolveDownloadBlob = origResolve;
    }

    // Throwing buildReadonlyDrizzleDb must not leak roSqlite fds.
    class BrokenSession {
      constructor() {
        throw new Error("simulated drizzle session error");
      }
    }
    const dbProto = Object.getPrototypeOf(kernel.db) as object | null;
    const brokenFakeDb = Object.create(dbProto) as typeof kernel.db;
    Object.defineProperty(brokenFakeDb, "dialect", {
      value: Object.getOwnPropertyDescriptor(kernel.db, "dialect")?.value,
      enumerable: true,
    });
    Object.defineProperty(brokenFakeDb, "session", {
      value: Object.create(BrokenSession.prototype) as object,
      enumerable: true,
    });
    const brokenKernel = { ...kernel, db: brokenFakeDb };
    const fdsBeforeThrows = (await listProcessDbFds(dbBase)).length;
    for (let i = 0; i < 5; i += 1) {
      let caught: unknown = null;
      try {
        await withReadonlyWalSnapshot(brokenKernel, app.dbPath, () => Promise.resolve(true));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
    }
    expect((await listProcessDbFds(dbBase)).length).toBe(fdsBeforeThrows);

    // file: URI DB opens an isolated readonly snapshot while ?mode=memory falls back cleanly.
    const uriTempDir = mkdtempSync(join(tmpdir(), "inkade-uri-wal-"));
    try {
      const uriFilePath = join(uriTempDir, "space name.db");
      const uriSpec = `file:${encodeURI(uriFilePath)}?mode=rwc`;
      const uriBundle = createSqliteDatabase(uriSpec, { useInlineMigrations: true });
      try {
        const uriKernel = createInkadeDbKernel(uriBundle.sqlite, uriBundle.db);
        await seedDefaultWorkspace(uriKernel);
        const isolated = await withReadonlyWalSnapshot(uriKernel, uriSpec, async (snapKernel) => {
          const created = await uriKernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
            spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
            kind: "article",
            title: "URI Concurrent Write",
            contentMarkdown: "after snapshot",
            tags: [],
          });
          return await snapKernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, created.id);
        });
        expect(isolated).toBeNull();
      } finally {
        uriBundle.sqlite.close();
      }

      const memUri = `file:${join(uriTempDir, "mem.db")}?mode=memory&cache=shared`;
      const memBundle = createSqliteDatabase(memUri, { useInlineMigrations: true });
      try {
        const memKernel = createInkadeDbKernel(memBundle.sqlite, memBundle.db);
        const sameKernel = await withReadonlyWalSnapshot(memKernel, memUri, (snap) =>
          Promise.resolve(snap === memKernel),
        );
        expect(sameKernel).toBe(true);
      } finally {
        memBundle.sqlite.close();
      }
      expect(existsSync(join(process.cwd(), "file:"))).toBe(false);
    } finally {
      rmSync(uriTempDir, { recursive: true, force: true });
    }
  });

  test("8. P1-1 TOCTOU: deleting a bound doc attachment between Phase 1 and Phase 2 reports partial while scoped out-of-scope live attachment stays silent", async () => {
    const server = await startTestServer({ prefix: "inkade-toctou-doc-" });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = server.instance;

    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "TOCTOU Doc",
      contentMarkdown: "Initial",
    });
    const att = await services.attachment.uploadAttachment(owner, {
      filename: "toctou.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("toctou-bytes"),
    });
    await kernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      entityType: "document",
      entityId: doc.id,
      attachmentId: att.attachment.id,
      role: "inline",
    });

    // Trigger Phase 2 after Phase 1 finishes by hooking getAttachment in Phase 2 to tombstone att.
    const origGetAtt = services.attachment.getAttachment.bind(services.attachment);
    let deletedInPhase2 = false;
    services.attachment.getAttachment = async (principal, attachmentId) => {
      if (!deletedInPhase2 && attachmentId === att.attachment.id) {
        deletedInPhase2 = true;
        const db = new Database(server.dbPath);
        db.query("UPDATE blobs SET deleted_at = ? WHERE id = ?").run(
          new Date().toISOString(),
          att.attachment.id,
        );
        db.close();
      }
      return await origGetAtt(principal, attachmentId);
    };

    try {
      const exported = await services.export.exportWorkspaceZip(owner);
      expect(exported.completeness).toBe("partial");
      expect(exported.missingAttachmentsCount).toBe(1);
      const entries = unzipSync(exported.bytes);
      const attManifest = JSON.parse(strFromU8(entries["_inkade/attachments.json"]!)) as {
        readonly completeness: string;
        readonly missingAttachments: readonly { readonly attachmentId: string; readonly reason: string }[];
      };
      const backupManifest = JSON.parse(strFromU8(entries["_inkade/backup-manifest.json"]!)) as {
        readonly completeness: string;
      };
      expect(attManifest.completeness).toBe("partial");
      expect(attManifest.missingAttachments).toEqual([
        { attachmentId: att.attachment.id, reason: "missing_file" },
      ]);
      expect(backupManifest.completeness).toBe("partial");
    } finally {
      services.attachment.getAttachment = origGetAtt;
    }

    // Trash doc from the TOCTOU check so scoped export isolates only the live out-of-scope check.
    await services.document.trashDocument(owner, doc.id);

    // Live out-of-scope attachment referenced by scoped token stays silently skipped (zero oracle leak).
    const secretDoc = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      kind: "article",
      title: "Secret Inbox Doc",
      contentMarkdown: "secret",
    });
    const secretAtt = await services.attachment.uploadAttachment(owner, {
      filename: "secret-live.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("top-secret-live-bytes"),
    });
    await kernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      entityType: "document",
      entityId: secretDoc.id,
      attachmentId: secretAtt.attachment.id,
      role: "inline",
    });
    const scopedWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      allowedEntityTypes: ["space", "document", "attachment_meta"],
    });
    await services.document.createDocument(scopedWriter, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Public Ref To Secret",
      contentMarkdown: `![ref](/api/v1/attachments/${secretAtt.attachment.id}/download)`,
    });
    const scopedReader = makeScopedPrincipal({
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      allowedEntityTypes: ["space", "document", "attachment_meta"],
    });
    const scopedExport = await services.export.exportWorkspaceZip(scopedReader);
    const scopedEntries = unzipSync(scopedExport.bytes);
    const scopedAttManifest = JSON.parse(strFromU8(scopedEntries["_inkade/attachments.json"]!)) as {
      readonly completeness: string;
      readonly attachments: readonly unknown[];
      readonly missingAttachments: readonly unknown[];
    };
    expect(scopedAttManifest.completeness).toBe("complete");
    expect(scopedAttManifest.attachments).toEqual([]);
    expect(scopedAttManifest.missingAttachments).toEqual([]);
    expect(strFromU8(scopedExport.bytes)).not.toContain("top-secret-live-bytes");
  });

  test("9. P2 regressions: finish close() EIO cleanup, cancel error isolation, cumulative budget details, URL prefix collision, and isolated temp dir", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "inkade-p2-unit-"));
    try {
      // P2-1: finish() close() error still allows abortAndCleanup() to delete temp ZIP.
      const finishFailPath = createPrivateExportTempPath(tempRoot, "finish-fail", ".zip");
      const writer = await StreamingZipWriter.create({ filePath: finishFailPath });
      await writer.addTextEntry("hello.txt", "world");
      const handleField = (writer as unknown as { handle: { close: () => Promise<void> } | null }).handle;
      expect(handleField).not.toBeNull();
      const origClose = handleField!.close.bind(handleField);
      handleField!.close = async () => {
        await origClose();
        throw new Error("simulated close EIO");
      };
      let closeErr: unknown = null;
      try {
        await writer.finish();
      } catch (err) {
        closeErr = err;
      }
      expect(closeErr).toBeInstanceOf(Error);
      await writer.abortAndCleanup();
      expect(existsSync(finishFailPath)).toBe(false);

      // P2-2: stream overflow + failing reader.cancel() returns byte_size_mismatch; cumulative budget details.
      const stageDir = join(tempRoot, "stage");
      mkdirSync(stageDir, { recursive: true });
      const stage = new AttachmentStageSession(stageDir);
      try {
        const fakeAttachment = {
          id: asAttachmentId("att_stage_probe"),
          workspaceId: DEFAULT_WORKSPACE_ID,
          filename: "probe.bin",
          mimeType: "application/octet-stream",
          byteSize: 4,
          sha256: sha256Hex(new Uint8Array([1, 2, 3, 4])),
          storageKey: "ws_default/probe",
          extractedText: null,
          extractionStatus: "none" as const,
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          deletedAt: null,
        };
        const overStreamHandle: ResolvedBlobHandle = {
          attachment: fakeAttachment,
          storageKey: fakeAttachment.storageKey,
          head: { size: 4 },
          store: {
            driver: "local",
            putIfAbsent: () => Promise.resolve(false),
            getBytes: () => Promise.resolve(null),
            head: () => Promise.resolve({ size: 4 }),
            deleteObject: () => Promise.resolve(),
            openReadStream: () =>
              Promise.resolve({
                totalBytes: 4,
                start: 0,
                end: 3,
                stream: new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(new Uint8Array([1, 2, 3, 4, 5, 6]));
                  },
                  cancel() {
                    return Promise.reject(new Error("simulated cancel failure"));
                  },
                }),
              }),
          },
        };
        const overRes = await stage.stageFromBlobHandle(overStreamHandle, {
          currentUncompressedBytes: 0,
          maxTotalBytes: 100,
        });
        expect(overRes).toEqual({ ok: false, reason: "byte_size_mismatch" });

        // Head mismatch > remaining budget isolates as byte_size_mismatch instead of budget crash.
        const bloatedRes = await stage.stageFromBlobHandle(
          { ...overStreamHandle, head: { size: 500 } },
          { currentUncompressedBytes: 90, maxTotalBytes: 100 },
        );
        expect(bloatedRes).toEqual({ ok: false, reason: "byte_size_mismatch" });

        // Exact head === byteSize exceeding remaining budget throws cumulative uncompressedBytes.
        let budgetErr: unknown = null;
        try {
          await stage.stageFromBlobHandle(overStreamHandle, {
            currentUncompressedBytes: 98,
            maxTotalBytes: 100,
          });
        } catch (err) {
          budgetErr = err;
        }
        expect(budgetErr).toBeInstanceOf(InkadeError);
        expect((budgetErr as InkadeError).details).toEqual({
          uncompressedBytes: 102,
          maxTotalBytes: 100,
        });
      } finally {
        await stage.close();
      }

      // P2-5: relative + absolute URL prefix collision rewrite.
      const attId = "att_123";
      const relUrl = `/api/v1/attachments/${attId}/download`;
      const absUrl = `https://example.com/api/v1/attachments/${attId}/download`;
      const rewritten = rewriteExportedAttachmentUrls(
        `![a](${relUrl}) ![b](${absUrl})`,
        [
          { rawUrl: relUrl, normalizedUrl: relUrl, attachmentId: attId },
          { rawUrl: absUrl, normalizedUrl: relUrl, attachmentId: attId },
        ],
        new Map([[attId, "_attachments/att_123-pic.png"]]),
        "research/doc.md",
      );
      expect(rewritten).toBe(
        "![a](../_attachments/att_123-pic.png) ![b](../_attachments/att_123-pic.png)",
      );

      // P2-6: resolveExportTempDir() without dataDir returns distinct isolated mkdtemp dirs.
      const dirA = resolveExportTempDir();
      const dirB = resolveExportTempDir();
      try {
        expect(dirA).not.toBe(dirB);
        expect(basename(dirA).startsWith("inkade-export-")).toBe(true);
        expect(basename(dirB).startsWith("inkade-export-")).toBe(true);
      } finally {
        rmSync(dirA, { recursive: true, force: true });
        rmSync(dirB, { recursive: true, force: true });
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("10. pre-header Bun.serve abort (AbortController.abort & socket.destroy) and AbortSignal stream abort leave zero temp ZIP or fd leaks", async () => {
    const server = await startTestServer({ prefix: "inkade-pre-header-abort-" });
    const owner = makeOwnerPrincipal();
    const tmpDir = join(server.dataDir, "tmp");
    const listTmpFds = () => listProcessOpenFdsMatching(tmpDir);

    const payload = makeIncompressibleBytes(512 * 1024, 0x13572468);
    const upload = await uploadBinaryAttachment(
      server.baseUrl,
      "pre-header.png",
      "image/png",
      payload,
    );
    await server.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Pre-Header Abort Doc",
      contentMarkdown: `# Pre-Header Abort\n\n![img](${upload.downloadUrl})\n`,
    });

    const origAppFetch = server.instance.app.fetch.bind(server.instance.app);
    const origResolve = server.instance.services.attachment.resolveDownloadBlob.bind(
      server.instance.services.attachment,
    );
    let capturedSignal: AbortSignal | null = null;
    let enterPhase2!: () => void;
    let releasePhase2!: () => void;
    let phase2Entered = new Promise<void>((resolve) => {
      enterPhase2 = resolve;
    });
    let phase2Released = new Promise<void>((resolve) => {
      releasePhase2 = resolve;
    });
    const resetPhase2Barrier = () => {
      capturedSignal = null;
      phase2Entered = new Promise<void>((resolve) => {
        enterPhase2 = resolve;
      });
      phase2Released = new Promise<void>((resolve) => {
        releasePhase2 = resolve;
      });
    };

    server.instance.app.fetch = (req, env) => {
      capturedSignal = req.signal;
      return origAppFetch(req, env);
    };
    server.instance.services.attachment.resolveDownloadBlob = async (principal, attachmentId) => {
      enterPhase2();
      await phase2Released;
      return await origResolve(principal, attachmentId);
    };

    try {
      // 1. AbortController.abort() while exportWorkspaceZipToFile is still packing (before headers).
      const ac = new AbortController();
      const fetchErrPromise = fetch(`${server.baseUrl}/api/v1/export/zip`, {
        signal: ac.signal,
      }).catch((err: unknown) => err);
      await phase2Entered;
      expect(listFilesInDir(tmpDir).length).toBeGreaterThan(0);
      ac.abort();
      await fetchErrPromise;
      await waitForCondition(() => capturedSignal?.aborted === true, {
        label: "Bun.serve req.signal aborted via AbortController before response headers",
      });
      releasePhase2();
      await waitForCondition(
        async () => listFilesInDir(tmpDir).length === 0 && (await listTmpFds()).length === 0,
        { label: "pre-header AbortController.abort cleans temp ZIP and fds" },
      );

      // 2. Raw TCP socket.destroy() while exportWorkspaceZipToFile is packing (before headers).
      resetPhase2Barrier();
      const parsedUrl = new URL(server.baseUrl);
      let receivedBytes = 0;
      const socket = net.connect({
        host: parsedUrl.hostname,
        port: Number(parsedUrl.port),
      });
      socket.on("data", (chunk) => {
        receivedBytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => {
          socket.write(
            `GET /api/v1/export/zip HTTP/1.1\r\nHost: ${parsedUrl.host}\r\nConnection: close\r\n\r\n`,
          );
          resolve();
        });
        socket.once("error", reject);
      });
      await phase2Entered;
      expect(receivedBytes).toBe(0);
      expect(listFilesInDir(tmpDir).length).toBeGreaterThan(0);
      socket.destroy();
      await waitForCondition(() => capturedSignal?.aborted === true, {
        label: "Bun.serve req.signal aborted via socket.destroy before response headers",
      });
      releasePhase2();
      await waitForCondition(
        async () => listFilesInDir(tmpDir).length === 0 && (await listTmpFds()).length === 0,
        { label: "pre-header socket.destroy cleans temp ZIP and fds" },
      );
    } finally {
      releasePhase2();
      server.instance.app.fetch = origAppFetch;
      server.instance.services.attachment.resolveDownloadBlob = origResolve;
    }

    // 3. Direct createTempFileReadableStream AbortSignal coverage (pre-aborted and post-pull abort).
    const preAbortedController = new AbortController();
    preAbortedController.abort();
    const preAbortedPath = createPrivateExportTempPath(
      resolveExportTempDir(server.dataDir),
      "pre-aborted",
      ".bin",
    );
    await Bun.write(preAbortedPath, new Uint8Array(64 * 1024));
    let preCleaned = false;
    const preStream = createTempFileReadableStream(preAbortedPath, {
      signal: preAbortedController.signal,
      onCleanup: () => {
        preCleaned = true;
      },
    });
    const preStep = await preStream.getReader().read();
    expect(preStep.done).toBe(true);
    await waitForCondition(() => preCleaned && listFilesInDir(tmpDir).length === 0, {
      label: "pre-aborted signal stream cleans temp file",
    });

    const midController = new AbortController();
    const midAbortPath = createPrivateExportTempPath(
      resolveExportTempDir(server.dataDir),
      "mid-aborted",
      ".bin",
    );
    await Bun.write(midAbortPath, new Uint8Array(256 * 1024));
    let midCleaned = false;
    const midStream = createTempFileReadableStream(midAbortPath, {
      chunkSize: 16 * 1024,
      signal: midController.signal,
      onCleanup: () => {
        midCleaned = true;
      },
    });
    const midReader = midStream.getReader();
    const firstRead = await midReader.read();
    expect(firstRead.done).toBe(false);
    expect((await listTmpFds()).some((line) => line.includes(basename(midAbortPath)))).toBe(true);
    // Abort signal without calling reader.cancel(), simulating Bun dropping the stream.
    midController.abort();
    await waitForCondition(
      async () =>
        midCleaned &&
        listFilesInDir(tmpDir).length === 0 &&
        (await listTmpFds()).every((line) => !line.includes(basename(midAbortPath))),
      { label: "mid-stream AbortSignal closes fd and unlinks temp file without cancel()" },
    );
    // At most 1 chunk could have been pre-pulled into the ReadableStream's HWM=1 queue before abort.
    let drainedAfterAbort = 0;
    let endedAfterAbort = false;
    for (let i = 0; i < 3; i += 1) {
      const step = await midReader.read();
      if (step.done) {
        endedAfterAbort = true;
        break;
      }
      drainedAfterAbort += step.value.byteLength;
    }
    expect(endedAfterAbort).toBe(true);
    expect(drainedAfterAbort).toBeLessThanOrEqual(16 * 1024);
  });

  test("11. WAL snapshot isolates per-statement finalize() errors so remaining statements finalize with zero fd leak", async () => {
    const app = await createTestApp({ prefix: "inkade-wal-finalize-iso-", inMemory: false });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = app.instance;
    const dbBase = realpathSync(app.dbPath);

    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Finalize Isolation Doc",
      contentMarkdown: "isolation body",
    });

    const listDbFds = () => listProcessOpenFdsMatching(dbBase);

    // Warm first readonly connection slot before measuring fd delta.
    await withReadonlyWalSnapshot(kernel, app.dbPath, async (snapKernel) => {
      await snapKernel.proseTree.listDocuments(owner.workspaceId, { limit: 5 });
    });
    const baselineFds = await listDbFds();
    const baselineWalFds = baselineFds.filter((line) => line.includes(`${dbBase}-wal`)).length;

    let totalTrackedInRun = 0;
    let firstFinalizeThrows = 0;
    const finalizedRemaining = new Set<number>();

    const patchProtoMethod = (methodName: "query" | "prepare"): (() => void) => {
      const origDesc = Object.getOwnPropertyDescriptor(Database.prototype, methodName);
      if (!origDesc || typeof origDesc.value !== "function") {
        throw new Error(`Missing Database.prototype.${methodName}`);
      }
      const origFn = origDesc.value as (
        this: Database,
        ...args: unknown[]
      ) => { finalize: () => void };
      const wrapped = function (this: Database, ...args: unknown[]) {
        const stmt = origFn.apply(this, args);
        if (this !== kernel.sqlite) {
          const stmtIndex = totalTrackedInRun;
          totalTrackedInRun += 1;
          const origFinalize = stmt.finalize.bind(stmt);
          stmt.finalize = () => {
            if (stmtIndex === 0 && firstFinalizeThrows === 0) {
              firstFinalizeThrows += 1;
              throw new Error("simulated first stmt.finalize() failure");
            }
            if (stmtIndex > 0) {
              finalizedRemaining.add(stmtIndex);
            }
            origFinalize();
          };
        }
        return stmt;
      };
      Object.defineProperty(Database.prototype, methodName, { ...origDesc, value: wrapped });
      return () => {
        Object.defineProperty(Database.prototype, methodName, origDesc);
      };
    };

    for (let run = 0; run < 5; run += 1) {
      totalTrackedInRun = 0;
      firstFinalizeThrows = 0;
      finalizedRemaining.clear();
      const restoreQuery = patchProtoMethod("query");
      const restorePrepare = patchProtoMethod("prepare");
      try {
        const result = await withReadonlyWalSnapshot(kernel, app.dbPath, async (snapKernel) => {
          const listed = await snapKernel.proseTree.listDocuments(owner.workspaceId, { limit: 10 });
          const fetched = await snapKernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
          return { count: listed.length, foundId: fetched?.id };
        });
        expect(result.foundId).toBe(doc.id);
        expect(result.count).toBeGreaterThanOrEqual(1);
        expect(totalTrackedInRun).toBeGreaterThanOrEqual(3);
        expect(firstFinalizeThrows).toBe(1);
        expect(finalizedRemaining.size).toBe(totalTrackedInRun - 1);
      } finally {
        restorePrepare();
        restoreQuery();
      }
    }

    const afterFds = await listDbFds();
    const afterWalFds = afterFds.filter((line) => line.includes(`${dbBase}-wal`)).length;
    expect(afterWalFds).toBe(baselineWalFds);
    expect(afterFds.length).toBe(baselineFds.length);

    const ckptConn = new Database(app.dbPath);
    try {
      ckptConn.exec("PRAGMA busy_timeout = 5000;");
      const ckpt = ckptConn.query("PRAGMA wal_checkpoint(TRUNCATE);").all() as readonly {
        readonly busy: number;
      }[];
      expect(ckpt[0]?.busy).toBe(0);
    } finally {
      ckptConn.close(true);
    }
  });
});
