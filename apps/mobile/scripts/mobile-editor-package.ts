import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  buildBundleDirectoryManifest,
  buildBundleManifestFromEntries,
  compareBundleManifests,
  sha256Hex,
  type BundleDirectoryManifest,
  type BundleFileDigest,
  type BundleParityAudit,
} from "./mobile-editor-bundle-contract.ts";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;

/** Both layouts observed in native packaging: Android APK assets and the iOS .app bundle root. */
export const PACKAGED_WEB_DIST_PREFIXES = ["assets/web-dist/", "web-dist/"] as const;

export interface ZipArchiveEntry {
  readonly path: string;
  readonly bytes: Buffer;
}

export interface PackagedBundleAudit {
  readonly packagePath: string;
  readonly prefix: string | null;
  readonly checkedFiles: number;
  readonly errors: readonly string[];
  readonly parity: BundleParityAudit | null;
}

function fail(message: string): never {
  throw new Error(message);
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  if (buffer.length < 22) fail("not a ZIP archive: shorter than the end-of-central-directory record");
  const earliest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== EOCD_SIGNATURE) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === buffer.length) return offset;
  }
  return fail("not a ZIP archive: end-of-central-directory record not found");
}

function isSafeArchivePath(path: string): boolean {
  if (path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== ".." && segment !== "");
}

/**
 * Minimal fail-closed ZIP reader for APK/IPA payload verification. Supports stored (0) and deflate
 * (8) entries, rejects ZIP64 and unsafe paths, and never trusts a central-directory size without
 * checking the inflated byte length.
 */
export function readZipArchiveEntries(zipPath: string): readonly ZipArchiveEntry[] {
  const buffer = readFileSync(zipPath);
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount === ZIP64_SENTINEL_16 || centralOffset === ZIP64_SENTINEL_32) {
    fail("ZIP64 archives are not supported by the mobile-editor package verifier");
  }
  if (centralOffset + 4 > buffer.length) fail("invalid ZIP central-directory offset");

  const entries: ZipArchiveEntry[] = [];
  const seen = new Set<string>();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length) fail(`truncated ZIP central directory at entry ${index}`);
    if (buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_SIGNATURE) {
      fail(`invalid ZIP central-directory signature at entry ${index}`);
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) fail(`truncated ZIP entry name at entry ${index}`);
    const name = buffer.toString("utf8", nameStart, nameEnd);
    offset = nameEnd + extraLength + commentLength;

    if (name.endsWith("/")) continue;
    if (!isSafeArchivePath(name)) fail(`unsafe ZIP entry path "${name}"`);
    if (seen.has(name)) fail(`duplicate ZIP entry "${name}"`);
    seen.add(name);
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localOffset === ZIP64_SENTINEL_32
    ) {
      fail(`ZIP64 entry "${name}" is not supported`);
    }
    if (localOffset + 30 > buffer.length) fail(`truncated ZIP local header for "${name}"`);
    if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_SIGNATURE) {
      fail(`invalid ZIP local header signature for "${name}"`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) fail(`truncated ZIP data for "${name}"`);
    const compressed = buffer.subarray(dataStart, dataEnd);
    let bytes: Buffer;
    if (method === 0) {
      bytes = Buffer.from(compressed);
    } else if (method === 8) {
      bytes = inflateRawSync(compressed);
    } else {
      fail(`unsupported ZIP compression method ${method} for "${name}"`);
    }
    if (bytes.byteLength !== uncompressedSize) {
      fail(
        `ZIP entry "${name}" inflated to ${bytes.byteLength} bytes but the central directory declares ${uncompressedSize}`,
      );
    }
    entries.push({ path: name, bytes });
  }
  return entries;
}

function buildPackagedManifest(packagePath: string): {
  readonly manifest: BundleDirectoryManifest | null;
  readonly prefix: string | null;
  readonly errors: readonly string[];
} {
  const resolved = resolve(packagePath);
  if (!existsSync(resolved)) {
    return {
      manifest: null,
      prefix: null,
      errors: [`Package path "${resolved}" does not exist.`],
    };
  }
  const stats = statSync(resolved);
  if (stats.isDirectory()) {
    for (const prefix of ["web-dist", "assets/web-dist"] as const) {
      const dir = join(resolved, prefix);
      if (existsSync(dir)) {
        return {
          manifest: buildBundleDirectoryManifest(dir),
          prefix,
          errors: [],
        };
      }
    }
    return {
      manifest: null,
      prefix: null,
      errors: [`Package directory "${resolved}" does not contain web-dist/index.html.`],
    };
  }
  if (!stats.isFile()) {
    return {
      manifest: null,
      prefix: null,
      errors: [`Package path "${resolved}" is neither a file nor a directory.`],
    };
  }

  let archiveEntries: readonly ZipArchiveEntry[];
  try {
    archiveEntries = readZipArchiveEntries(resolved);
  } catch (error) {
    return {
      manifest: null,
      prefix: null,
      errors: [
        `Unable to read package archive "${resolved}": ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  for (const prefix of PACKAGED_WEB_DIST_PREFIXES) {
    const matched = archiveEntries.filter((entry) => entry.path.startsWith(prefix));
    if (matched.length === 0) continue;
    const entries: BundleFileDigest[] = matched.map((entry) => ({
      path: entry.path.slice(prefix.length),
      bytes: entry.bytes.byteLength,
      sha256: sha256Hex(entry.bytes),
    }));
    return {
      manifest: buildBundleManifestFromEntries(resolved, entries),
      prefix,
      errors: [],
    };
  }
  return {
    manifest: null,
    prefix: null,
    errors: [
      `Package archive "${resolved}" contains neither "assets/web-dist/" nor "web-dist/" payload files.`,
    ],
  };
}

/**
 * Reverse-checks a built APK/IPA (ZIP) or a built `.app` directory against the Vite source bundle:
 * the packaged web-dist relative-path set and every file's SHA-256 must match exactly.
 */
export function verifyPackagedMobileEditorBundle(options: {
  readonly packagePath: string;
  readonly baselineDir: string;
}): PackagedBundleAudit {
  const baseline = buildBundleDirectoryManifest(options.baselineDir);
  const packaged = buildPackagedManifest(options.packagePath);
  const errors: string[] = [...packaged.errors];
  if (!baseline) {
    errors.push(`Missing baseline bundle directory "${resolve(options.baselineDir)}".`);
  }
  let parity: BundleParityAudit | null = null;
  if (baseline && packaged.manifest) {
    parity = compareBundleManifests(baseline, packaged.manifest, {
      expected: options.baselineDir,
      actual: `${options.packagePath} (${packaged.prefix ?? "web-dist"})`,
    });
    errors.push(...parity.errors);
  }
  return {
    packagePath: resolve(options.packagePath),
    prefix: packaged.prefix,
    checkedFiles: parity?.checkedFiles ?? 0,
    errors,
    parity,
  };
}
