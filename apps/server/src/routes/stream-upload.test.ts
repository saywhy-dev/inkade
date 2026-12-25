import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, test } from "bun:test";
import { InkadeError, sha256Hex } from "@inkade/core";
import { createTestApp, registerAutoCleanup } from "../test/harness.ts";
import {
  streamMultipartToTempFile,
  streamUploadToTempFile,
} from "./stream-upload.ts";

registerAutoCleanup();

const CHUNK_SIZE = 1024 * 1024;
const SIXTY_MIB = 60 * 1024 * 1024;

function listInkadeUploadTemps(): Set<string> {
  return new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith("inkade-upload-") && name.endsWith(".tmp")),
  );
}

function makePatternChunk(size: number, seed: number): Uint8Array {
  const chunk = new Uint8Array(size);
  chunk.fill(seed & 0xff);
  return chunk;
}

function createChunkedStream(
  totalBytes: number,
  chunkSize: number,
  options?: {
    readonly onCancel?: (reason?: unknown) => void;
    readonly failAfterBytes?: number;
    readonly stallAfterBytes?: number;
  },
): { readonly stream: ReadableStream<Uint8Array>; readonly expectedSha256: string } {
  const hasher = createHash("sha256");
  let produced = 0;
  let chunkIndex = 0;
  const fullChunks = Math.floor(totalBytes / chunkSize);
  const remainder = totalBytes % chunkSize;
  for (let i = 0; i < fullChunks; i += 1) {
    hasher.update(makePatternChunk(chunkSize, i));
  }
  if (remainder > 0) {
    hasher.update(makePatternChunk(remainder, fullChunks));
  }
  const expectedSha256 = hasher.digest("hex");

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (options?.failAfterBytes !== undefined && produced >= options.failAfterBytes) {
          controller.error(new Error("simulated upstream socket reset"));
          return;
        }
        if (options?.stallAfterBytes !== undefined && produced >= options.stallAfterBytes) {
          await new Promise(() => undefined);
          return;
        }
        if (produced >= totalBytes) {
          controller.close();
          return;
        }
        const nextSize = Math.min(chunkSize, totalBytes - produced);
        const chunk = makePatternChunk(nextSize, chunkIndex);
        chunkIndex += 1;
        produced += nextSize;
        controller.enqueue(chunk);
      },
      cancel(reason) {
        options?.onCancel?.(reason);
      },
    },
    new CountQueuingStrategy({ highWaterMark: 0 }),
  );
  return { stream, expectedSha256 };
}

function createMultipartStream(
  boundary: string,
  fields: Readonly<Record<string, string>>,
  file: {
    readonly name: string;
    readonly filename: string;
    readonly contentType: string;
    readonly totalBytes: number;
    readonly chunkSize: number;
  },
  options?: { readonly onCancel?: (reason?: unknown) => void },
): { readonly stream: ReadableStream<Uint8Array>; readonly expectedSha256: string } {
  const encoder = new TextEncoder();
  const preambleChunks: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) {
    preambleChunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
      ),
    );
  }
  preambleChunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  const epilogue = encoder.encode(`\r\n--${boundary}--\r\n`);
  const hasher = createHash("sha256");
  const fullChunks = Math.floor(file.totalBytes / file.chunkSize);
  const remainder = file.totalBytes % file.chunkSize;
  for (let i = 0; i < fullChunks; i += 1) {
    hasher.update(makePatternChunk(file.chunkSize, i + 17));
  }
  if (remainder > 0) {
    hasher.update(makePatternChunk(remainder, fullChunks + 17));
  }
  const expectedSha256 = hasher.digest("hex");

  let preambleIdx = 0;
  let fileProduced = 0;
  let chunkIdx = 0;
  let doneEpilogue = false;

  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (preambleIdx < preambleChunks.length) {
        const part = preambleChunks[preambleIdx++];
        if (part !== undefined) controller.enqueue(part);
        return;
      }
      if (fileProduced < file.totalBytes) {
        const nextSize = Math.min(file.chunkSize, file.totalBytes - fileProduced);
        controller.enqueue(makePatternChunk(nextSize, chunkIdx + 17));
        chunkIdx += 1;
        fileProduced += nextSize;
        return;
      }
      if (!doneEpilogue) {
        doneEpilogue = true;
        controller.enqueue(epilogue);
        return;
      }
      controller.close();
    },
    cancel(reason) {
      options?.onCancel?.(reason);
    },
  });
  return { stream, expectedSha256 };
}

describe("stream-upload helpers", () => {
  test("streams 60 MiB application/octet-stream to 0600 temp file with incremental SHA-256 and cleans up", async () => {
    const { stream, expectedSha256 } = createChunkedStream(SIXTY_MIB, CHUNK_SIZE);
    const req = new Request("http://127.0.0.1/upload", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-filename": encodeURIComponent("large report.pdf"),
        "x-inkade-mime-type": "application/pdf",
      },
      body: stream,
    });

    const result = await streamUploadToTempFile(req, {
      maxBytes: 64 * 1024 * 1024,
      defaultFilename: "fallback.bin",
      defaultMimeType: "application/octet-stream",
    });
    try {
      expect(result.file.byteSize).toBe(SIXTY_MIB);
      expect(result.file.sha256).toBe(expectedSha256);
      expect(result.file.filename).toBe("large report.pdf");
      expect(result.file.mimeType).toBe("application/pdf");
      const stat = await lstat(result.file.filePath);
      expect(stat.size).toBe(SIXTY_MIB);
      expect(stat.mode & 0o777).toBe(0o600);
    } finally {
      await result.cleanup();
    }
    expect(existsSync(result.file.filePath)).toBe(false);
    // Cleanup is idempotent.
    await result.cleanup();
  });

  test("streams 60 MiB multipart/form-data via @mjackson/multipart-parser to 0600 temp file and cleans up", async () => {
    const boundary = "----inkadeStreamBoundary60M";
    const { stream, expectedSha256 } = createMultipartStream(
      boundary,
      { format: "obsidian", conflictPolicy: "rename" },
      {
        name: "file",
        filename: "archive.zip",
        contentType: "application/zip",
        totalBytes: SIXTY_MIB,
        chunkSize: CHUNK_SIZE,
      },
    );
    const req = new Request("http://127.0.0.1/upload", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body: stream,
    });

    const result = await streamMultipartToTempFile(req, {
      maxBytes: 64 * 1024 * 1024,
      defaultFilename: "fallback.bin",
      defaultMimeType: "application/octet-stream",
    });
    try {
      expect(result.file).not.toBeNull();
      expect(result.file!.byteSize).toBe(SIXTY_MIB);
      expect(result.file!.sha256).toBe(expectedSha256);
      expect(result.file!.filename).toBe("archive.zip");
      expect(result.file!.mimeType).toBe("application/zip");
      expect(result.fields.get("format")).toBe("obsidian");
      expect(result.fields.get("conflictPolicy")).toBe("rename");
      const stat = await lstat(result.file!.filePath);
      expect(stat.mode & 0o777).toBe(0o600);
    } finally {
      await result.cleanup();
    }
    expect(existsSync(result.file!.filePath)).toBe(false);
  });

  test("enforces exact byte limit on octet-stream (declared & chunked) and multipart with zero temp residue", async () => {
    const before = listInkadeUploadTemps();
    const limit = 128;

    // 1. Exact limit succeeds.
    const exactStream = createChunkedStream(limit, 32);
    const exactRes = await streamUploadToTempFile(
      new Request("http://127.0.0.1/upload", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: exactStream.stream,
      }),
      { maxBytes: limit, defaultFilename: "exact.bin", defaultMimeType: "application/octet-stream" },
    );
    await exactRes.cleanup();

    // 2. Declared Content-Length = limit + 1 rejects immediately without creating a temp file.
    let declaredErr: unknown;
    try {
      await streamUploadToTempFile(
        new Request("http://127.0.0.1/upload", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(limit + 1),
          },
          body: new Uint8Array(limit + 1),
        }),
        { maxBytes: limit, defaultFilename: "over.bin", defaultMimeType: "application/octet-stream" },
      );
    } catch (err) {
      declaredErr = err;
    }
    expect(declaredErr).toBeInstanceOf(InkadeError);
    expect((declaredErr as InkadeError).code).toBe("VALIDATION_ERROR");

    // 3. Chunked limit + 1 cancels upstream and unlinks partial temp file.
    let chunkedCancelled = false;
    const overChunked = createChunkedStream(limit + 1, 32, {
      onCancel: () => {
        chunkedCancelled = true;
      },
    });
    let chunkedErr: unknown;
    try {
      await streamUploadToTempFile(
        new Request("http://127.0.0.1/upload", {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: overChunked.stream,
        }),
        { maxBytes: limit, defaultFilename: "over.bin", defaultMimeType: "application/octet-stream" },
      );
    } catch (err) {
      chunkedErr = err;
    }
    expect(chunkedErr).toBeInstanceOf(InkadeError);
    expect((chunkedErr as InkadeError).code).toBe("VALIDATION_ERROR");
    expect(chunkedCancelled).toBe(true);

    // 4. Multipart limit + 1 rejects with VALIDATION_ERROR and cleans up.
    const boundary = "----inkadeOverLimit";
    const overMultipart = createMultipartStream(
      boundary,
      {},
      {
        name: "file",
        filename: "over.bin",
        contentType: "application/octet-stream",
        totalBytes: limit + 1,
        chunkSize: 32,
      },
    );
    let mpErr: unknown;
    try {
      await streamMultipartToTempFile(
        new Request("http://127.0.0.1/upload", {
          method: "POST",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          body: overMultipart.stream,
        }),
        { maxBytes: limit, defaultFilename: "over.bin", defaultMimeType: "application/octet-stream" },
      );
    } catch (err) {
      mpErr = err;
    }
    expect(mpErr).toBeInstanceOf(InkadeError);
    expect((mpErr as InkadeError).code).toBe("VALIDATION_ERROR");

    const after = listInkadeUploadTemps();
    expect([...after].filter((name) => !before.has(name))).toEqual([]);
  });

  test("cleans up temp file and cancels upstream reader on client abort and mid-stream error", async () => {
    const before = listInkadeUploadTemps();

    let abortCancelled = false;
    const controller = new AbortController();
    const stalled = createChunkedStream(1024 * 1024, 64, {
      stallAfterBytes: 128,
      onCancel: () => {
        abortCancelled = true;
      },
    });
    const abortPromise = streamUploadToTempFile(
      new Request("http://127.0.0.1/upload", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: stalled.stream,
      }),
      {
        maxBytes: 1024 * 1024,
        defaultFilename: "abort.bin",
        defaultMimeType: "application/octet-stream",
        signal: controller.signal,
      },
    );
    setTimeout(() => controller.abort(new Error("client-disconnected")), 15);
    let abortErr: unknown;
    try {
      await abortPromise;
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(Error);
    expect(abortCancelled).toBe(true);

    let failedErr: unknown;
    const failing = createChunkedStream(1024 * 1024, 64, { failAfterBytes: 128 });
    try {
      await streamUploadToTempFile(
        new Request("http://127.0.0.1/upload", {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: failing.stream,
        }),
        {
          maxBytes: 1024 * 1024,
          defaultFilename: "fail.bin",
          defaultMimeType: "application/octet-stream",
        },
      );
    } catch (err) {
      failedErr = err;
    }
    expect(failedErr).toBeInstanceOf(Error);

    const after = listInkadeUploadTemps();
    expect([...after].filter((name) => !before.has(name))).toEqual([]);
  });

  test("POST /api/v1/attachments supports octet-stream, multipart, idempotency replay, dedupe, and JSON base64", async () => {
    const { instance, dataDir } = await createTestApp({
      prefix: "inkade-att-stream-route-",
      inMemory: true,
    });
    const before = listInkadeUploadTemps();

    const payload = new TextEncoder().encode("streaming-attachment-bytes-content");
    const expectedSha = sha256Hex(payload);

    // 1. application/octet-stream upload + Idempotency-Key replay
    const octetRes1 = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-filename": "streamed%20note.txt",
        "x-inkade-mime-type": "text/plain",
        "x-inkade-sha256": expectedSha,
        "idempotency-key": "idem-stream-1",
      },
      body: payload,
    });
    expect(octetRes1.status).toBe(201);
    const body1 = (await octetRes1.json()) as {
      readonly attachment: { readonly id: string; readonly filename: string; readonly sha256: string; readonly storageKey: string };
    };
    expect(body1.attachment.filename).toBe("streamed note.txt");
    expect(body1.attachment.sha256).toBe(expectedSha);

    const octetReplay = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-filename": "streamed%20note.txt",
        "x-inkade-mime-type": "text/plain",
        "x-inkade-sha256": expectedSha,
        "idempotency-key": "idem-stream-1",
      },
      body: payload,
    });
    expect(octetReplay.status).toBe(200);
    const replayBody = (await octetReplay.json()) as { readonly attachment: { readonly id: string } };
    expect(replayBody.attachment.id).toBe(body1.attachment.id);

    // 2. Mismatched x-inkade-sha256 rejects with 400 VALIDATION_ERROR
    const mismatchRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-filename": "bad.txt",
        "x-inkade-sha256": "0".repeat(64),
      },
      body: payload,
    });
    expect(mismatchRes.status).toBe(400);

    // 3. Multipart upload with identical bytes deduplicates to the same storageKey
    const fd = new FormData();
    fd.set("file", new File([payload], "dedupe.txt", { type: "text/plain" }));
    const mpRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      body: fd,
    });
    expect(mpRes.status).toBe(201);
    const mpBody = (await mpRes.json()) as {
      readonly attachment: { readonly storageKey: string; readonly sha256: string };
    };
    expect(mpBody.attachment.storageKey).toBe(body1.attachment.storageKey);
    expect(mpBody.attachment.sha256).toBe(expectedSha);

    const diskPath = `${dataDir}/attachments/${body1.attachment.storageKey}`;
    expect(new Uint8Array(await readFile(diskPath))).toEqual(payload);

    // 4. JSON Base64 compatibility remains intact
    const jsonRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "legacy.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from(payload).toString("base64"),
      }),
    });
    expect(jsonRes.status).toBe(201);

    const after = listInkadeUploadTemps();
    expect([...after].filter((name) => !before.has(name))).toEqual([]);
  });
});
