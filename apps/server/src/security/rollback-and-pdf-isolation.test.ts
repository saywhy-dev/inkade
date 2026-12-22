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
});
