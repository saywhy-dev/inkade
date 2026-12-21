import { describe, expect, test } from "bun:test";
import { InkadeError } from "./errors.ts";
import {
  decodeStrictBase64,
  decodeUtf8Base64Url,
  encodeUint8ArrayToBase64,
  encodeUtf8Base64Url,
} from "./base64.ts";

function expectValidationError(raw: string): InkadeError {
  let caught: unknown = null;
  try {
    decodeStrictBase64(raw);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(InkadeError);
  const inkadeErr = caught as InkadeError;
  expect(inkadeErr.code).toBe("VALIDATION_ERROR");
  return inkadeErr;
}

describe("decodeStrictBase64", () => {
  test("round-trips binary payloads 0x00..0xFF, all pad counts, ASCII whitespace, and valid data URIs", () => {
    const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const fullB64 = Buffer.from(allBytes).toString("base64");
    expect(decodeStrictBase64(fullB64)).toEqual(allBytes);
    expect(decodeStrictBase64(` \t${fullB64.slice(0, 32)}\r\n ${fullB64.slice(32)}\n`)).toEqual(allBytes);

    // 0, 1, 2 padding bytes
    for (const sample of [new Uint8Array([0]), new Uint8Array([0, 255]), new Uint8Array([1, 2, 3])]) {
      const encoded = Buffer.from(sample).toString("base64");
      expect(decodeStrictBase64(encoded)).toEqual(sample);
      expect(decodeStrictBase64(`data:application/octet-stream;base64,${encoded}`)).toEqual(sample);
      expect(
        decodeStrictBase64(`DATA:text/plain;charset=utf-8;name="a b.txt";BASE64, ${encoded}`),
      ).toEqual(sample);
    }
  });

  test("rejects empty, malformed data URI, bare comma, non-alphabet, bad length, bad padding, and non-canonical bits", () => {
    const cases: readonly string[] = [
      "",
      "   \r\n\t ",
      "!!!not-base64!!!",
      "ab-_",
      "YQ=",
      "A",
      "AB",
      "ABC",
      "A=BC",
      "AB=C",
      "Y===",
      "====",
      "YR==",
      "YQd=",
      "YQ==\u0000",
      "YQ\v==",
      "YQ\f==",
      "YQ==\u00a0",
      "YQ==\u0080",
      "YQ==界",
      ",YQ==",
      "foo,YQ==",
      "data:image/png;base64",
      "data:;base64,YQ==",
      "data:invalid;base64,YQ==",
      "data:text/plain,YQ==",
      "data:text/plain;utf8,YQ==",
      "data:image/png;base64;foo=bar,YQ==",
      "data:image/png;badparam;base64,YQ==",
      "data:image/png;base64,",
      "data:image/png;base64, \t\r\n",
      "data:image/png;base64,YQ==,YQ==",
    ];
    for (const value of cases) {
      expectValidationError(value);
    }
    expectValidationError(123 as unknown as string);
  });

  test("checks exact canonical padding masks for 1-pad and 2-pad last quartets", () => {
    // 2-pad valid: top 2 bits of B only (A=0, Q=16, g=32, w=48 -> low 4 bits 0)
    expect(decodeStrictBase64("AQ==")).toEqual(new Uint8Array([1]));
    expect(decodeStrictBase64("Ag==")).toEqual(new Uint8Array([2]));
    expect(decodeStrictBase64("Aw==")).toEqual(new Uint8Array([3]));
    expectValidationError("AR=="); // 17 & 0x0f = 1

    // 1-pad valid: low 2 bits of C must be 0 (A=0, E=4, I=8, M=12)
    expect(decodeStrictBase64("AAA=")).toEqual(new Uint8Array([0, 0]));
    expect(decodeStrictBase64("AAE=")).toEqual(new Uint8Array([0, 1]));
    expectValidationError("AAB="); // 1 & 0x03 = 1
    expectValidationError("AAC="); // 2 & 0x03 = 2
    expectValidationError("AAD="); // 3 & 0x03 = 3
  });
});

describe("encodeUint8ArrayToBase64 and UTF-8 base64url helpers", () => {
  test("encodes empty and binary payloads identically to Buffer base64", () => {
    expect(encodeUint8ArrayToBase64(new Uint8Array(0))).toBe("");
    const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(encodeUint8ArrayToBase64(allBytes)).toBe(Buffer.from(allBytes).toString("base64"));
    for (const sample of [new Uint8Array([0]), new Uint8Array([0, 255]), new Uint8Array([1, 2, 3])]) {
      expect(encodeUint8ArrayToBase64(sample)).toBe(Buffer.from(sample).toString("base64"));
    }
  });

  test("round-trips UTF-8 base64url payloads and rejects invalid encodings", () => {
    const samples = ["", "ascii", "中文测试", JSON.stringify({ q: "🚀✨", id: "doc_1" })];
    for (const sample of samples) {
      const encoded = encodeUtf8Base64Url(sample);
      expect(encoded).not.toMatch(/[+/=]/);
      expect(sample === "" ? encoded === "" : decodeUtf8Base64Url(encoded) === sample).toBe(true);
    }
    expect(decodeUtf8Base64Url("")).toBeNull();
    expect(decodeUtf8Base64Url("a")).toBeNull();
    expect(decodeUtf8Base64Url("ab+c")).toBeNull();
    expect(decodeUtf8Base64Url("AR")).toBeNull(); // non-canonical trailing pad bits
    expect(decodeUtf8Base64Url("_w")).toBeNull(); // invalid UTF-8 byte 0xff
  });
});
