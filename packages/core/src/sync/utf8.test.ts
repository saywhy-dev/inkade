import { afterAll, describe, expect, test } from "bun:test";

const NativeTextEncoder = globalThis.TextEncoder;
const origDesc = Object.getOwnPropertyDescriptor(globalThis, "TextEncoder");
const encoder = new NativeTextEncoder();

// Clear global TextEncoder before loading ./utf8.ts without a query string so the mutation
// runner instruments the exact module path and exercises every fallback branch.
Object.defineProperty(globalThis, "TextEncoder", {
  value: undefined,
  configurable: true,
  writable: true,
});

const utf8Mod = await import("./utf8.ts");

afterAll(() => {
  if (origDesc) {
    Object.defineProperty(globalThis, "TextEncoder", origDesc);
  }
});

describe("core utf8 fallback without global TextEncoder", () => {
  test("encodeUtf8 and utf8ByteLength match WHATWG UTF-8 across every code-unit boundary and surrogate edge", () => {
    const samples = [
      "",
      String.fromCharCode(0x00, 0x7f),
      String.fromCharCode(0x80, 0x7ff),
      String.fromCharCode(0x800, 0xd7ff, 0xe000, 0xffff),
      "plain ascii",
      "café naïve",
      "病历\n\"\\🎈",
      "界".repeat(128),
      String.fromCharCode(0xd800, 0xdc00),
      String.fromCharCode(0xdbff, 0xdfff),
      String.fromCharCode(0xd800, 0xdbff),
      String.fromCharCode(0xd800, 0xdfff + 1),
      String.fromCharCode(0xd800),
      String.fromCharCode(0xdbff),
      String.fromCharCode(0xdc00),
      String.fromCharCode(0xdfff),
      String.fromCharCode(0xd7ff),
      String.fromCharCode(0xe000),
      String.fromCharCode(0xd800, 0xd7ff),
      String.fromCharCode(0xd800, 0xdc00 - 1),
      String.fromCharCode(0xd800 - 1, 0xdc00),
      String.fromCharCode(0xdbff + 1, 0xdfff),
    ];

    for (const sample of samples) {
      const expected = encoder.encode(sample);
      expect([...utf8Mod.encodeUtf8(sample)]).toEqual([...expected]);
      expect(utf8Mod.utf8ByteLength(sample)).toBe(expected.byteLength);
    }
    // Second call exercises cachedTextEncoder === null fast path.
    expect([...utf8Mod.encodeUtf8("界🚀")]).toEqual([...encoder.encode("界🚀")]);
  });
});
