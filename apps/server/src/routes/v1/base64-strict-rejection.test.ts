import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { createClientDeterministicId, ID_PREFIXES } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  buildMinimalPdfBytes,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

const INVALID_BASE64_INPUTS: readonly { readonly label: string; readonly value: string }[] = [
  { label: "punctuation garbage", value: "!!!not-base64!!!" },
  { label: "URL-safe alphabet chars", value: "ab-_" },
  { label: "length not divisible by 4", value: "YQ=" },
  { label: "three unpadded chars", value: "ABC" },
  { label: "interior padding char", value: "A=BC" },
  { label: "excessive padding (3)", value: "Y===" },
  { label: "excessive padding (4)", value: "====" },
  { label: "non-canonical 2-pad low bits", value: "YR==" },
  { label: "non-canonical 1-pad low bits", value: "YQd=" },
  { label: "control character", value: "YQ\u0007==" },
  { label: "vertical tab whitespace", value: "YQ\v==" },
  { label: "form feed whitespace", value: "YQ\f==" },
  { label: "non-ASCII unicode char", value: "YQ==界" },
  { label: "non-breaking space", value: "YQ==\u00a0" },
  { label: "empty payload after data URI", value: "data:image/png;base64," },
  { label: "whitespace-only payload after data URI", value: "data:image/png;base64, \r\n\t " },
  { label: "data URI missing MIME type", value: "data:;base64,YQ==" },
  { label: "data URI without ;base64", value: "data:text/plain,YQ==" },
  { label: "data URI with non-base64 encoding token", value: "data:text/plain;utf8,YQ==" },
  { label: "data URI with trailing param after base64", value: "data:image/png;base64;extra=1,YQ==" },
  { label: "data URI missing comma", value: "data:image/png;base64YQ==" },
  { label: "bare comma prefix", value: ",YQ==" },
  { label: "bare comma garbage prefix", value: "not-a-data-uri,YQ==" },
  { label: "double comma inside payload", value: "data:text/plain;base64,YQ==,YQ==" },
];

function listFilesRecursively(dir: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursively(full));
    else out.push(full);
  }
  return out;
}

function makeMarkdownZipBytes(title: string, body: string): Uint8Array {
  return zipSync({
    "note.md": new TextEncoder().encode(`---\ntitle: ${title}\nkind: article\n---\n\n${body}\n`),
  });
}

function makeDocxStubZipBytes(): Uint8Array {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Hello strict base64</w:t></w:r></w:p></w:body>
</w:document>`;
  return zipSync({
    "word/document.xml": new TextEncoder().encode(xml),
  });
}

function wrapBase64WithWhitespace(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i += 16) {
    lines.push(raw.slice(i, i + 16));
  }
  return `  \t${lines.join("\r\n ")}\n`;
}

describe("strict RFC 4648 Base64 validation across all REST write entrypoints", () => {
  test("rejects every malformed Base64 form on attachment, PDF, DOCX, audio, and import routes with zero DB/disk writes", async () => {
    const { instance, dataDir } = await createTestApp({
      prefix: "inkade-strict-b64-reject-",
    });
    const attachmentsDir = join(dataDir, "blobs", "attachments");
    const docsBefore = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    const attachmentsBefore = (await instance.kernel.blob.listAttachments(DEFAULT_WORKSPACE_ID)).length;
    const pdfAssetsBefore = (await instance.kernel.blob.listDocumentAssets(DEFAULT_WORKSPACE_ID)).length;
    const filesBefore = listFilesRecursively(attachmentsDir);

    const endpoints: readonly {
      readonly name: string;
      readonly path: string;
      readonly body: (raw: string) => Record<string, unknown>;
    }[] = [
      {
        name: "attachments",
        path: "/api/v1/attachments",
        body: (raw) => ({
          filename: "bad.bin",
          mimeType: "application/octet-stream",
          contentBase64: raw,
        }),
      },
      {
        name: "pdf",
        path: "/api/v1/pdf/upload",
        body: (raw) => ({
          filename: "bad.pdf",
          spaceId: DEFAULT_SPACE_IDS.research,
          contentBase64: raw,
        }),
      },
      {
        name: "import-docx",
        path: "/api/v1/documents/import-docx",
        body: (raw) => ({
          filename: "bad.docx",
          spaceId: DEFAULT_SPACE_IDS.research,
          contentBase64: raw,
        }),
      },
      {
        name: "ingest-audio",
        path: "/api/v1/ingest/audio",
        body: (raw) => ({
          filename: "bad.webm",
          mimeType: "audio/webm",
          spaceId: DEFAULT_SPACE_IDS.research,
          contentBase64: raw,
        }),
      },
      {
        name: "import-preview",
        path: "/api/v1/import/preview",
        body: (raw) => ({
          format: "obsidian",
          filename: "bad.zip",
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          payloadBase64: raw,
        }),
      },
      {
        name: "import-commit",
        path: "/api/v1/import/commit",
        body: (raw) => ({
          format: "obsidian",
          filename: "bad.zip",
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          payloadBase64: raw,
        }),
      },
    ];

    for (const endpoint of endpoints) {
      for (const sample of INVALID_BASE64_INPUTS) {
        const res = await instance.app.request(endpoint.path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(endpoint.body(sample.value)),
        });
        expect(res.status, `${endpoint.name} should reject ${sample.label}`).toBe(400);
        const json = (await res.json()) as { error?: { code?: string } };
        expect(json.error?.code, `${endpoint.name} code for ${sample.label}`).toBe("VALIDATION_ERROR");
      }
    }

    const docsAfter = (
      await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    const attachmentsAfter = (await instance.kernel.blob.listAttachments(DEFAULT_WORKSPACE_ID)).length;
    const pdfAssetsAfter = (await instance.kernel.blob.listDocumentAssets(DEFAULT_WORKSPACE_ID)).length;
    const filesAfter = listFilesRecursively(attachmentsDir);

    expect(docsAfter).toBe(docsBefore);
    expect(attachmentsAfter).toBe(attachmentsBefore);
    expect(pdfAssetsAfter).toBe(pdfAssetsBefore);
    expect(filesAfter).toEqual(filesBefore);
  });

  test("round-trips valid binary 0x00..0xFF, whitespace-wrapped Base64, and valid data URIs byte-for-byte", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-strict-b64-valid-",
      inMemory: true,
    });
    const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);

    const wrappedRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "all-bytes.bin",
        mimeType: "application/octet-stream",
        contentBase64: wrapBase64WithWhitespace(allBytes),
      }),
    });
    expect(wrappedRes.status).toBe(201);
    const wrappedBody = (await wrappedRes.json()) as { attachment: { id: string } };
    const dl1 = await instance.app.request(`/api/v1/attachments/${wrappedBody.attachment.id}/download`);
    expect(dl1.status).toBe(200);
    expect(new Uint8Array(await dl1.arrayBuffer())).toEqual(allBytes);

    const dataUriRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "data-uri.bin",
        mimeType: "application/octet-stream",
        contentBase64: `data:application/octet-stream;charset=binary;base64,${Buffer.from(allBytes).toString("base64")}`,
      }),
    });
    expect(dataUriRes.status).toBe(201);
    const dataUriBody = (await dataUriRes.json()) as { attachment: { id: string } };
    const dl2 = await instance.app.request(`/api/v1/attachments/${dataUriBody.attachment.id}/download`);
    expect(dl2.status).toBe(200);
    expect(new Uint8Array(await dl2.arrayBuffer())).toEqual(allBytes);

    const pdfBytes = buildMinimalPdfBytes("Strict PDF");
    const pdfRes = await instance.app.request("/api/v1/pdf/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "valid.pdf",
        spaceId: DEFAULT_SPACE_IDS.research,
        contentBase64: `data:application/pdf;base64,${wrapBase64WithWhitespace(pdfBytes)}`,
      }),
    });
    expect(pdfRes.status).toBe(201);

    const docxBytes = makeDocxStubZipBytes();
    const docxRes = await instance.app.request("/api/v1/documents/import-docx", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "valid.docx",
        spaceId: DEFAULT_SPACE_IDS.research,
        contentBase64: Buffer.from(docxBytes).toString("base64"),
      }),
    });
    expect(docxRes.status).toBe(201);

    const zipBytes = makeMarkdownZipBytes("Valid Zip Doc", "Body content");
    const importPreviewRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "valid.zip",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        payloadBase64: `data:application/zip;base64,${wrapBase64WithWhitespace(zipBytes)}`,
      }),
    });
    expect(importPreviewRes.status).toBe(200);

    const importCommitRes = await instance.app.request("/api/v1/import/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "valid.zip",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        payloadBase64: `data:application/zip;base64,${wrapBase64WithWhitespace(zipBytes)}`,
      }),
    });
    expect(importCommitRes.status).toBe(201);
  });

  test("validates JSON extractedText, invalid role, and multipart empty id/sha256 on attachment uploads", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-att-route-branches-",
      inMemory: true,
    });

    const withTextRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "note.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("hello").toString("base64"),
        extractedText: "hello extracted",
      }),
    });
    expect(withTextRes.status).toBe(201);
    const withTextJson = (await withTextRes.json()) as {
      attachment: { extractedText?: string | null };
    };
    expect(withTextJson.attachment.extractedText).toBe("hello extracted");

    const badRoleRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "bad-role.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("hello").toString("base64"),
        role: "not-a-valid-role",
      }),
    });
    expect(badRoleRes.status).toBe(400);

    const fd = new FormData();
    fd.append("file", new File(["abc"], "multi.txt", { type: "text/plain" }));
    fd.append("id", "   ");
    fd.append("sha256", "   ");
    const multiRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      body: fd,
    });
    expect(multiRes.status).toBe(201);

    const fdBadSha = new FormData();
    fdBadSha.append("file", new File(["abc"], "badsha.txt", { type: "text/plain" }));
    fdBadSha.append("sha256", "0".repeat(64));
    const badShaRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      body: fdBadSha,
    });
    expect(badShaRes.status).toBe(400);

    // Valid JSON upload with explicit id, sha256, entityType/entityId binding, and documentId fallback
    const doc = await instance.services.document.createDocument(
      makeOwnerPrincipal(),
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Bind Target", contentMarkdown: "body" },
    );
    const payload = Buffer.from("bound-bytes");
    const explicitId = createClientDeterministicId(ID_PREFIXES.attachment);
    const explicitSha = createHash("sha256").update(payload).digest("hex");
    const boundRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: explicitId,
        sha256: explicitSha,
        filename: "bound.bin",
        mimeType: "application/octet-stream",
        contentBase64: payload.toString("base64"),
        entityType: "document",
        entityId: doc.id,
        role: "inline",
      }),
    });
    expect(boundRes.status).toBe(201);
    const boundJson = (await boundRes.json()) as {
      attachment: { id: string; sha256: string };
      binding?: { entityType: string; entityId: string; role: string };
    };
    expect(boundJson.attachment.id).toBe(explicitId);
    expect(boundJson.attachment.sha256).toBe(explicitSha);
    expect(boundJson.binding).toMatchObject({ entityType: "document", entityId: doc.id, role: "inline" });

    // Unpaired JSON entityType without entityId rejects with 400 VALIDATION_ERROR
    const unpairedJsonRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "unpaired.bin",
        mimeType: "application/octet-stream",
        contentBase64: payload.toString("base64"),
        entityType: "document",
      }),
    });
    expect(unpairedJsonRes.status).toBe(400);

    // JSON documentId-only binding works without entityType/entityId
    const docOnlyRes = await instance.app.request("/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "doc-only.bin",
        mimeType: "application/octet-stream",
        contentBase64: payload.toString("base64"),
        documentId: doc.id,
      }),
    });
    expect(docOnlyRes.status).toBe(201);
    const docOnlyJson = (await docOnlyRes.json()) as {
      binding?: { entityType: string; entityId: string; role: string };
    };
    expect(docOnlyJson.binding).toMatchObject({ entityType: "document", entityId: doc.id, role: "inline" });
  });
});
