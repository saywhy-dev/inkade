import { describe, expect, test } from "bun:test";
import { createClientDeterministicId, createId, ID_PREFIXES } from "@inkade/core";
import { encodeUint8ArrayToBase64 } from "@inkade/sync-engine/sqlite-adapter";
import {
  decodeBase64ToUint8Array,
  getSecureRandomBytes,
  MAX_SECURE_RANDOM_BYTES,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import { createMobileHttpTransport } from "../api/mobile-http-transport.ts";
import {
  installMobileRuntimePolyfills,
  PureJsTextDecoder,
  PureJsTextEncoder,
} from "./runtime-polyfills.ts";

function makeStubNativeModule(
  getRandomBytesBase64?: (size: number) => string,
): InkadeOfflineShellNativeModule {
  return {
    ...(getRandomBytesBase64 ? { getRandomBytesBase64 } : {}),
    hasBundledWebDist: () => Promise.resolve(false),
    configure: () => Promise.resolve(),
    performHttpRequest: () =>
      Promise.resolve({ status: 200, headers: {}, bodyBase64: "" }),
  };
}

describe("@inkade/mobile Hermes runtime polyfills & CSPRNG bridge", () => {
  test("getSecureRandomBytes validates bounds, decodes OS CSPRNG base64, and fails closed on invalid output", () => {
    const expected = new Uint8Array([0x12, 0x34, 0xab, 0xcd, 0xef, 0x01]);
    const stub = makeStubNativeModule((size) => {
      expect(size).toBe(expected.byteLength);
      return encodeUint8ArrayToBase64(expected);
    });

    expect(getSecureRandomBytes(expected.byteLength, stub)).toEqual(expected);
    expect(decodeBase64ToUint8Array(encodeUint8ArrayToBase64(expected))).toEqual(expected);

    // Invalid or out-of-range sizes
    expect(getSecureRandomBytes(0, stub)).toBeNull();
    expect(getSecureRandomBytes(-4, stub)).toBeNull();
    expect(getSecureRandomBytes(1.5, stub)).toBeNull();
    expect(getSecureRandomBytes(MAX_SECURE_RANDOM_BYTES + 1, stub)).toBeNull();

    // Strict base64 decoding rejects malformed lengths and invalid characters (<0 / non-base64)
    expect(() => decodeBase64ToUint8Array("bad!!")).toThrow();
    expect(() => decodeBase64ToUint8Array("abc")).toThrow();
    expect(() => decodeBase64ToUint8Array("=aaa")).toThrow();
    expect(getSecureRandomBytes(4, makeStubNativeModule(() => "bad!!"))).toBeNull();

    // Missing or malformed native output
    expect(getSecureRandomBytes(4, null)).toBeNull();
    expect(getSecureRandomBytes(4, makeStubNativeModule())).toBeNull();
    expect(
      getSecureRandomBytes(
        4,
        makeStubNativeModule(() => encodeUint8ArrayToBase64(new Uint8Array([1, 2]))),
      ),
    ).toBeNull();
    expect(
      getSecureRandomBytes(
        4,
        makeStubNativeModule(() => {
          throw new Error("SecureRandom unavailable");
        }),
      ),
    ).toBeNull();
  });

  test("installMobileRuntimePolyfills installs crypto.getRandomValues idempotently and enforces WebCrypto invariants", () => {
    const target: Record<string, unknown> = {};
    const requestedSizes: number[] = [];

    const first = installMobileRuntimePolyfills({
      target,
      getRandomBytes: (size) => {
        requestedSizes.push(size);
        const bytes = new Uint8Array(size);
        for (let i = 0; i < size; i += 1) {
          bytes[i] = (i + 7) & 0xff;
        }
        return bytes;
      },
    });
    expect(first).toEqual({
      cryptoInstalled: true,
      textEncoderInstalled: true,
      textDecoderInstalled: true,
    });

    // Idempotent second call must not overwrite installed globals
    const second = installMobileRuntimePolyfills({ target });
    expect(second).toEqual({
      cryptoInstalled: false,
      textEncoderInstalled: false,
      textDecoderInstalled: false,
    });

    const polyCrypto = target.crypto as Crypto;

    // Respects TypedArray byteOffset / subarray views
    const backing = new Uint8Array(10);
    const sub = backing.subarray(2, 6);
    const returned = polyCrypto.getRandomValues(sub);
    expect(returned).toBe(sub);
    expect(requestedSizes).toEqual([4]);
    expect(Array.from(backing)).toEqual([0, 0, 7, 8, 9, 10, 0, 0, 0, 0]);

    // Supports Int32Array / Uint16Array
    const int32 = new Int32Array(2);
    polyCrypto.getRandomValues(int32);
    expect(requestedSizes).toEqual([4, 8]);

    // Zero-length TypedArray does not hit native bridge
    const empty = new Uint8Array(0);
    expect(polyCrypto.getRandomValues(empty)).toBe(empty);
    expect(requestedSizes).toEqual([4, 8]);

    // Rejects non-integer views and oversized buffers
    expect(() => polyCrypto.getRandomValues(new Float32Array(2) as unknown as Uint8Array)).toThrow();
    expect(() =>
      polyCrypto.getRandomValues(new DataView(new ArrayBuffer(4)) as unknown as Uint8Array),
    ).toThrow();
    expect(() => polyCrypto.getRandomValues(new Uint8Array(MAX_SECURE_RANDOM_BYTES + 1))).toThrow();

    // Preserves existing crypto.getRandomValues if already present
    const customRng = <T extends ArrayBufferView>(arr: T): T => arr;
    const prePopulatedCrypto: Pick<Crypto, "getRandomValues"> = { getRandomValues: customRng };
    const prePopulatedTarget: Record<string, unknown> = {
      crypto: prePopulatedCrypto,
    };
    const third = installMobileRuntimePolyfills({ target: prePopulatedTarget });
    expect(third.cryptoInstalled).toBe(false);
    expect(prePopulatedTarget.crypto).toBe(prePopulatedCrypto);
    expect(prePopulatedCrypto.getRandomValues === customRng).toBe(true);

    // Falls back gracefully when native bridge is unavailable in unit tests
    const bareTarget: Record<string, unknown> = {};
    installMobileRuntimePolyfills({ target: bareTarget, getRandomBytes: () => null });
    const buf = new Uint8Array(16);
    (bareTarget.crypto as Crypto).getRandomValues(buf);
    expect(buf.some((b) => b !== 0)).toBe(true);

    // Fails closed with NotSupportedError when all CSPRNG sources are unavailable and test fallback is disabled
    const failClosedTarget: Record<string, unknown> = {};
    installMobileRuntimePolyfills({
      target: failClosedTarget,
      allowTestFallback: false,
      useExpoCrypto: false,
      getRandomBytes: () => null,
    });
    expect(() => (failClosedTarget.crypto as Crypto).getRandomValues(new Uint8Array(8))).toThrow(
      /not supported|CSPRNG unavailable/i,
    );
  });

  test("PureJsTextEncoder and PureJsTextDecoder handle CJK, 4-byte emoji surrogates, encodeInto bounds, BOM, and streaming", () => {
    const encoder = new PureJsTextEncoder();
    const decoder = new PureJsTextDecoder("utf8", { ignoreBOM: true });
    const nativeEncoder = new TextEncoder();

    const sample = "Hello 墨迹 Inkade 🚀✨\u4e2d\u6587";
    const encoded = encoder.encode(sample);
    expect(encoded).toEqual(nativeEncoder.encode(sample));
    expect(decoder.decode(encoded)).toBe(sample);

    // encodeInto must stop cleanly without splitting multi-byte UTF-8 characters (used by gpt-tokenizer)
    const smallDest = new Uint8Array(8);
    // "A" (1) + "墨" (3) + "迹" (3) = 7 bytes; "🚀" needs 4 bytes so cannot fit in remaining 1 byte
    const partial = encoder.encodeInto("A墨迹🚀", smallDest);
    expect(partial).toEqual({ read: 3, written: 7 });
    expect(decoder.decode(smallDest.subarray(0, partial.written))).toBe("A墨迹");

    // Streaming split across multi-byte sequences (4-byte rocket emoji split 2 + 2 bytes)
    const rocket = encoder.encode("🚀!");
    const streamDec = new PureJsTextDecoder("utf-8");
    expect(streamDec.decode(rocket.subarray(0, 2), { stream: true })).toBe("");
    expect(streamDec.decode(rocket.subarray(2), { stream: false })).toBe("🚀!");

    // BOM stripping unless ignoreBOM is true
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);
    expect(new PureJsTextDecoder("utf-8").decode(bomBytes)).toBe("hi");
    expect(new PureJsTextDecoder("utf-8", { ignoreBOM: true }).decode(bomBytes)).toBe("\uFEFFhi");

    // Fatal decoding errors throw TypeError; non-fatal emit U+FFFD
    const invalidBytes = new Uint8Array([0xff, 0x41]);
    expect(new PureJsTextDecoder("utf-8").decode(invalidBytes)).toBe("\uFFFDA");
    expect(() => new PureJsTextDecoder("utf-8", { fatal: true }).decode(invalidBytes)).toThrow(
      TypeError,
    );
  });

  test("deterministic ULID and nanoid ID generation plus native HTTP bridge remain operational without global TextEncoder", async () => {
    // Generate monotonic deterministic ULIDs and nanoid IDs using polyfill-compatible globals
    const docId1 = createClientDeterministicId(ID_PREFIXES.document);
    const docId2 = createClientDeterministicId(ID_PREFIXES.document);
    const restId = createId(ID_PREFIXES.space);
    expect(docId1).toMatch(/^doc_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(docId2 > docId1).toBe(true);
    expect(restId).toMatch(/^spc_[A-Za-z0-9_-]{12}$/);

    // Verify unified mobile-http-transport works even if global TextEncoder/TextDecoder are absent at call time
    const origEncoder = globalThis.TextEncoder;
    const origDecoder = globalThis.TextDecoder;
    Object.defineProperty(globalThis, "TextEncoder", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "TextDecoder", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      let seenBody: unknown = null;
      const transport = createMobileHttpTransport({
        getServerBaseUrl: () => "http://127.0.0.1:4311",
        getSecureToken: () => "tok_test",
        fetchImpl: (_url, init) => {
          seenBody = init?.body;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workspaceId: "ws_1",
                principalKind: "token",
                tokenId: "tok_1",
                userId: null,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        },
      });
      const res = await transport.fetch("/api/v1/whoami", {
        method: "POST",
        body: "你好 Inkade 🚀",
      });
      expect(seenBody).toBe("你好 Inkade 🚀");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ workspaceId: "ws_1" });
    } finally {
      Object.defineProperty(globalThis, "TextEncoder", {
        value: origEncoder,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "TextDecoder", {
        value: origDecoder,
        configurable: true,
        writable: true,
      });
    }
  });
});
