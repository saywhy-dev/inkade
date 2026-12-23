import { describe, expect, test } from "bun:test";
import { Zip, ZipPassThrough } from "fflate";
import { mobileZipArchiveCodec, unzipMobileZipArchive } from "./zip-archive-codec.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createDataDescriptorZip(entries: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zipper = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const [name, payload] of Object.entries(entries)) {
    const entry = new ZipPassThrough(name);
    zipper.add(entry);
    entry.push(payload, true);
  }
  zipper.end();
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.byteLength - needle.byteLength; i += 1) {
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe("mobileZipArchiveCodec strict CRC32 and data-descriptor validation (EXT-1)", () => {
  test("round-trips stored archives including empty files and rejects __proto__ keys safely", () => {
    const input = Object.create(null) as Record<string, Uint8Array>;
    input["notes/hello.md"] = encoder.encode("# Hello World\nOffline ZIP payload.");
    input["empty.txt"] = new Uint8Array(0);
    const zipped = mobileZipArchiveCodec.zip(input);
    const unzipped = mobileZipArchiveCodec.unzip(zipped);
    expect(Object.getPrototypeOf(unzipped)).toBeNull();
    expect(decoder.decode(unzipped["notes/hello.md"])).toBe("# Hello World\nOffline ZIP payload.");
    expect(unzipped["empty.txt"]).toEqual(new Uint8Array(0));

    const protoInput = Object.create(null) as Record<string, Uint8Array>;
    Object.defineProperty(protoInput, "__proto__", {
      value: encoder.encode("safe-proto"),
      enumerable: true,
    });
    const protoZip = mobileZipArchiveCodec.zip(protoInput);
    expect(() => mobileZipArchiveCodec.unzip(protoZip)).toThrow(/unsafe entry name "__proto__"/i);
  });

  test("rejects flipped payload byte in standard ZIP archive via CRC32 verification", () => {
    const payload = encoder.encode("integrity-critical-note-payload-1234567890");
    const archive = mobileZipArchiveCodec.zip({ "note.txt": payload });
    const payloadOffset = findBytes(archive, payload);
    expect(payloadOffset).toBeGreaterThan(0);
    const tampered = archive.slice();
    tampered[payloadOffset + 5] = (tampered[payloadOffset + 5] ?? 0) ^ 0xff;
    expect(() => unzipMobileZipArchive(tampered)).toThrow(/CRC32 mismatch/i);
  });

  test("accepts valid 0x0008 data-descriptor ZIP created with ZipPassThrough and rejects tampered payload or descriptor", () => {
    const payload = encoder.encode("streamed-data-descriptor-payload-abcdefgh");
    const archive = createDataDescriptorZip({ "stream.bin": payload });
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    // Verify fflate actually emitted general-purpose bit 3 (0x0008).
    expect((view.getUint16(6, true) & 0x0008) !== 0).toBe(true);

    const ok = unzipMobileZipArchive(archive);
    expect(decoder.decode(ok["stream.bin"])).toBe("streamed-data-descriptor-payload-abcdefgh");

    const payloadOffset = findBytes(archive, payload);
    expect(payloadOffset).toBeGreaterThan(0);

    const tamperedPayload = archive.slice();
    tamperedPayload[payloadOffset + 3] = (tamperedPayload[payloadOffset + 3] ?? 0) ^ 0x01;
    expect(() => unzipMobileZipArchive(tamperedPayload)).toThrow(/CRC32 mismatch/i);

    const descOffset = payloadOffset + payload.byteLength;
    const tamperedDesc = archive.slice();
    const descView = new DataView(tamperedDesc.buffer, tamperedDesc.byteOffset, tamperedDesc.byteLength);
    const sigOffset = descView.getUint32(descOffset, true) === 0x08074b50 ? descOffset + 4 : descOffset;
    descView.setUint32(sigOffset, (descView.getUint32(sigOffset, true) ^ 0xffffffff) >>> 0, true);
    expect(() => unzipMobileZipArchive(tamperedDesc)).toThrow(/data descriptor mismatch/i);
  });
});
