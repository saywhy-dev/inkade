import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { asSpaceId, asWorkspaceId, type DocumentAsset } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { rollbackCreatedSpacesInTx } from "../services/audit-rollback/space-entries.ts";
import {
  buildMinimalPdfBytes,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../test/harness.ts";

registerAutoCleanup();

describe("Security: Audit rollback scope & orphan/trashed resource fail-closed isolation", () => {
  test("batchRollback enforces space delete scope & denyHardDelete fail-closed", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-rollback-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const notionZip = zipSync({
      "RestrictedFolder/Tracker.csv": new TextEncoder().encode("Name,Owner\nItem1,Euan\n"),
      "RestrictedFolder/Note.md": new TextEncoder().encode("# Imported Note\nContent."),
    });
    const committed = await adminSdk.importHub.commit({
      format: "notion",
      filename: "import.zip",
      payloadBase64: Buffer.from(notionZip).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });

    expect(committed.createdSpaceIds.length).toBeGreaterThanOrEqual(1);
    const createdSpaceId = committed.createdSpaceIds[0]!;

    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "rollback-read",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "rollback-write-no-admin",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: wrongSpaceAdminToken } = await adminSdk.tokens.create({
      name: "rollback-wrong-space-admin",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: denyHardDeleteAdminToken } = await adminSdk.tokens.create({
      name: "rollback-admin-deny-hard-delete",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    for (const [token, status, code] of [
      [readToken, 403, "FORBIDDEN"],
      [writeToken, 403, "FORBIDDEN"],
      [wrongSpaceAdminToken, 404, "NOT_FOUND"],
      [denyHardDeleteAdminToken, 403, "HARD_DELETE_BLOCKED"],
    ] as const) {
      const sdk = createInkadeClient({ baseUrl, token });
      await expectInkadeError(sdk.auditLogs.rollbackBatch(committed.batchId, { force: true }), {
        status,
        code,
      });
    }

    // Space and schema remain completely intact after rejected rollbacks
    const spaceStillExists = await adminSdk.spaces.get(createdSpaceId);
    expect(spaceStillExists.id).toBe(createdSpaceId);

    // Direct call to rollbackCreatedSpacesInTx also fails closed for non-admin principals
    const batchEntries = await instance.kernel.syncAudit.listAuditLogsByBatch(
      asWorkspaceId("ws_default"),
      committed.batchId,
    );
    const spaceEntries = batchEntries.filter(
      (e) => e.action === "import.space.create" || e.action === "import.schema.update",
    );
    const nonAdminPrincipal = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      { tokenId: "tok_test", tokenName: "non-admin" },
    );

    await expectInkadeError(
      instance.kernel.tx.runInTx(() =>
        rollbackCreatedSpacesInTx(
          {
            kernel: instance.kernel,
            auditService: instance.services.audit,
            documentService: instance.services.document,
            outlineService: instance.services.outline,
            sseHub: instance.sseHub,
          },
          nonAdminPrincipal,
          undefined,
          { action: "audit.batch_rollback", resource: `audit_batch:${committed.batchId}`, entries: spaceEntries },
        ),
      ),
      { status: 403, code: "FORBIDDEN" },
    );

    // Workspace admin with explicit purgeCreated: true hard-purges created docs and deletes the empty space.
    // First confirm read-only preview classifies the created items safely.
    const preview = await adminSdk.auditLogs.previewBatchRollback(committed.batchId);
    expect(preview.batchId).toBe(committed.batchId);
    expect(preview.hasCreatedDocuments).toBe(true);
    expect(preview.createdDocumentCompensation).toBe("move_to_trash");

    const ownerRolled = await adminSdk.auditLogs.rollbackBatch(committed.batchId, {
      force: true,
      purgeCreated: true,
    });
    expect(ownerRolled.deletedSpaceIds).toContain(createdSpaceId);
  });

  test("PdfService fails closed when companionDocumentId is null or trashed", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-pdf-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const pdfBytes = buildMinimalPdfBytes("Confidential Orphan PDF");
    const adminPrincipal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const orphanAttachment = await instance.services.attachment.uploadAttachment(adminPrincipal, {
      bindTarget: undefined,
      filename: "orphan-secret.pdf",
      mimeType: "application/pdf",
      bytes: pdfBytes,
    });
    const orphanAsset = await instance.kernel.blob.createDocumentAsset(
      asWorkspaceId("ws_default"),
      {
        attachmentId: orphanAttachment.attachment.id,
        companionDocumentId: null,
        assetKind: "pdf",
        pageCount: 1,
        annotations: [
          {
            id: "ann_existing",
            page: 1,
            rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
            quote: "Secret quote",
            color: "amber",
            noteNodeId: null,
            noteDocumentId: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        extractedPages: [{ page: 1, text: "Confidential Orphan PDF" }],
      },
    );

    const researchUpload = await adminSdk.pdf.upload({
      file: new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }),
      filename: "trashed-doc.pdf",
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    await adminSdk.documents.trash(researchUpload.document.id);

    const { rawToken: scopedWriteToken } = await adminSdk.tokens.create({
      name: "pdf-scoped-write",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: scopedWriteToken });

    const listRes = await fetch(`${baseUrl}/api/v1/pdf-assets`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(listRes.status).toBe(200);
    const listedByScoped = ((await listRes.json()) as { assets: DocumentAsset[] }).assets;
    expect(listedByScoped.some((a) => a.id === orphanAsset.id)).toBe(false);
    expect(listedByScoped.some((a) => a.id === researchUpload.asset.id)).toBe(false);

    const getOrphanRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(getOrphanRes.status).toBe(403);
    const dlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}/file`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(dlRes.status).toBe(403);

    await expectInkadeError(
      scopedSdk.pdf.createAnnotation(orphanAsset.id, {
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
        quote: "Injected annotation",
        createCompanionNode: false,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      scopedSdk.pdf.updateAnnotation(orphanAsset.id, "ann_existing", { color: "blue" }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(scopedSdk.pdf.deleteAnnotation(orphanAsset.id, "ann_existing"), {
      status: 403,
      code: "FORBIDDEN",
    });
    await expectInkadeError(scopedSdk.pdf.distillPage(orphanAsset.id, { page: 1 }), {
      status: 403,
      code: "FORBIDDEN",
    });

    const getTrashedRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${researchUpload.asset.id}`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(getTrashedRes.status).toBe(404);
    const trashedDlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${researchUpload.asset.id}/file`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(trashedDlRes.status).toBe(404);

    // Workspace admin retains access to orphan PDF assets
    const adminListRes = await fetch(`${baseUrl}/api/v1/pdf-assets`);
    expect(adminListRes.status).toBe(200);
    const adminListed = ((await adminListRes.json()) as { assets: DocumentAsset[] }).assets;
    expect(adminListed.some((a) => a.id === orphanAsset.id)).toBe(true);
    expect(adminListed.some((a) => a.id === researchUpload.asset.id)).toBe(false);
    const adminAssetRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}`);
    expect(adminAssetRes.status).toBe(200);
    const adminDlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}/file`);
    expect(adminDlRes.status).toBe(200);
  });

  test("Attachment metadata & download fail-closed for scoped tokens when parent document is trashed", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-trashed-att-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const researchDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Temp Research Doc",
      contentMarkdown: "body",
    });
    const trashedAtt = await adminSdk.attachments.upload({
      documentId: researchDoc.id,
      filename: "trashed-doc-att.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("trashed doc payload"),
    });
    await adminSdk.documents.trash(researchDoc.id);

    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "read-research-trashed-att",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "write-research-trashed-att",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    for (const tok of [readToken, writeToken]) {
      const metaRes = await fetch(`${baseUrl}/api/v1/attachments/${trashedAtt.attachment.id}`, {
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(metaRes.status).toBe(404);

      const dlRes = await fetch(
        `${baseUrl}/api/v1/attachments/${trashedAtt.attachment.id}/download`,
        { headers: { authorization: `Bearer ${tok}` } },
      );
      expect(dlRes.status).toBe(404);
    }

    const adminTrashedDl = await fetch(
      `${baseUrl}/api/v1/attachments/${trashedAtt.attachment.id}/download`,
    );
    expect(adminTrashedDl.status).toBe(200);
  });

  test("POST /api/v1/pdf/upload honors multipart and JSON optional metadata, filename/title fallbacks, and tags", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pdf-route-meta-", inMemory: true });
    const adminSdk = createInkadeClient({ baseUrl });
    const pdfBytes = buildMinimalPdfBytes("Metadata PDF");

    // 1. Multipart upload with explicit spaceId, title, and tags.
    const fdWithSpace = new FormData();
    fdWithSpace.append("file", new File([new Uint8Array(pdfBytes)], "explicit.pdf", { type: "application/pdf" }));
    fdWithSpace.append("spaceId", DEFAULT_SPACE_IDS.projects);
    fdWithSpace.append("title", "Multipart Explicit Title");
    fdWithSpace.append("tags", JSON.stringify(["paper", "ml"]));
    const mpSpaceRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      body: fdWithSpace,
    });
    expect(mpSpaceRes.status).toBe(201);
    const mpSpaceJson = (await mpSpaceRes.json()) as {
      document: { id: string; spaceId: string; title: string; tags: string[] };
      asset: { filename: string | null };
    };
    expect(mpSpaceJson.document.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
    expect(mpSpaceJson.document.title).toBe("Multipart Explicit Title");
    expect(mpSpaceJson.document.tags).toEqual(["pdf", "paper", "ml"]);

    // 2. Multipart upload with explicit documentId attaches PDF to existing companion document.
    const companionMp = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Multipart Companion Target",
      contentMarkdown: "existing",
    });
    const fdWithDoc = new FormData();
    fdWithDoc.append("file", new File([new Uint8Array(pdfBytes)], "attached.pdf", { type: "application/pdf" }));
    fdWithDoc.append("documentId", companionMp.id);
    const mpDocRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      body: fdWithDoc,
    });
    expect(mpDocRes.status).toBe(201);
    const mpDocJson = (await mpDocRes.json()) as {
      document: { id: string };
      asset: { companionDocumentId: string | null };
    };
    expect(mpDocJson.document.id).toBe(companionMp.id);
    expect(mpDocJson.asset.companionDocumentId).toBe(companionMp.id);

    // 3. JSON upload with explicit filename, spaceId, title, and tags.
    const jsonFullRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "json-explicit.pdf",
        spaceId: DEFAULT_SPACE_IDS.projects,
        title: "JSON Explicit Title",
        tags: ["json-tag"],
        contentBase64: Buffer.from(pdfBytes).toString("base64"),
      }),
    });
    expect(jsonFullRes.status).toBe(201);
    const jsonFullBody = (await jsonFullRes.json()) as {
      document: { spaceId: string; title: string; tags: string[] };
      asset: { filename: string | null };
    };
    expect(jsonFullBody.asset.filename).toBe("json-explicit.pdf");
    expect(jsonFullBody.document.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
    expect(jsonFullBody.document.title).toBe("JSON Explicit Title");
    expect(jsonFullBody.document.tags).toEqual(["pdf", "json-tag"]);

    // 4. JSON upload with empty filename, whitespace-only title, empty tags, and explicit documentId.
    const companionJson = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "JSON Companion Target",
      contentMarkdown: "existing json",
    });
    const jsonFallbackRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "",
        title: "   ",
        tags: [],
        documentId: companionJson.id,
        contentBase64: Buffer.from(pdfBytes).toString("base64"),
      }),
    });
    expect(jsonFallbackRes.status).toBe(201);
    const jsonFallbackBody = (await jsonFallbackRes.json()) as {
      document: { id: string; title: string; tags: string[] };
      asset: { filename: string | null };
    };
    expect(jsonFallbackBody.asset.filename).toBe("document.pdf");
    expect(jsonFallbackBody.document.id).toBe(companionJson.id);
    expect(jsonFallbackBody.document.title).toBe("JSON Companion Target");
    expect(jsonFallbackBody.document.tags).toEqual([]);

    // 5. JSON upload with omitted filename and title defaults filename to "document.pdf" and creates a new doc.
    const jsonMinimalRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contentBase64: Buffer.from(pdfBytes).toString("base64"),
      }),
    });
    expect(jsonMinimalRes.status).toBe(201);
    const jsonMinimalBody = (await jsonMinimalRes.json()) as {
      document: { id: string; title: string };
      asset: { filename: string | null };
    };
    expect(jsonMinimalBody.asset.filename).toBe("document.pdf");
    expect(jsonMinimalBody.document.title.length).toBeGreaterThan(0);
  });
});
