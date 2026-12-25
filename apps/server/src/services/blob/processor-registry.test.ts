import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { AttachmentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createServerLogger } from "../../logger.ts";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import {
  decodeExtractedTextPayload,
  syncDocumentAttachmentFtsFromDerivatives,
} from "./derivative-commands.ts";
import {
  DefaultBlobProcessorRegistry,
  type BlobProcessorRegistry,
} from "./processor-registry.ts";
import { BlobProcessorError, isClosedExtractionCode } from "./processor-errors.ts";
import { extractPdfDerivatives } from "./pdf-extract.ts";
import { extractPdfDerivativesWith, toPdfExtractionWireResult } from "./pdf-extract-pure.ts";
import {
  createAudioProcessor,
  createImageProcessor,
  createPdfProcessor,
  createTextProcessor,
  isAutoImageOcrMime,
  type BlobProcessor,
} from "./processor-types.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const WS = DEFAULT_WORKSPACE_ID;

function pngBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  new DataView(bytes.buffer).setUint32(16, width, false);
  new DataView(bytes.buffer).setUint32(20, height, false);
  return bytes;
}

function gifBytes(width: number, height: number): Uint8Array {
  const bytes = new TextEncoder().encode("GIF89a");
  const out = new Uint8Array(10);
  out.set(bytes);
  const view = new DataView(out.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return out;
}

function jpegBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(20);
  out.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 65, 66, 67, 68], 0);
  out.set([0xff, 0xc0, 0, 11, 8], 10);
  out[15] = (height >> 8) & 0xff;
  out[16] = height & 0xff;
  out[17] = (width >> 8) & 0xff;
  out[18] = width & 0xff;
  return out;
}

function webpBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(30);
  out.set(new TextEncoder().encode("RIFF"), 0);
  new DataView(out.buffer).setUint32(4, 22, true);
  out.set(new TextEncoder().encode("WEBP"), 8);
  out.set(new TextEncoder().encode("VP8X"), 12);
  out[24] = (width - 1) & 0xff;
  out[25] = ((width - 1) >> 8) & 0xff;
  out[26] = ((width - 1) >> 16) & 0xff;
  out[27] = (height - 1) & 0xff;
  out[28] = ((height - 1) >> 8) & 0xff;
  out[29] = ((height - 1) >> 16) & 0xff;
  return out;
}

function derivativePayload(registryResult: Awaited<ReturnType<BlobProcessorRegistry["processBlob"]>>, kind: string): unknown {
  const entry = registryResult.derivatives.find((d) => d.kind === kind);
  return entry ? JSON.parse(entry.payloadJson) : null;
}

describe("D6 bounded lock-free blob processors", () => {
  test("PNG/JPEG/GIF/WebP headers are parsed without decoding image pixels", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-img-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const cases = [
      ["image/png", pngBytes(321, 123), "png", 321, 123],
      ["image/jpeg", jpegBytes(222, 111), "jpeg", 222, 111],
      ["image/gif", gifBytes(45, 67), "gif", 45, 67],
      ["image/webp", webpBytes(88, 99), "webp", 88, 99],
    ] as const;
    for (const [mimeType, bytes, format, width, height] of cases) {
      const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
        filename: `asset.${format}`,
        mimeType,
        bytes,
      });
      const result = await harness.instance.services.blobProcessors.processBlob({
        workspaceId: owner.workspaceId,
        blobId: uploaded.attachment.id,
        mimeType,
        bytes,
        principal: owner,
      });
      expect(result.status).toBe("ready");
      expect(derivativePayload(result, "metadata")).toMatchObject({ format, width, height });
    }
  });

  test("XML payload is plain UTF-8 text: external entities are never expanded", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-xml-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const xml = new TextEncoder().encode(
      '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><r>&xxe;</r>',
    );
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "payload.xml",
      mimeType: "application/xml",
      bytes: xml,
    });
    const result = await harness.instance.services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "application/xml",
      bytes: xml,
      principal: owner,
    });
    const text = derivativePayload(result, "extracted_text") as string;
    expect(result.status).toBe("ready");
    expect(text).toContain('SYSTEM "file:///etc/passwd"');
    expect(text).not.toContain("root:x:");
  });

  test("PDF page and byte caps plus timeout map to closed codes", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-pdf-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "bounded.pdf",
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 tiny"),
    });
    const registry = new DefaultBlobProcessorRegistry({
      kernel: harness.instance.kernel,
      commandPipeline: harness.instance.services.commandPipeline,
      pdfExtract: () => Promise.resolve({
        text: Array.from({ length: 501 }, (_, index) => `page ${index}`),
        totalPages: 501,
      }),
    });
    const tooManyPages = await registry.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 tiny"),
      principal: owner,
    });
    expect(tooManyPages.errorCode).toBe("EXTRACTION_LIMIT_EXCEEDED");

    const timedOut = await registry.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 tiny"),
      principal: owner,
      timeoutMs: 1,
    });
    expect(timedOut.errorCode === "EXTRACTION_TIMEOUT" || timedOut.errorCode === "EXTRACTION_LIMIT_EXCEEDED").toBe(true);

    const oversized = new DefaultBlobProcessorRegistry({
      kernel: harness.instance.kernel,
      commandPipeline: harness.instance.services.commandPipeline,
    });
    const tooLarge = await oversized.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "application/pdf",
      bytes: { byteLength: 50 * 1024 * 1024 + 1 } as unknown as Uint8Array,
      principal: owner,
    });
    expect(tooLarge.errorCode).toBe("EXTRACTION_LIMIT_EXCEEDED");
  });

  test("audio hook persists metadata and transcript derivatives", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-audio-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("RIFFfake-audio");
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "memo.webm",
      mimeType: "audio/webm",
      bytes,
    });
    const result = await harness.instance.services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "audio/webm",
      bytes,
      principal: owner,
      audioTranscript: "meeting notes are searchable",
      metadata: { durationSec: 12 },
    });
    expect(result.status).toBe("ready");
    expect(derivativePayload(result, "metadata")).toMatchObject({ durationSec: 12 });
    expect(derivativePayload(result, "transcript")).toBe("meeting notes are searchable");
  });

  test("a slow processor never holds the write lock and observes a non-transactional kernel", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-lock-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("slow payload");
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "slow.bin",
      mimeType: "application/x-slow",
      bytes,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let inTransaction: boolean | null = null;
    const slow: BlobProcessor = {
      kind: "metadata",
      maxBytes: 1024,
      timeoutMs: 10_000,
      match: (mimeType) => mimeType === "application/x-slow",
      process: async (ctx) => {
        inTransaction = ctx.signal?.aborted === true ? null : harness.instance.kernel.tx.isInTransaction();
        await gate;
        return {
          derivatives: [{ kind: "metadata", payloadJson: "{}", byteSize: 2 }],
        };
      },
    };
    harness.instance.services.blobProcessors.register(slow);
    const processing = harness.instance.services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "application/x-slow",
      bytes,
      principal: owner,
    });
    const started = Date.now();
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Concurrent write",
      contentMarkdown: "the write must not wait for extraction",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(doc.id.length).toBeGreaterThan(0);
    release();
    const result = await processing;
    expect(result.status).toBe("ready");
    expect(inTransaction as boolean | null).toBe(false);
  });

  test("malformed input only persists redacted closed codes, keeps the blob and emits no sync row", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-malformed-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("not-an-image");
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "broken.png",
      mimeType: "image/png",
      bytes,
    });
    const secret = "/private/tmp/secret-key-ABC123";
    const registry = new DefaultBlobProcessorRegistry({
      kernel: harness.instance.kernel,
      commandPipeline: harness.instance.services.commandPipeline,
      audioHook: () => Promise.reject(new Error(secret)),
    });
    registry.register({
      kind: "metadata",
      maxBytes: 1024,
      timeoutMs: 1_000,
      match: (mime) => mime === "image/x-leaky",
      process: () => { throw new Error(`${secret} stack trace`); },
    });
    const syncBefore = harness.instance.kernel.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM sync_changelog")
      .get()?.count ?? 0;
    const bad = await harness.instance.services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
    });
    const leaky = await registry.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/x-leaky",
      bytes,
      principal: owner,
    });
    expect(bad.errorCode).toBe("EXTRACTION_FAILED");
    expect(leaky.errorCode).toBe("EXTRACTION_FAILED");
    expect(JSON.stringify(leaky)).not.toContain("secret-key-ABC123");
    const blob = await harness.instance.kernel.blob.getAttachmentById(
      owner.workspaceId,
      uploaded.attachment.id,
      { includeDeleted: true },
    );
    expect(blob?.deletedAt).toBeNull();
    const syncAfter = harness.instance.kernel.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM sync_changelog")
      .get()?.count ?? 0;
    expect(syncAfter).toBe(syncBefore);
  });

  test("standalone custom object with primary blob is FTS-searchable with zero companion documents", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-standalone-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const documentsBefore = kernel.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM documents")
      .get()?.count ?? 0;
    await kernel.object.createObjectType(WS, {
      typeId: "custom:media_asset",
      name: "Media asset",
      pluralName: "Media assets",
      capabilities: ["search", "attachments", "spaceScoped"],
    });
    const object = await kernel.object.createObject(WS, {
      typeId: "custom:media_asset",
      title: "Standalone audio",
      spaceId: DEFAULT_SPACE_IDS.inbox,
    });
    const bytes = new TextEncoder().encode("standalone audio bytes");
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "standalone.webm",
      mimeType: "audio/webm",
      bytes,
    });
    await kernel.blob.bindObjectBlob(WS, {
      objectType: "custom:media_asset",
      objectId: object.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });
    const result = await services.blobProcessors.processBlob({
      workspaceId: WS,
      blobId: uploaded.attachment.id,
      mimeType: "audio/webm",
      bytes,
      principal: owner,
      audioTranscript: "zebrafish searchable transcript",
    });
    expect(result.status).toBe("ready");
    const hits = await kernel.searchRag.searchFts(WS, "zebrafish", {
      allowedEntityTypes: ["custom:media_asset"],
    });
    expect(hits.some((hit) => hit.entityId === object.id)).toBe(true);
    const documents = kernel.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM documents")
      .get()?.count ?? 0;
    expect(documents).toBe(documentsBefore);
  });
});

describe("bounded processor primitives", () => {
  test("closed extraction codes reject unknown and non-string values", () => {
    expect(isClosedExtractionCode("EXTRACTION_FAILED")).toBe(true);
    expect(isClosedExtractionCode("EXTRACTION_TIMEOUT")).toBe(true);
    expect(isClosedExtractionCode("ROOT_LEAK")).toBe(false);
    expect(isClosedExtractionCode(42)).toBe(false);
  });

  test("PDF page cap, text char cap, and 30-byte VP8 headers stay inclusive", async () => {
    const context = {
      workspaceId: String(DEFAULT_WORKSPACE_ID),
      blobId: "att_primitive",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3]),
    };
    const exactlyMaxPages = createPdfProcessor({
      extract: () =>
        Promise.resolve({
          text: Array.from({ length: 500 }, (_, index) => `p${index}`),
          totalPages: 500,
        }),
    });
    const pdf = await exactlyMaxPages.process(context);
    expect(pdf.derivatives.some((entry) => entry.kind === "pdf_pages")).toBe(true);

    const maxText = createTextProcessor();
    const exactlyMaxChars = await maxText.process({
      ...context,
      mimeType: "text/plain",
      bytes: new Uint8Array(500_000).fill(97),
    });
    expect(exactlyMaxChars.indexText?.length).toBe(500_000);

    const vp8 = new Uint8Array(30);
    vp8.set(new TextEncoder().encode("RIFF"), 0);
    vp8.set(new TextEncoder().encode("WEBP"), 8);
    vp8.set(new TextEncoder().encode("VP8 "), 12);
    vp8[26] = 0x40;
    vp8[27] = 0x01;
    vp8[28] = 0xf0;
    vp8[29] = 0x00;
    const image = await createImageProcessor().process({
      ...context,
      mimeType: "image/webp",
      bytes: vp8,
    });
    const metadata = image.derivatives.find((entry) => entry.kind === "metadata");
    expect(metadata ? JSON.parse(metadata.payloadJson) : null).toMatchObject({
      format: "webp",
      width: 320,
      height: 240,
    });
  });
});

describe("blob derivative indexing gates", () => {
  test("indexes live document/outline/task/custom-object bindings and skips trashed, hidden, and comment refs", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-deriv-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const inbox = DEFAULT_SPACE_IDS.inbox;
    const encode = (value: string) => new TextEncoder().encode(value);
    const ftsRows = (entityKey: string): number =>
      kernel.sqlite
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key = ?",
        )
        .get(entityKey)?.count ?? 0;
    const uploadText = async (filename: string, value: string) => {
      const uploaded = await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "text/plain",
        bytes: encode(value),
      });
      return uploaded.attachment.id;
    };
    const process = async (blobId: AttachmentId, value: string) => {
      const result = await services.blobProcessors.processBlob({
        workspaceId: ws,
        blobId,
        mimeType: "text/plain",
        bytes: encode(value),
        principal: owner,
      });
      expect(result.status).toBe("ready");
    };
    const bind = async (
      objectType:
        | "document"
        | "outline_node"
        | "task"
        | "custom:derivative_asset"
        | "custom:unsearchable_asset",
      objectId: string,
      blobId: AttachmentId,
      sourceRefId?: string,
    ) => {
      await kernel.blob.bindObjectBlob(ws, {
        objectType,
        objectId,
        blobId,
        role: "inline",
        source: "inline_ref",
        ...(sourceRefId !== undefined ? { sourceRefId } : {}),
      });
    };

    const doc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "article",
      title: "Derivative doc",
      contentMarkdown: "body",
    });
    const docBlob = await uploadText("doc.txt", "token-doc-alpha");
    await bind("document", doc.id, docBlob);
    await process(docBlob, "token-doc-alpha");
    expect(ftsRows(`att:${docBlob}:${doc.id}`)).toBe(1);

    const trashedDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "article",
      title: "Trashed derivative doc",
      contentMarkdown: "body",
    });
    const trashedBlob = await uploadText("trashed.txt", "token-doc-trashed");
    await bind("document", trashedDoc.id, trashedBlob);
    await kernel.proseTree.trashDocument(ws, trashedDoc.id);
    await process(trashedBlob, "token-doc-trashed");
    expect(ftsRows(`att:${trashedBlob}:${trashedDoc.id}`)).toBe(0);

    const hiddenDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "article",
      title: "Hidden derivative doc",
      contentMarkdown: "body",
    });
    const hiddenBlob = await uploadText("hidden.txt", "token-doc-hidden");
    await bind("document", hiddenDoc.id, hiddenBlob);
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(hiddenDoc.id);
    await process(hiddenBlob, "token-doc-hidden");
    expect(ftsRows(`att:${hiddenBlob}:${hiddenDoc.id}`)).toBe(0);

    const outlineDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "outline",
      title: "Outline derivative doc",
      contentMarkdown: "",
    });
    const node = await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: "Outline node",
      checked: false,
    });
    const nodeBlob = await uploadText("node.txt", "token-node-alpha");
    await bind("outline_node", node.id, nodeBlob);
    await process(nodeBlob, "token-node-alpha");
    expect(ftsRows(`att:${nodeBlob}:${node.id}`)).toBe(1);

    const trashedOutlineDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "outline",
      title: "Trashed outline doc",
      contentMarkdown: "",
    });
    const trashedNode = await kernel.proseTree.createOutlineNode(ws, {
      documentId: trashedOutlineDoc.id,
      contentMarkdown: "Trashed node",
      checked: false,
    });
    const trashedNodeBlob = await uploadText("trashed-node.txt", "token-node-trashed");
    await bind("outline_node", trashedNode.id, trashedNodeBlob);
    await kernel.proseTree.trashDocument(ws, trashedOutlineDoc.id);
    await process(trashedNodeBlob, "token-node-trashed");
    expect(ftsRows(`att:${trashedNodeBlob}:${trashedNode.id}`)).toBe(0);

    const task = await kernel.work.createTask(ws, { spaceId: inbox, title: "Derivative task" });
    const taskBlob = await uploadText("task.txt", "token-task-alpha");
    await bind("task", task.id, taskBlob);
    await process(taskBlob, "token-task-alpha");
    expect(ftsRows(`att:${taskBlob}:${task.id}`)).toBe(1);

    const commentBlob = await uploadText("comment.txt", "token-comment");
    await bind("document", doc.id, commentBlob, "cmt_derivative");
    await process(commentBlob, "token-comment");
    expect(ftsRows(`att:${commentBlob}:${doc.id}`)).toBe(0);

    await kernel.object.createObjectType(ws, {
      typeId: "custom:derivative_asset",
      name: "Derivative asset",
      pluralName: "Derivative assets",
      capabilities: ["search", "attachments", "spaceScoped"],
    });
    const object = await kernel.object.createObject(ws, {
      typeId: "custom:derivative_asset",
      title: "Derivative object",
      spaceId: inbox,
    });
    const objectBlob = await uploadText("object.txt", "token-object-alpha");
    await bind("custom:derivative_asset", object.id, objectBlob);
    await process(objectBlob, "token-object-alpha");
    expect(ftsRows(`att:${objectBlob}:${object.id}`)).toBe(1);

    const hiddenObject = await kernel.object.createObject(ws, {
      typeId: "custom:derivative_asset",
      title: "Hidden derivative object",
      spaceId: inbox,
    });
    kernel.sqlite
      .query("UPDATE objects SET visibility = 'system_hidden' WHERE id = ?")
      .run(hiddenObject.id);
    const hiddenObjectBlob = await uploadText("hidden-object.txt", "token-object-hidden");
    await bind("custom:derivative_asset", hiddenObject.id, hiddenObjectBlob);
    await process(hiddenObjectBlob, "token-object-hidden");
    expect(ftsRows(`att:${hiddenObjectBlob}:${hiddenObject.id}`)).toBe(0);

    const trashedObject = await kernel.object.createObject(ws, {
      typeId: "custom:derivative_asset",
      title: "Trashed derivative object",
      spaceId: inbox,
    });
    const trashedObjectBlob = await uploadText("trashed-object.txt", "token-object-trashed");
    await bind("custom:derivative_asset", trashedObject.id, trashedObjectBlob);
    await kernel.object.trashObject(ws, trashedObject.id);
    await process(trashedObjectBlob, "token-object-trashed");
    expect(ftsRows(`att:${trashedObjectBlob}:${trashedObject.id}`)).toBe(0);

    await kernel.object.createObjectType(ws, {
      typeId: "custom:unsearchable_asset",
      name: "Unsearchable asset",
      pluralName: "Unsearchable assets",
      capabilities: ["attachments", "spaceScoped"],
    });
    const unsearchableObj = await kernel.object.createObject(ws, {
      typeId: "custom:unsearchable_asset",
      title: "No search cap",
      spaceId: inbox,
    });
    const unsearchableBlob = await uploadText("unsearchable.txt", "token-unsearchable");
    await bind("custom:unsearchable_asset", unsearchableObj.id, unsearchableBlob);
    await process(unsearchableBlob, "token-unsearchable");
    expect(ftsRows(`att:${unsearchableBlob}:${unsearchableObj.id}`)).toBe(0);
  });

  test("decodeExtractedTextPayload and syncDocumentAttachmentFtsFromDerivatives enforce doc, outline-note, error, and visibility gates", async () => {
    expect(decodeExtractedTextPayload(null)).toBeNull();
    expect(decodeExtractedTextPayload(undefined)).toBeNull();
    expect(decodeExtractedTextPayload(JSON.stringify("quoted ocr text"))).toBe("quoted ocr text");
    expect(decodeExtractedTextPayload('"unclosed quote')).toBe('"unclosed quote');
    expect(decodeExtractedTextPayload("plain ocr text")).toBe("plain ocr text");

    const harness = await createTestApp({ prefix: "inkade-w3b-syncfts-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const inbox = DEFAULT_SPACE_IDS.inbox;
    const ftsRows = (entityKey: string): number =>
      kernel.sqlite
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key = ?",
        )
        .get(entityKey)?.count ?? 0;

    const noteAtt = await services.attachment.uploadAttachment(owner, {
      filename: "note-ocr.png",
      mimeType: "image/png",
      bytes: pngBytes(64, 64),
      extractedText: "OUTLINE_NOTE_OCR_91",
    });
    const failedAtt = await services.attachment.uploadAttachment(owner, {
      filename: "failed-ocr.png",
      mimeType: "image/png",
      bytes: pngBytes(64, 64),
    });
    await kernel.blob.upsertBlobDerivative(ws, {
      blobId: failedAtt.attachment.id,
      kind: "extracted_text",
      payloadJson: JSON.stringify("SHOULD_BE_IGNORED_ON_ERROR"),
      byteSize: 27,
      errorCode: "EXTRACTION_FAILED",
    });

    const outlineDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "outline",
      title: "Outline FTS Sync",
      contentMarkdown: "",
    });
    const noteNode = await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: "Plain heading without ref",
      noteMarkdown: `See ![img](/api/v1/attachments/${noteAtt.attachment.id}/download)`,
      checked: false,
    });
    const errNode = await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: `Broken ![err](/api/v1/attachments/${failedAtt.attachment.id}/download)`,
      checked: false,
    });
    await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: "No attachment reference here",
      checked: false,
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "outline_node",
      objectId: noteNode.id,
      blobId: noteAtt.attachment.id,
      role: "inline",
      source: "inline_ref",
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "outline_node",
      objectId: errNode.id,
      blobId: failedAtt.attachment.id,
      role: "inline",
      source: "inline_ref",
    });

    await syncDocumentAttachmentFtsFromDerivatives(
      kernel,
      ws,
      outlineDoc.id,
      kernel.tx.runInTx.bind(kernel.tx),
    );
    expect(ftsRows(`att:${noteAtt.attachment.id}:${noteNode.id}`)).toBe(1);
    expect(ftsRows(`att:${failedAtt.attachment.id}:${errNode.id}`)).toBe(0);

    // Trashed and system_hidden documents are ignored cleanly.
    const hiddenDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "article",
      title: "Hidden FTS Doc",
      contentMarkdown: "body",
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "document",
      objectId: hiddenDoc.id,
      blobId: noteAtt.attachment.id,
      role: "inline",
      source: "inline_ref",
    });
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(hiddenDoc.id);
    await syncDocumentAttachmentFtsFromDerivatives(
      kernel,
      ws,
      hiddenDoc.id,
      kernel.tx.runInTx.bind(kernel.tx),
    );
    expect(ftsRows(`att:${noteAtt.attachment.id}:${hiddenDoc.id}`)).toBe(0);

    const trashedDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: inbox,
      kind: "article",
      title: "Trashed FTS Doc",
      contentMarkdown: "body",
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "document",
      objectId: trashedDoc.id,
      blobId: noteAtt.attachment.id,
      role: "inline",
      source: "inline_ref",
    });
    await kernel.proseTree.trashDocument(ws, trashedDoc.id);
    await syncDocumentAttachmentFtsFromDerivatives(
      kernel,
      ws,
      trashedDoc.id,
      kernel.tx.runInTx.bind(kernel.tx),
    );
    expect(ftsRows(`att:${noteAtt.attachment.id}:${trashedDoc.id}`)).toBe(0);
  });
});

describe("G6 image OCR primitives, async scheduling, and coalescing", () => {
  test("processor-types enforces image headers, OCR abort/error/size edges, PDF empty pages, and audio failures", async () => {
    expect(isAutoImageOcrMime("image/png")).toBe(true);
    expect(isAutoImageOcrMime("image/jpeg; charset=binary")).toBe(true);
    expect(isAutoImageOcrMime("image/svg+xml")).toBe(false);
    expect(isAutoImageOcrMime("application/pdf")).toBe(false);

    // PDF empty-page filtering ("p1", "", "p2" -> "p1\n\np2") & empty bytes cap
    const pdfProc = createPdfProcessor({
      extract: () => Promise.resolve({ text: ["", "Alpha", "", "Beta"], totalPages: 4 }),
    });
    const noSeamPdf = createPdfProcessor();
    let noSeamErr: unknown = null;
    try {
      await noSeamPdf.process({
        workspaceId: WS,
        blobId: "att_pdf_no_seam",
        mimeType: "application/pdf",
        bytes: new Uint8Array([1, 2, 3]),
      });
    } catch (err) {
      noSeamErr = err;
    }
    expect(noSeamErr).toMatchObject({ code: "EXTRACTION_UNSUPPORTED" });
    const runnerPdf = createPdfProcessor({
      extractViaRunner: (bytes, opts) =>
        extractPdfDerivatives(bytes, {
          ...opts,
          extract: () => Promise.resolve({ text: ["Runner page"], totalPages: 1 }),
        }),
    });
    const runnerRes = await runnerPdf.process({
      workspaceId: WS,
      blobId: "att_pdf_runner",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(runnerRes.indexText).toBe("Runner page");
    const pdfRes = await pdfProc.process({
      workspaceId: WS,
      blobId: "att_pdf_edges",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3]),
    });
async function expectRejectedMessage(run: () => unknown, expected: string): Promise<void> {
  await Promise.resolve()
    .then(() => run())
    .then(
      () => {
        throw new Error(`Expected rejection containing "${expected}", but promise resolved`);
      },
      (err: unknown) => {
        expect(err instanceof Error ? err.message : String(err)).toContain(expected);
      },
    );
}

    expect(pdfRes.indexText).toBe("Alpha\n\nBeta");
    await expectRejectedMessage(
      () =>
        pdfProc.process({
          workspaceId: WS,
          blobId: "att_pdf_empty",
          mimeType: "application/pdf",
          bytes: new Uint8Array(0),
        }),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Text processor BOM & empty bytes
    const textProc = createTextProcessor();
    const bomRes = await textProc.process({
      workspaceId: WS,
      blobId: "att_txt_bom",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("\uFEFFhello"),
    });
    expect(bomRes.indexText).toBe("hello");

    // Image header validation edges: 0-dimension PNG/GIF/JPEG, truncated VP8, valid VP8L
    const zeroDimCases: Array<[string, Uint8Array]> = [
      ["image/png", pngBytes(0, 10)],
      ["image/gif", gifBytes(0, 10)],
      ["image/gif", gifBytes(10, 0)],
      ["image/jpeg", jpegBytes(0, 10)],
      ["image/jpeg", jpegBytes(10, 0)],
      ["image/webp", webpBytes(10, 10).subarray(0, 19)],
      [
        "image/webp",
        (() => {
          const b = new Uint8Array(29);
          b.set(new TextEncoder().encode("RIFF"), 0);
          b.set(new TextEncoder().encode("WEBP"), 8);
          b.set(new TextEncoder().encode("VP8 "), 12);
          return b;
        })(),
      ],
      [
        "image/webp",
        (() => {
          const b = new Uint8Array(30);
          b.set(new TextEncoder().encode("RIFF"), 0);
          b.set(new TextEncoder().encode("WEBP"), 8);
          b.set(new TextEncoder().encode("ALPH"), 12);
          b[26] = 10;
          b[28] = 10;
          return b;
        })(),
      ],
    ];
    const plainImgProc = createImageProcessor();
    for (const [mimeType, badBytes] of zeroDimCases) {
      await expectRejectedMessage(
        () =>
          plainImgProc.process({
            workspaceId: WS,
            blobId: "att_bad_img",
            mimeType,
            bytes: badBytes,
          }),
        "EXTRACTION_FAILED",
      );
    }

    const vp8l = new Uint8Array(25);
    vp8l.set(new TextEncoder().encode("RIFF"), 0);
    vp8l.set(new TextEncoder().encode("WEBP"), 8);
    vp8l.set(new TextEncoder().encode("VP8L"), 12);
    // width - 1 = 15 (bits 0..13), height - 1 = 7 (bits 14..27)
    new DataView(vp8l.buffer).setUint32(21, 15 | (7 << 14), true);
    const vp8lRes = await plainImgProc.process({
      workspaceId: WS,
      blobId: "att_vp8l",
      mimeType: "image/webp",
      bytes: vp8l,
    });
    expect(JSON.parse(vp8lRes.derivatives[0]!.payloadJson)).toMatchObject({
      format: "webp",
      width: 16,
      height: 8,
    });

    // OCR extractor boundaries: success, whitespace-only, AbortError, TimeoutError, generic error, size limit
    const okOcrProc = createImageProcessor({ ocrExtract: () => "  DETECTED_CODE_42  " });
    const okOcr = await okOcrProc.process({
      workspaceId: WS,
      blobId: "att_ocr_ok",
      mimeType: "image/png",
      bytes: pngBytes(10, 10),
    });
    expect(okOcr.indexText).toBe("DETECTED_CODE_42");
    expect(okOcr.derivatives.map((d) => d.kind)).toEqual(["metadata", "extracted_text"]);

    const blankOcr = await createImageProcessor({ ocrExtract: () => "  \n " }).process({
      workspaceId: WS,
      blobId: "att_ocr_blank",
      mimeType: "image/png",
      bytes: pngBytes(10, 10),
    });
    expect(blankOcr.indexText).toBeUndefined();
    expect(blankOcr.derivatives.map((d) => d.kind)).toEqual(["metadata"]);

    await expectRejectedMessage(
      () =>
        createImageProcessor({
          ocrExtract: () => Promise.reject(new DOMException("aborted", "AbortError")),
        }).process({
          workspaceId: WS,
          blobId: "att_ocr_abort",
          mimeType: "image/png",
          bytes: pngBytes(10, 10),
        }),
      "EXTRACTION_TIMEOUT",
    );

    await expectRejectedMessage(
      () =>
        createImageProcessor({
          ocrExtract: () => Promise.reject(new DOMException("timed out", "TimeoutError")),
        }).process({
          workspaceId: WS,
          blobId: "att_ocr_timeout_err",
          mimeType: "image/png",
          bytes: pngBytes(10, 10),
        }),
      "EXTRACTION_TIMEOUT",
    );

    await expectRejectedMessage(
      () =>
        createImageProcessor({
          ocrExtract: () => Promise.reject(new Error("upstream 500")),
        }).process({
          workspaceId: WS,
          blobId: "att_ocr_fail",
          mimeType: "image/png",
          bytes: pngBytes(10, 10),
        }),
      "EXTRACTION_FAILED",
    );

    await expectRejectedMessage(
      () =>
        createImageProcessor({ ocrExtract: () => "ok", maxOcrBytes: 12 }).process({
          workspaceId: WS,
          blobId: "att_ocr_big",
          mimeType: "image/png",
          bytes: pngBytes(10, 10),
        }),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Audio processor empty & throwing hook
    const audioProc = createAudioProcessor(() => Promise.reject(new Error("boom")));
    await expectRejectedMessage(
      () =>
        audioProc.process({
          workspaceId: WS,
          blobId: "att_aud_empty",
          mimeType: "audio/mp3",
          bytes: new Uint8Array(0),
        }),
      "EXTRACTION_FAILED",
    );
    await expectRejectedMessage(
      () =>
        audioProc.process({
          workspaceId: WS,
          blobId: "att_aud_fail",
          mimeType: "audio/mp3",
          bytes: new Uint8Array([1, 2, 3]),
        }),
      "EXTRACTION_FAILED",
    );
  });

  test("DefaultBlobProcessorRegistry schedules OCR & FTS sync outside tx, deduplicates/coalesces, and respects shutdown", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-sched-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;

    const hookCalls: string[] = [];
    let releaseFirstOcr!: () => void;
    const firstOcrGate = new Promise<void>((resolve) => {
      releaseFirstOcr = resolve;
    });
    const logger = createServerLogger();
    const warnSpy = spyOn(logger, "warn");
    const registry = new DefaultBlobProcessorRegistry({
      kernel,
      commandPipeline: services.commandPipeline,
      logger,
      imageOcrHook: async (ctx) => {
        hookCalls.push(ctx.blobId);
        if (hookCalls.length === 1) await firstOcrGate;
        return `SCHED_OCR_${ctx.blobId}`;
      },
    });
    expect(registry.hasCustomImageOcrHook()).toBe(true);

    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Scheduled OCR Doc",
      contentMarkdown: "body",
    });
    const imgBytes = pngBytes(200, 100);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "sched.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });

    // Tx deferral + jobKey deduplication on scheduleImageOcr
    let loadCalls = 0;
    await kernel.withTx(() => {
      const schedInput = {
        workspaceId: ws,
        blobId: uploaded.attachment.id,
        mimeType: "image/png",
        principal: owner,
        loadBytes: () => {
          loadCalls += 1;
          return Promise.resolve(imgBytes);
        },
      };
      registry.scheduleImageOcr(schedInput);
      registry.scheduleImageOcr(schedInput);
      return Promise.resolve();
    });
    // Wait until OCR hook started (cannot run while tx was active), then enqueue duplicate while pending.
    await Promise.resolve();
    await Promise.resolve();
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    releaseFirstOcr();
    await registry.drainPendingJobs();

    expect(loadCalls).toBe(1);
    expect(hookCalls).toEqual([uploaded.attachment.id]);
    const readyAtt = await services.attachment.getAttachment(owner, uploaded.attachment.id);
    expect(readyAtt.extractionStatus).toBe("ready");
    expect(readyAtt.extractedText).toBe(`SCHED_OCR_${uploaded.attachment.id}`);

    // Re-scheduling an already-ready image skips hook invocation cleanly.
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await registry.drainPendingJobs();
    expect(hookCalls).toHaveLength(1);

    // Unconfigured default registry (no custom hook, no AI settings) skips OCR gracefully.
    const emptyBytesUploaded = await services.attachment.uploadAttachment(owner, {
      filename: "unconfigured.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    services.blobProcessors.scheduleImageOcr({
      workspaceId: ws,
      blobId: emptyBytesUploaded.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await services.blobProcessors.drainPendingJobs();
    expect(
      (await services.attachment.getAttachment(owner, emptyBytesUploaded.attachment.id))
        .extractionStatus,
    ).toBe("none");

    // Deleted or empty-byte attachments skip cleanly, and failing loadBytes is handled without throwing.
    const deletedImg = await services.attachment.uploadAttachment(owner, {
      filename: "deleted.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    await services.attachment.deleteAttachment(owner, deletedImg.attachment.id);
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: deletedImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    const emptyImg = await services.attachment.uploadAttachment(owner, {
      filename: "empty.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: emptyImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      loadBytes: () => Promise.resolve(new Uint8Array(0)),
    });
    // Failing non-closed loadBytes logs warning; database-closed errors stay silent.
    const warnCountBeforeLoadErr = warnSpy.mock.calls.length;
    const failingLoadImg = await services.attachment.uploadAttachment(owner, {
      filename: "boom.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: failingLoadImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      loadBytes: () => Promise.reject(new Error("disk read failed")),
    });
    await registry.drainPendingJobs();
    expect(warnSpy.mock.calls.length).toBe(warnCountBeforeLoadErr + 1);

    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: failingLoadImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      loadBytes: () => Promise.reject(new Error("database has closed")),
    });
    await registry.drainPendingJobs();
    expect(warnSpy.mock.calls.length).toBe(warnCountBeforeLoadErr + 1);

    // Ready attachment with whitespace-only extracted_text still triggers OCR (not skipped).
    const blankReadyImg = await services.attachment.uploadAttachment(owner, {
      filename: "blank-ready.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    await kernel.blob.upsertBlobDerivative(ws, {
      blobId: blankReadyImg.attachment.id,
      kind: "extracted_text",
      payloadJson: JSON.stringify("   "),
      byteSize: 5,
      errorCode: null,
    });
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: blankReadyImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await registry.drainPendingJobs();
    expect(
      (await services.attachment.getAttachment(owner, blankReadyImg.attachment.id)).extractedText,
    ).toBe(`SCHED_OCR_${blankReadyImg.attachment.id}`);

    // Configured default registry (without custom hook) executes scheduleImageOcr via workspace AI settings.
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl",
      clearApiKey: true,
    });
    const configRegistry = new DefaultBlobProcessorRegistry({
      kernel,
      commandPipeline: services.commandPipeline,
      logger,
      imageOcrTransport: {
        allowLocalForTest: true,
        resolveDns: () => Promise.resolve(["127.0.0.1"]),
        fetchFn: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                id: "chatcmpl_sched_cfg",
                object: "chat.completion",
                created: 1700000000,
                model: "qwen2.5vl",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "CONFIGURED_SCHEDULED_OCR" },
                    finish_reason: "stop",
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
      },
    });
    const configuredImg = await services.attachment.uploadAttachment(owner, {
      filename: "configured-sched.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    configRegistry.scheduleImageOcr({
      workspaceId: ws,
      blobId: configuredImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await configRegistry.drainPendingJobs();
    const configuredFetched = await services.attachment.getAttachment(
      owner,
      configuredImg.attachment.id,
    );
    expect(configuredFetched.extractionStatus).toBe("ready");
    expect(configuredFetched.extractedText).toBe("CONFIGURED_SCHEDULED_OCR");

    // scheduleSyncDocumentAttachmentFts coalesces in-flight dirty re-runs and logs real errors.
    const outlineDoc = await kernel.proseTree.createDocument(ws, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Coalesced FTS Outline",
      contentMarkdown: "",
    });
    const node = await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: `Item ![ref](/api/v1/attachments/${uploaded.attachment.id}/download)`,
      checked: false,
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "outline_node",
      objectId: node.id,
      blobId: uploaded.attachment.id,
      role: "inline",
      source: "inline_ref",
    });

    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });
    let markFirstSyncEntered!: () => void;
    const firstSyncEntered = new Promise<void>((resolve) => {
      markFirstSyncEntered = resolve;
    });
    let syncRuns = 0;
    let injectedSyncError: Error | null = null;
    const coalescingKernel: typeof kernel = {
      ...kernel,
      proseTree: {
        ...kernel.proseTree,
        listOutlineNodes: async (documentIdArg) => {
          syncRuns += 1;
          if (syncRuns === 1) {
            markFirstSyncEntered();
            await firstSyncGate;
          }
          if (injectedSyncError) {
            throw injectedSyncError;
          }
          return kernel.proseTree.listOutlineNodes(documentIdArg);
        },
      },
    };
    const coalescingRegistry = new DefaultBlobProcessorRegistry({
      kernel: coalescingKernel,
      commandPipeline: services.commandPipeline,
      logger,
    });

    await kernel.withTx(() => {
      coalescingRegistry.scheduleSyncDocumentAttachmentFts(ws, outlineDoc.id);
      return Promise.resolve();
    });
    await firstSyncEntered;
    // Schedule a second dirty sync while the first run is paused in-flight, and bind a second node.
    const secondNode = await kernel.proseTree.createOutlineNode(ws, {
      documentId: outlineDoc.id,
      contentMarkdown: `Second ![ref](/api/v1/attachments/${configuredImg.attachment.id}/download)`,
      checked: false,
    });
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "outline_node",
      objectId: secondNode.id,
      blobId: configuredImg.attachment.id,
      role: "inline",
      source: "inline_ref",
    });
    coalescingRegistry.scheduleSyncDocumentAttachmentFts(ws, outlineDoc.id);
    releaseFirstSync();
    await coalescingRegistry.drainPendingJobs();

    expect(syncRuns).toBe(2);
    const hits = await kernel.searchRag.searchFts(ws, `SCHED_OCR_${uploaded.attachment.id}`, {});
    expect(hits.some((h) => h.entityId === node.id)).toBe(true);
    const secondHits = await kernel.searchRag.searchFts(ws, "CONFIGURED_SCHEDULED_OCR", {});
    expect(secondHits.some((h) => h.entityId === secondNode.id)).toBe(true);

    const warnCountBeforeFtsErr = warnSpy.mock.calls.length;
    injectedSyncError = new Error("fts lookup boom");
    coalescingRegistry.scheduleSyncDocumentAttachmentFts(ws, outlineDoc.id);
    await coalescingRegistry.drainPendingJobs();
    expect(warnSpy.mock.calls.length).toBe(warnCountBeforeFtsErr + 1);

    injectedSyncError = new Error("closed database");
    coalescingRegistry.scheduleSyncDocumentAttachmentFts(ws, outlineDoc.id);
    await coalescingRegistry.drainPendingJobs();
    expect(warnSpy.mock.calls.length).toBe(warnCountBeforeFtsErr + 1);

    // Unsupported MIME persists EXTRACTION_UNSUPPORTED, and dispose() suppresses further scheduling.
    const unsupported = await registry.processBlob({
      workspaceId: ws,
      blobId: emptyImg.attachment.id,
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([1, 2, 3]),
      principal: owner,
    });
    expect(unsupported.status).toBe("failed");
    expect(unsupported.errorCode).toBe("EXTRACTION_UNSUPPORTED");

    const hooksBeforeDispose = hookCalls.length;
    registry.beginShutdown();
    registry.dispose();
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: emptyImg.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await registry.drainPendingJobs();
    expect(hookCalls).toHaveLength(hooksBeforeDispose);
    warnSpy.mockRestore();
  });

  test("DefaultBlobProcessorRegistry bounds concurrent image OCR jobs and drain waits for queued work", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-ocr-bound-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const imgBytes = pngBytes(40, 30);
    const uploadedIds: AttachmentId[] = [];
    for (let index = 0; index < 6; index += 1) {
      const uploaded = await services.attachment.uploadAttachment(owner, {
        filename: `bounded-${index}.png`,
        mimeType: "image/png",
        bytes: imgBytes,
      });
      uploadedIds.push(uploaded.attachment.id);
    }

    let active = 0;
    let maxActive = 0;
    let startedCount = 0;
    let completedCount = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let markLimitReached!: () => void;
    const limitReached = new Promise<void>((resolve) => {
      markLimitReached = resolve;
    });
    const registry = new DefaultBlobProcessorRegistry({
      kernel,
      commandPipeline: services.commandPipeline,
      imageOcrConcurrency: 2,
      imageOcrHook: async (ctx) => {
        startedCount += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (active === 2) markLimitReached();
        try {
          await gate;
        } finally {
          active -= 1;
          completedCount += 1;
        }
        return `BOUNDED_OCR_${ctx.blobId}`;
      },
    });

    for (const blobId of uploadedIds) {
      registry.scheduleImageOcr({
        workspaceId: ws,
        blobId,
        mimeType: "image/png",
        principal: owner,
        bytes: imgBytes,
      });
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        limitReached,
        new Promise<never>((_resolve, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("OCR concurrency gate timed out")),
            2_000,
          );
        }),
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    expect(maxActive).toBe(2);
    expect(startedCount).toBe(2);
    expect(completedCount).toBe(0);

    releaseGate();
    await registry.drainPendingJobs();

    expect(startedCount).toBe(6);
    expect(completedCount).toBe(6);
    expect(maxActive).toBe(2);
    for (const blobId of uploadedIds) {
      const ready = await services.attachment.getAttachment(owner, blobId);
      expect(ready.extractionStatus).toBe("ready");
      expect(ready.extractedText).toBe(`BOUNDED_OCR_${blobId}`);
    }
  });

  test("scheduled workspace image OCR reads AI settings at most once per run", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-ocr-settings-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const imgBytes = pngBytes(24, 16);
    // Upload while AI is unconfigured so the upload hook does not schedule a separate OCR job.
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "single-settings-read.png",
      mimeType: "image/png",
      bytes: imgBytes,
    });
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl",
      clearApiKey: true,
    });
    const settingsSpy = spyOn(kernel.workspaceAuth, "getAiSettingsSecret");
    const registry = new DefaultBlobProcessorRegistry({
      kernel,
      commandPipeline: services.commandPipeline,
      imageOcrTransport: {
        allowLocalForTest: true,
        resolveDns: () => Promise.resolve(["127.0.0.1"]),
        fetchFn: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                id: "chatcmpl_single_settings",
                object: "chat.completion",
                created: 1700000000,
                model: "qwen2.5vl",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "SINGLE_SETTINGS_OCR" },
                    finish_reason: "stop",
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
      },
    });
    registry.scheduleImageOcr({
      workspaceId: ws,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      principal: owner,
      bytes: imgBytes,
    });
    await registry.drainPendingJobs();
    expect(settingsSpy.mock.calls.length).toBe(1);
    const ready = await services.attachment.getAttachment(owner, uploaded.attachment.id);
    expect(ready.extractionStatus).toBe("ready");
    expect(ready.extractedText).toBe("SINGLE_SETTINGS_OCR");
    settingsSpy.mockRestore();
  });

  test("extractPdfDerivativesWith enforces exact byte, page, surrogate, and budget boundaries", async () => {
    const sample = new Uint8Array([1, 2, 3]);
    const expectCode = async (work: Promise<unknown>, code: string): Promise<void> => {
      const err = await work.then(
        () => {
          throw new Error(`Expected rejection with code ${code}`);
        },
        (caught: unknown) => caught,
      );
      expect(err).toMatchObject({ code });
    };
    await expectCode(
      extractPdfDerivativesWith(new Uint8Array(0), () => Promise.resolve({ text: [], totalPages: 0 })),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Custom mimeType and whitespace-only text omit indexText
    const blank = await extractPdfDerivativesWith(
      sample,
      () => Promise.resolve({ text: ["   "], totalPages: 1 }),
      { mimeType: "application/x-pdf" },
    );
    expect(blank.indexText).toBeUndefined();
    expect(JSON.parse(blank.derivatives.find((d) => d.kind === "metadata")!.payloadJson)).toEqual({
      pageCount: 1,
      byteSize: 3,
      mimeType: "application/x-pdf",
    });
    const blankWire = toPdfExtractionWireResult(blank);
    expect("indexText" in blankWire).toBe(false);

    // Non-blank text preserves indexText on wire result
    const hello = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: ["alpha", "beta"], totalPages: 2 }),
    );
    expect(hello.indexText).toBe("alpha\n\nbeta");
    expect(toPdfExtractionWireResult(hello).indexText).toBe("alpha\n\nbeta");

    // Surrogate pair crossing 500,000 UTF-16 code units truncates cleanly before high surrogate
    const withSurrogateAtBoundary = `${"a".repeat(499_999)}😀tail`;
    const truncated = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: [withSurrogateAtBoundary], totalPages: 1 }),
    );
    expect(truncated.indexText?.length).toBe(499_999);
    expect(truncated.indexText?.endsWith("\ud83d")).toBe(false);

    // Exactly 500 pages allowed; 501 pages or 501 text items rejected
    const exact500 = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: Array.from({ length: 500 }, (_, i) => `p${i}`), totalPages: 500 }),
    );
    expect(exact500.totalPages).toBe(500);
    await expectCode(
      extractPdfDerivativesWith(sample, () =>
        Promise.resolve({ text: Array.from({ length: 501 }, () => "x"), totalPages: 1 }),
      ),
      "EXTRACTION_LIMIT_EXCEEDED",
    );

    // Exactly 4 MiB page payload truncation with JSON-escaped quotes and multi-page tail blanking
    const largeChunk = "q".repeat(2_500_000);
    const largeMulti = await extractPdfDerivativesWith(sample, () =>
      Promise.resolve({ text: [largeChunk, largeChunk, "tail-cleared"], totalPages: 3 }),
    );
    const pagesPayload = largeMulti.derivatives.find((d) => d.kind === "pdf_pages")!;
    expect(pagesPayload.byteSize).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(largeMulti.pages[2]?.text).toBe("");

    // Generic error wraps as EXTRACTION_FAILED; BlobProcessorError passes through
    await expectCode(
      extractPdfDerivativesWith(sample, () => Promise.reject(new Error("boom"))),
      "EXTRACTION_FAILED",
    );
    await expectCode(
      extractPdfDerivativesWith(sample, () =>
        Promise.reject(new BlobProcessorError("EXTRACTION_TIMEOUT")),
      ),
      "EXTRACTION_TIMEOUT",
    );

    // Aborted signal before extraction
    const ac = new AbortController();
    ac.abort();
    await expectCode(
      extractPdfDerivativesWith(sample, () => Promise.resolve({ text: ["ok"], totalPages: 1 }), {
        signal: ac.signal,
      }),
      "EXTRACTION_TIMEOUT",
    );
  });
});
