import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asAttachmentId,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  isInkadeError,
} from "@inkade/core";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { AttachmentService } from "../attachment-service.ts";
import { retryPendingBlobUnlinksWithIntent } from "../attachment-orphan-gc.ts";
import {
  runBlobObjectStoreContractTests,
  runBlobObjectStoreLargeRangeTests,
} from "./object-store-contract.ts";
import { BlobRangeError, type BlobObjectStore } from "./object-store.ts";
import {
  computeS3UploadTimeoutMs,
  createS3BlobObjectStore,
  type S3FetchFn,
  type S3ObjectStoreOptions,
} from "./s3-object-store.ts";

registerAutoCleanup();

async function withTemporaryEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

const BASE_OPTIONS: S3ObjectStoreOptions = {
  endpoint: "http://127.0.0.1:9000",
  bucket: "test-bucket",
  region: "auto",
  prefix: "",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  forcePathStyle: true,
  conditionalPut: "if-none-match",
  timeoutMs: 5_000,
};

function keyFor(suffix: string): string {
  return `ws_s3/sha256/ab/${suffix.padEnd(64, "0").slice(0, 64)}`;
}

function bytesToBody(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function expectRejects(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => {
      throw new Error("Expected promise to reject");
    },
    (err: unknown) => err,
  );
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface StoredS3Object {
  readonly bytes: Uint8Array;
  readonly contentType?: string | undefined;
  readonly etag: string;
}

interface RecordedS3Request {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly redirect: RequestRedirect;
  readonly body?: Uint8Array | undefined;
}

interface FakeS3 {
  readonly fetchFn: S3FetchFn;
  readonly requests: RecordedS3Request[];
  readonly objects: Map<string, StoredS3Object>;
  failNextDeleteStatus: number | null;
}

function parseRangeHeader(raw: string | null): { readonly start: number; readonly end: number } | null {
  if (raw === null) return null;
  const match = /^bytes=(\d+)-(\d+)$/.exec(raw.trim());
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]) };
}

function createFakeS3(): FakeS3 {
  const requests: RecordedS3Request[] = [];
  const objects = new Map<string, StoredS3Object>();
  let etagCounter = 0;
  const fake: FakeS3 = {
    requests,
    objects,
    failNextDeleteStatus: null,
    fetchFn: async (request: Request): Promise<Response> => {
      const method = request.method.toUpperCase();
      const url = new URL(request.url);
      const headers = new Headers(request.headers);
      let body: Uint8Array | undefined;
      if (method === "PUT") {
        body = new Uint8Array(await request.arrayBuffer());
      }
      requests.push({ method, url: request.url, headers, redirect: request.redirect, body });
      const objectKey = url.pathname;
      if (method === "PUT") {
        if (headers.get("if-none-match") === "*" && objects.has(objectKey)) {
          return new Response(null, { status: 412 });
        }
        etagCounter += 1;
        const contentType = headers.get("content-type") ?? undefined;
        objects.set(objectKey, {
          bytes: body ?? new Uint8Array(0),
          ...(contentType !== undefined ? { contentType } : {}),
          etag: `"etag-${etagCounter}"`,
        });
        return new Response(null, { status: 200, headers: { etag: `"etag-${etagCounter}"` } });
      }
      if (method === "HEAD") {
        const stored = objects.get(objectKey);
        if (!stored) return new Response(null, { status: 404 });
        const responseHeaders = new Headers({
          "content-length": String(stored.bytes.byteLength),
          etag: stored.etag,
        });
        if (stored.contentType !== undefined) {
          responseHeaders.set("content-type", stored.contentType);
        }
        return new Response(null, { status: 200, headers: responseHeaders });
      }
      if (method === "GET") {
        const stored = objects.get(objectKey);
        if (!stored) return new Response(null, { status: 404 });
        const range = parseRangeHeader(headers.get("range"));
        const total = stored.bytes.byteLength;
        if (range !== null) {
          if (
            range.start > range.end ||
            range.start < 0 ||
            range.end >= total ||
            range.start >= total
          ) {
            return new Response(null, {
              status: 416,
              headers: { "content-range": `bytes */${total}` },
            });
          }
          const slice = stored.bytes.slice(range.start, range.end + 1);
          const responseHeaders = new Headers({
            "content-length": String(slice.byteLength),
            "content-range": `bytes ${range.start}-${range.end}/${total}`,
          });
          if (stored.contentType !== undefined) {
            responseHeaders.set("content-type", stored.contentType);
          }
          return new Response(bytesToBody(slice), { status: 206, headers: responseHeaders });
        }
        const responseHeaders = new Headers({
          "content-length": String(total),
        });
        if (stored.contentType !== undefined) {
          responseHeaders.set("content-type", stored.contentType);
        }
        return new Response(bytesToBody(stored.bytes), { status: 200, headers: responseHeaders });
      }
      if (method === "DELETE") {
        if (fake.failNextDeleteStatus !== null) {
          const status = fake.failNextDeleteStatus;
          fake.failNextDeleteStatus = null;
          return new Response(null, { status });
        }
        if (!objects.has(objectKey)) return new Response(null, { status: 404 });
        objects.delete(objectKey);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405 });
    },
  };
  return fake;
}

runBlobObjectStoreContractTests("s3", () => {
  const fake = createFakeS3();
  const store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
  return { store };
});

runBlobObjectStoreLargeRangeTests("s3", () => {
  const fake = createFakeS3();
  const store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
  return { store };
});

describe("S3ObjectStore security and behavior", () => {
  test("disables retries: a 500 response performs exactly one request", async () => {
    let calls = 0;
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () => {
        calls += 1;
        return Promise.resolve(new Response(null, { status: 500 }));
      },
    });
    const err = await expectRejects(store.putIfAbsent(keyFor("retry"), new Uint8Array([1])));
    expect(err).toBeInstanceOf(InkadeError);
    expect(calls).toBe(1);
  });

  test("forces redirect manual and refuses 302/307 redirects without following them", async () => {
    for (const status of [302, 307]) {
      let calls = 0;
      let seenRedirect: RequestRedirect | undefined;
      const store = createS3BlobObjectStore(BASE_OPTIONS, {
        fetchFn: (request) => {
          calls += 1;
          seenRedirect = request.redirect;
          return Promise.resolve(
            new Response(null, {
              status,
              headers: { location: "http://169.254.169.254/latest/meta-data/" },
            }),
          );
        },
      });
      const err = await expectRejects(store.head(keyFor("redirect")));
      expect(calls).toBe(1);
      expect(seenRedirect).toBe("manual");
      expect(isInkadeError(err)).toBe(true);
      expect((err as InkadeError).code).toBe("FORBIDDEN");
    }
  });

  test("head-fallback performs HEAD then unconditional PUT and maps existing objects to false", async () => {
    const fake = createFakeS3();
    const store = createS3BlobObjectStore(
      { ...BASE_OPTIONS, conditionalPut: "head-fallback" },
      { fetchFn: fake.fetchFn },
    );
    const key = keyFor("head-fallback");
    const bytes = new TextEncoder().encode("fallback-body");
    expect(await store.putIfAbsent(key, bytes, "text/plain")).toBe(true);
    expect(fake.requests.map((request) => request.method)).toEqual(["HEAD", "PUT"]);
    expect(fake.requests[1]?.headers.get("if-none-match")).toBeNull();
    expect(fake.requests[1]?.headers.get("content-type")).toBe("text/plain");
    expect(await store.putIfAbsent(key, new TextEncoder().encode("other"), "text/plain")).toBe(
      false,
    );
    expect(fake.requests.map((request) => request.method)).toEqual(["HEAD", "PUT", "HEAD"]);

    let calls = 0;
    const forbiddenStore = createS3BlobObjectStore(
      { ...BASE_OPTIONS, conditionalPut: "head-fallback" },
      {
        fetchFn: () => {
          calls += 1;
          return Promise.resolve(new Response(null, { status: 403 }));
        },
      },
    );
    const err = await expectRejects(forbiddenStore.putIfAbsent(key, bytes));
    expect(isInkadeError(err)).toBe(true);
    expect(calls).toBe(1);
  });

  test("builds path-style and virtual-host URLs with standard bucket placement", async () => {
    const cases: readonly {
      readonly label: string;
      readonly options: Partial<S3ObjectStoreOptions>;
      readonly expectedPrefix: string;
    }[] = [
      {
        label: "path style with base path",
        options: {
          endpoint: "https://s3.example.com/storage",
          forcePathStyle: true,
        },
        expectedPrefix: "https://s3.example.com/storage/test-bucket/",
      },
      {
        label: "path style always appends bucket even when path ends with bucket name",
        options: {
          endpoint: "https://s3.example.com/test-bucket",
          forcePathStyle: true,
        },
        expectedPrefix: "https://s3.example.com/test-bucket/test-bucket/",
      },
      {
        label: "virtual host with port",
        options: {
          endpoint: "https://s3.example.com:9443",
          forcePathStyle: false,
        },
        expectedPrefix: "https://test-bucket.s3.example.com:9443/",
      },
      {
        label: "virtual host always prepends bucket even when host starts with bucket name",
        options: {
          endpoint: "https://test-bucket.s3.example.com",
          forcePathStyle: false,
        },
        expectedPrefix: "https://test-bucket.test-bucket.s3.example.com/",
      },
      {
        label: "virtual host with base path",
        options: {
          endpoint: "https://s3.example.com/storage",
          forcePathStyle: false,
        },
        expectedPrefix: "https://test-bucket.s3.example.com/storage/",
      },
    ];
    for (const testCase of cases) {
      const urls: string[] = [];
      const store = createS3BlobObjectStore(
        { ...BASE_OPTIONS, ...testCase.options },
        {
          fetchFn: (request) => {
            urls.push(request.url);
            return Promise.resolve(new Response(null, { status: 404 }));
          },
        },
      );
      expect(await store.head(keyFor("url"))).toBeNull();
      expect(urls).toHaveLength(1);
      expect(urls[0]?.startsWith(testCase.expectedPrefix)).toBe(true);
    }
  });

  test("encodes prefix and special storage-key segments without double slashes", async () => {
    const fake = createFakeS3();
    const store = createS3BlobObjectStore(
      { ...BASE_OPTIONS, prefix: "tenant/inkade" },
      { fetchFn: fake.fetchFn },
    );
    const key = "ws_test/sha256/ab/file name+plus?.bin";
    const bytes = new TextEncoder().encode("encoded-key");
    expect(await store.putIfAbsent(key, bytes)).toBe(true);
    const putUrl = new URL(fake.requests[0]!.url);
    expect(putUrl.pathname).toBe(
      "/test-bucket/tenant/inkade/ws_test/sha256/ab/file%20name%2Bplus%3F.bin",
    );
    expect(putUrl.pathname.includes("//")).toBe(false);
    expect(await store.getBytes(key, 64)).toEqual(bytes);
  });

  test("redacts access key, secret, and signed header text from thrown errors", async () => {
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.reject(
          new Error(
            `upstream failed ${BASE_OPTIONS.accessKeyId} ${BASE_OPTIONS.secretAccessKey} ` +
              `Authorization: AWS4-HMAC-SHA256 Credential=${BASE_OPTIONS.accessKeyId}/20261222/auto/s3/aws4_request`,
          ),
        ),
    });
    const err = await expectRejects(store.putIfAbsent(keyFor("redact"), new Uint8Array([1])));
    expect(err).toBeInstanceOf(InkadeError);
    const message = (err as Error).message;
    expect(message).not.toContain(BASE_OPTIONS.accessKeyId);
    expect(message).not.toContain(BASE_OPTIONS.secretAccessKey);
    expect(message).toContain("[REDACTED]");
  });

  test("redacts URL-encoded credentials and SigV4 query/header fields", async () => {
    const encodedSecret = encodeURIComponent(BASE_OPTIONS.secretAccessKey);
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.reject(
          new Error(
            `X-Amz-Credential=${encodeURIComponent(BASE_OPTIONS.accessKeyId)}%2F20261222` +
              `&X-Amz-Signature=deadbeef0123456789abcdef` +
              `&X-Amz-Security-Token=token123&encoded=${encodedSecret}` +
              ` Authorization: AWS4-HMAC-SHA256 Credential=AKIA/20261222/auto/s3/aws4_request`,
          ),
        ),
    });
    const err = await expectRejects(
      store.putIfAbsent(keyFor("redact-encoded"), new Uint8Array([1])),
    );
    const message = (err as Error).message;
    expect(message).not.toContain(BASE_OPTIONS.accessKeyId);
    expect(message).not.toContain(BASE_OPTIONS.secretAccessKey);
    expect(message).not.toContain(encodedSecret);
    expect(message).not.toContain("deadbeef0123456789abcdef");
    expect(message).not.toContain("token123");
    expect(message).not.toContain("AWS4-HMAC-SHA256");
  });

  test("openReadStream uses per-chunk idle timeout so slow streams longer than timeoutMs complete", async () => {
    const chunkCount = 8;
    const store = createS3BlobObjectStore(
      { ...BASE_OPTIONS, timeoutMs: 150 },
      {
        fetchFn: () => {
          let index = 0;
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (index >= chunkCount) {
                controller.close();
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 40));
              controller.enqueue(new Uint8Array([index]));
              index += 1;
            },
          });
          return Promise.resolve(
            new Response(stream, {
              status: 200,
              headers: { "content-length": String(chunkCount) },
            }),
          );
        },
      },
    );
    const result = await store.openReadStream(keyFor("slow-stream"));
    if (result === null) throw new Error("Expected stream result");
    const bytes = await readAll(result.stream);
    expect(Array.from(bytes)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("openReadStream aborts and cancels upstream when a chunk stalls past timeoutMs", async () => {
    let cancelled = false;
    let releaseStall: (() => void) | undefined;
    const stall = new Promise<void>((resolve) => {
      releaseStall = resolve;
    });
    let pulls = 0;
    const store = createS3BlobObjectStore(
      { ...BASE_OPTIONS, timeoutMs: 120 },
      {
        fetchFn: () =>
          Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                async pull(controller) {
                  pulls += 1;
                  if (pulls === 1) {
                    controller.enqueue(new Uint8Array([1]));
                    return;
                  }
                  await stall;
                },
                cancel() {
                  cancelled = true;
                  releaseStall?.();
                },
              }),
              { status: 200, headers: { "content-length": "2" } },
            ),
          ),
      },
    );
    const result = await store.openReadStream(keyFor("stall-stream"));
    if (result === null) throw new Error("Expected stream result");
    const reader = result.stream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(Array.from(first.value ?? [])).toEqual([1]);
    const err = await expectRejects(reader.read());
    expect(isInkadeError(err)).toBe(true);
    expect((err as InkadeError).code).toBe("INTERNAL_ERROR");
    expect(cancelled).toBe(true);
  });

  test("rejects 206 responses whose Content-Length does not match the requested range", async () => {
    let cancelled = false;
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("0123456789"));
              },
              cancel() {
                cancelled = true;
              },
            }),
            {
              status: 206,
              headers: {
                "content-range": "bytes 0-3/100",
                "content-length": "10",
              },
            },
          ),
        ),
    });
    const err = await expectRejects(
      store.openReadStream(keyFor("range-cl-mismatch"), { start: 0, end: 3 }),
    );
    expect(isInkadeError(err)).toBe(true);
    expect((err as InkadeError).code).toBe("INTERNAL_ERROR");
    expect(cancelled).toBe(true);
  });

  test("rejects 206 responses that emit more bytes than the range length", async () => {
    let cancelled = false;
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("0123456789EXTRA"));
              },
              cancel() {
                cancelled = true;
              },
            }),
            {
              status: 206,
              headers: {
                "content-range": "bytes 0-3/100",
                "content-length": "4",
              },
            },
          ),
        ),
    });
    const result = await store.openReadStream(keyFor("range-overflow"), { start: 0, end: 3 });
    if (result === null) throw new Error("Expected stream result");
    const err = await expectRejects(readAll(result.stream));
    expect(isInkadeError(err)).toBe(true);
    expect((err as InkadeError).code).toBe("INTERNAL_ERROR");
    expect(cancelled).toBe(true);
  });

  test("rejects truncated 200 streams and getBytes responses on early EOF", async () => {
    const truncated = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("0123"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-length": "10" } },
        ),
      );
    const streamStore = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: truncated });
    const result = await streamStore.openReadStream(keyFor("truncated-200"));
    if (result === null) throw new Error("Expected stream result");
    const streamErr = await expectRejects(readAll(result.stream));
    expect(isInkadeError(streamErr)).toBe(true);
    expect((streamErr as InkadeError).code).toBe("INTERNAL_ERROR");

    const bytesStore = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: truncated });
    const bytesErr = await expectRejects(bytesStore.getBytes(keyFor("truncated-bytes"), 64));
    expect(isInkadeError(bytesErr)).toBe(true);
    expect((bytesErr as InkadeError).code).toBe("INTERNAL_ERROR");
  });

  test("aborts when Content-Length or streamed chunks exceed maxBytes", async () => {
    const key = keyFor("bounded");
    let cancelledByHeader = false;
    const headerStore = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(4));
              },
              cancel() {
                cancelledByHeader = true;
              },
            }),
            { status: 200, headers: { "content-length": "100" } },
          ),
        ),
    });
    const headerErr = await expectRejects(headerStore.getBytes(key, 10));
    expect(isInkadeError(headerErr)).toBe(true);
    expect((headerErr as InkadeError).code).toBe("VALIDATION_ERROR");
    expect(cancelledByHeader).toBe(true);

    let cancelledByStream = false;
    const streamStore = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(4));
                controller.enqueue(new Uint8Array(4));
              },
              cancel() {
                cancelledByStream = true;
              },
            }),
            { status: 200, headers: { "content-length": "5" } },
          ),
        ),
    });
    const streamErr = await expectRejects(streamStore.getBytes(key, 5));
    expect(isInkadeError(streamErr)).toBe(true);
    expect((streamErr as InkadeError).code).toBe("VALIDATION_ERROR");
    expect(cancelledByStream).toBe(true);
  });

  test("aborts getBytes when upstream stalls after headers and aborts upstream on stream cancel", async () => {
    let stalledAborted = false;
    let stalledCancelled = false;
    const stallStore = createS3BlobObjectStore(
      { ...BASE_OPTIONS, timeoutMs: 120 },
      {
        fetchFn: (req) => {
          req.signal.addEventListener("abort", () => {
            stalledAborted = true;
          });
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array([1, 2]));
                },
                cancel() {
                  stalledCancelled = true;
                },
              }),
              { status: 200, headers: { "content-length": "10" } },
            ),
          );
        },
      },
    );
    const startMs = Date.now();
    const stallErr = await expectRejects(stallStore.getBytes(keyFor("stalled-get-bytes"), 64));
    expect(Date.now() - startMs).toBeLessThan(1000);
    expect(isInkadeError(stallErr)).toBe(true);
    expect((stallErr as InkadeError).code).toBe("INTERNAL_ERROR");
    expect((stallErr as InkadeError).message).toContain("timed out");
    expect(stalledAborted).toBe(true);
    expect(stalledCancelled).toBe(true);

    let cancelAborted = false;
    let cancelStreamClosed = false;
    const cancelStore = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: (req) => {
        req.signal.addEventListener("abort", () => {
          cancelAborted = true;
        });
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3, 4]));
              },
              cancel() {
                cancelStreamClosed = true;
              },
            }),
            { status: 200, headers: { "content-length": "100" } },
          ),
        );
      },
    });
    const streamResult = await cancelStore.openReadStream(keyFor("cancel-aborts-upstream"));
    if (streamResult === null) throw new Error("Expected stream result");
    await streamResult.stream.cancel("consumer-gone");
    expect(cancelAborted).toBe(true);
    expect(cancelStreamClosed).toBe(true);
  });

  test("does not misclassify 403 or 500 as missing objects", async () => {
    for (const status of [403, 500]) {
      const store = createS3BlobObjectStore(BASE_OPTIONS, {
        fetchFn: () => Promise.resolve(new Response(null, { status })),
      });
      const key = keyFor(`status-${status}`);
      expect(isInkadeError(await expectRejects(store.head(key)))).toBe(true);
      expect(isInkadeError(await expectRejects(store.getBytes(key, 64)))).toBe(true);
      expect(isInkadeError(await expectRejects(store.openReadStream(key)))).toBe(true);
      expect(isInkadeError(await expectRejects(store.deleteObject(key)))).toBe(true);
      expect(
        isInkadeError(await expectRejects(store.putIfAbsent(key, new Uint8Array([1])))),
      ).toBe(true);
    }
  });

  test("safely slices a 200 response when upstream ignores Range and rejects out-of-bounds ranges", async () => {
    const payload = new TextEncoder().encode("0123456789");
    let calls = 0;
    const store = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: () => {
        calls += 1;
        return Promise.resolve(
          new Response(bytesToBody(payload), {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
        );
      },
    });
    const key = keyFor("ignored-range");
    const result = await store.openReadStream(key, { start: 2, end: 5 });
    if (result === null) throw new Error("Expected ranged result");
    expect(result.totalBytes).toBe(payload.byteLength);
    expect(result.start).toBe(2);
    expect(result.end).toBe(5);
    expect(new TextDecoder().decode(await readAll(result.stream))).toBe("2345");

    const outOfBounds = await expectRejects(store.openReadStream(key, { start: 0, end: 10 }));
    expect(outOfBounds).toBeInstanceOf(BlobRangeError);
    expect((outOfBounds as BlobRangeError).totalBytes).toBe(payload.byteLength);

    const before = calls;
    const invalid = await expectRejects(store.openReadStream(key, { start: 4, end: 3 }));
    expect(invalid).toBeInstanceOf(BlobRangeError);
    expect(calls).toBe(before);
  });

  test("maps 416 to BlobRangeError with total bytes and parses HEAD metadata", async () => {
    const fake = createFakeS3();
    const store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
    const key = keyFor("range-416");
    const payload = new TextEncoder().encode("abcdef");
    await store.putIfAbsent(key, payload, "text/plain");
    const head = await store.head(key);
    expect(head?.size).toBe(payload.byteLength);
    expect(head?.contentType).toBe("text/plain");
    expect(head?.etag).toBeDefined();

    const err = await expectRejects(store.openReadStream(key, { start: 0, end: 99 }));
    expect(err).toBeInstanceOf(BlobRangeError);
    expect((err as BlobRangeError).totalBytes).toBe(payload.byteLength);
  });
});

describe("S3 blob lifecycle guards", () => {
  test("DELETE 500 records pending unlink, re-upload cancels intent, liveRef>0 never deletes, liveRef=0 deletes and clears ledger", async () => {
    const fake = createFakeS3();
    const s3Store: BlobObjectStore = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: fake.fetchFn,
    });
    const harness = await createTestApp({
      prefix: "inkade-s3-lifecycle-",
      inMemory: true,
      blobStore: s3Store,
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("s3-lifecycle-payload");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const uploaded = await services.attachment.uploadAttachment(owner, {
      id: attachmentId,
      filename: "lifecycle.txt",
      mimeType: "text/plain",
      bytes,
    });
    const storageKey = uploaded.attachment.storageKey;
    expect(fake.objects.size).toBe(1);

    fake.failNextDeleteStatus = 500;
    await services.attachment.deleteAttachment(owner, attachmentId);
    expect(fake.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(fake.objects.size).toBe(1);
    const pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.storageKey).toBe(storageKey);
    expect(pending[0]?.quarantinePath).toBe(storageKey);

    // Same-hash re-upload revives a live row and cancels the stale pre-commit intent.
    const reuploaded = await services.attachment.uploadAttachment(owner, {
      filename: "lifecycle-2.txt",
      mimeType: "text/plain",
      bytes,
    });
    expect(reuploaded.attachment.storageKey).toBe(storageKey);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);

    // Even a manually re-recorded intent must never DELETE while liveRef > 0.
    await kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      storageKey,
      storageKey,
      "2026-12-22T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    const deleteCountBefore = fake.requests.filter((request) => request.method === "DELETE").length;
    const deps = {
      kernel,
      blobStore: s3Store,
      nowIso: () => "2026-12-22T00:05:00.000Z",
    };
    await retryPendingBlobUnlinksWithIntent(deps, owner.workspaceId, "2026-12-22T00:05:00.000Z");
    await services.attachment.cleanupOrphans(owner);
    expect(fake.requests.filter((request) => request.method === "DELETE")).toHaveLength(
      deleteCountBefore,
    );
    expect(fake.objects.size).toBe(1);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);

    // Once liveRef reaches zero the DELETE succeeds and the ledger is cleared.
    await services.attachment.deleteAttachment(owner, reuploaded.attachment.id);
    expect(fake.requests.filter((request) => request.method === "DELETE")).toHaveLength(
      deleteCountBefore + 1,
    );
    expect(fake.objects.size).toBe(0);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
  });

  test("idempotent attachment retry invokes putIfAbsent outside a SQLite transaction", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-retry-outside-tx-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("retry-outside-tx-payload");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    await services.attachment.uploadAttachment(owner, {
      id: attachmentId,
      filename: "outside-tx.txt",
      mimeType: "text/plain",
      bytes,
    });

    const observedInTx: boolean[] = [];
    const localStore = createS3BlobObjectStore(BASE_OPTIONS, {
      fetchFn: createFakeS3().fetchFn,
    });
    const wrappedStore: BlobObjectStore = {
      driver: "s3",
      putIfAbsent: async (storageKey, payload, contentType) => {
        observedInTx.push(kernel.tx.isInTransaction());
        return await localStore.putIfAbsent(storageKey, payload, contentType);
      },
      getBytes: (storageKey, maxBytes) => localStore.getBytes(storageKey, maxBytes),
      openReadStream: (storageKey, range) => localStore.openReadStream(storageKey, range),
      head: (storageKey) => localStore.head(storageKey),
      deleteObject: (storageKey) => localStore.deleteObject(storageKey),
    };
    const service = new AttachmentService({
      kernel,
      blobStorageDir: harness.dataDir,
      blobStore: wrappedStore,
    });
    const retried = await service.uploadAttachment(owner, {
      id: attachmentId,
      filename: "outside-tx.txt",
      mimeType: "text/plain",
      bytes,
    });
    expect(retried.attachment.id).toBe(attachmentId);
    expect(observedInTx).toEqual([false]);
  });

  test("concurrent reclamation after putIfAbsent rolls back the S3 blob through deleteObject", async () => {
    const fake = createFakeS3();
    const s3Store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
    const harness = await createTestApp({
      prefix: "inkade-att-retry-gap-",
      inMemory: true,
      blobStore: s3Store,
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("retry-gap-payload");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const uploaded = await services.attachment.uploadAttachment(owner, {
      id: attachmentId,
      filename: "gap.txt",
      mimeType: "text/plain",
      bytes,
    });
    const storageKey = uploaded.attachment.storageKey;
    // Force the retry to create a fresh object so rollback cleanup owns the created file.
    fake.objects.clear();
    let injected = false;
    const wrappedStore: BlobObjectStore = {
      driver: s3Store.driver,
      async putIfAbsent(storageKeyArg, payload, contentType) {
        const created = await s3Store.putIfAbsent(storageKeyArg, payload, contentType);
        if (!injected) {
          injected = true;
          await kernel.blob.deleteAttachment(owner.workspaceId, attachmentId);
        }
        return created;
      },
      getBytes: (storageKeyArg, maxBytes) => s3Store.getBytes(storageKeyArg, maxBytes),
      openReadStream: (storageKeyArg, range) => s3Store.openReadStream(storageKeyArg, range),
      head: (storageKeyArg) => s3Store.head(storageKeyArg),
      deleteObject: (storageKeyArg) => s3Store.deleteObject(storageKeyArg),
    };
    const service = new AttachmentService({
      kernel,
      blobStorageDir: harness.dataDir,
      blobStore: wrappedStore,
    });
    let thrown: unknown;
    try {
      await service.uploadAttachment(owner, {
        id: attachmentId,
        filename: "gap.txt",
        mimeType: "text/plain",
        bytes,
      });
    } catch (err) {
      thrown = err;
    }
    expect(injected).toBe(true);
    expect(isInkadeError(thrown)).toBe(true);
    expect((thrown as InkadeError).code).toBe("CONFLICT");
    expect((thrown as InkadeError).details?.attachmentStatus).toBe("reclaimed");
    expect(fake.objects.has(`/test-bucket/${storageKey}`)).toBe(false);
    expect(fake.objects.size).toBe(0);
    expect(fake.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
    const deleted = await kernel.blob.getAttachmentById(owner.workspaceId, attachmentId, {
      includeDeleted: true,
    });
    expect(deleted?.deletedAt).not.toBeNull();
  });

  test("injected blobStore skips S3 env resolution when INKADE_BLOB_DRIVER=s3 lacks S3 settings", async () => {
    const fake = createFakeS3();
    const s3Store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
    await withTemporaryEnv(
      {
        INKADE_BLOB_DRIVER: "s3",
        INKADE_BLOB_S3_ENDPOINT: undefined,
        INKADE_BLOB_S3_BUCKET: undefined,
        INKADE_BLOB_S3_ACCESS_KEY_ID: undefined,
        INKADE_BLOB_S3_SECRET_ACCESS_KEY: undefined,
        INKADE_SYNC_STAGING_DIR: undefined,
      },
      async () => {
        const harness = await createTestApp({
          prefix: "inkade-injected-store-",
          inMemory: true,
          blobStore: s3Store,
        });
        try {
          const owner = makeOwnerPrincipal();
          const bytes = new TextEncoder().encode("injected-store-bytes");
          const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
            filename: "injected.txt",
            mimeType: "text/plain",
            bytes,
          });
          expect(uploaded.attachment.storageKey.length).toBeGreaterThan(0);
          expect(fake.objects.size).toBe(1);
        } finally {
          await harness.cleanup();
        }
      },
    );
  });
});

describe("S3ObjectStore putFileIfAbsent streaming and adaptive timeout", () => {
  test("scales upload timeout by byte size with 10-minute cap without shrinking larger base timeout", () => {
    expect(computeS3UploadTimeoutMs(5_000, 0)).toBe(5_000);
    expect(computeS3UploadTimeoutMs(5_000, 1024)).toBe(6_000);
    expect(computeS3UploadTimeoutMs(5_000, 64 * 1024 * 1024)).toBe(5_000 + 256 * 1000);
    expect(computeS3UploadTimeoutMs(5_000, 512 * 1024 * 1024)).toBe(10 * 60 * 1000);
    expect(computeS3UploadTimeoutMs(15 * 60 * 1000, 64 * 1024 * 1024)).toBe(15 * 60 * 1000);
  });

  test("sends explicit Content-Length and UNSIGNED-PAYLOAD for both if-none-match and head-fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-s3-putfile-"));
    const filePath = join(dir, "payload.bin");
    const payload = new TextEncoder().encode("streaming-s3-file-payload-1234567890");
    writeFileSync(filePath, payload, { mode: 0o600 });
    try {
      const fake = createFakeS3();
      const store = createS3BlobObjectStore(BASE_OPTIONS, { fetchFn: fake.fetchFn });
      const key = keyFor("putfile-inm");

      expect(await store.putFileIfAbsent!(key, filePath, payload.byteLength, "application/pdf")).toBe(
        true,
      );
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]?.method).toBe("PUT");
      expect(fake.requests[0]?.headers.get("content-length")).toBe(String(payload.byteLength));
      expect(fake.requests[0]?.headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
      expect(fake.requests[0]?.headers.get("if-none-match")).toBe("*");
      expect(fake.requests[0]?.headers.get("content-type")).toBe("application/pdf");
      expect(fake.requests[0]?.body).toEqual(payload);

      // 412 returns false.
      expect(
        await store.putFileIfAbsent!(key, filePath, payload.byteLength, "application/pdf"),
      ).toBe(false);

      // 409 returns false.
      const conflictStore = createS3BlobObjectStore(BASE_OPTIONS, {
        fetchFn: () => Promise.resolve(new Response(null, { status: 409 })),
      });
      expect(await conflictStore.putFileIfAbsent!(key, filePath, payload.byteLength)).toBe(false);

      // head-fallback mode: HEAD 404 -> PUT 200 (true), then HEAD 200 (false).
      const fallbackFake = createFakeS3();
      const fallbackStore = createS3BlobObjectStore(
        { ...BASE_OPTIONS, conditionalPut: "head-fallback" },
        { fetchFn: fallbackFake.fetchFn },
      );
      const fbKey = keyFor("putfile-fallback");
      expect(
        await fallbackStore.putFileIfAbsent!(fbKey, filePath, payload.byteLength, "text/plain"),
      ).toBe(true);
      expect(fallbackFake.requests.map((r) => r.method)).toEqual(["HEAD", "PUT"]);
      expect(fallbackFake.requests[1]?.headers.get("if-none-match")).toBeNull();
      expect(fallbackFake.requests[1]?.headers.get("content-length")).toBe(String(payload.byteLength));
      expect(fallbackFake.requests[1]?.headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
      expect(
        await fallbackStore.putFileIfAbsent!(fbKey, filePath, payload.byteLength, "text/plain"),
      ).toBe(false);
      expect(fallbackFake.requests.map((r) => r.method)).toEqual(["HEAD", "PUT", "HEAD"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses redirects and redacts credentials on putFileIfAbsent failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-s3-putfile-sec-"));
    const filePath = join(dir, "payload.bin");
    const payload = new TextEncoder().encode("secret-check");
    writeFileSync(filePath, payload, { mode: 0o600 });
    try {
      const redirectStore = createS3BlobObjectStore(BASE_OPTIONS, {
        fetchFn: (req) => {
          expect(req.redirect).toBe("manual");
          return Promise.resolve(
            new Response(null, { status: 307, headers: { location: "http://evil.invalid/" } }),
          );
        },
      });
      const redErr = await expectRejects(
        redirectStore.putFileIfAbsent!(keyFor("putfile-redir"), filePath, payload.byteLength),
      );
      expect(isInkadeError(redErr)).toBe(true);
      expect((redErr as InkadeError).code).toBe("FORBIDDEN");

      const leakyStore = createS3BlobObjectStore(BASE_OPTIONS, {
        fetchFn: () =>
          Promise.reject(
            new Error(`failed ${BASE_OPTIONS.accessKeyId} ${BASE_OPTIONS.secretAccessKey}`),
          ),
      });
      const secErr = await expectRejects(
        leakyStore.putFileIfAbsent!(keyFor("putfile-leak"), filePath, payload.byteLength),
      );
      expect((secErr as Error).message).not.toContain(BASE_OPTIONS.accessKeyId);
      expect((secErr as Error).message).not.toContain(BASE_OPTIONS.secretAccessKey);
      expect((secErr as Error).message).toContain("[REDACTED]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("streams putFileIfAbsent over real Bun.serve with explicit Content-Length, UNSIGNED-PAYLOAD, SigV4, and 0-byte support", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-s3-putfile-real-"));
    const payload = new Uint8Array(256 * 1024);
    for (let i = 0; i < payload.byteLength; i += 1) payload[i] = i & 0xff;
    const filePath = join(dir, "real.bin");
    const emptyPath = join(dir, "empty.bin");
    writeFileSync(filePath, payload, { mode: 0o600 });
    writeFileSync(emptyPath, new Uint8Array(0), { mode: 0o600 });

    const seen: Array<{
      readonly cl: string | null;
      readonly te: string | null;
      readonly sha: string | null;
      readonly inm: string | null;
      readonly auth: string | null;
      readonly bytes: Uint8Array;
    }> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const bytes = new Uint8Array(await req.arrayBuffer());
        seen.push({
          cl: req.headers.get("content-length"),
          te: req.headers.get("transfer-encoding"),
          sha: req.headers.get("x-amz-content-sha256"),
          inm: req.headers.get("if-none-match"),
          auth: req.headers.get("authorization"),
          bytes,
        });
        return new Response(null, { status: 200 });
      },
    });
    try {
      const store = createS3BlobObjectStore({
        ...BASE_OPTIONS,
        endpoint: `http://127.0.0.1:${server.port}`,
        timeoutMs: 2_000,
      });
      expect(await store.putFileIfAbsent!(keyFor("real-put"), filePath, payload.byteLength, "application/octet-stream")).toBe(true);
      expect(await store.putFileIfAbsent!(keyFor("real-zero"), emptyPath, 0, "application/octet-stream")).toBe(true);
      expect(seen).toHaveLength(2);
      expect(seen[0]?.cl).toBe(String(payload.byteLength));
      expect(seen[0]?.te).toBeNull();
      expect(seen[0]?.sha).toBe("UNSIGNED-PAYLOAD");
      expect(seen[0]?.inm).toBe("*");
      expect(seen[0]?.auth).toContain("AWS4-HMAC-SHA256");
      expect(seen[0]?.bytes).toEqual(payload);
      expect(seen[1]?.cl).toBe("0");
      expect(seen[1]?.te).toBeNull();
      expect(seen[1]?.bytes.byteLength).toBe(0);
    } finally {
      await server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("putFileIfAbsent uses per-chunk idle timeout so byte-0 stalls abort fast while steady multi-chunk uploads finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-s3-putfile-idle-"));
    const oneMib = new Uint8Array(1024 * 1024).fill(0x5a);
    const filePath = join(dir, "stall.bin");
    writeFileSync(filePath, oneMib, { mode: 0o600 });

    const stallServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Promise<Response>(() => undefined);
      },
    });
    try {
      // Old adaptive timeout for 1 MiB would be 150 + 4000 = 4150ms; idle watchdog aborts near 150ms.
      const stallStore = createS3BlobObjectStore({
        ...BASE_OPTIONS,
        endpoint: `http://127.0.0.1:${stallServer.port}`,
        timeoutMs: 150,
      });
      const start = Date.now();
      const err = await expectRejects(
        stallStore.putFileIfAbsent!(keyFor("putfile-stall"), filePath, oneMib.byteLength),
      );
      const elapsed = Date.now() - start;
      expect(elapsed).toBeLessThan(1200);
      expect(isInkadeError(err)).toBe(true);
      expect((err as InkadeError).code).toBe("INTERNAL_ERROR");
      expect((err as InkadeError).message).toContain("timed out");

      // Steady multi-chunk upload exceeding 150ms total finishes because each chunk resets idle timer.
      const slowStore = createS3BlobObjectStore(
        { ...BASE_OPTIONS, timeoutMs: 150 },
        {
          fetchFn: async (req) => {
            const reader = req.body!.getReader();
            let total = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.byteLength;
              await new Promise((resolve) => setTimeout(resolve, 40));
            }
            expect(total).toBe(oneMib.byteLength);
            return new Response(null, { status: 200 });
          },
        },
      );
      expect(await slowStore.putFileIfAbsent!(keyFor("putfile-slow"), filePath, oneMib.byteLength)).toBe(true);
    } finally {
      await stallServer.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
