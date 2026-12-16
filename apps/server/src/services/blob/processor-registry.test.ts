import { afterEach, describe, expect, test } from "bun:test";
import type { AttachmentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import {
  DefaultBlobProcessorRegistry,
  type BlobProcessorRegistry,
} from "./processor-registry.ts";
import {
  createImageProcessor,
  createPdfProcessor,
  createTextProcessor,
  isClosedExtractionCode,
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
      objectType: "document" | "outline_node" | "task" | "custom:derivative_asset",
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
  });
});
