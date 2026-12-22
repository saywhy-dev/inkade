import { describe, expect, test } from "bun:test";
import { base64ToUint8Array, uint8ArrayToBase64 } from "./base64.ts";

describe("sync-engine base64", () => {
  test("decodes empty and whitespace-only input to empty bytes", () => {
    expect(base64ToUint8Array("")).toEqual(new Uint8Array(0));
    expect(base64ToUint8Array(" \r\n\t ")).toEqual(new Uint8Array(0));
  });

  test("round-trips unpadded, 1-pad, and 2-pad payloads including alphabet index 0 and strips ASCII whitespace", () => {
    for (const sample of [
      new Uint8Array([0, 0, 0]),
      new Uint8Array([0, 1, 2]),
      new Uint8Array([65, 66]),
      new Uint8Array([65]),
      new Uint8Array([255, 254, 0, 127, 128]),
    ]) {
      const encoded = uint8ArrayToBase64(sample);
      expect(base64ToUint8Array(encoded)).toEqual(sample);
      expect(base64ToUint8Array(` ${encoded.slice(0, 2)}\r\n${encoded.slice(2)} `)).toEqual(sample);
    }
  });

  test("rejects malformed lengths, non-Base64 characters, misplaced padding, and non-canonical trailing bits", () => {
    expect(() => base64ToUint8Array("abc")).toThrow("Invalid Base64 length");
    expect(() => base64ToUint8Array("!AAA")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("A!AA")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("AA!A")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("AAA!")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("A===")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("AA==AAAA")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("AAA=AAAA")).toThrow("Invalid Base64 character");
    expect(() => base64ToUint8Array("AB==")).toThrow("Non-canonical Base64 trailing padding bits");
    expect(() => base64ToUint8Array("AAB=")).toThrow("Non-canonical Base64 trailing padding bits");
  });
});
