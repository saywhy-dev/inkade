import { existsSync } from "node:fs";
import { describe, expect, spyOn, test } from "bun:test";
import { zipSync } from "fflate";
import { asSpaceId, IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

function makeZipFile(files: Record<string, string>, name = "bundle.zip"): File {
  const bytes = zipSync(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, encoder.encode(v)])),
  );
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type: "application/zip" });
}

describe("import-hub routes", () => {
  test("validates JSON normalization and non-object payloads on preview and commit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-import-hub-json-",
      inMemory: true,
    });

    const badArray = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ format: "obsidian", payloadText: "# hi" }]),
    });
    expect(badArray.status).toBe(400);

    const badPrimitive = await instance.app.request("/api/v1/import/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("invalid"),
    });
    expect(badPrimitive.status).toBe(400);

    const sourceTypeAlias = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sourceType: "obsidian",
        filename: "alias.md",
        payloadText: "---\ntitle: Alias Preview\nkind: article\n---\n\nbody\n",
      }),
    });
    expect(sourceTypeAlias.status).toBe(200);
    const aliasJson = (await sourceTypeAlias.json()) as {
      readonly format: string;
      readonly documentsToCreate: number;
    };
    expect(aliasJson.format).toBe("obsidian");
    expect(aliasJson.documentsToCreate).toBe(1);

    const nullBody = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "null",
    });
    expect(nullBody.status).toBe(400);
  });

  test("handles multipart validation, file/payloadText modes, conflictPolicy, targetSpaceId, and defaultTags", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-import-hub-multipart-",
      inMemory: true,
    });
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const invalidFormat = new FormData();
    invalidFormat.set("format", "unknown-format");
    invalidFormat.set("payloadText", "# hello");
    const badFormatRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: invalidFormat,
    });
    expect(badFormatRes.status).toBe(400);

    const missingPayload = new FormData();
    missingPayload.set("format", "obsidian");
    const missingRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: missingPayload,
    });
    expect(missingRes.status).toBe(400);

    const textForm = new FormData();
    textForm.set("sourceType", "obsidian");
    textForm.set("payloadText", "---\ntitle: Text Multipart\nkind: article\n---\n\ncontent\n");
    textForm.set("targetSpaceId", spaceId);
    textForm.set("conflictPolicy", "skip");
    textForm.set("defaultTags", "mp-tag");
    const textPreviewRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: textForm,
    });
    expect(textPreviewRes.status).toBe(200);
    const textPreview = (await textPreviewRes.json()) as {
      readonly targetSpaceId: string;
      readonly conflictPolicy: string;
      readonly items: readonly { readonly tags: readonly string[] }[];
    };
    expect(textPreview.targetSpaceId).toBe(spaceId);
    expect(textPreview.conflictPolicy).toBe("skip");
    expect(textPreview.items[0]?.tags).toContain("mp-tag");

    const fileForm = new FormData();
    fileForm.set("format", "obsidian");
    fileForm.set("conflictPolicy", "rename");
    fileForm.set(
      "file",
      makeZipFile({ "note.md": "---\ntitle: File Multipart\nkind: article\n---\n\nbody\n" }),
    );
    const commitRes = await instance.app.request("/api/v1/import/commit", {
      method: "POST",
      body: fileForm,
    });
    expect(commitRes.status).toBe(201);
    const committed = (await commitRes.json()) as { readonly createdDocumentIds: readonly string[] };
    expect(committed.createdDocumentIds).toHaveLength(1);

    const oversize = new Uint8Array(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES + 1);
    const oversizeForm = new FormData();
    oversizeForm.set("format", "obsidian");
    oversizeForm.set("file", new File([oversize], "huge.zip", { type: "application/zip" }));
    const oversizeRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: oversizeForm,
    });
    expect(oversizeRes.status).toBe(400);

    // Non-string File entries for targetSpaceId/conflictPolicy must reject with 400 VALIDATION_ERROR
    const fileSpaceForm = new FormData();
    fileSpaceForm.set("format", "obsidian");
    fileSpaceForm.set("payloadText", "---\ntitle: File Space\nkind: article\n---\n\nbody\n");
    fileSpaceForm.set("targetSpaceId", new File(["spc_x"], "space.txt", { type: "text/plain" }));
    const fileSpaceRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: fileSpaceForm,
    });
    expect(fileSpaceRes.status).toBe(400);
    expect(((await fileSpaceRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const filePolicyForm = new FormData();
    filePolicyForm.set("format", "obsidian");
    filePolicyForm.set("payloadText", "---\ntitle: File Policy\nkind: article\n---\n\nbody\n");
    filePolicyForm.set("conflictPolicy", new File(["skip"], "policy.txt", { type: "text/plain" }));
    const filePolicyRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: filePolicyForm,
    });
    expect(filePolicyRes.status).toBe(400);
    expect(((await filePolicyRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    // Invalid conflictPolicy string and targetSpaceId string reject with 400 VALIDATION_ERROR (never 500)
    const badPolicyForm = new FormData();
    badPolicyForm.set("format", "obsidian");
    badPolicyForm.set("payloadText", "---\ntitle: Bad Policy\nkind: article\n---\n\nbody\n");
    badPolicyForm.set("conflictPolicy", "invalid_policy");
    const badPolicyRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: badPolicyForm,
    });
    expect(badPolicyRes.status).toBe(400);
    expect(((await badPolicyRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const badSpaceForm = new FormData();
    badSpaceForm.set("format", "obsidian");
    badSpaceForm.set("payloadText", "---\ntitle: Bad Space\nkind: article\n---\n\nbody\n");
    badSpaceForm.set("targetSpaceId", "not_a_space_id");
    const badSpaceRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: badSpaceForm,
    });
    expect(badSpaceRes.status).toBe(400);
    expect(((await badSpaceRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    // Omitted or whitespace-only optional fields default cleanly without failing validation
    const defaultPolicyForm = new FormData();
    defaultPolicyForm.set("format", "obsidian");
    defaultPolicyForm.set("payloadText", "---\ntitle: Default Policy\nkind: article\n---\n\nbody\n");
    defaultPolicyForm.set("targetSpaceId", "   ");
    defaultPolicyForm.set("conflictPolicy", "   ");
    const defaultPolicyRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: defaultPolicyForm,
    });
    expect(defaultPolicyRes.status).toBe(200);
    expect(((await defaultPolicyRes.json()) as { conflictPolicy?: string }).conflictPolicy).toBe(
      "rename",
    );

    // Multipart file upload forwards the original filename into the import pipeline
    const docxForm = new FormData();
    docxForm.set("format", "docx");
    docxForm.set(
      "file",
      makeZipFile(
        {
          "word/document.xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Quarterly Update</w:t></w:r></w:p></w:body></w:document>',
        },
        "quarterly-report.docx",
      ),
    );
    const docxPreviewRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      body: docxForm,
    });
    expect(docxPreviewRes.status).toBe(200);
    const docxPreview = (await docxPreviewRes.json()) as {
      readonly items: readonly { readonly sourcePath: string }[];
    };
    expect(docxPreview.items[0]?.sourcePath).toBe("quarterly-report.docx");
  });

  test("streams octet-stream and multipart imports via payloadFilePath without base64 round-trips and cleans up temp files", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-import-hub-binary-",
      inMemory: true,
    });
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const zipBytes = zipSync({
      "binary-note.md": encoder.encode("---\ntitle: Binary Stream Note\nkind: article\n---\n\nbody\n"),
    });
    const seenInputs: Array<Record<string, unknown>> = [];
    const seenTempPaths: string[] = [];

    const origPreview = instance.services.importHub.previewImport.bind(instance.services.importHub);
    const previewSpy = spyOn(instance.services.importHub, "previewImport").mockImplementation(
      async (principal, input) => {
        seenInputs.push({ ...input });
        if (typeof input.payloadFilePath === "string") {
          seenTempPaths.push(input.payloadFilePath);
        }
        return origPreview(principal, input);
      },
    );
    try {
      // 1. application/octet-stream preview
      const octetRes = await instance.app.request("/api/v1/import/preview", {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-inkade-format": "obsidian",
          "x-inkade-filename": "vault.zip",
          "x-inkade-target-space-id": spaceId,
          "x-inkade-conflict-policy": "skip",
          "x-inkade-default-tags": "bin-tag",
        },
        body: zipBytes,
      });
      expect(octetRes.status).toBe(200);
      expect(seenInputs[0]?.payloadFilePath).toBeDefined();
      expect(seenInputs[0]?.payloadBase64).toBeUndefined();
      expect(seenTempPaths[0]).toBeDefined();
      expect(existsSync(seenTempPaths[0]!)).toBe(false);

      // 2. multipart/form-data preview passes payloadFilePath, never payloadBase64
      const mpForm = new FormData();
      mpForm.set("format", "obsidian");
      mpForm.set("file", makeZipFile({ "mp.md": "---\ntitle: MP\nkind: article\n---\n\nbody\n" }));
      const mpRes = await instance.app.request("/api/v1/import/preview", {
        method: "POST",
        body: mpForm,
      });
      expect(mpRes.status).toBe(200);
      expect(seenInputs[1]?.payloadFilePath).toBeDefined();
      expect(seenInputs[1]?.payloadBase64).toBeUndefined();
      expect(existsSync(seenTempPaths[1]!)).toBe(false);
    } finally {
      previewSpy.mockRestore();
    }

    // 3. application/octet-stream commit works end-to-end
    const commitRes = await instance.app.request("/api/v1/import/commit", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-format": "obsidian",
        "x-inkade-filename": "commit.zip",
      },
      body: zipBytes,
    });
    expect(commitRes.status).toBe(201);
    const committed = (await commitRes.json()) as { readonly createdDocumentIds: readonly string[] };
    expect(committed.createdDocumentIds).toHaveLength(1);

    // 4. Oversize application/octet-stream rejects with 400
    const oversizeRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES + 1),
        "x-inkade-format": "obsidian",
      },
      body: new Uint8Array(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES + 1),
    });
    expect(oversizeRes.status).toBe(400);

    // 5. JSON payloadBase64 remains compatible
    const jsonRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "legacy.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
      }),
    });
    expect(jsonRes.status).toBe(200);
  });
});
