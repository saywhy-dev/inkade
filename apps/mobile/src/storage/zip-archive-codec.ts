import type { ArchiveCodec } from "@inkade/sdk";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readUint16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.length < 22) {
    throw new Error("Invalid ZIP archive: truncated before EOCD header");
  }
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let offset = bytes.length - 22; offset >= minOffset; offset -= 1) {
    if (
      bytes[offset] === 0x50 &&
      bytes[offset + 1] === 0x4b &&
      bytes[offset + 2] === 0x05 &&
      bytes[offset + 3] === 0x06
    ) {
      const commentLength = readUint16LE(view, offset + 20);
      if (offset + 22 + commentLength === bytes.length) {
        return offset;
      }
    }
  }
  throw new Error("Invalid ZIP archive: missing end of central directory signature");
}

interface ZipEncodedEntry {
  readonly nameBytes: Uint8Array;
  readonly data: Uint8Array;
  readonly crc32: number;
  readonly localHeaderOffset: number;
}

/**
 * Pure-JS Store-mode PKZIP codec (`ArchiveCodec`) compatible with Hermes / React Native / Bun
 * without `Buffer`, `atob`, or native zip modules.
 */
export const mobileZipArchiveCodec: ArchiveCodec = {
  zip(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
    const entries: ZipEncodedEntry[] = [];
    let localSectionSize = 0;
    let centralDirSize = 0;

    for (const [name, data] of Object.entries(files)) {
      const nameBytes = textEncoder.encode(name);
      const crc = computeCrc32(data);
      entries.push({
        nameBytes,
        data,
        crc32: crc,
        localHeaderOffset: localSectionSize,
      });
      localSectionSize += 30 + nameBytes.length + data.length;
      centralDirSize += 46 + nameBytes.length;
    }

    const totalSize = localSectionSize + centralDirSize + 22;
    const out = new Uint8Array(totalSize);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

    let cursor = 0;
    for (const entry of entries) {
      view.setUint32(cursor, LOCAL_FILE_HEADER_SIG, true);
      view.setUint16(cursor + 4, 20, true);
      view.setUint16(cursor + 6, UTF8_FLAG, true);
      view.setUint16(cursor + 8, 0, true);
      view.setUint16(cursor + 10, 0, true);
      view.setUint16(cursor + 12, 0, true);
      view.setUint32(cursor + 14, entry.crc32, true);
      view.setUint32(cursor + 18, entry.data.length, true);
      view.setUint32(cursor + 22, entry.data.length, true);
      view.setUint16(cursor + 26, entry.nameBytes.length, true);
      view.setUint16(cursor + 28, 0, true);
      out.set(entry.nameBytes, cursor + 30);
      out.set(entry.data, cursor + 30 + entry.nameBytes.length);
      cursor += 30 + entry.nameBytes.length + entry.data.length;
    }

    const centralDirOffset = cursor;
    for (const entry of entries) {
      view.setUint32(cursor, CENTRAL_DIR_HEADER_SIG, true);
      view.setUint16(cursor + 4, 20, true);
      view.setUint16(cursor + 6, 20, true);
      view.setUint16(cursor + 8, UTF8_FLAG, true);
      view.setUint16(cursor + 10, 0, true);
      view.setUint16(cursor + 12, 0, true);
      view.setUint16(cursor + 14, 0, true);
      view.setUint32(cursor + 16, entry.crc32, true);
      view.setUint32(cursor + 20, entry.data.length, true);
      view.setUint32(cursor + 24, entry.data.length, true);
      view.setUint16(cursor + 28, entry.nameBytes.length, true);
      view.setUint16(cursor + 30, 0, true);
      view.setUint16(cursor + 32, 0, true);
      view.setUint16(cursor + 34, 0, true);
      view.setUint16(cursor + 36, 0, true);
      view.setUint32(cursor + 38, 0, true);
      view.setUint32(cursor + 42, entry.localHeaderOffset, true);
      out.set(entry.nameBytes, cursor + 46);
      cursor += 46 + entry.nameBytes.length;
    }

    view.setUint32(cursor, EOCD_SIG, true);
    view.setUint16(cursor + 4, 0, true);
    view.setUint16(cursor + 6, 0, true);
    view.setUint16(cursor + 8, entries.length, true);
    view.setUint16(cursor + 10, entries.length, true);
    view.setUint32(cursor + 12, centralDirSize, true);
    view.setUint32(cursor + 16, centralDirOffset, true);
    view.setUint16(cursor + 20, 0, true);

    return out;
  },

  unzip(bytes: Uint8Array): Readonly<Record<string, Uint8Array>> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocdOffset = findEocdOffset(bytes, view);
    if (readUint32LE(view, eocdOffset) !== EOCD_SIG) {
      throw new Error("Invalid ZIP archive: bad EOCD header");
    }

    const diskNumber = readUint16LE(view, eocdOffset + 4);
    const centralDirDisk = readUint16LE(view, eocdOffset + 6);
    const diskEntryCount = readUint16LE(view, eocdOffset + 8);
    const entryCount = readUint16LE(view, eocdOffset + 10);
    if (diskNumber !== 0 || centralDirDisk !== 0 || diskEntryCount !== entryCount) {
      throw new Error("Unsupported ZIP archive: multi-disk archives are not supported");
    }
    const centralDirSize = readUint32LE(view, eocdOffset + 12);
    const centralDirOffset = readUint32LE(view, eocdOffset + 16);
    const centralDirEnd = centralDirOffset + centralDirSize;
    if (centralDirOffset > eocdOffset || centralDirEnd > eocdOffset) {
      throw new Error("Invalid ZIP archive: central directory exceeds buffer bounds");
    }

    const result = Object.create(null) as Record<string, Uint8Array>;
    let cursor = centralDirOffset;
    for (let i = 0; i < entryCount; i += 1) {
      if (cursor + 46 > centralDirEnd || readUint32LE(view, cursor) !== CENTRAL_DIR_HEADER_SIG) {
        throw new Error("Invalid ZIP archive: corrupt central directory entry");
      }
      const gpFlags = readUint16LE(view, cursor + 8);
      if ((gpFlags & 0x0001) !== 0) {
        throw new Error("Unsupported ZIP archive: encrypted entries are not supported");
      }
      const method = readUint16LE(view, cursor + 10);
      if (method !== 0) {
        throw new Error(`Unsupported ZIP compression method ${method}`);
      }
      const expectedCrc = readUint32LE(view, cursor + 16);
      const compressedSize = readUint32LE(view, cursor + 20);
      const uncompressedSize = readUint32LE(view, cursor + 24);
      const nameLength = readUint16LE(view, cursor + 28);
      const extraLength = readUint16LE(view, cursor + 30);
      const commentLength = readUint16LE(view, cursor + 32);
      const localHeaderOffset = readUint32LE(view, cursor + 42);
      const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
      if (nextCursor > centralDirEnd) {
        throw new Error("Invalid ZIP archive: central directory entry exceeds directory bounds");
      }

      if (compressedSize !== uncompressedSize) {
        throw new Error("Invalid ZIP archive: stored entry size mismatch");
      }
      if (localHeaderOffset + 30 > centralDirOffset || readUint32LE(view, localHeaderOffset) !== LOCAL_FILE_HEADER_SIG) {
        throw new Error("Invalid ZIP archive: corrupt local file header");
      }

      const localFlags = readUint16LE(view, localHeaderOffset + 6);
      const localMethod = readUint16LE(view, localHeaderOffset + 8);
      if (localMethod !== method) {
        throw new Error("Corrupt ZIP archive: local header compression method mismatch");
      }
      if ((localFlags & 0x0008) === 0) {
        const localCrc = readUint32LE(view, localHeaderOffset + 14);
        const localCompressedSize = readUint32LE(view, localHeaderOffset + 18);
        const localUncompressedSize = readUint32LE(view, localHeaderOffset + 22);
        if (
          localCrc !== expectedCrc ||
          localCompressedSize !== compressedSize ||
          localUncompressedSize !== uncompressedSize
        ) {
          throw new Error("Corrupt ZIP archive: local header metadata mismatch");
        }
      }

      const localNameLength = readUint16LE(view, localHeaderOffset + 26);
      const localExtraLength = readUint16LE(view, localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + uncompressedSize;
      if (dataEnd > centralDirOffset) {
        throw new Error("Invalid ZIP archive: entry payload truncated");
      }

      const fileNameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
      const localFileNameBytes = bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLength);
      if (localNameLength !== nameLength) {
        throw new Error("Corrupt ZIP archive: local header filename length mismatch");
      }
      for (let j = 0; j < nameLength; j += 1) {
        if (fileNameBytes[j] !== localFileNameBytes[j]) {
          throw new Error("Corrupt ZIP archive: local header filename mismatch");
        }
      }
      const fileName = textDecoder.decode(fileNameBytes);
      if (!fileName || fileName === "__proto__" || fileName === "constructor" || fileName === "prototype") {
        throw new Error(`Invalid ZIP archive: unsafe entry name "${fileName}"`);
      }
      if (Object.hasOwn(result, fileName)) {
        throw new Error(`Invalid ZIP archive: duplicate entry "${fileName}"`);
      }
      const payload = bytes.slice(dataStart, dataEnd);
      if (computeCrc32(payload) !== expectedCrc) {
        throw new Error(`Corrupt ZIP archive: CRC-32 mismatch for ${fileName}`);
      }
      Object.defineProperty(result, fileName, {
        value: payload,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      cursor = nextCursor;
    }

    if (cursor !== centralDirEnd) {
      throw new Error("Invalid ZIP archive: trailing bytes in central directory");
    }

    return result;
  },
};
