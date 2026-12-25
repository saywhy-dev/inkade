import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { InkadeError } from "@inkade/core";
import { ImportService } from "../services/import-service.ts";
import { extractZipEntries } from "../services/import/payload.ts";
import { decodeDocxArchive } from "./docx/index.ts";
import { isSafeArchiveEntryPath, safeUnzipEntries } from "./safe-unzip.ts";

// Mirrors the production budgets enforced by import-service.ts and docx-codec.ts.
const MAX_ENTRIES = 2000;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const LIMITS = { maxEntries: MAX_ENTRIES, maxTotalBytes: MAX_TOTAL_BYTES } as const;

const BOMB_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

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

function captureSyncError(run: () => void): InkadeError {
  let error: unknown = null;
  try {
    run();
  } catch (err) {
    error = err;
  }
  expect(error).toBeInstanceOf(InkadeError);
  const inkadeErr = error as InkadeError;
  expect(inkadeErr.code).toBe("VALIDATION_ERROR");
  return inkadeErr;
}

describe("safeUnzipEntries: pre-inflate & streaming admission control", () => {
  test("rejects a 100 MB high-ratio zip bomb before inflating anything", () => {
    const err = captureSyncError(() => safeUnzipEntries(zeroBomb, LIMITS));
    expect(err.message).toMatch(/uncompressed|per-entry limit/i);
  });

  test("rejects a zip bomb whose header forges originalSize = 1 byte", () => {
    const err = captureSyncError(() => safeUnzipEntries(forgedHeaderBomb, LIMITS));
    expect(err.message).toMatch(/impossible compression ratio|declared uncompressed size/i);
  });

  test("aborts streaming inflate when a forged plausible originalSize (1 MB) overflows declared bytes", () => {
    const err = captureSyncError(() => safeUnzipEntries(plausibleHeaderBomb, LIMITS));
    expect(err.message).toMatch(/inflated past its declared uncompressed size/i);
  });

  test("enforces cumulative streaming byte budget across multiple small entries", () => {
    const multiEntry = zipSync({
      "a.txt": new Uint8Array(600).fill(0x61),
      "b.txt": new Uint8Array(600).fill(0x62),
      "c.txt": new Uint8Array(600).fill(0x63),
    });
    const err = captureSyncError(() =>
      safeUnzipEntries(multiEntry, {
        maxEntries: 10,
        maxEntryBytes: 1024,
        maxTotalBytes: 1024,
      }),
    );
    expect(err.message).toContain("uncompressed size exceeds 1024 bytes");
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

  test("returns safe entries in stable sorted order, preserves empty files, and skips directory entries", () => {
    const archive = zipSync({
      "z.md": new TextEncoder().encode("# z"),
      "a.md": new TextEncoder().encode("# a"),
      "empty.txt": new Uint8Array(0),
      "nested": { "m.md": new TextEncoder().encode("# m") },
    });
    const entries = safeUnzipEntries(archive, LIMITS);
    expect(entries.map((e) => e.path)).toEqual(["a.md", "empty.txt", "nested/m.md", "z.md"]);
    expect(new TextDecoder().decode(entries[0]?.bytes)).toBe("# a");
    expect(entries[1]?.bytes.byteLength).toBe(0);
  });

  test("enforces exact inclusive boundaries for compressed size, entry count, entry/total bytes, ratio exemption, and archiveLabel", () => {
    // 1. Default vs custom archiveLabel on validation errors
    expect(captureSyncError(() => safeUnzipEntries(new Uint8Array(0), LIMITS)).message).toBe(
      "Archive is empty",
    );
    expect(
      captureSyncError(() =>
        safeUnzipEntries(new Uint8Array(0), { ...LIMITS, archiveLabel: "DOCX" }),
      ).message,
    ).toBe("DOCX is empty");

    // 2. Exact inclusive boundaries: compressedSize === maxCompressedBytes, entries === maxEntries,
    //    declaredOriginal === entryBytes === maxEntryBytes === maxTotalBytes
    const exactPayload = new Uint8Array(1024).fill(0x58);
    const exactZip = zipSync({ "exact.bin": exactPayload });
    const extracted = safeUnzipEntries(exactZip, {
      maxEntries: 1,
      maxCompressedBytes: exactZip.byteLength,
      maxEntryBytes: exactPayload.byteLength,
      maxTotalBytes: exactPayload.byteLength,
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.bytes.byteLength).toBe(1024);

    // 3. Ratio exemption exact boundary: 256 KiB all-zero entry is exempt even with low maxCompressionRatio
    const exempt256KiB = zipSync({ "zeros-256kib.bin": new Uint8Array(256 * 1024) }, { level: 6 });
    const exemptOut = safeUnzipEntries(exempt256KiB, {
      maxEntries: 5,
      maxTotalBytes: 2 * 1024 * 1024,
      maxCompressionRatio: 10,
    });
    expect(exemptOut[0]?.bytes.byteLength).toBe(256 * 1024);

    // 256 KiB + 1 byte is NOT exempt and trips maxCompressionRatio
    const overExempt = zipSync(
      { "zeros-over.bin": new Uint8Array(256 * 1024 + 1) },
      { level: 6 },
    );
    expect(
      captureSyncError(() =>
        safeUnzipEntries(overExempt, {
          maxEntries: 5,
          maxTotalBytes: 2 * 1024 * 1024,
          maxCompressionRatio: 10,
        }),
      ).message,
    ).toMatch(/maximum compression ratio/i);

    // 1 MiB all-zero bomb is rejected by the default 100:1 compression ratio ceiling.
    const zero1MiB = zipSync({ "zeros-1mib.bin": new Uint8Array(1024 * 1024) }, { level: 6 });
    expect(
      captureSyncError(() =>
        safeUnzipEntries(zero1MiB, {
          maxEntries: 5,
          maxTotalBytes: 2 * 1024 * 1024,
        }),
      ).message,
    ).toMatch(/maximum compression ratio/i);

    // 4. Exact compression ratio boundary (declaredOriginal === declaredCompressed * maxCompressionRatio) succeeds
    const compressible = new Uint8Array(70_000);
    for (let i = 0; i < compressible.length; i += 1) {
      compressible[i] = (i * 31 + (i >> 3)) & 0xff;
    }
    const storedZip = zipSync({ "exact-ratio.bin": compressible }, { level: 0 });
    const exactRatioOut = safeUnzipEntries(storedZip, {
      maxEntries: 5,
      maxTotalBytes: 128 * 1024,
      maxCompressionRatio: 1,
    });
    expect(exactRatioOut[0]?.bytes.byteLength).toBe(70_000);

    // 5. Impossible compression ratio boundary: declaredOriginal * 2048 === declaredCompressed is NOT impossible;
    //    header with declaredCompressed === 0 and large declaredOriginal skips ratio check
    const forgeSizes = (
      archive: Uint8Array,
      declaredCompressed: number,
      declaredOriginal: number,
    ): Uint8Array => {
      const out = archive.slice();
      const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      view.setUint32(18, declaredCompressed, true);
      view.setUint32(22, declaredOriginal, true);
      for (let i = 0; i + 4 <= out.byteLength; i += 1) {
        if (view.getUint32(i, true) === 0x02014b50) {
          view.setUint32(i + 20, declaredCompressed, true);
          view.setUint32(i + 24, declaredOriginal, true);
          break;
        }
      }
      return out;
    };

    const oneByteZip = zipSync({ "tiny.bin": new Uint8Array([0x41]) }, { level: 0 });
    const boundaryRatioZip = forgeSizes(oneByteZip, 2048, 1);
    const boundaryErr = captureSyncError(() => safeUnzipEntries(boundaryRatioZip, LIMITS));
    expect(boundaryErr.message).not.toMatch(/impossible compression ratio/i);

    const zeroCompressedHeaderZip = forgeSizes(storedZip, 0, compressible.byteLength);
    const zeroCompOut = safeUnzipEntries(zeroCompressedHeaderZip, {
      maxEntries: 5,
      maxTotalBytes: 128 * 1024,
      maxCompressionRatio: 1,
    });
    expect(zeroCompOut).toHaveLength(1);
    expect(zeroCompOut[0]?.path).toBe("exact-ratio.bin");

    // 6. Streaming DEFLATE entry with declaredOriginal === 0 (omitted local-header size) still inflates safely
    const deflatedStreamingZip = forgeOriginalSize(
      zipSync({ "stream.txt": new TextEncoder().encode("streaming zip payload") }, { level: 6 }),
      0,
    );
    const streamedOut = safeUnzipEntries(deflatedStreamingZip, LIMITS);
    expect(streamedOut).toHaveLength(1);
    expect(new TextDecoder().decode(streamedOut[0]?.bytes)).toBe("streaming zip payload");
  });

  test("accepts a 200 KiB highly repetitive Markdown table export within default import budgets", () => {
    const table = "| val | val | val | ok |\n".repeat(8200);
    const bytes = new TextEncoder().encode(table);
    expect(bytes.byteLength).toBeGreaterThan(190 * 1024);
    expect(bytes.byteLength).toBeLessThan(256 * 1024);
    const archive = zipSync({ "table.md": bytes }, { level: 6 });
    const extracted = safeUnzipEntries(archive, {
      maxEntries: 100,
      maxTotalBytes: 10 * 1024 * 1024,
    });
    expect(new TextDecoder().decode(extracted[0]?.bytes)).toBe(table);
    const payloadEntries = extractZipEntries(archive);
    expect(new TextDecoder().decode(payloadEntries[0]?.bytes)).toBe(table);
  });

  test("rejects archives containing path traversal entries", () => {
    const traversal = zipSync({ "../escape.md": new TextEncoder().encode("# escaped") });
    expect(() => safeUnzipEntries(traversal, LIMITS)).toThrow(/path/i);
  });

  test("rejects truncated ZIP headers while accepting a valid empty ZIP", () => {
    const archive = zipSync({ "a.md": new TextEncoder().encode("payload") });
    for (const length of [8, 16, 24, 32, 40, 44, 48, 56, 64]) {
      const truncated = archive.slice(0, length);
      expect(() => safeUnzipEntries(truncated, LIMITS)).toThrow(/corrupt/i);
    }
    expect(safeUnzipEntries(zipSync({}), LIMITS)).toEqual([]);
  });

  test("rejects aggregate ratio bombs, forged zero-compressed huge headers, and nested ZIP inflation bombs", () => {
    // 400 x 64 KiB all-zero entries bypass per-entry ratio exemption (each === 64 KiB)
    // but trigger the archive-wide aggregate compression ratio guard.
    const multiZeroEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 400; i += 1) {
      multiZeroEntries[`zero-${i}.bin`] = new Uint8Array(64 * 1024);
    }
    const multiZeroBomb = zipSync(multiZeroEntries, { level: 6 });
    expect(
      captureSyncError(() => safeUnzipEntries(multiZeroBomb, LIMITS)).message,
    ).toMatch(/aggregate compression ratio/i);

    // Forged header: declaredCompressed = 0 with declaredOriginal > maxEntryBytes
    const smallStored = zipSync({ "tiny.bin": new Uint8Array([0x41]) }, { level: 0 });
    const zeroCompressedHuge = smallStored.slice();
    const view = new DataView(
      zeroCompressedHuge.buffer,
      zeroCompressedHuge.byteOffset,
      zeroCompressedHuge.byteLength,
    );
    view.setUint32(18, 0, true);
    view.setUint32(22, 60 * 1024 * 1024, true);
    for (let i = 0; i + 4 <= zeroCompressedHuge.byteLength; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 20, 0, true);
        view.setUint32(i + 24, 60 * 1024 * 1024, true);
        break;
      }
    }
    expect(
      captureSyncError(() => safeUnzipEntries(zeroCompressedHuge, LIMITS)).message,
    ).toMatch(/per-entry limit|declared uncompressed size/i);

    // Cumulative declared total bytes exceeds maxTotalBytes across multiple entries
    const multiDeclared = zipSync({
      "a.bin": new Uint8Array(800).fill(0x41),
      "b.bin": new Uint8Array(800).fill(0x42),
    });
    expect(
      captureSyncError(() =>
        safeUnzipEntries(multiDeclared, {
          maxEntries: 10,
          maxEntryBytes: 1024,
          maxTotalBytes: 1024,
        }),
      ).message,
    ).toMatch(/declared uncompressed size exceeds/i);

    // Exact multi-entry totalBytes boundary passes (512 + 512 === 1024)
    const exactMulti = zipSync({
      "a.bin": new Uint8Array(512).fill(0x41),
      "b.bin": new Uint8Array(512).fill(0x42),
    });
    expect(
      safeUnzipEntries(exactMulti, {
        maxEntries: 10,
        maxEntryBytes: 1024,
        maxTotalBytes: 1024,
      }),
    ).toHaveLength(2);

    // Streaming aggregate ratio bomb: zero out declaredOriginal on every 64 KiB zero entry
    // so only the real-byte aggregate compression ratio check can stop it.
    const streamingZeroEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 40; i += 1) {
      streamingZeroEntries[`sz-${i}.bin`] = new Uint8Array(64 * 1024);
    }
    const streamingZeroZip = zipSync(streamingZeroEntries, { level: 6 }).slice();
    const sView = new DataView(
      streamingZeroZip.buffer,
      streamingZeroZip.byteOffset,
      streamingZeroZip.byteLength,
    );
    for (let i = 0; i + 4 <= streamingZeroZip.byteLength; i += 1) {
      const sig = sView.getUint32(i, true);
      if (sig === 0x04034b50) sView.setUint32(i + 22, 0, true);
      else if (sig === 0x02014b50) sView.setUint32(i + 24, 0, true);
    }
    expect(
      captureSyncError(() => safeUnzipEntries(streamingZeroZip, LIMITS)).message,
    ).toMatch(/aggregate compression ratio/i);

    // Multi-level nested archive ratio bomb (total expanded bytes vs initial outer archive bytes)
    const innerZero = zipSync({ "z.bin": new Uint8Array(64 * 1024) }, { level: 6 });
    const outerNested: Record<string, Uint8Array> = {};
    for (let i = 0; i < 20; i += 1) {
      outerNested[`inner-${i}.zip`] = innerZero;
    }
    const nestedZip = zipSync(outerNested, { level: 0 });
    expect(
      captureSyncError(() =>
        extractZipEntries(nestedZip, { expandNestedZips: true, maxCompressionRatio: 100 }),
      ).message,
    ).toMatch(/compression ratio/i);

    // Exact streaming aggregate compression ratio boundary (80_000 === 40_000 * 2) passes;
    // padding the EOCD comment makes compressedBytes exactly half of uncompressed bytes.
    const base80k = zipSync({ "ratio.bin": new Uint8Array(80_000) }, { level: 6 });
    const paddedLen = 40_000;
    const commentLen = paddedLen - base80k.byteLength;
    const exactStreamZip = new Uint8Array(paddedLen);
    exactStreamZip.set(base80k, 0);
    const eView = new DataView(exactStreamZip.buffer);
    for (let i = 0; i + 4 <= base80k.byteLength; i += 1) {
      const sig = eView.getUint32(i, true);
      if (sig === 0x04034b50) eView.setUint32(i + 22, 0, true);
      else if (sig === 0x02014b50) eView.setUint32(i + 24, 0, true);
    }
    eView.setUint16(base80k.byteLength - 22 + 20, commentLen, true);
    const exactStreamOut = safeUnzipEntries(exactStreamZip, {
      maxEntries: 5,
      maxTotalBytes: 128 * 1024,
      maxCompressionRatio: 2,
    });
    expect(exactStreamOut[0]?.bytes.byteLength).toBe(80_000);

    // Duplicate entry paths preserve extraction order under stable comparator tie-breaking (0)
    const enc = new TextEncoder();
    const dupBase = zipSync(
      {
        "dup1.md": enc.encode("first"),
        "dup2.md": enc.encode("second"),
      },
      { level: 0 },
    ).slice();
    const needle1 = enc.encode("dup1.md");
    const needle2 = enc.encode("dup2.md");
    const sameName = enc.encode("dup0.md");
    for (let i = 0; i + 7 <= dupBase.byteLength; i += 1) {
      let m1 = true;
      let m2 = true;
      for (let j = 0; j < 7; j += 1) {
        if (dupBase[i + j] !== needle1[j]) m1 = false;
        if (dupBase[i + j] !== needle2[j]) m2 = false;
      }
      if (m1 || m2) dupBase.set(sameName, i);
    }
    const dupEntries = safeUnzipEntries(dupBase, LIMITS);
    expect(dupEntries.map((e) => new TextDecoder().decode(e.bytes))).toEqual(["first", "second"]);
  });

  test("skips ratio/impossible checks when declaredCompressed or declaredOriginal is 0 above thresholds and honors exact 256 KiB streaming exemption", () => {
    const forgeSizes = (
      archive: Uint8Array,
      declaredCompressed: number,
      declaredOriginal: number,
    ): Uint8Array => {
      const out = archive.slice();
      const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      view.setUint32(18, declaredCompressed, true);
      view.setUint32(22, declaredOriginal, true);
      for (let i = 0; i + 4 <= out.byteLength; i += 1) {
        if (view.getUint32(i, true) === 0x02014b50) {
          view.setUint32(i + 20, declaredCompressed, true);
          view.setUint32(i + 24, declaredOriginal, true);
          break;
        }
      }
      return out;
    };

    // 1. declaredCompressed === 0 with declaredOriginal > RATIO_EXEMPT_BYTES (300 KiB > 256 KiB)
    //    must skip the declared compression-ratio check (kills L153:24 <= -> < and L153:29 || -> &&).
    //    Use pseudo-random DEFLATE data so `fflate` inflates via end-of-block marker without
    //    relying on declaredCompressed and stays well below the streaming ratio guard.
    const payload300k = new Uint8Array(300_000);
    let seed = 0x12345678;
    for (let i = 0; i < payload300k.length; i += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      payload300k[i] = seed & 0xff;
    }
    const deflated300k = zipSync({ "big.bin": payload300k }, { level: 6 });
    const zeroComp300k = forgeSizes(deflated300k, 0, payload300k.byteLength);
    const out300k = safeUnzipEntries(zeroComp300k, {
      maxEntries: 5,
      maxTotalBytes: 1024 * 1024,
      maxCompressionRatio: 1,
    });
    expect(out300k).toHaveLength(1);
    expect(out300k[0]?.path).toBe("big.bin");

    // 2. declaredOriginal === 0 with declaredCompressed >= 2048 must skip impossible-ratio guard
    //    (kills L154:22 <= -> < and L152:42 || -> &&).
    const payload3k = payload300k.subarray(0, 3000);
    const deflated3k = zipSync({ "stream-3k.bin": payload3k }, { level: 6 });
    const zeroOrig3k = forgeSizes(deflated3k, 3000, 0);
    const zeroOrigErr = captureSyncError(() =>
      safeUnzipEntries(zeroOrig3k, {
        maxEntries: 5,
        maxTotalBytes: 1024 * 1024,
        maxCompressionRatio: 1,
      }),
    );
    expect(zeroOrigErr.message).not.toMatch(/impossible compression ratio/i);

    // 3. Exact 256 KiB streaming all-zero entry (declaredOriginal === 0) must stay exempt from
    //    the aggregate compression ratio ceiling (kills L228:24 > -> >=).
    const stream256k = forgeSizes(
      zipSync({ "exempt-stream.bin": new Uint8Array(256 * 1024) }, { level: 6 }),
      0,
      0,
    );
    const exemptStreamOut = safeUnzipEntries(stream256k, {
      maxEntries: 5,
      maxTotalBytes: 2 * 1024 * 1024,
      maxCompressionRatio: 10,
    });
    expect(exemptStreamOut).toHaveLength(1);
    expect(exemptStreamOut[0]?.path).toBe("exempt-stream.bin");

    // 4. Three duplicate-named entries stay in exact extraction order under equal-key sort (kills L318:70 > -> >=).
    const enc = new TextEncoder();
    const dup3 = zipSync(
      {
        "x1.md": enc.encode("one"),
        "x2.md": enc.encode("two"),
        "x3.md": enc.encode("three"),
      },
      { level: 0 },
    ).slice();
    const targetName = enc.encode("xx.md");
    for (const old of ["x1.md", "x2.md", "x3.md"]) {
      const needle = enc.encode(old);
      for (let i = 0; i + 5 <= dup3.byteLength; i += 1) {
        let hit = true;
        for (let j = 0; j < 5; j += 1) {
          if (dup3[i + j] !== needle[j]) {
            hit = false;
            break;
          }
        }
        if (hit) dup3.set(targetName, i);
      }
    }
    const dup3Out = safeUnzipEntries(dup3, LIMITS);
    expect(dup3Out.map((e) => new TextDecoder().decode(e.bytes))).toEqual(["one", "two", "three"]);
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
  test("docx-codec decodeDocxArchive rejects every bomb variant via byte/ratio admission guards", () => {
    expect(captureSyncError(() => decodeDocxArchive(zeroBomb)).message).toMatch(
      /uncompressed|per-entry limit/i,
    );
    expect(captureSyncError(() => decodeDocxArchive(forgedHeaderBomb)).message).toMatch(
      /impossible compression ratio|declared uncompressed size/i,
    );
    expect(captureSyncError(() => decodeDocxArchive(plausibleHeaderBomb)).message).toMatch(
      /inflated past its declared uncompressed size/i,
    );
  });

  test("ImportService.previewImport rejects every bomb variant with VALIDATION_ERROR", async () => {
    // parseBundle() rejects the archive before any repository is reached, so the
    // dependency bag stays empty on purpose.
    const service = new ImportService({} as never);
    const preview = (payload: Uint8Array) =>
      service.previewImport(null as never, {
        format: "obsidian",
        filename: "vault.zip",
        payloadBase64: Buffer.from(payload).toString("base64"),
      });

    for (const [bomb, expectedPattern] of [
      [zeroBomb, /uncompressed|per-entry limit|maximum compression ratio/i],
      [forgedHeaderBomb, /impossible compression ratio|declared uncompressed size/i],
      [plausibleHeaderBomb, /inflated past its declared uncompressed size/i],
    ] as const) {
      let error: unknown = null;
      try {
        await preview(bomb);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InkadeError);
      expect((error as InkadeError).code).toBe("VALIDATION_ERROR");
      expect((error as InkadeError).message).toMatch(expectedPattern);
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
