import { describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  BlobRangeError,
  normalizeAndValidateStorageKey,
  type BlobObjectStore,
} from "./object-store.ts";

const WS = "ws_contract";

function keyFor(suffix: string): string {
  return `${WS}/sha256/ab/${suffix.padEnd(64, "0").slice(0, 64)}`;
}

async function expectRejects(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => {
      throw new Error("Expected promise to reject");
    },
    (err: unknown) => err,
  );
}

async function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

/**
 * Reusable contract suite for every `BlobObjectStore` implementation (Local now, S3 in S1-2).
 * The factory is called once per test so each case gets an isolated root/bucket.
 */
export function runBlobObjectStoreContractTests(
  label: string,
  createHarness: () => Promise<{
    readonly store: BlobObjectStore;
    readonly rootPath?: string | undefined;
    readonly cleanup?: () => Promise<void> | void;
  }> | {
    readonly store: BlobObjectStore;
    readonly rootPath?: string | undefined;
    readonly cleanup?: () => Promise<void> | void;
  },
): void {
  describe(`BlobObjectStore contract: ${label}`, () => {
    test("normalizeAndValidateStorageKey rejects traversal and workspace mismatches", async () => {
      const valid = `${WS}/sha256/ab/${"a".repeat(64)}`;
      expect(normalizeAndValidateStorageKey(valid)).toBe(valid);
      expect(normalizeAndValidateStorageKey(valid, WS)).toBe(valid);

      const invalidKeys = [
        "",
        "/leading",
        "trailing/",
        "double//slash",
        "has\\backslash",
        "has%percent",
        "has\0nul",
        "has\nnewline",
        "has\u007fdel",
        "C:/Windows/System32",
        "C:foo",
        "ws1/\u0085x",
        "ws1/\u009bx",
        "ws1/\u2028x",
        "ws1/\u2029x",
        "ws/../escape",
        "ws/./same",
        "ws/..",
        "ws/.",
      ];
      for (const key of invalidKeys) {
        expect(() => normalizeAndValidateStorageKey(key)).toThrow();
      }
      expect(() => normalizeAndValidateStorageKey(valid, "ws_other")).toThrow();

      const harness = await createHarness();
      try {
        const payload = new TextEncoder().encode("contract");
        for (const key of ["../escape", "ws\\escape", "ws%2fescape", "ws//escape"]) {
          await expectRejects(harness.store.putIfAbsent(key, payload));
          await expectRejects(harness.store.getBytes(key, 64));
          await expectRejects(harness.store.openReadStream(key));
          await expectRejects(harness.store.head(key));
          await expectRejects(harness.store.deleteObject(key));
        }
      } finally {
        await harness.cleanup?.();
      }
    });

    test("putIfAbsent is idempotent and never overwrites existing bytes", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("idempotent");
        const first = new TextEncoder().encode("first-generation");
        const second = new TextEncoder().encode("second-generation");
        expect(await harness.store.putIfAbsent(key, first, "text/plain")).toBe(true);
        expect(await harness.store.putIfAbsent(key, second, "text/plain")).toBe(false);
        expect(await harness.store.getBytes(key, 1024)).toEqual(first);
      } finally {
        await harness.cleanup?.();
      }
    });

    test("getBytes returns null for missing keys and rejects payloads over maxBytes", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("bounded");
        expect(await harness.store.getBytes(key, 64)).toBeNull();
        const payload = new TextEncoder().encode("0123456789");
        await harness.store.putIfAbsent(key, payload);
        expect(await harness.store.getBytes(key, payload.byteLength)).toEqual(payload);
        await expectRejects(harness.store.getBytes(key, payload.byteLength - 1));
        await expectRejects(harness.store.getBytes(key, 0));
      } finally {
        await harness.cleanup?.();
      }
    });

    test("openReadStream serves full and ranged streams lazily and rejects out-of-bounds ranges", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("stream");
        expect(await harness.store.openReadStream(key)).toBeNull();
        const payload = new TextEncoder().encode("abcdefghijklmnopqrstuvwxyz");
        await harness.store.putIfAbsent(key, payload);

        const full = await harness.store.openReadStream(key);
        if (full === null) throw new Error("Expected full stream result");
        expect(full.totalBytes).toBe(payload.byteLength);
        expect(full.start).toBe(0);
        expect(full.end).toBe(payload.byteLength - 1);
        expect(await readAll(full.stream)).toEqual(payload);

        const ranged = await harness.store.openReadStream(key, { start: 3, end: 7 });
        if (ranged === null) throw new Error("Expected ranged stream result");
        expect(ranged.totalBytes).toBe(payload.byteLength);
        expect(ranged.start).toBe(3);
        expect(ranged.end).toBe(7);
        expect(new TextDecoder().decode(await readAll(ranged.stream))).toBe("defgh");

        for (const range of [
          { start: -1, end: 2 },
          { start: 5, end: 4 },
          { start: payload.byteLength, end: payload.byteLength },
          { start: 0, end: payload.byteLength },
        ]) {
          expect(await expectRejects(harness.store.openReadStream(key, range))).toBeInstanceOf(
            BlobRangeError,
          );
        }
      } finally {
        await harness.cleanup?.();
      }
    });

    test("zero-byte objects expose empty bytes/stream and an explicit -1 end", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("zero-byte");
        expect(await harness.store.putIfAbsent(key, new Uint8Array(0))).toBe(true);
        expect((await harness.store.head(key))?.size).toBe(0);
        expect(await harness.store.getBytes(key, 0)).toEqual(new Uint8Array(0));
        const full = await harness.store.openReadStream(key);
        if (full === null) throw new Error("Expected zero-byte stream result");
        expect(full.totalBytes).toBe(0);
        expect(full.start).toBe(0);
        expect(full.end).toBe(-1);
        expect((await readAll(full.stream)).byteLength).toBe(0);
        for (const range of [
          { start: 0, end: 0 },
          { start: 0, end: -1 },
          { start: 1, end: 1 },
        ]) {
          expect(await expectRejects(harness.store.openReadStream(key, range))).toBeInstanceOf(
            BlobRangeError,
          );
        }
      } finally {
        await harness.cleanup?.();
      }
    });

    test("missing parent directories and missing keys with a range return null", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("missing-parents");
        expect(await harness.store.head(key)).toBeNull();
        expect(await harness.store.getBytes(key, 64)).toBeNull();
        expect(await harness.store.openReadStream(key)).toBeNull();
        expect(await harness.store.openReadStream(key, { start: 0, end: 1 })).toBeNull();
        const payload = new TextEncoder().encode("nested");
        expect(await harness.store.putIfAbsent(key, payload)).toBe(true);
        expect(await harness.store.getBytes(key, 64)).toEqual(payload);
      } finally {
        await harness.cleanup?.();
      }
    });

    test("invalid maxBytes limits are rejected before any read", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("invalid-limit");
        const payload = new TextEncoder().encode("payload");
        await harness.store.putIfAbsent(key, payload);
        for (const limit of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
          await expectRejects(harness.store.getBytes(key, limit));
          await expectRejects(harness.store.getBytes(keyFor("absent-limit"), limit));
        }
      } finally {
        await harness.cleanup?.();
      }
    });

    test("local stores reject symlink escapes and non-regular-file targets", async () => {
      const harness = await createHarness();
      let outsideDir: string | undefined;
      try {
        if (harness.store.driver !== "local" || !harness.rootPath) return;
        const root = harness.rootPath;
        outsideDir = join(root, "..", `outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        await mkdir(outsideDir, { recursive: true });
        const secretPath = join(outsideDir, "secret.txt");
        await writeFile(secretPath, "TOP_SECRET_DATA");

        const linkKey = keyFor("symlink");
        const linkPath = join(root, linkKey);
        await mkdir(dirname(linkPath), { recursive: true });
        await symlink(secretPath, linkPath);
        await expectRejects(harness.store.head(linkKey));
        await expectRejects(harness.store.getBytes(linkKey, 64));
        await expectRejects(harness.store.openReadStream(linkKey));
        await expectRejects(harness.store.putIfAbsent(linkKey, new Uint8Array([1])));
        await expectRejects(harness.store.deleteObject(linkKey));

        const dirKey = keyFor("directory");
        await mkdir(join(root, dirKey), { recursive: true });
        await expectRejects(harness.store.head(dirKey));
        await expectRejects(harness.store.getBytes(dirKey, 64));
        await expectRejects(harness.store.openReadStream(dirKey));

        const ancestorLink = join(root, `${WS}-escape`);
        await symlink(outsideDir, ancestorLink);
        const escapedKey = `${WS}-escape/sha256/ab/${"b".repeat(64)}`;
        await expectRejects(harness.store.putIfAbsent(escapedKey, new Uint8Array([1, 2])));
        await expectRejects(harness.store.head(escapedKey));
      } finally {
        if (outsideDir) await rm(outsideDir, { recursive: true, force: true });
        await harness.cleanup?.();
      }
    });

    test("head and deleteObject handle missing objects idempotently", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("head-delete");
        expect(await harness.store.head(key)).toBeNull();
        const payload = new Uint8Array([1, 2, 3, 4, 5]);
        await harness.store.putIfAbsent(key, payload);
        const head = await harness.store.head(key);
        expect(head?.size).toBe(payload.byteLength);

        await harness.store.deleteObject(key);
        expect(await harness.store.head(key)).toBeNull();
        expect(await harness.store.getBytes(key, 64)).toBeNull();
        await harness.store.deleteObject(key);
      } finally {
        await harness.cleanup?.();
      }
    });
  });
}

export function runBlobObjectStoreLargeRangeTests(
  label: string,
  createHarness: () => Promise<{
    readonly store: BlobObjectStore;
    readonly cleanup?: () => Promise<void> | void;
  }> | {
    readonly store: BlobObjectStore;
    readonly cleanup?: () => Promise<void> | void;
  },
): void {
  describe(`BlobObjectStore large ranges: ${label}`, () => {
    test("openReadStream completes >1 MiB ranged reads promptly and cancel closes handles", async () => {
      const harness = await createHarness();
      try {
        const key = keyFor("large-range");
        const payload = new Uint8Array(1200 * 1024);
        for (let i = 0; i < payload.byteLength; i += 1) payload[i] = i & 0xff;
        await harness.store.putIfAbsent(key, payload);

        const ranged = await harness.store.openReadStream(key, { start: 0, end: 99 });
        if (ranged === null) throw new Error("Expected ranged stream result");
        const head = await withDeadline(readAll(ranged.stream), 1_000, "ranged head");
        expect(head).toEqual(payload.slice(0, 100));

        const tail = await harness.store.openReadStream(key, {
          start: 1_000_000,
          end: 1_100_000,
        });
        if (tail === null) throw new Error("Expected large ranged stream result");
        const tailBytes = await withDeadline(readAll(tail.stream), 1_000, "ranged tail");
        expect(tailBytes.byteLength).toBe(100_001);
        expect(tailBytes[0]).toBe(payload[1_000_000]);

        const cancelled = await harness.store.openReadStream(key, { start: 0, end: 99 });
        if (cancelled === null) throw new Error("Expected cancellable stream result");
        await cancelled.stream.cancel();
        const again = await harness.store.openReadStream(key, { start: 0, end: 9 });
        if (again === null) throw new Error("Expected reopened stream result");
        expect((await withDeadline(readAll(again.stream), 1_000, "reopened stream")).byteLength).toBe(10);
      } finally {
        await harness.cleanup?.();
      }
    });
  });
}
