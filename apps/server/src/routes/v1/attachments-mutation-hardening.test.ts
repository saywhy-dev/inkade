import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asSpaceId,
  asWorkspaceId,
  InkadeError,
  isInkadeError,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { MAX_ATTACHMENT_BYTES } from "../../services/blob/blob-limits.ts";
import { BlobRangeError, type ResolvedBlobHandle } from "../../services/blob/object-store.ts";
import type { InkadeServices } from "../../services/index.ts";
import { makeOwnerPrincipal } from "../../test/harness.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import { buildAttachmentStreamResponse, registerAttachmentRoutes } from "./attachments.ts";

function makeApp(principal: Principal): Hono<InkadeAppEnv> {
  const app = new Hono<InkadeAppEnv>();
  app.onError((err, c) => {
    if (isInkadeError(err)) {
      return c.json({ error: { code: err.code, message: err.message } }, err.httpStatus as 400);
    }
    return c.json({ error: { code: "INTERNAL_ERROR", message: err.message } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("principal", principal);
    c.set("execCtx", createExecutionContext({ transport: "rest" }));
    await next();
  });
  return app;
}

function makeScopedToken(): Principal {
  const owner = makeOwnerPrincipal();
  return {
    ...owner,
    kind: "token",
    tokenId: "tok_att_hardening",
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Read,
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      denyHardDelete: true,
    },
  } as unknown as Principal;
}

function makeBlobHandle(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
  opts?: {
    chunks?: readonly Uint8Array[];
    throwOnOpen?: Error;
    returnNull?: boolean;
  },
): { readonly handle: ResolvedBlobHandle; readonly getMagicReadCalls: () => number } {
  let streamIndex = 0;
  let magicReadCalls = 0;
  const streamChunks = opts?.chunks ?? [bytes];
  const makeStream = (isMagicStream: boolean) => {
    let idx = 0;
    return new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (isMagicStream) magicReadCalls += 1;
          const next = streamChunks[idx++];
          if (next === undefined) {
            controller.close();
            return;
          }
          controller.enqueue(next);
        },
      },
      { highWaterMark: 0 },
    );
  };
  const handle = {
    attachment: {
      id: asAttachmentId("att_fast_1"),
      filename,
      mimeType,
      byteSize: bytes.byteLength,
    },
    storageKey: "fast/blob",
    head: { size: bytes.byteLength },
    store: {
      openReadStream: (_key: string, range?: { start: number; end: number }) => {
        const isMagic = streamIndex++ === 0;
        if (!isMagic && opts?.throwOnOpen) return Promise.reject(opts.throwOnOpen);
        if (!isMagic && opts?.returnNull) return Promise.resolve(null);
        return Promise.resolve({
          stream: makeStream(isMagic),
          start: range?.start ?? 0,
          end: range?.end ?? bytes.byteLength - 1,
          totalBytes: bytes.byteLength,
        });
      },
    },
  } as unknown as ResolvedBlobHandle;
  return { handle, getMagicReadCalls: () => magicReadCalls };
}

function makeFakeAttachment(owner: Principal, deletedAt: string | null = null) {
  return {
    id: asAttachmentId("att_fast_1"),
    workspaceId: asWorkspaceId(owner.workspaceId),
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    filename: "file.txt",
    mimeType: "text/plain",
    byteSize: 4,
    sha256: "deadbeef",
    status: "ready" as const,
    extractedText: null,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    deletedAt,
  };
}

function makeValidBinding(owner: Principal, overrides: Record<string, unknown> = {}) {
  return {
    id: asEntityAttachmentId("eat_1"),
    workspaceId: asWorkspaceId(owner.workspaceId),
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    entityType: "document",
    entityId: "doc_bind_1",
    attachmentId: asAttachmentId("att_fast_1"),
    role: "inline",
    createdAt: "2026-12-26T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

describe("attachments.ts fast mutation hardening", () => {
  test("buildAttachmentStreamResponse covers all 30 magic, extension, loop, audio/video, and range branches", async () => {
    const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpegMagic = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    const gif87 = new TextEncoder().encode("GIF87a\x01\x00\x01\x00");
    const gif89 = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
    const webp = new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP");
    const avif = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
    const avis = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x73]);
    const pdf = new TextEncoder().encode("%PDF-1.7");
    const shortPdf = new TextEncoder().encode("%P");

    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pngMagic, "ok.png", "image/png").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pngMagic, "noext", "image/png").handle, { fallbackFilename: "noext" }))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pngMagic, "evil.html", "image/png").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pngMagic, "evil.svg", "image/png").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(jpegMagic, "fake.png", "image/jpeg").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(gif87, "a.gif", "image/gif").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(gif89, "b.gif", "image/gif").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(webp, "a.webp", "image/webp").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(avif, "a.avif", "image/avif").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(avis, "b.avif", "image/avif").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pdf, "a.pdf", "application/pdf").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(shortPdf, "short.pdf", "application/pdf").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(new Uint8Array(0), "empty.png", "image/png").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(pngMagic, "a.txt", "text/plain").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(new Uint8Array([1, 2, 3]), "song.mp3", "audio/mpeg").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(new Uint8Array([1, 2, 3]), "clip.mp4", "video/mp4").handle))
        .headers.get("content-disposition"),
    ).toStartWith("inline");
    expect(
      (await buildAttachmentStreamResponse(undefined, makeBlobHandle(new Uint8Array([1, 2, 3]), "evil.html", "audio/mpeg").handle))
        .headers.get("content-disposition"),
    ).toStartWith("attachment");

    // Exact 64-byte chunk exits magic prefix loop on first read
    const exact64 = new Uint8Array(64);
    exact64.set(pngMagic);
    const mock64 = makeBlobHandle(new Uint8Array(80), "exact64.png", "image/png", {
      chunks: [exact64, new Uint8Array(16)],
    });
    const res64 = await buildAttachmentStreamResponse(undefined, mock64.handle);
    expect(res64.headers.get("content-disposition")).toStartWith("inline");
    expect(mock64.getMagicReadCalls()).toBe(1);

    // Partial 206 range, unsatisfiable 416, BlobRangeError -> 416, missing blob -> 404
    const rangeRes = await buildAttachmentStreamResponse(
      "bytes=0-3",
      makeBlobHandle(pngMagic, "r.png", "image/png").handle,
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-3/${pngMagic.byteLength}`);

    const badRange = await buildAttachmentStreamResponse(
      "bytes=999-1000",
      makeBlobHandle(pngMagic, "r.png", "image/png").handle,
    );
    expect(badRange.status).toBe(416);

    const blobRangeErr = await buildAttachmentStreamResponse(
      "bytes=0-3",
      makeBlobHandle(pngMagic, "r.png", "image/png", {
        throwOnOpen: new BlobRangeError(pngMagic.byteLength),
      }).handle,
    );
    expect(blobRangeErr.status).toBe(416);

    expect(
      buildAttachmentStreamResponse(
        undefined,
        makeBlobHandle(pngMagic, "r.png", "image/png", { returnNull: true }).handle,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("routes cover bindTarget, extractedText, mimeType/filename overrides, replay binding validation, exceedMessage, and masking", async () => {
    const owner = makeOwnerPrincipal();
    let currentAttachment: ReturnType<typeof makeFakeAttachment> | null = makeFakeAttachment(owner);
    let currentIdemOutcome: { replayed: boolean; replayResponse?: unknown; value?: unknown } = {
      replayed: true,
      replayResponse: {
        resourceId: "att_fast_1",
        downloadUrl: "/api/v1/attachments/att_fast_1/download",
        binding: null,
      },
    };
    const uploadedFiles: Array<Record<string, unknown>> = [];
    let listEntityAttachmentsCalled = 0;
    let entityAttachmentsToReturn: readonly Record<string, unknown>[] = [];
    let getAttachmentError: Error | null = null;
    let downloadError: Error | null = new InkadeError("FORBIDDEN", "secret");

    const fakeServices = {
      commandPipeline: { run: () => Promise.resolve({}) },
      idempotency: { run: () => Promise.resolve(currentIdemOutcome) },
      attachment: {
        getAttachment: () => {
          if (getAttachmentError) return Promise.reject(getAttachmentError);
          return Promise.resolve(currentAttachment);
        },
        listEntityAttachments: () => {
          listEntityAttachmentsCalled += 1;
          return Promise.resolve(entityAttachmentsToReturn);
        },
        uploadAttachmentFromFile: (_p: Principal, input: Record<string, unknown>) => {
          uploadedFiles.push(input);
          return Promise.resolve({
            attachment: makeFakeAttachment(owner),
            downloadUrl: "/api/v1/attachments/att_fast_1/download",
          });
        },
        resolveDownloadBlob: () => {
          if (downloadError) return Promise.reject(downloadError);
          return Promise.reject(new InkadeError("NOT_FOUND", "missing"));
        },
      },
    } as unknown as InkadeServices;

    const app = makeApp(owner);
    registerAttachmentRoutes(app, fakeServices);

    // L209, L418, L458, L762, L766: multipart overrides + entityType/entityId + extractedText
    const overrideForm = new FormData();
    overrideForm.set("file", new File(["hello"], "orig.txt", { type: "application/octet-stream" }));
    overrideForm.set("filename", "renamed.txt");
    overrideForm.set("mimeType", "text/plain");
    overrideForm.set("entityType", "document");
    overrideForm.set("entityId", "doc_bind_1");
    overrideForm.set("extractedText", "OCR text");
    expect((await app.request("/attachments", { method: "POST", body: overrideForm })).status).toBe(201);
    expect(uploadedFiles[0]).toMatchObject({
      filename: "renamed.txt",
      mimeType: "text/plain",
      extractedText: "OCR text",
      bindTarget: { entityType: "document", entityId: "doc_bind_1", role: "inline" },
    });

    const emptyOverrideForm = new FormData();
    emptyOverrideForm.set("file", new File(["hello"], "keep.txt", { type: "text/plain" }));
    emptyOverrideForm.set("filename", "");
    emptyOverrideForm.set("mimeType", "");
    expect((await app.request("/attachments", { method: "POST", body: emptyOverrideForm })).status).toBe(201);
    expect(uploadedFiles[1]).toMatchObject({ filename: "keep.txt", mimeType: "text/plain" });
    expect(uploadedFiles[1]?.bindTarget).toBeUndefined();
    expect(uploadedFiles[1]?.extractedText).toBeUndefined();

    // L508: idempotency non-replay with undefined value -> 409
    currentIdemOutcome = { replayed: false, value: undefined };
    const missingCreatedRes = await app.request("/attachments", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "idem-missing-val" },
      body: JSON.stringify({
        filename: "file.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("test").toString("base64"),
      }),
    });
    expect(missingCreatedRes.status).toBe(409);

    // L558: deleted attachment or null attachment on replay -> 409
    currentIdemOutcome = {
      replayed: true,
      replayResponse: {
        resourceId: "att_fast_1",
        downloadUrl: "/api/v1/attachments/att_fast_1/download",
        binding: null,
      },
    };
    currentAttachment = makeFakeAttachment(owner, "2026-12-26T00:00:00.000Z");
    expect(
      (
        await app.request("/attachments", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "idem-deleted-1" },
          body: JSON.stringify({
            filename: "file.txt",
            mimeType: "text/plain",
            contentBase64: Buffer.from("test").toString("base64"),
          }),
        })
      ).status,
    ).toBe(409);
    currentAttachment = null;
    expect(
      (
        await app.request("/attachments", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "idem-null-1" },
          body: JSON.stringify({
            filename: "file.txt",
            mimeType: "text/plain",
            contentBase64: Buffer.from("test").toString("base64"),
          }),
        })
      ).status,
    ).toBe(409);
    currentAttachment = makeFakeAttachment(owner);

    // L373, L375, L377, L378: valid binding skips lookup; malformed binding falls back
    const validBinding = makeValidBinding(owner);
    listEntityAttachmentsCalled = 0;
    currentIdemOutcome = {
      replayed: true,
      replayResponse: {
        resourceId: "att_fast_1",
        downloadUrl: "/api/v1/attachments/att_fast_1/download",
        binding: validBinding,
      },
    };
    const validReplayRes = await app.request("/attachments", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "idem-valid-bind" },
      body: JSON.stringify({
        filename: "file.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("test").toString("base64"),
        documentId: asDocumentId("doc_bind_1"),
      }),
    });
    expect(validReplayRes.status).toBe(200);
    expect(listEntityAttachmentsCalled).toBe(0);
    expect(((await validReplayRes.json()) as { binding?: { id: string } }).binding?.id).toBe("eat_1");

    // Malformed stored bindings (id/workspaceId/createdAt/deletedAt) all trigger fallback lookup (L578)
    const malformedBindings = [
      makeValidBinding(owner, { id: 123 }),
      makeValidBinding(owner, { workspaceId: 123 }),
      makeValidBinding(owner, { createdAt: 123 }),
      makeValidBinding(owner, { deletedAt: 123 }),
    ];
    entityAttachmentsToReturn = [
      makeValidBinding(owner, { id: asEntityAttachmentId("eat_wrong"), entityType: "task" }),
      makeValidBinding(owner, { id: asEntityAttachmentId("eat_match"), entityType: "document", entityId: "doc_bind_1", role: "inline" }),
    ];
    for (let i = 0; i < malformedBindings.length; i += 1) {
      listEntityAttachmentsCalled = 0;
      currentIdemOutcome = {
        replayed: true,
        replayResponse: {
          resourceId: "att_fast_1",
          downloadUrl: "/api/v1/attachments/att_fast_1/download",
          binding: malformedBindings[i],
        },
      };
      const res = await app.request("/attachments", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `idem-bad-bind-${i}` },
        body: JSON.stringify({
          filename: "file.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("test").toString("base64"),
          documentId: asDocumentId("doc_bind_1"),
        }),
      });
      expect(res.status).toBe(200);
      expect(listEntityAttachmentsCalled).toBe(1);
      expect(((await res.json()) as { binding?: { id: string } }).binding?.id).toBe("eat_match");
    }

    // L570: idempotent replay with null binding and NO bindTarget skips listEntityAttachments
    listEntityAttachmentsCalled = 0;
    currentIdemOutcome = {
      replayed: true,
      replayResponse: {
        resourceId: "att_fast_1",
        downloadUrl: "/api/v1/attachments/att_fast_1/download",
        binding: null,
      },
    };
    const noBindReplay = await app.request("/attachments", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "idem-no-bind-1" },
      body: JSON.stringify({
        filename: "file.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("test").toString("base64"),
      }),
    });
    expect(noBindReplay.status).toBe(200);
    expect(listEntityAttachmentsCalled).toBe(0);

    // L729: multipart exceedMessage reports actualBytes
    const oversizeForm = new FormData();
    oversizeForm.set(
      "file",
      new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], "huge.bin", {
        type: "application/octet-stream",
      }),
    );
    const oversizeMp = await app.request("/attachments", { method: "POST", body: oversizeForm });
    expect(oversizeMp.status).toBe(400);
    expect(((await oversizeMp.json()) as { error: { message: string } }).error.message).toMatch(
      new RegExp(`Attachment size \\d+ exceeds max limit of ${MAX_ATTACHMENT_BYTES} bytes`),
    );

    // L868, L941, L959: Admin stays 403; scoped token masked to 404; uploading returns 404 + header
    getAttachmentError = new InkadeError("FORBIDDEN", "denied");
    expect((await app.request("/attachments/att_fast_1")).status).toBe(403);
    expect((await app.request("/attachments/att_fast_1/download")).status).toBe(403);

    const scopedApp = makeApp(makeScopedToken());
    registerAttachmentRoutes(scopedApp, fakeServices);
    expect((await scopedApp.request("/attachments/att_fast_1")).status).toBe(404);
    expect((await scopedApp.request("/attachments/att_fast_1/download")).status).toBe(404);

    downloadError = new InkadeError("NOT_FOUND", "uploading", { attachmentStatus: "uploading" });
    const uploadingRes = await app.request("/attachments/att_fast_1/download");
    expect(uploadingRes.status).toBe(404);
    expect(uploadingRes.headers.get("x-inkade-attachment-status")).toBe("uploading");
  });
});
