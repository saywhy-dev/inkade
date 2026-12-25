import { describe, expect, test } from "bun:test";
import {
  createImageProcessor,
  createTextProcessor,
} from "./processor-types.ts";

function pngBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  new DataView(bytes.buffer).setUint32(16, width, false);
  new DataView(bytes.buffer).setUint32(20, height, false);
  return bytes;
}

function vp8Bytes(width: number, height: number): Uint8Array {
  const vp8 = new Uint8Array(30);
  vp8.set(new TextEncoder().encode("RIFF"), 0);
  vp8.set(new TextEncoder().encode("WEBP"), 8);
  vp8.set(new TextEncoder().encode("VP8 "), 12);
  vp8[26] = width & 0xff;
  vp8[27] = (width >> 8) & 0xff;
  vp8[28] = height & 0xff;
  vp8[29] = (height >> 8) & 0xff;
  return vp8;
}

async function expectRejectedMessage(run: () => unknown, pattern: RegExp): Promise<void> {
  await Promise.resolve()
    .then(() => run())
    .then(
      () => {
        throw new Error(`Expected rejection matching ${pattern}, but promise resolved`);
      },
      (err: unknown) => {
        expect(err instanceof Error ? err.message : String(err)).toMatch(pattern);
      },
    );
}

describe("blob processor-types mutation hardening", () => {
  test("text processor matches text/xml and respects abort signal", () => {
    const proc = createTextProcessor();
    expect(proc.match("text/xml")).toBe(true);
    expect(proc.match("application/json")).toBe(false);

    const ok = proc.process({
      workspaceId: "ws_1",
      blobId: "att_1",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("hello"),
    });
    expect(ok).toHaveProperty("indexText", "hello");

    const controller = new AbortController();
    controller.abort();
    expect(() =>
      proc.process({
        workspaceId: "ws_1",
        blobId: "att_1",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("hello"),
        signal: controller.signal,
      }),
    ).toThrow(/EXTRACTION_TIMEOUT/);
  });

  test("image header guards reject zero-width PNG, bad JPEG magic, SOS before SOF, and short WebP", async () => {
    const imageProc = createImageProcessor();
    const baseCtx = { workspaceId: "ws_1", blobId: "att_img", mimeType: "image/png" };

    // L193: zero-width PNG must fail instead of returning width=0.
    await expectRejectedMessage(
      () => imageProc.process({ ...baseCtx, bytes: pngBytes(0, 10) }),
      /EXTRACTION_FAILED/,
    );

    // L218: wrong first magic byte with valid second byte and SOF0 at offset 2.
    const badJpeg = new Uint8Array([0x00, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 10, 0, 10, 0]);
    await expectRejectedMessage(
      () => imageProc.process({ ...baseCtx, mimeType: "image/jpeg", bytes: badJpeg }),
      /EXTRACTION_FAILED/,
    );

    // L226: JPEG with SOS marker (0xda) before SOF0 must fail.
    const sosJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xc0, 0, 11, 8, 0, 10, 0, 10]);
    await expectRejectedMessage(
      () => imageProc.process({ ...baseCtx, mimeType: "image/jpeg", bytes: sosJpeg }),
      /EXTRACTION_FAILED/,
    );

    // L242: short RIFF/WEBP (<20 bytes) fails even if length check mutates.
    const shortWebp = new Uint8Array(16);
    shortWebp.set(new TextEncoder().encode("RIFF"), 0);
    shortWebp.set(new TextEncoder().encode("WEBP"), 8);
    shortWebp.set(new TextEncoder().encode("VP8X"), 12);
    await expectRejectedMessage(
      () => imageProc.process({ ...baseCtx, mimeType: "image/webp", bytes: shortWebp }),
      /EXTRACTION_FAILED/,
    );

    // L249: valid 30-byte VP8 chunk parses dimensions.
    const validVp8 = await imageProc.process({
      ...baseCtx,
      mimeType: "image/webp",
      bytes: vp8Bytes(320, 240),
    });
    const meta = validVp8.derivatives.find((d) => d.kind === "metadata");
    expect(meta ? JSON.parse(meta.payloadJson) : null).toMatchObject({
      format: "webp",
      width: 320,
      height: 240,
    });
  });

  test("L287: image OCR maps AbortError to EXTRACTION_TIMEOUT", async () => {
    const imageProc = createImageProcessor({
      ocrExtract: () =>
        Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    });
    await expectRejectedMessage(
      () =>
        imageProc.process({
          workspaceId: "ws_1",
          blobId: "att_ocr",
          mimeType: "image/png",
          bytes: pngBytes(10, 10),
        }),
      /EXTRACTION_TIMEOUT/,
    );
  });
});
