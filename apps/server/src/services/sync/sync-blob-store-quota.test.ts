import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asWorkspaceId, sha256Hex } from "@inkade/core";
import { expectInkadeError } from "../../test/harness.ts";
import {
  assertRegularFileStat,
  cleanupWriteTempAfterError,
  readLatestDirectoryMtimeMs,
  readRegularFileIfExists,
  readRegularFileRange,
  writeAll,
  writeAtomicFile,
} from "./sync-blob-io.ts";
import { SyncBlobStore } from "./sync-blob-store.ts";
import type { SyncBlobKey } from "./types.ts";

const WS = asWorkspaceId("ws_blob_quota");
const PRINCIPAL = "token:tok_blob_quota";
const OTHER_PRINCIPAL = "token:tok_other";

function blobKey(sha256: string, actorKey = PRINCIPAL, workspaceId: string = WS): SyncBlobKey {
  return { workspaceId, actorKey, sha256 };
}

function actorDir(dataDir: string, actorKey = PRINCIPAL, workspaceId: string = WS): string {
  return join(dataDir, "sync-staging", workspaceId, sha256Hex(actorKey));
}

function stagingMetaPath(dataDir: string, sha256: string, actorKey = PRINCIPAL): string {
  return join(actorDir(dataDir, actorKey), sha256, "meta.json");
}

/** Deterministically ages a staged blob so `pruneExpiredBlobs` sees it as expired. */
function ageBlobDirectory(dataDir: string, sha256: string, actorKey = PRINCIPAL): void {
  const past = new Date(Date.now() - 60 * 60 * 1000);
  const blobDir = join(actorDir(dataDir, actorKey), sha256);
  for (const entry of readdirSync(blobDir)) {
    utimesSync(join(blobDir, entry), past, past);
  }
  utimesSync(blobDir, past, past);
}

async function stageBlob(
  store: SyncBlobStore,
  content: string,
  actorKey = PRINCIPAL,
): Promise<{ readonly sha256: string; readonly complete: boolean }> {
  const sha256 = sha256Hex(content);
  const res = await store.putChunk(
    blobKey(sha256, actorKey),
    0,
    1,
    new TextEncoder().encode(content),
  );
  return { sha256, complete: res.complete };
}

describe("sync blob staging quota tracking (S07-P2-10)", () => {
  test("reopen cannot undercharge a partial chunk replaced just before a metadata write failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-partial-quota-"));
    try {
      const limits = { maxBytesPerPrincipal: 10 };
      const key = blobKey(sha256Hex("0123456789"));
      const initial = new SyncBlobStore(dir, limits);
      await initial.putChunk(key, 0, 2, new TextEncoder().encode("0"));
      // The replacement reached disk, but the process exited before publishing new metadata.
      writeFileSync(join(actorDir(dir), key.sha256, "chunk-0.bin"), "012345678");
      const reopened = new SyncBlobStore(dir, limits);
      await expectInkadeError(stageBlob(reopened, "AB"), { code: "INTERNAL_ERROR" });
      expect((await stageBlob(reopened, "AB", OTHER_PRINCIPAL)).complete).toBe(true);
      expect(await readFile(join(actorDir(dir), key.sha256, "chunk-0.bin"), "utf8")).toBe("012345678");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the per-principal quota is maintained incrementally instead of rescanning meta.json per chunk", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-quota-"));
    mkdirSync(dataDir, { recursive: true });
    const store = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 2 });
    try {
      const first = await stageBlob(store, "blob-a");
      expect(first.complete).toBe(true);

      // Simulate a state a directory rescan would no longer see (fs eviction / concurrent cleanup).
      rmSync(stagingMetaPath(dataDir, first.sha256), { force: true });

      // The incremental counter still remembers blob A: B fills the second slot.
      const second = await stageBlob(store, "blob-b");
      expect(second.complete).toBe(true);

      // A third blob must be rejected because the principal already owns two staged blobs.
      // With a per-chunk `readdir` + `meta.json` rescan the deleted meta hid blob A and this upload
      // would have been (incorrectly) accepted, proving the store really does keep counters.
      await expectInkadeError(
        store.putChunk(blobKey(sha256Hex("blob-c")), 0, 1, new TextEncoder().encode("blob-c")),
        { code: "RATE_LIMITED", status: 429 },
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("pruning staged blobs invalidates the counters so freed quota is reusable", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-prune-"));
    mkdirSync(dataDir, { recursive: true });
    const store = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
    try {
      await stageBlob(store, "only-blob");
      await expectInkadeError(
        store.putChunk(blobKey(sha256Hex("second-blob")), 0, 1, new TextEncoder().encode("second-blob")),
        { code: "RATE_LIMITED", status: 429 },
      );

      ageBlobDirectory(dataDir, sha256Hex("only-blob"));
      const pruned = await store.pruneExpiredBlobs(0);
      expect(pruned).toBe(1);

      // The lazy rescan sees an empty staging area, so a new blob fits again.
      const reused = await stageBlob(store, "third-blob");
      expect(reused.complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("restart recovers a partial upload's quota and permits only its remaining bytes", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-restart-"));
    const limits = { maxBytesPerPrincipal: 5 };
    const digest = sha256Hex("abcde");
    const key = blobKey(digest);
    const bytes = new TextEncoder();
    try {
      const initial = new SyncBlobStore(dataDir, limits);
      for (const index of [-1, 0.5, 2]) {
        await expectInkadeError(initial.putChunk(key, index, 2, bytes.encode("x")), {
          code: "VALIDATION_ERROR", status: 400,
        });
      }
      for (const total of [0, 4097]) {
        await expectInkadeError(initial.putChunk(key, 0, total, bytes.encode("x")), {
          code: "VALIDATION_ERROR", status: 400,
        });
      }
      const first = await initial.putChunk(key, 0, 2, bytes.encode("abc"));
      expect(first).toMatchObject({ complete: false, receivedChunks: 1, byteSize: 3 });
      const resumed = new SyncBlobStore(dataDir, limits);
      await expectInkadeError(stageBlob(resumed, "xyz"), { code: "RATE_LIMITED", status: 429 });
      const last = await resumed.putChunk(key, 1, 2, bytes.encode("de"));
      expect(last).toMatchObject({ complete: true, receivedChunks: 2, byteSize: 5 });
      expect((await resumed.readAssembledUtf8(key))?.markdown).toBe("abcde");
      await expectInkadeError(stageBlob(resumed, "x"), { code: "RATE_LIMITED", status: 429 });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("concurrent uploads cannot both spend the last slot; an expired winner frees only its slot", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-race-"));
    const store = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
    try {
      const [alpha, beta] = await Promise.allSettled([stageBlob(store, "alpha"), stageBlob(store, "beta")]);
      const alphaWon = alpha.status === "fulfilled";
      expect(alphaWon ? beta : alpha).toMatchObject({ status: "rejected", reason: { code: "RATE_LIMITED" } });
      const winner = alphaWon ? "alpha" : "beta";
      const digest = sha256Hex(winner);
      expect((await store.readAssembledUtf8(blobKey(digest)))?.markdown).toBe(winner);
      const other = await store.putChunk(
        blobKey(sha256Hex("other"), "token:other"),
        0,
        1,
        new TextEncoder().encode("other"),
      );
      ageBlobDirectory(dataDir, digest);
      expect(await store.pruneExpiredBlobs(60_000)).toBe(1);
      expect(await store.readAssembledUtf8(blobKey(digest))).toBeNull();
      expect((await store.readAssembledUtf8(blobKey(other.sha256, "token:other")))?.markdown).toBe("other");
      expect((await stageBlob(store, alphaWon ? "beta" : "alpha")).complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("unreadable metadata is not treated as absent staging and does not block healthy actors", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-bad-meta-"));
    try {
      const digest = sha256Hex("broken");
      mkdirSync(stagingMetaPath(dataDir, digest), { recursive: true });
      const store = new SyncBlobStore(dataDir);
      await rejects(stageBlob(store, "broken"), { code: "EISDIR" });
      expect(readdirSync(join(actorDir(dataDir), digest))).toEqual(["meta.json"]);
      // Another actor stays healthy despite this actor's corrupt staging entry.
      const healthy = await stageBlob(store, "healthy", OTHER_PRINCIPAL);
      expect(healthy.complete).toBe(true);
      expect((await store.readAssembledUtf8(blobKey(healthy.sha256, OTHER_PRINCIPAL)))?.markdown).toBe("healthy");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a different principal keeps its own independent budget", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-principals-"));
    mkdirSync(dataDir, { recursive: true });
    const store = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
    try {
      await stageBlob(store, "principal-a");
      const other = await store.putChunk(
        blobKey(sha256Hex("principal-b"), OTHER_PRINCIPAL),
        0,
        1,
        new TextEncoder().encode("principal-b"),
      );
      expect(other.complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("complete retry validates layout and bytes, renews generation across reopen, and reads do not rotate", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-gen-"));
    const encoder = new TextEncoder();
    const text = "abcdefghij";
    const bytes = encoder.encode(text);
    const digest = sha256Hex(bytes);
    const key = blobKey(digest);
    const otherKey = blobKey(digest, OTHER_PRINCIPAL);
    try {
      const store = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
      const p0 = await store.putChunk(key, 0, 2, bytes.subarray(0, 4));
      expect(p0).toMatchObject({ complete: false, receivedChunks: 1, byteSize: 4 });
      const p1 = await store.putChunk(key, 1, 2, bytes.subarray(4));
      expect(p1).toMatchObject({ complete: true, receivedChunks: 2, byteSize: 10 });

      const read1 = await store.readAssembledUtf8(key);
      const reopened = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
      const read2 = await reopened.readAssembledUtf8(key);
      expect(read1?.receipt.generation).toBe(read2?.receipt.generation);
      expect(await reopened.readAssembledUtf8(otherKey)).toBeNull();

      // Mismatched layout, chunk length, and chunk bytes reject without touching bytes or generation.
      await expectInkadeError(reopened.putChunk(key, 0, 1, bytes), { code: "VALIDATION_ERROR" });
      await expectInkadeError(reopened.putChunk(key, 0, 2, bytes.subarray(0, 3)), { code: "VALIDATION_ERROR" });
      await expectInkadeError(reopened.putChunk(key, 0, 2, encoder.encode("XXXX")), { code: "VALIDATION_ERROR" });
      const readAfterBad = await reopened.readAssembledUtf8(key);
      expect(readAfterBad?.receipt.generation).toBe(read1?.receipt.generation);
      expect(readAfterBad?.markdown).toBe(text);

      // Same chunk boundaries with identical bytes renews generation atomically across reopen.
      const renewed = await reopened.putChunk(key, 0, 2, bytes.subarray(0, 4));
      expect(renewed).toMatchObject({ complete: true, receivedChunks: 2, byteSize: 10 });
      const reopenedAgain = new SyncBlobStore(dataDir, { maxBlobsPerPrincipal: 1 });
      const readAfterRenew = await reopenedAgain.readAssembledUtf8(key);
      expect(readAfterRenew?.receipt.generation).not.toBe(read1?.receipt.generation);
      expect(await reopenedAgain.releaseAssembledBlob(read1!.receipt)).toBe(false);
      expect((await reopenedAgain.readAssembledUtf8(key))?.markdown).toBe(text);
      expect(await reopenedAgain.releaseAssembledBlob(readAfterRenew!.receipt)).toBe(true);
      expect(await reopenedAgain.releaseAssembledBlob(readAfterRenew!.receipt)).toBe(false);
      expect((await stageBlob(reopenedAgain, "after-release")).complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("same bytes with different boundaries stay isolated, replacement counts delta once, and invalid keys/symlinks fail closed", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-boundary-"));
    const encoder = new TextEncoder();
    const bytes = encoder.encode("0123456789");
    const digest = sha256Hex(bytes);
    const keyA = blobKey(digest, "user:usr_a");
    const keyB = blobKey(digest, "token:tok_b");
    try {
      const store = new SyncBlobStore(dataDir, { maxBytesPerPrincipal: 10, maxBlobsPerPrincipal: 1 });
      // Replacement delta: overwriting chunk 0 counts logical bytes once.
      expect((await store.putChunk(keyA, 0, 2, bytes.subarray(0, 3))).byteSize).toBe(3);
      expect((await store.putChunk(keyA, 0, 2, bytes.subarray(0, 4))).byteSize).toBe(4);
      expect((await store.putChunk(keyB, 0, 3, bytes.subarray(0, 2))).byteSize).toBe(2);
      expect((await store.putChunk(keyB, 1, 3, bytes.subarray(2, 6))).byteSize).toBe(6);
      expect((await store.putChunk(keyA, 1, 2, bytes.subarray(4))).complete).toBe(true);
      expect((await store.putChunk(keyB, 2, 3, bytes.subarray(6))).complete).toBe(true);

      const readA = await store.readAssembledUtf8(keyA);
      const readB = await store.readAssembledUtf8(keyB);
      expect(readA?.markdown).toBe("0123456789");
      expect(readB?.markdown).toBe("0123456789");
      expect(readA?.receipt.generation).not.toBe(readB?.receipt.generation);
      expect(await store.releaseAssembledBlob(readA!.receipt)).toBe(true);
      expect((await store.readAssembledUtf8(keyB))?.markdown).toBe("0123456789");

      // Invalid generation rejected before fs access.
      await expectInkadeError(
        store.releaseAssembledBlob({ key: keyB, generation: "not-a-uuid" }),
        { code: "VALIDATION_ERROR" },
      );

      // Symlinked staging actor directory fails closed without touching target.
      const outside = join(dataDir, "outside-target");
      writeFileSync(outside, "untouched");
      const symlinkActorKey = "token:tok_sym";
      const wsDir = join(dataDir, "sync-staging", WS);
      mkdirSync(wsDir, { recursive: true });
      symlinkSync(outside, join(wsDir, sha256Hex(symlinkActorKey)));
      await expectInkadeError(
        store.readAssembledUtf8(blobKey(digest, symlinkActorKey)),
        { code: "VALIDATION_ERROR" },
      );
      expect(await readFile(outside, "utf8")).toBe("untouched");

      // Non-directory file occupying an actor staging slot also fails closed.
      const fileActorKey = "token:tok_file_slot";
      writeFileSync(join(wsDir, sha256Hex(fileActorKey)), "not-a-directory");
      await expectInkadeError(
        store.readAssembledUtf8(blobKey(digest, fileActorKey)),
        { code: "VALIDATION_ERROR" },
      );

      // Occupied directory without meta.json and corrupt JSON fail closed without blocking healthy actor.
      const orphanDir = join(actorDir(dataDir, "token:tok_orphan"), digest);
      mkdirSync(orphanDir, { recursive: true });
      writeFileSync(join(orphanDir, "chunk-0.bin"), "leftover");
      await expectInkadeError(
        stageBlob(store, "orphan-check", "token:tok_orphan"),
        { code: "INTERNAL_ERROR" },
      );
      const corruptMetaPath = stagingMetaPath(dataDir, digest, "token:tok_corrupt");
      mkdirSync(join(actorDir(dataDir, "token:tok_corrupt"), digest), { recursive: true });
      writeFileSync(corruptMetaPath, "{bad-json");
      await expectInkadeError(
        stageBlob(store, "corrupt-check", "token:tok_corrupt"),
        { code: "INTERNAL_ERROR" },
      );
      expect((await stageBlob(store, "ok", "user:usr_healthy")).complete).toBe(true);
    } finally {
      chmodSync(dataDir, 0o755);
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("pruneExpiredBlobs never touches legacy sync-blobs and preserves newer uploads", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-legacy-prune-"));
    try {
      const legacyFile = join(dataDir, "sync-blobs", WS, sha256Hex("legacy"), "meta.json");
      mkdirSync(join(dataDir, "sync-blobs", WS, sha256Hex("legacy")), { recursive: true });
      writeFileSync(legacyFile, '{"legacy":true}');
      const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
      utimesSync(legacyFile, past, past);
      utimesSync(join(dataDir, "sync-blobs", WS, sha256Hex("legacy")), past, past);

      const store = new SyncBlobStore(dataDir);
      const fresh = await stageBlob(store, "fresh-blob");
      expect(await store.pruneExpiredBlobs(60_000)).toBe(0);
      expect(existsSync(legacyFile)).toBe(true);
      expect((await store.readAssembledUtf8(blobKey(fresh.sha256)))?.markdown).toBe("fresh-blob");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("writeAll loops on short writes and rejects zero-byte or over-length writes", async () => {
    const payload = new TextEncoder().encode("abcdefg");
    const chunks: Uint8Array[] = [];
    await writeAll(
      {
        write: (buffer, offset = 0, length = buffer.byteLength) => {
          const step = Math.min(2, length);
          chunks.push(buffer.slice(offset, offset + step));
          return Promise.resolve({ bytesWritten: step });
        },
      },
      payload,
    );
    expect(Buffer.concat(chunks).toString("utf8")).toBe("abcdefg");

    let zeroWriteCalls = 0;
    await expectInkadeError(
      writeAll(
        {
          write: () => {
            zeroWriteCalls += 1;
            if (zeroWriteCalls > 1) {
              return Promise.reject(new Error("writeAll retried after a zero-byte write"));
            }
            return Promise.resolve({ bytesWritten: 0 });
          },
        },
        payload,
      ),
      { code: "INTERNAL_ERROR" },
    );
    expect(zeroWriteCalls).toBe(1);
    await expectInkadeError(
      writeAll(
        { write: (_buf, _off, length = 0) => Promise.resolve({ bytesWritten: length + 1 }) },
        payload,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      writeAll({ write: () => Promise.resolve({ bytesWritten: 1.5 }) }, payload),
      { code: "INTERNAL_ERROR" },
    );
  });

  test("bounded reads reject out-of-range limits and size mismatches before allocation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-blob-bounds-"));
    try {
      const file = join(dir, "sample.bin");
      writeFileSync(file, "0123456789");

      await expectInkadeError(
        readRegularFileIfExists(file, { maxBytes: -1 }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileIfExists(file, { maxBytes: 5, expectedSize: 6 }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileIfExists(file, { maxBytes: 9 }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileIfExists(file, { maxBytes: 20, expectedSize: 9 }),
        { code: "INTERNAL_ERROR" },
      );
      expect(await readRegularFileIfExists(join(dir, "absent.bin"), { maxBytes: 10 })).toBeNull();
      expect(
        Buffer.from((await readRegularFileIfExists(file, { maxBytes: 10, expectedSize: 10 }))!).toString("utf8"),
      ).toBe("0123456789");

      // expectedTotalSize > maxTotalSize must reject before reading even when file matches expectedTotalSize.
      await expectInkadeError(
        readRegularFileRange(file, {
          expectedTotalSize: 10,
          maxTotalSize: 9,
          offset: 0,
          length: 4,
          maxLength: 10,
        }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileRange(file, {
          expectedTotalSize: 10,
          maxTotalSize: 10,
          offset: 8,
          length: 4,
          maxLength: 10,
        }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileRange(file, {
          expectedTotalSize: 10,
          maxTotalSize: 10,
          offset: 0,
          length: 6,
          maxLength: 5,
        }),
        { code: "INTERNAL_ERROR" },
      );
      await expectInkadeError(
        readRegularFileRange(file, {
          expectedTotalSize: 9,
          maxTotalSize: 10,
          offset: 0,
          length: 4,
          maxLength: 10,
        }),
        { code: "INTERNAL_ERROR" },
      );
      expect(
        Buffer.from(
          await readRegularFileRange(file, {
            expectedTotalSize: 10,
            maxTotalSize: 10,
            offset: 2,
            length: 4,
            maxLength: 10,
          }),
        ).toString("utf8"),
      ).toBe("2345");
      // Exact length === maxLength boundary must succeed.
      expect(
        Buffer.from(
          await readRegularFileRange(file, {
            expectedTotalSize: 10,
            maxTotalSize: 10,
            offset: 0,
            length: 5,
            maxLength: 5,
          }),
        ).toString("utf8"),
      ).toBe("01234");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects negative/NaN prune maxAgeMs and non-integer chunk index in completed metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-blob-meta-idx-"));
    try {
      const store = new SyncBlobStore(dir);
      await expectInkadeError(store.pruneExpiredBlobs(-1), { code: "VALIDATION_ERROR" });
      await expectInkadeError(store.pruneExpiredBlobs(Number.NaN), { code: "VALIDATION_ERROR" });

      const content = "four";
      const sha = sha256Hex(content);
      const blobDir = join(actorDir(dir), sha);
      mkdirSync(blobDir, { recursive: true });
      writeFileSync(join(blobDir, "assembled.bin"), content);
      const now = new Date().toISOString();
      writeFileSync(
        join(blobDir, "meta.json"),
        JSON.stringify({
          workspaceId: WS,
          actorDigest: sha256Hex(PRINCIPAL),
          sha256: sha,
          totalChunks: 1,
          chunks: { "0.5": 4 },
          complete: true,
          generation: "00000000-0000-4000-8000-000000000099",
          byteSize: 4,
          createdAt: now,
          updatedAt: now,
        }),
      );
      await expectInkadeError(store.readAssembledUtf8(blobKey(sha)), { code: "INTERNAL_ERROR" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cold scan rejects unregistered chunks, missing chunks, extra files, and symlinked metadata", async () => {
    const cases: readonly {
      readonly name: string;
      readonly tamper: (blobDir: string, outsideFile: string) => void;
    }[] = [
      {
        name: "unregistered-chunk",
        tamper: (blobDir) => writeFileSync(join(blobDir, "chunk-1.bin"), "x"),
      },
      {
        name: "missing-chunk",
        tamper: (blobDir) => rmSync(join(blobDir, "chunk-0.bin")),
      },
      {
        name: "unexpected-file",
        tamper: (blobDir) => writeFileSync(join(blobDir, "stray.txt"), "x"),
      },
      {
        name: "symlink-meta",
        tamper: (blobDir, outsideFile) => {
          rmSync(join(blobDir, "meta.json"));
          symlinkSync(outsideFile, join(blobDir, "meta.json"));
        },
      },
      {
        name: "symlink-chunk",
        tamper: (blobDir, outsideFile) => {
          writeFileSync(outsideFile, "0123");
          rmSync(join(blobDir, "chunk-0.bin"));
          symlinkSync(outsideFile, join(blobDir, "chunk-0.bin"));
        },
      },
    ];
    for (const entry of cases) {
      const dir = mkdtempSync(join(tmpdir(), `inkade-partial-${entry.name}-`));
      try {
        const outside = join(dir, "outside.json");
        writeFileSync(outside, "{}");
        const key = blobKey(sha256Hex("0123456789"));
        const initial = new SyncBlobStore(dir);
        await initial.putChunk(key, 0, 2, new TextEncoder().encode("0123"));
        entry.tamper(join(actorDir(dir), key.sha256), outside);
        const reopened = new SyncBlobStore(dir);
        await expectInkadeError(stageBlob(reopened, "ok"), {
          code: entry.name === "symlink-meta" ? "VALIDATION_ERROR" : "INTERNAL_ERROR",
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("readLatestDirectoryMtimeMs returns null for missing/symlink dirs and fails closed on non-ENOENT errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mtime-"));
    const childDir = join(dir, "blob");
    try {
      expect(await readLatestDirectoryMtimeMs(join(dir, "missing"))).toBeNull();
      const target = join(dir, "target");
      writeFileSync(target, "data");
      const link = join(dir, "sym");
      symlinkSync(target, link);
      expect(await readLatestDirectoryMtimeMs(link)).toBeNull();

      mkdirSync(childDir);
      writeFileSync(join(childDir, "meta.json"), "{}");
      const validMtime = await readLatestDirectoryMtimeMs(childDir);
      expect(typeof validMtime).toBe("number");

      if (process.getuid?.() !== 0) {
        chmodSync(childDir, 0o000);
        await rejects(readLatestDirectoryMtimeMs(childDir), { code: "EACCES" });
      }
    } finally {
      chmodSync(childDir, 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writeAtomicFile cleans temp files on rename error and cleanupWriteTempAfterError absorbs secondary close errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-atomic-clean-"));
    const targetDir = join(dir, "occupied-dir");
    try {
      mkdirSync(targetDir);
      writeFileSync(join(targetDir, "keep"), "ok");
      await rejects(writeAtomicFile(targetDir, "replacement"));
      expect(readdirSync(dir)).toEqual(["occupied-dir"]);
      expect(await readFile(join(targetDir, "keep"), "utf8")).toBe("ok");

      const tmpFile = join(dir, "leftover.tmp");
      writeFileSync(tmpFile, "partial");
      await cleanupWriteTempAfterError(tmpFile, {
        close: () => Promise.reject(new Error("secondary close failure")),
      });
      expect(existsSync(tmpFile)).toBe(false);

      // assertRegularFileStat must reject directories even if expectedByteSize matches lstat size.
      await expectInkadeError(
        assertRegularFileStat(targetDir, lstatSync(targetDir).size, "missing", "invalid"),
        { code: "INTERNAL_ERROR" },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bounds principalUsage cache by capacity and TTL and rescans disk after eviction or expiry", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-lru-"));
    let nowMs = 1_000;
    const store = new SyncBlobStore(dataDir, {
      maxBlobsPerPrincipal: 1,
      maxCachedPrincipals: 1,
      usageCacheTtlMs: 100,
      now: () => nowMs,
    });
    try {
      // Stage blob A for PRINCIPAL and delete meta.json: cache hit still blocks a 2nd blob.
      const first = await stageBlob(store, "lru-a", PRINCIPAL);
      rmSync(stagingMetaPath(dataDir, first.sha256, PRINCIPAL), { force: true });
      await expectInkadeError(stageBlob(store, "lru-a-2", PRINCIPAL), {
        code: "RATE_LIMITED",
        status: 429,
      });

      // Uploading for OTHER_PRINCIPAL evicts PRINCIPAL (maxCachedPrincipals=1), forcing a clean rescan.
      const other = await stageBlob(store, "lru-b", OTHER_PRINCIPAL);
      expect(other.complete).toBe(true);
      rmSync(join(actorDir(dataDir, PRINCIPAL), first.sha256), { recursive: true, force: true });
      expect((await stageBlob(store, "lru-a-rescan", PRINCIPAL)).complete).toBe(true);

      // TTL expiry forces a disk rescan even without capacity pressure.
      rmSync(join(actorDir(dataDir, OTHER_PRINCIPAL), other.sha256), {
        recursive: true,
        force: true,
      });
      const second = await stageBlob(store, "ttl-b", OTHER_PRINCIPAL);
      expect(second.complete).toBe(true);
      rmSync(join(actorDir(dataDir, OTHER_PRINCIPAL), second.sha256), {
        recursive: true,
        force: true,
      });
      await expectInkadeError(stageBlob(store, "ttl-b-2", OTHER_PRINCIPAL), {
        code: "RATE_LIMITED",
        status: 429,
      });
      nowMs = 1_200;
      expect((await stageBlob(store, "ttl-b-after-expiry", OTHER_PRINCIPAL)).complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
