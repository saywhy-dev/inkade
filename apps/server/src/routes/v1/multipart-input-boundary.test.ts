import { describe, expect, spyOn, test } from "bun:test";
import { zipSync } from "fflate";
import { asId, DOCX_MIME_TYPE, ID_PREFIXES } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { buildDocxBytesFromMarkdown } from "../../lib/docx/index.ts";
import { buildMinimalPdfBytes, createTestApp, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

function makeZipFile(): File {
  const bytes = zipSync({
    "note.md": new TextEncoder().encode("---\ntitle: Boundary\nkind: article\n---\n\nbody\n"),
  });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], "bundle.zip", { type: "application/zip" });
}

async function expectValidation400(res: Response, label: string): Promise<void> {
  expect(res.status, label).toBe(400);
  const body = (await res.json()) as { readonly error?: { readonly code?: string } };
  expect(body.error?.code, label).toBe("VALIDATION_ERROR");
}

describe("multipart dual-mode single-pass validation returns 400 VALIDATION_ERROR (never 500)", () => {
  test("attachments rejects invalid entityType, id, sha256, and unpaired entityType/entityId with 400", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-att-",
      inMemory: true,
    });
    const before = (await instance.kernel.blob.listAttachments(DEFAULT_WORKSPACE_ID)).length;

    const badAttType = new FormData();
    badAttType.set("file", new File(["hello"], "a.txt", { type: "text/plain" }));
    badAttType.set("entityType", "not_a_real_entity");
    badAttType.set("entityId", "doc_123");
    await expectValidation400(
      await instance.app.request("/api/v1/attachments", { method: "POST", body: badAttType }),
      "attachments invalid entityType",
    );

    const badAttId = new FormData();
    badAttId.set("file", new File(["hello"], "b.txt", { type: "text/plain" }));
    badAttId.set("id", "bad_prefix_id");
    await expectValidation400(
      await instance.app.request("/api/v1/attachments", { method: "POST", body: badAttId }),
      "attachments invalid id",
    );

    const badAttSha = new FormData();
    badAttSha.set("file", new File(["hello"], "c.txt", { type: "text/plain" }));
    badAttSha.set("sha256", "not-hex");
    await expectValidation400(
      await instance.app.request("/api/v1/attachments", { method: "POST", body: badAttSha }),
      "attachments invalid sha256",
    );

    const unpaired = new FormData();
    unpaired.set("file", new File(["hello"], "d.txt", { type: "text/plain" }));
    unpaired.set("entityType", "document");
    await expectValidation400(
      await instance.app.request("/api/v1/attachments", { method: "POST", body: unpaired }),
      "attachments entityType without entityId",
    );

    expect((await instance.kernel.blob.listAttachments(DEFAULT_WORKSPACE_ID)).length).toBe(before);
  });

  test("audio-ingest rejects invalid mode and captureOriginUrl without captureSource with 400", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-audio-",
      inMemory: true,
    });
    const docsBefore = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;

    const badAudioMode = new FormData();
    badAudioMode.set("file", new File(["audio"], "memo.webm", { type: "audio/webm" }));
    badAudioMode.set("mode", "unsupported_mode");
    await expectValidation400(
      await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: badAudioMode }),
      "audio invalid mode",
    );

    const badAudioCapture = new FormData();
    badAudioCapture.set("file", new File(["audio"], "memo.webm", { type: "audio/webm" }));
    badAudioCapture.set("captureOriginUrl", "https://inkade.test/note");
    await expectValidation400(
      await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: badAudioCapture }),
      "audio captureOriginUrl without captureSource",
    );

    const docsAfter = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    expect(docsAfter).toBe(docsBefore);
  });

  test("import preview and commit reject invalid conflictPolicy and targetSpaceId with 400", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-import-",
      inMemory: true,
    });
    const docsBefore = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;

    for (const path of ["/api/v1/import/preview", "/api/v1/import/commit"] as const) {
      const badPolicy = new FormData();
      badPolicy.set("format", "obsidian");
      badPolicy.set("conflictPolicy", "invalid_policy");
      badPolicy.set("file", makeZipFile());
      await expectValidation400(
        await instance.app.request(path, { method: "POST", body: badPolicy }),
        `${path} invalid conflictPolicy`,
      );

      const badSpace = new FormData();
      badSpace.set("format", "obsidian");
      badSpace.set("targetSpaceId", "not_a_space_id");
      badSpace.set("file", makeZipFile());
      await expectValidation400(
        await instance.app.request(path, { method: "POST", body: badSpace }),
        `${path} invalid targetSpaceId`,
      );
    }

    const docsAfter = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    expect(docsAfter).toBe(docsBefore);
  });

  test("pdf rejects invalid spaceId and documentId with 400 and zero writes", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-pdf-",
      inMemory: true,
    });
    const assetsBefore = (await instance.kernel.blob.listDocumentAssets(DEFAULT_WORKSPACE_ID)).length;
    const pdfBytes = buildMinimalPdfBytes("Boundary PDF");
    const pdfCopy = new Uint8Array(pdfBytes.byteLength);
    pdfCopy.set(pdfBytes);

    const badPdfSpace = new FormData();
    badPdfSpace.set("file", new File([pdfCopy], "doc.pdf", { type: "application/pdf" }));
    badPdfSpace.set("spaceId", "bad_space_id");
    await expectValidation400(
      await instance.app.request("/api/v1/pdf/upload", { method: "POST", body: badPdfSpace }),
      "pdf invalid spaceId",
    );

    const badPdfDoc = new FormData();
    badPdfDoc.set("file", new File([pdfCopy], "doc.pdf", { type: "application/pdf" }));
    badPdfDoc.set("spaceId", DEFAULT_SPACE_IDS.research);
    badPdfDoc.set("documentId", "bad_doc_id");
    await expectValidation400(
      await instance.app.request("/api/v1/pdf/upload", { method: "POST", body: badPdfDoc }),
      "pdf invalid documentId",
    );

    expect((await instance.kernel.blob.listDocumentAssets(DEFAULT_WORKSPACE_ID)).length).toBe(
      assetsBefore,
    );
  });

  test("docx, import-hub malformed multipart, and audio non-string File fields return 400 (never 500)", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-hardening-",
      inMemory: true,
    });

    // 1. POST /api/v1/documents/import-docx with File in tags or invalid conflictPolicy -> 400 VALIDATION_ERROR
    const badDocxTags = new FormData();
    badDocxTags.set("file", new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "doc.docx"));
    badDocxTags.set("tags", new File(["not-a-tag-string"], "tags.txt"));
    await expectValidation400(
      await instance.app.request("/api/v1/documents/import-docx", { method: "POST", body: badDocxTags }),
      "docx File tags",
    );

    const badDocxConflict = new FormData();
    badDocxConflict.set("file", new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "doc.docx"));
    badDocxConflict.set("conflictPolicy", "invalid_policy");
    await expectValidation400(
      await instance.app.request("/api/v1/documents/import-docx", { method: "POST", body: badDocxConflict }),
      "docx invalid conflictPolicy",
    );

    // 2. POST /api/v1/import/preview and /commit with malformed multipart body -> 400 VALIDATION_ERROR
    for (const path of ["/api/v1/import/preview", "/api/v1/import/commit"] as const) {
      await expectValidation400(
        await instance.app.request(path, {
          method: "POST",
          headers: { "content-type": "multipart/form-data; boundary=----broken" },
          body: "not-a-valid-multipart-payload",
        }),
        `${path} malformed multipart`,
      );
    }

    // 3. POST /api/v1/ingest/audio with File in mode or userNotesMarkdown -> 400 VALIDATION_ERROR
    const badAudioMode = new FormData();
    badAudioMode.set("file", new File([new Uint8Array([1, 2, 3])], "memo.webm", { type: "audio/webm" }));
    badAudioMode.set("mode", new File(["transcribe"], "mode.txt"));
    await expectValidation400(
      await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: badAudioMode }),
      "audio File mode",
    );

    const badAudioNotes = new FormData();
    badAudioNotes.set("file", new File([new Uint8Array([1, 2, 3])], "memo.webm", { type: "audio/webm" }));
    badAudioNotes.set("userNotesMarkdown", new File(["notes"], "notes.md"));
    await expectValidation400(
      await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: badAudioNotes }),
      "audio File userNotesMarkdown",
    );
  });

  test("audio-ingest treats whitespace-only fields as omitted and forwards userNotesMarkdown", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-multipart-audio-forward-",
      inMemory: true,
    });
    const captured: Record<string, unknown>[] = [];
    const spy = spyOn(instance.services.ingest, "transcribeAudioAndSave").mockImplementation(
      (_principal, input) => {
        captured.push({ ...input });
        return Promise.resolve({
          text: "Stubbed transcript",
          language: "en",
          durationSec: 1,
          attachmentId: asId(ID_PREFIXES.attachment, "att_audio_boundary"),
          assetId: asId(ID_PREFIXES.documentAsset, "das_audio_boundary"),
          mode: input.mode ?? "raw_only",
        });
      },
    );
    try {
      const fd = new FormData();
      fd.set("file", new File([new Uint8Array([1, 2, 3])], "memo.webm", { type: "audio/webm" }));
      fd.set("mode", "   ");
      fd.set("spaceId", "   ");
      fd.set("title", "   ");
      fd.set("userNotesMarkdown", "Keep this user note");
      const res = await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: fd });
      expect(res.status).toBe(201);
      expect(captured).toHaveLength(1);
      const call = captured[0]!;
      expect(call.mode).toBe("raw_only");
      expect(call).not.toHaveProperty("spaceId");
      expect(call).not.toHaveProperty("title");
      expect(call.userNotesMarkdown).toBe("Keep this user note");
    } finally {
      spy.mockRestore();
    }
  });

  test("document-transfer forwards multipart/JSON import options and serves docx/markdown exports", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-doc-transfer-",
      inMemory: true,
    });
    const { bytes: docxBytes } = await buildDocxBytesFromMarkdown({
      title: "Transfer Fixture",
      markdown: "# Transfer Fixture\n\nBody paragraph.\n",
    });
    const origImport = instance.services.importHub.importSingleDocx.bind(
      instance.services.importHub,
    );
    const capturedPayloads: Array<Record<string, unknown>> = [];
    const spy = spyOn(instance.services.importHub, "importSingleDocx").mockImplementation(
      async (principal, options, ctx) => {
        capturedPayloads.push({ ...options });
        return origImport(principal, options, ctx);
      },
    );
    try {
      const fd = new FormData();
      fd.set("file", new File([new Uint8Array(docxBytes)], "fixture.docx", { type: DOCX_MIME_TYPE }));
      fd.set("spaceId", DEFAULT_SPACE_IDS.research);
      fd.set("title", "Multipart Title");
      fd.set("tags", "alpha, beta");
      fd.set("conflictPolicy", "rename");
      const multipartRes = await instance.app.request("/api/v1/documents/import-docx", {
        method: "POST",
        body: fd,
      });
      expect(multipartRes.status).toBe(201);
      const multipartJson = (await multipartRes.json()) as {
        readonly document: { readonly id: string; readonly spaceId: string; readonly title: string; readonly tags: readonly string[] };
      };
      expect(multipartJson.document.spaceId).toBe(DEFAULT_SPACE_IDS.research);
      expect(multipartJson.document.title).toBe("Multipart Title");
      expect(multipartJson.document.tags).toEqual(["alpha", "beta"]);
      expect(capturedPayloads[0]).toMatchObject({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Multipart Title",
        tags: ["alpha", "beta"],
        conflictPolicy: "rename",
      });

      const jsonRes = await instance.app.request("/api/v1/documents/import-docx", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.projects,
          title: "JSON Title",
          tags: [],
          conflictPolicy: "rename",
          contentBase64: Buffer.from(docxBytes).toString("base64"),
        }),
      });
      expect(jsonRes.status).toBe(201);
      const jsonBody = (await jsonRes.json()) as {
        readonly document: { readonly spaceId: string; readonly title: string; readonly tags: readonly string[] };
      };
      expect(jsonBody.document.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
      expect(jsonBody.document.title).toBe("JSON Title");
      expect(capturedPayloads[1]?.filename).toBe("document.docx");
      expect(capturedPayloads[1]?.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
      expect(capturedPayloads[1]?.title).toBe("JSON Title");
      expect(capturedPayloads[1]).not.toHaveProperty("tags");
      expect(capturedPayloads[1]?.conflictPolicy).toBe("rename");

      const docxExportRes = await instance.app.request(
        `/api/v1/documents/${multipartJson.document.id}/export?format=docx`,
      );
      expect(docxExportRes.status).toBe(200);
      expect(docxExportRes.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
      const exportedBytes = new Uint8Array(await docxExportRes.arrayBuffer());
      expect(exportedBytes[0]).toBe(0x50);
      expect(exportedBytes[1]).toBe(0x4b);

      const mdExportRes = await instance.app.request(
        `/api/v1/documents/${multipartJson.document.id}/export?format=markdown`,
      );
      expect(mdExportRes.status).toBe(200);
      expect(mdExportRes.headers.get("content-type")).toContain("text/markdown");
      expect(await mdExportRes.text()).toContain("Multipart Title");
    } finally {
      spy.mockRestore();
    }
  });
});
