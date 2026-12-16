import { afterEach, describe, expect, test } from "bun:test";

describe("utf8 lazy fallback helpers (Hermes compatibility)", () => {
  const originalTextEncoder = globalThis.TextEncoder;

  afterEach(() => {
    globalThis.TextEncoder = originalTextEncoder;
  });

  test("imports @inkade/sync-engine modules and encodes ASCII, Latin, CJK, emoji, and lone surrogates when TextEncoder is absent", async () => {
    const nativeEncoder = new originalTextEncoder();
    const samples = [
      "",
      "hello world",
      "café naïve",
      "中文测试 笔记同步",
      "Inkade 🚀✨🎉",
      "mixed-中文-🚀-end",
      `lone-high-\ud800-and-low-\udc00-end`,
    ];

    // Simulate Hermes / early bootstrap where global TextEncoder does not exist on import.
    Object.defineProperty(globalThis, "TextEncoder", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    type Utf8Mod = typeof import("./utf8.ts");
    type PartitionerMod = typeof import("./partitioner.ts");
    type SqliteTxMod = typeof import("../sqlite/tx.ts");

    const utf8Mod = (await import(`./utf8.ts?no-encoder=${Date.now()}`)) as Utf8Mod;
    const partitionerMod = (await import(
      `./partitioner.ts?no-encoder=${Date.now()}`
    )) as PartitionerMod;
    const sqliteTxMod = (await import(
      `../sqlite/tx.ts?no-encoder=${Date.now()}`
    )) as SqliteTxMod;

    expect(typeof partitionerMod.utf8ByteLength).toBe("function");
    expect(typeof sqliteTxMod.splitSqliteUtf8SafeChunks).toBe("function");

    for (const sample of samples) {
      const actualBytes = utf8Mod.utf8Encode(sample);
      const expectedBytes = nativeEncoder.encode(sample);
      expect(Array.from(actualBytes)).toEqual(Array.from(expectedBytes));
      expect(utf8Mod.utf8Length(sample)).toBe(expectedBytes.byteLength);
      expect(partitionerMod.utf8ByteLength(sample)).toBe(expectedBytes.byteLength);
    }

    const chunks = sqliteTxMod.splitSqliteUtf8SafeChunks("中文🚀测试", 6);
    expect(chunks.join("")).toBe("中文🚀测试");
    for (const chunk of chunks) {
      expect(nativeEncoder.encode(chunk).byteLength).toBeLessThanOrEqual(6);
    }
    expect(sqliteTxMod.splitSqliteUtf8SafeChunks("", 4)).toEqual([""]);
    expect(() => sqliteTxMod.splitSqliteUtf8SafeChunks("abc", 3)).toThrow(RangeError);
  });
});
