import type { ArchiveCodec } from "@inkade/client-runtime/controllers";
import { Unzip, UnzipInflate, UnzipPassThrough, zipSync, type FlateError, type UnzipFile } from "fflate";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const PROTO_PLACEHOLDER = "__p_r_o__";
const PROTO_PLACEHOLDER_BYTES = textEncoder.encode(PROTO_PLACEHOLDER);
const PROTO_BYTES = textEncoder.encode("__proto__");

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UNSAFE_ENTRY_NAMES = new Set(["", "__proto__", "constructor", "prototype"]);
const RATIO_EXEMPT_BYTES = 64 * 1024;
const IMPOSSIBLE_RATIO_DIVISOR = 2048;
const INPUT_SLICE_BYTES = 1024;

/** Standard IEEE 802.3 CRC32 lookup table (pure JS, Hermes-safe). */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (0xedb88320 ^ (crc >>> 1)) >>> 0 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, chunk: Uint8Array): number {
  let state = crc >>> 0;
  for (let i = 0; i < chunk.byteLength; i += 1) {
    const tableVal = CRC32_TABLE[(state ^ (chunk[i] ?? 0)) & 0xff] ?? 0;
    state = (tableVal ^ (state >>> 8)) >>> 0;
  }
  return state;
}

function finalizeCrc32(crc: number): number {
  return ((crc ^ 0xffffffff) >>> 0);
}

export interface MobileZipUnzipLimits {
  readonly maxCompressedBytes: number;
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
  readonly maxCompressionRatio: number;
}

export const DEFAULT_MOBILE_ZIP_LIMITS: MobileZipUnzipLimits = {
  maxCompressedBytes: 64 * 1024 * 1024,
  maxEntries: 2_000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 1_000,
};

interface DeclaredZipEntryMeta {
  readonly fileName: string;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localFlags: number;
  readonly dataDescriptorOffset: number;
  readonly localHeaderOffset: number;
}

function findValidatedEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.length < 22) {
    throw new Error("Invalid ZIP archive: truncated before EOCD header");
  }
  const minOffset = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= minOffset; offset -= 1) {
    if (
      bytes[offset] === 0x50 &&
      bytes[offset + 1] === 0x4b &&
      bytes[offset + 2] === 0x05 &&
      bytes[offset + 3] === 0x06
    ) {
      const commentLength = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLength === bytes.length) {
        return offset;
      }
    }
  }
  throw new Error("Invalid ZIP archive: missing end of central directory signature");
}

function isUnsafeArchiveEntryName(name: string): boolean {
  if (UNSAFE_ENTRY_NAMES.has(name) || name.includes("\0") || name.includes("\\")) {
    return true;
  }
  if (name.startsWith("/")) return true;
  return name.split("/").some((segment) => segment === "..");
}

function bytesEqualAt(haystack: Uint8Array, offset: number, needle: Uint8Array): boolean {
  if (offset < 0 || offset + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

function resolveUnzipLimits(options?: Partial<MobileZipUnzipLimits>): MobileZipUnzipLimits {
  return {
    maxCompressedBytes: options?.maxCompressedBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxCompressedBytes,
    maxEntries: options?.maxEntries ?? DEFAULT_MOBILE_ZIP_LIMITS.maxEntries,
    maxEntryBytes: options?.maxEntryBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxEntryBytes,
    maxTotalBytes: options?.maxTotalBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxTotalBytes,
    maxCompressionRatio: options?.maxCompressionRatio ?? DEFAULT_MOBILE_ZIP_LIMITS.maxCompressionRatio,
  };
}

function validateDeclaredEntrySizes(
  fileName: string,
  compressedSize: number,
  uncompressedSize: number,
  limits: MobileZipUnzipLimits,
): void {
  if (uncompressedSize > limits.maxEntryBytes) {
    throw new Error(
      `Invalid ZIP archive: entry "${fileName}" uncompressed size ${uncompressedSize} exceeds ${limits.maxEntryBytes} byte limit`,
    );
  }
  if (compressedSize > 0 && uncompressedSize > 0) {
    if (
      compressedSize >= IMPOSSIBLE_RATIO_DIVISOR &&
      uncompressedSize * IMPOSSIBLE_RATIO_DIVISOR < compressedSize
    ) {
      throw new Error(`Invalid ZIP archive: entry "${fileName}" declares an impossible compression ratio`);
    }
    if (
      uncompressedSize > RATIO_EXEMPT_BYTES &&
      uncompressedSize > compressedSize * limits.maxCompressionRatio
    ) {
      throw new Error(
        `Invalid ZIP archive: entry "${fileName}" exceeds maximum compression ratio ${limits.maxCompressionRatio}`,
      );
    }
  }
}

function validateDataDescriptor(
  view: DataView,
  entry: DeclaredZipEntryMeta,
  nextBoundary: number,
): void {
  const offset = entry.dataDescriptorOffset;
  if (offset < 0 || offset > nextBoundary) {
    throw new Error(`Invalid ZIP archive: data descriptor out of bounds for "${entry.fileName}"`);
  }
  const available = nextBoundary - offset;
  if (available < 12) {
    throw new Error(`Invalid ZIP archive: truncated data descriptor for "${entry.fileName}"`);
  }
  let descCrc: number;
  let descCompressed: number;
  let descUncompressed: number;
  if (available >= 16 && view.getUint32(offset, true) === DATA_DESCRIPTOR_SIG) {
    descCrc = view.getUint32(offset + 4, true);
    descCompressed = view.getUint32(offset + 8, true);
    descUncompressed = view.getUint32(offset + 12, true);
  } else {
    descCrc = view.getUint32(offset, true);
    descCompressed = view.getUint32(offset + 4, true);
    descUncompressed = view.getUint32(offset + 8, true);
  }
  if (
    descCrc !== entry.crc32 ||
    descCompressed !== entry.compressedSize ||
    descUncompressed !== entry.uncompressedSize
  ) {
    throw new Error(`Corrupt ZIP archive: data descriptor mismatch for "${entry.fileName}"`);
  }
}

function validateZipDirectoryStructure(
  bytes: Uint8Array,
  limits: MobileZipUnzipLimits,
): Map<string, DeclaredZipEntryMeta> {
  if (bytes.byteLength > limits.maxCompressedBytes) {
    throw new Error(
      `Invalid ZIP archive: compressed size ${bytes.byteLength} exceeds ${limits.maxCompressedBytes} byte limit`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findValidatedEocdOffset(bytes, view);
  if (view.getUint32(eocdOffset, true) !== EOCD_SIG) {
    throw new Error("Invalid ZIP archive: bad EOCD header");
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const centralDirDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntryCount = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (diskNumber !== 0 || centralDirDisk !== 0 || diskEntryCount !== entryCount) {
    throw new Error("Unsupported ZIP archive: multi-disk archives are not supported");
  }
  if (entryCount > limits.maxEntries) {
    throw new Error(`Invalid ZIP archive: entry count ${entryCount} exceeds maximum ${limits.maxEntries}`);
  }

  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const centralDirEnd = centralDirOffset + centralDirSize;
  if (centralDirOffset > eocdOffset || centralDirEnd > eocdOffset) {
    throw new Error("Invalid ZIP archive: central directory exceeds buffer bounds");
  }

  const declaredEntries = new Map<string, DeclaredZipEntryMeta>();
  const dataDescriptorEntries: DeclaredZipEntryMeta[] = [];
  let declaredTotalBytes = 0;
  let cursor = centralDirOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > centralDirEnd || view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error("Invalid ZIP archive: corrupt central directory entry");
    }
    const gpFlags = view.getUint16(cursor + 8, true);
    if ((gpFlags & 0x0001) !== 0) {
      throw new Error("Unsupported ZIP archive: encrypted entries are not supported");
    }
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > centralDirEnd) {
      throw new Error("Invalid ZIP archive: central directory entry exceeds directory bounds");
    }
    if (
      localHeaderOffset + 30 > centralDirOffset ||
      view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG
    ) {
      throw new Error("Invalid ZIP archive: corrupt local file header");
    }
    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    if ((localFlags & 0x0008) === 0) {
      const localCrc = view.getUint32(localHeaderOffset + 14, true);
      const localCompressed = view.getUint32(localHeaderOffset + 18, true);
      const localUncompressed = view.getUint32(localHeaderOffset + 22, true);
      if (
        localCrc !== expectedCrc ||
        localCompressed !== compressedSize ||
        localUncompressed !== uncompressedSize
      ) {
        throw new Error("Corrupt ZIP archive: local header metadata mismatch");
      }
    }

    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    if (localNameLength !== nameLength) {
      throw new Error("Corrupt ZIP archive: local header filename length mismatch");
    }
    const localNameOffset = localHeaderOffset + 30;
    const localDataStart = localNameOffset + localNameLength + localExtraLength;
    if (localDataStart > centralDirOffset || localDataStart + compressedSize > centralDirOffset) {
      throw new Error("Invalid ZIP archive: corrupt local file header");
    }
    for (let j = 0; j < nameLength; j += 1) {
      if (bytes[localNameOffset + j] !== bytes[cursor + 46 + j]) {
        throw new Error("Corrupt ZIP archive: local header filename mismatch");
      }
    }

    const fileName = textDecoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (isUnsafeArchiveEntryName(fileName)) {
      throw new Error(`Invalid ZIP archive: unsafe entry name "${fileName}"`);
    }
    if (declaredEntries.has(fileName)) {
      throw new Error(`Invalid ZIP archive: duplicate entry "${fileName}"`);
    }
    validateDeclaredEntrySizes(fileName, compressedSize, uncompressedSize, limits);
    declaredTotalBytes += uncompressedSize;
    if (declaredTotalBytes > limits.maxTotalBytes) {
      throw new Error(
        `Invalid ZIP archive: total uncompressed size ${declaredTotalBytes} exceeds ${limits.maxTotalBytes} byte limit`,
      );
    }
    const meta: DeclaredZipEntryMeta = {
      fileName,
      crc32: expectedCrc,
      compressedSize,
      uncompressedSize,
      localFlags,
      dataDescriptorOffset: localDataStart + compressedSize,
      localHeaderOffset,
    };
    declaredEntries.set(fileName, meta);
    if ((localFlags & 0x0008) !== 0) {
      dataDescriptorEntries.push(meta);
    }
    cursor = nextCursor;
  }

  if (cursor !== centralDirEnd) {
    throw new Error("Invalid ZIP archive: trailing bytes in central directory");
  }

  if (dataDescriptorEntries.length > 0) {
    const sortedOffsets = [...declaredEntries.values()]
      .map((entry) => entry.localHeaderOffset)
      .sort((a, b) => a - b);
    for (const entry of dataDescriptorEntries) {
      let nextBoundary = centralDirOffset;
      for (const offset of sortedOffsets) {
        if (offset > entry.localHeaderOffset) {
          nextBoundary = offset;
          break;
        }
      }
      validateDataDescriptor(view, entry, nextBoundary);
    }
  }

  return declaredEntries;
}

function restoreProtoEntryHeaders(archive: Uint8Array): void {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const eocdOffset = findValidatedEocdOffset(archive, view);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  let cursor = centralDirOffset;
  for (let i = 0; i < entryCount; i += 1) {
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    if (
      nameLength === PROTO_PLACEHOLDER_BYTES.length &&
      bytesEqualAt(archive, cursor + 46, PROTO_PLACEHOLDER_BYTES)
    ) {
      archive.set(PROTO_BYTES, cursor + 46);
      const localNameLength = view.getUint16(localHeaderOffset + 26, true);
      if (
        localNameLength === PROTO_PLACEHOLDER_BYTES.length &&
        bytesEqualAt(archive, localHeaderOffset + 30, PROTO_PLACEHOLDER_BYTES)
      ) {
        archive.set(PROTO_BYTES, localHeaderOffset + 30);
      }
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
}

function combineChunks(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Streaming ZIP extraction with bounded chunk feeding and live per-entry / cumulative
 * inflation limits so forged headers or `0x0008` data-descriptor DEFLATE bombs abort immediately.
 */
export function unzipMobileZipArchive(
  bytes: Uint8Array,
  options?: Partial<MobileZipUnzipLimits>,
): Readonly<Record<string, Uint8Array>> {
  const limits = resolveUnzipLimits(options);
  const declaredEntries = validateZipDirectoryStructure(bytes, limits);
  const safeResult = Object.create(null) as Record<string, Uint8Array>;
  const seenStreamNames = new Set<string>();
  const finalizedStreamNames = new Set<string>();
  let entryCount = 0;
  let totalBytes = 0;

  const unzip = new Unzip((file: UnzipFile) => {
    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      throw new Error(`Invalid ZIP archive: entry count exceeds maximum ${limits.maxEntries}`);
    }
    if (isUnsafeArchiveEntryName(file.name)) {
      throw new Error(`Invalid ZIP archive: unsafe entry name "${file.name}"`);
    }
    if (seenStreamNames.has(file.name)) {
      throw new Error(`Invalid ZIP archive: duplicate entry "${file.name}"`);
    }
    const declared = declaredEntries.get(file.name);
    if (!declared) {
      throw new Error(`Invalid ZIP archive: undeclared entry "${file.name}"`);
    }
    seenStreamNames.add(file.name);

    let entryBytes = 0;
    let runningCrc = 0xffffffff;
    const chunks: Uint8Array[] = [];
    let finalized = false;

    file.ondata = (err: FlateError | null, chunk: Uint8Array, final: boolean) => {
      if (err) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      if (chunk && chunk.byteLength > 0) {
        entryBytes += chunk.byteLength;
        if (entryBytes > declared.uncompressedSize) {
          throw new Error(
            `Invalid ZIP archive: entry "${file.name}" inflated past declared uncompressed size ${declared.uncompressedSize}`,
          );
        }
        if (entryBytes > limits.maxEntryBytes) {
          throw new Error(
            `Invalid ZIP archive: entry "${file.name}" inflated past ${limits.maxEntryBytes} byte limit`,
          );
        }
        totalBytes += chunk.byteLength;
        if (totalBytes > limits.maxTotalBytes) {
          throw new Error(
            `Invalid ZIP archive: total uncompressed size exceeds ${limits.maxTotalBytes} byte limit`,
          );
        }
        runningCrc = updateCrc32(runningCrc, chunk);
        chunks.push(chunk);
      }
      if (final && !finalized) {
        finalized = true;
        if (entryBytes !== declared.uncompressedSize) {
          throw new Error(
            `Corrupt ZIP archive: entry "${file.name}" size mismatch (expected ${declared.uncompressedSize}, got ${entryBytes})`,
          );
        }
        const computedCrc = finalizeCrc32(runningCrc);
        if (computedCrc !== declared.crc32) {
          throw new Error(
            `Corrupt ZIP archive: CRC32 mismatch for entry "${file.name}" (expected 0x${declared.crc32.toString(16)}, got 0x${computedCrc.toString(16)})`,
          );
        }
        finalizedStreamNames.add(file.name);
        Object.defineProperty(safeResult, file.name, {
          value: combineChunks(chunks, entryBytes),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    };
    file.start();
  });

  unzip.register(UnzipPassThrough);
  unzip.register(UnzipInflate);

  for (let offset = 0; offset < bytes.byteLength; offset += INPUT_SLICE_BYTES) {
    const end = Math.min(offset + INPUT_SLICE_BYTES, bytes.byteLength);
    unzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
  }

  if (
    seenStreamNames.size !== declaredEntries.size ||
    finalizedStreamNames.size !== declaredEntries.size
  ) {
    throw new Error("Invalid ZIP archive: stream entries do not match central directory");
  }
  return safeResult;
}

/**
 * Hermes-safe PKZIP codec (`ArchiveCodec`) backed by `fflate` (MIT) with strict EOCD/central
 * directory validation, streaming DEFLATE bomb guards, duplicate-entry rejection,
 * prototype-pollution guards, and null-prototype output.
 */
export const mobileZipArchiveCodec: ArchiveCodec = {
  zip(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
    const entries: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
    let hasProtoEntry = false;
    for (const name of Object.keys(files)) {
      const payload = Object.getOwnPropertyDescriptor(files, name)?.value as Uint8Array | undefined;
      if (payload === undefined) continue;
      // fflate.zipSync indexes into a plain {} internally, where "__proto__" hits Object.prototype.__proto__
      const safeKey = name === "__proto__" ? ((hasProtoEntry = true), PROTO_PLACEHOLDER) : name;
      Object.defineProperty(entries, safeKey, {
        value: payload,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    const archive = zipSync(entries, { level: 0 });
    if (hasProtoEntry) {
      restoreProtoEntryHeaders(archive);
    }
    return archive;
  },

  unzip(bytes: Uint8Array): Readonly<Record<string, Uint8Array>> {
    return unzipMobileZipArchive(bytes);
  },
};
