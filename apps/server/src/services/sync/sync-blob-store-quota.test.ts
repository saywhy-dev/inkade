import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asWorkspaceId, sha256Hex } from "@inkade/core";
import { expectInkadeError } from "../../test/harness.ts";
import { SyncBlobStore } from "./sync-blob-store.ts";

const WS = asWorkspaceId("ws_blob_quota");
const PRINCIPAL = "token:tok_blob_quota";

function stagingMetaPath(dataDir: string, sha256: string): string {
  return join(dataDir, "sync-blobs", WS, sha256, "meta.json");
}

/** Deterministically ages a staged blob so `pruneExpiredBlobs` sees it as expired. */
function ageBlobDirectory(dataDir: string, sha256: string): void {
  const past = new Date(Date.now() - 60 * 60 * 1000);
  const blobDir = join(dataDir, "sync-blobs", WS, sha256);
  for (const entry of readdirSync(blobDir)) {
    utimesSync(join(blobDir, entry), past, past);
  }
  utimesSync(blobDir, past, past);
}

async function stageBlob(
  store: SyncBlobStore,
  content: string,
): Promise<{ readonly sha256: string; readonly complete: boolean }> {
  const sha256 = sha256Hex(content);
  const res = await store.putChunk(
    WS,
    sha256,
    0,
    1,
    new TextEncoder().encode(content),
    { principalKey: PRINCIPAL },
  );
  return { sha256, complete: res.complete };
}

describe("sync blob staging quota tracking (S07-P2-10)", () => {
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
        store.putChunk(WS, sha256Hex("blob-c"), 0, 1, new TextEncoder().encode("blob-c"), {
          principalKey: PRINCIPAL,
        }),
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
      await expectInkadeError(store.putChunk(WS, sha256Hex("second-blob"), 0, 1, new TextEncoder().encode("second-blob"), {
        principalKey: PRINCIPAL,
      }), { code: "RATE_LIMITED", status: 429 });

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
    const actor = { principalKey: PRINCIPAL };
    const bytes = new TextEncoder();
    try {
      const initial = new SyncBlobStore(dataDir, limits);
      for (const index of [-1, 0.5, 2]) {
        await expectInkadeError(initial.putChunk(WS, digest, index, 2, bytes.encode("x"), actor), {
          code: "VALIDATION_ERROR", status: 400,
        });
      }
      const first = await initial.putChunk(WS, digest, 0, 2, bytes.encode("abc"), actor);
      expect(first).toMatchObject({ complete: false, receivedChunks: 1, byteSize: 3 });
      const resumed = new SyncBlobStore(dataDir, limits);
      await expectInkadeError(stageBlob(resumed, "xyz"), { code: "RATE_LIMITED", status: 429 });
      const last = await resumed.putChunk(WS, digest, 1, 2, bytes.encode("de"), actor);
      expect(last).toMatchObject({ complete: true, receivedChunks: 2, byteSize: 5 });
      expect(await resumed.readAssembledUtf8(WS, digest)).toBe("abcde");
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
      expect(await store.readAssembledUtf8(WS, digest)).toBe(winner);
      const other = await store.putChunk(WS, sha256Hex("other"), 0, 1, new TextEncoder().encode("other"), {
        principalKey: "token:other",
      });
      ageBlobDirectory(dataDir, digest);
      expect(await store.pruneExpiredBlobs(60_000)).toBe(1);
      expect(await store.readAssembledUtf8(WS, digest)).toBeNull();
      expect(await store.readAssembledUtf8(WS, other.sha256)).toBe("other");
      expect((await stageBlob(store, alphaWon ? "beta" : "alpha")).complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("unreadable metadata is not treated as absent staging", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-blob-bad-meta-"));
    try {
      const digest = sha256Hex("broken");
      mkdirSync(stagingMetaPath(dataDir, digest), { recursive: true });
      const store = new SyncBlobStore(dataDir);
      await rejects(stageBlob(store, "broken"), { code: "EISDIR" });
      expect(readdirSync(join(dataDir, "sync-blobs", WS, digest))).toEqual(["meta.json"]);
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
        WS,
        sha256Hex("principal-b"),
        0,
        1,
        new TextEncoder().encode("principal-b"),
        { principalKey: "token:tok_other" },
      );
      expect(other.complete).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
