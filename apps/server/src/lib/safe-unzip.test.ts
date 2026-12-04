import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { InkadeError } from "@inkade/core";
import { ImportService } from "../services/import-service.ts";
import { decodeDocxArchive } from "../services/docx-codec.ts";
import { isSafeArchiveEntryPath, safeUnzipEntries } from "./safe-unzip.ts";

// Mirrors the production budgets enforced by import-service.ts and docx-codec.ts.
const MAX_ENTRIES = 2000;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const LIMITS = { maxEntries: MAX_ENTRIES, maxTotalBytes: MAX_TOTAL_BYTES } as const;

const BOMB_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_BOMB_DECODE_MS = 50;
const MAX_BOMB_RSS_DELTA_MB = 16;

function buildZeroBomb(): Uint8Array {
  // A 100 MB all-zero payload deflates to ~100 KB: the classic zip bomb shape.
  return zipSync({ "bomb.bin": new Uint8Array(BOMB_UNCOMPRESSED_BYTES) }, { level: 6 });
}

/**
 * Rewrites the declared uncompressed size in both the local file header and the
 * central directory, forging a tiny `originalSize` over a huge deflate stream.
 */
function forgeOriginalSize(archive: Uint8Array, declared: number): Uint8Array {
  const out = archive.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) throw new Error("not a local file header");
  view.setUint32(22, declared, true);
  for (let i = 0; i + 4 <= out.byteLength; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 24, declared, true);
      return out;
    }
  }
  throw new Error("not a central directory header");
}

const zeroBomb = buildZeroBomb();
const forgedHeaderBomb = forgeOriginalSize(zeroBomb, 1);
const plausibleHeaderBomb = forgeOriginalSize(zeroBomb, 1024 * 1024);

interface Measurement {
  readonly error: unknown;
  readonly ms: number;
  readonly rssDeltaMb: number;
}

function collectGarbage(): void {
  (globalThis as { Bun?: { gc?: (force?: boolean) => void } }).Bun?.gc?.(true);
}

/** Runs `run` and reports how long it took and how much RSS it added. */
function measureThrow(run: () => void): Measurement {
  collectGarbage();
  const rssBefore = process.memoryUsage().rss;
  const startedAt = performance.now();
  let error: unknown = null;
  try {
    run();
  } catch (err) {
    error = err;
  }
  const ms = performance.now() - startedAt;
  const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
  return { error, ms, rssDeltaMb };
}

function expectBombRejected(measurement: Measurement): void {
  expect(measurement.error).toBeInstanceOf(InkadeError);
  expect((measurement.error as InkadeError).code).toBe("VALIDATION_ERROR");
  // Rejection must be pre-inflate: no deflate work may happen.
  expect(measurement.ms).toBeLessThan(MAX_BOMB_DECODE_MS);
  expect(measurement.rssDeltaMb).toBeLessThan(MAX_BOMB_RSS_DELTA_MB);
}

describe("safeUnzipEntries: pre-inflate admission control", () => {
  test("rejects a 100 MB high-ratio zip bomb before inflating anything", () => {
    const result = measureThrow(() => safeUnzipEntries(zeroBomb, LIMITS));
    expectBombRejected(result);
    expect((result.error as InkadeError).message).toContain("uncompressed");
  });

  test("rejects a zip bomb whose header forges originalSize = 1 byte", () => {
    expectBombRejected(measureThrow(() => safeUnzipEntries(forgedHeaderBomb, LIMITS)));
  });

  test("rejects a forged originalSize that still looks plausible (1 MB)", () => {
    expectBombRejected(measureThrow(() => safeUnzipEntries(plausibleHeaderBomb, LIMITS)));
  });

  test("enforces entry count, per-entry size, total size and compressed size caps", () => {
    const many = zipSync(
      Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [`f${i}.md`, new TextEncoder().encode(`# ${i}`)]),
      ),
    );
    expect(() => safeUnzipEntries(many, { maxEntries: 5, maxTotalBytes: MAX_TOTAL_BYTES })).toThrow(
      /exceeds maximum 5 entries/,
    );

    const big = zipSync({ "big.md": new Uint8Array(4096) });
    expect(() =>
      safeUnzipEntries(big, { maxEntries: 10, maxTotalBytes: MAX_TOTAL_BYTES, maxEntryBytes: 1024 }),
    ).toThrow(/entry/i);
    expect(() => safeUnzipEntries(big, { maxEntries: 10, maxTotalBytes: 1024 })).toThrow(
      /uncompressed/i,
    );
    expect(() =>
      safeUnzipEntries(big, {
        maxEntries: 10,
        maxTotalBytes: MAX_TOTAL_BYTES,
        maxCompressedBytes: 16,
      }),
    ).toThrow(/compressed/i);
  });

  test("returns safe entries in stable order and skips directory entries", () => {
    const archive = zipSync({
      "b.md": new TextEncoder().encode("# b"),
      "nested": { "a.md": new TextEncoder().encode("# a") },
    });
    const entries = safeUnzipEntries(archive, LIMITS);
    expect(entries.map((e) => e.path)).toEqual(["b.md", "nested/a.md"]);
    expect(new TextDecoder().decode(entries[0]?.bytes)).toBe("# b");
  });

  test("rejects archives containing path traversal entries", () => {
    const traversal = zipSync({ "../escape.md": new TextEncoder().encode("# escaped") });
    expect(() => safeUnzipEntries(traversal, LIMITS)).toThrow(/path/i);
  });

  test("reports corrupt deflate streams as VALIDATION_ERROR", () => {
    const corrupt = zipSync({ "a.md": new TextEncoder().encode("# a".repeat(500)) });
    for (let i = 40; i < 120 && i < corrupt.byteLength; i++) corrupt[i] = 0xff;
    expect(() => safeUnzipEntries(corrupt, LIMITS)).toThrow(InkadeError);
  });
});

describe("isSafeArchiveEntryPath", () => {
  test("accepts ordinary relative archive paths", () => {
    for (const path of [
      "a.md",
      "dir/a.md",
      "dir/sub/dir/a b.md",
      "a.tar.gz",
      ".obsidian/x.md",
      "dir/",
    ]) {
      expect(isSafeArchiveEntryPath(path)).toBe(true);
    }
  });

  test("rejects traversal, absolute, backslash, control characters and drive prefixes", () => {
    for (const path of [
      "",
      "   ",
      "..",
      "../a.md",
      "dir/../../etc/passwd",
      "/etc/passwd",
      "\\\\server\\share\\a.md",
      "dir\\a.md",
      "C:/windows/a.md",
      "C:\\windows\\a.md",
      "c:a.md",
      "a\u0000.md",
      "a\u0001.md",
      "../",
      "dir/../",
      ".",
      "./dir/a.md",
    ]) {
      expect(isSafeArchiveEntryPath(path)).toBe(false);
    }
  });
});

describe("safeUnzipEntries: adoption by the shared decompression call sites", () => {
  test("docx-codec decodeDocxArchive rejects every bomb variant within budget", () => {
    expectBombRejected(measureThrow(() => decodeDocxArchive(zeroBomb)));
    expectBombRejected(measureThrow(() => decodeDocxArchive(forgedHeaderBomb)));
    expectBombRejected(measureThrow(() => decodeDocxArchive(plausibleHeaderBomb)));
  });

  test("ImportService.previewImport rejects every bomb variant within budget", async () => {
    // parseBundle() rejects the archive before any repository is reached, so the
    // dependency bag stays empty on purpose.
    const service = new ImportService({} as never);
    const preview = (payload: Uint8Array) =>
      service.previewImport(null as never, {
        format: "obsidian",
        filename: "vault.zip",
        payloadBase64: Buffer.from(payload).toString("base64"),
      });

    for (const bomb of [zeroBomb, forgedHeaderBomb, plausibleHeaderBomb]) {
      // previewImport() throws synchronously from parseBundle(), before its first await.
      const measurement = measureThrow(() => {
        preview(bomb).catch(() => {});
      });
      expect(measurement.ms).toBeLessThan(MAX_BOMB_DECODE_MS);
      expect(measurement.rssDeltaMb).toBeLessThan(MAX_BOMB_RSS_DELTA_MB);

      let error: unknown = null;
      try {
        await preview(bomb);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InkadeError);
      expect((error as InkadeError).code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("safeUnzipEntries: fuzz", () => {
  const SEED_ARCHIVE = zipSync({
    "note.md": new TextEncoder().encode("# note"),
    "assets/pixel.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  });

  function nextByte(state: { s: number }): number {
    // xorshift32 keeps the corpus deterministic across runs.
    state.s ^= state.s << 13;
    state.s ^= state.s >>> 17;
    state.s ^= state.s << 5;
    return (state.s >>> 0) & 0xff;
  }

  test("200 rounds of malformed, truncated and traversing archives never crash", () => {
    const state = { s: 0x9e3779b9 };
    let rejected = 0;
    for (let round = 0; round < 200; round++) {
      const kind = round % 4;
      let input: Uint8Array;
      if (kind === 0) {
        input = new Uint8Array(1 + (nextByte(state) % 512));
        for (let i = 0; i < input.length; i++) input[i] = nextByte(state);
      } else if (kind === 1) {
        const cut = 1 + (nextByte(state) % Math.max(1, SEED_ARCHIVE.byteLength - 1));
        input = SEED_ARCHIVE.slice(0, cut);
      } else if (kind === 2) {
        input = SEED_ARCHIVE.slice();
        for (let flips = 1 + (nextByte(state) % 8); flips > 0; flips--) {
          input[nextByte(state) % input.length] = nextByte(state);
        }
      } else {
        input = zipSync({ [`f${round}/../evil.md`]: new Uint8Array(1 + (nextByte(state) % 64)) });
      }

      try {
        safeUnzipEntries(input, { maxEntries: 32, maxTotalBytes: 1024 * 1024 });
      } catch (err) {
        rejected++;
        expect(err).toBeInstanceOf(InkadeError);
        expect((err as InkadeError).code).toBe("VALIDATION_ERROR");
      }
    }
    expect(rejected).toBeGreaterThan(0);
  });
});
