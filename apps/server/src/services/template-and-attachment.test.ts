import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  createId,
  ID_PREFIXES,
  type PublishableInkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  createExecutionContext,
  type AuditSink,
} from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../test/harness.ts";
import { DocumentService } from "./document-service.ts";
import { OutlineService } from "./outline-service.ts";
import { TemplateService } from "./template-service.ts";

registerAutoCleanup();

describe("TemplateService & AttachmentService security, integrity & lifecycle invariants", () => {
  test("template-service: admin CRUD, non-admin 403, and applyTemplate({ dailyDate }) renders variables into daily outline", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-template-svc-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const nonAdminWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });

    // 1. Admin creates an outline template with built-in and custom variables
    const created = await instance.services.template.createTemplate(owner, {
      name: "Daily Standup Template",
      kind: "outline",
      contentMarkdown: [
        "- Standup for {{date}} ({{weekday}}) in {{space}}",
        "  - Focus: {{sprintGoal}}",
        "- Follow up on {{title}}",
      ].join("\n"),
    });
    expect(created.name).toBe("Daily Standup Template");
    expect(created.kind).toBe("outline");

    // Non-admin cannot create, update, or delete templates
    await expectInkadeError(
      instance.services.template.createTemplate(nonAdminWriter, {
        name: "Rogue Template",
        kind: "article",
        contentMarkdown: "# Rogue",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      instance.services.template.updateTemplate(nonAdminWriter, created.id, {
        name: "Tampered",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      instance.services.template.deleteTemplate(nonAdminWriter, created.id),
      { status: 403, code: "FORBIDDEN" },
    );

    // 2. Admin updates template
    const updated = await instance.services.template.updateTemplate(owner, created.id, {
      name: "Daily Standup V2",
    });
    expect(updated.name).toBe("Daily Standup V2");

    // 3. applyTemplate({ dailyDate }) populates daily outline nodes with rendered variables
    const applied = await instance.services.template.applyTemplate(nonAdminWriter, created.id, {
      dailyDate: "2026-12-20",
      variables: { sprintGoal: "Ship Wave 2" },
    });
    expect(applied.document.kind).toBe("outline");
    expect(applied.document.dailyDate).toBe("2026-12-20");
    expect(applied.document.spaceId).toBe(DEFAULT_SPACE_IDS.daily);
    expect(applied.nodes).toBeDefined();
    const nodeTexts = applied.nodes!.map((n) => n.contentMarkdown);
    expect(nodeTexts.some((t) => t.includes("2026-12-20") && t.includes("Sunday"))).toBe(true);
    expect(nodeTexts.some((t) => t.includes("Focus: Ship Wave 2"))).toBe(true);
    expect(nodeTexts.some((t) => t.includes("Daily · 2026-12-20"))).toBe(true);

    // 4. Admin deletes template -> subsequent applyTemplate fails 404 NOT_FOUND
    await instance.services.template.deleteTemplate(owner, created.id);
    await expectInkadeError(
      instance.services.template.applyTemplate(owner, created.id, {
        dailyDate: "2026-12-21",
      }),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("template-service: applyTemplate({ dailyDate, spaceId }) keeps the requested space/title, applies exactly one template, preserves create_from_template audit identity, and defers SSE + reindex until post-commit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-template-daily-post-commit-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    // A workspace default Daily template must NOT be stacked on top of an explicit template.
    await instance.services.template.createTemplate(owner, {
      name: "Workspace Daily Default",
      kind: "outline",
      isDefaultDaily: true,
      contentMarkdown: "- DEFAULT-DAILY-MARKER {{date}}",
    });
    const template = await instance.services.template.createTemplate(owner, {
      name: "Sprint Kickoff",
      kind: "outline",
      contentMarkdown: "- Kickoff {{title}}",
    });

    const published: PublishableInkadeEvent[] = [];
    const reindexed: string[] = [];
    const sseHub = {
      publish: (event: PublishableInkadeEvent): void => {
        published.push(event);
      },
    } as unknown as SseHub;
    const documentService = new DocumentService(instance.kernel, sseHub);
    const outlineService = new OutlineService(instance.kernel, sseHub, {
      auditService: instance.services.audit,
      onDocumentChanged: (_workspaceId, documentId) => reindexed.push(documentId),
    });
    const templateService = new TemplateService(
      instance.kernel,
      sseHub,
      documentService,
      outlineService,
      instance.services.audit,
    );

    const queue = createPostCommitQueue();
    const sink: AuditSink = { action: "create_from_template", reversible: false };
    const ctx = createExecutionContext({
      transport: "rest",
      commandTransport: "rest",
      auditSink: sink,
      postCommit: queue,
    });

    const applied = await templateService.applyTemplate(
      owner,
      template.id,
      { dailyDate: "2027-02-01", spaceId: DEFAULT_SPACE_IDS.research },
      ctx,
    );

    // Only target ids are stamped; the command keeps ownership of action/reversibility.
    expect(sink.action).toBe("create_from_template");
    expect(sink.reversible).toBe(false);
    expect(sink.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(sink.documentId).toBe(applied.document.id);
    expect(sink.resource).toBe(`document:${applied.document.id}`);

    expect(applied.document.kind).toBe("outline");
    expect(applied.document.dailyDate).toBe("2027-02-01");
    expect(applied.document.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(applied.document.title).toBe("Daily · 2027-02-01");
    const nodeTexts = (applied.nodes ?? []).map((node) => node.contentMarkdown);
    expect(nodeTexts.some((text) => text.includes("Kickoff Daily · 2027-02-01"))).toBe(true);
    expect(nodeTexts.some((text) => text.includes("DEFAULT-DAILY-MARKER"))).toBe(false);

    // Zero SSE and zero reindex while the transaction is still open.
    expect(published).toHaveLength(0);
    expect(reindexed).toHaveLength(0);

    await queue.flush({
      syncAudit: instance.kernel.syncAudit,
      publish: (event) => published.push(event),
      onDocumentChanged: (_workspaceId, documentId) => reindexed.push(documentId),
    });

    expect(published.some((event) => event.type === "entity.changed")).toBe(true);
    expect(reindexed).toContain(applied.document.id);
  });

  test("attachment-service: resolveSafeBlobPath blocks ../ traversal, tampered blob triggers SHA-256 INTERNAL_ERROR, cleanupOrphans reclaims bytes, and HTML/SVG downloads enforce sandbox CSP & safe Content-Disposition", async () => {
    const { baseUrl, dataDir, instance } = await startTestServer({
      prefix: "inkade-attachment-svc-",
      // No draft protection here: this test exercises the reclaim mechanics themselves.
      attachmentDraftLeaseTtlMs: 0,
    });
    const owner = makeOwnerPrincipal();

    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Integrity Doc",
      contentMarkdown: "# Attachments",
    });

    // 1. Storage key path traversal ("../") is blocked by resolveSafeBlobPath with VALIDATION_ERROR
    const traversalId = asAttachmentId(createId(ID_PREFIXES.attachment));
    await instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: traversalId,
      mimeType: "text/plain",
      byteSize: 4,
      sha256: "0".repeat(64),
      storageKey: "../../etc/passwd",
      filename: "passwd.txt",
    });
    await instance.services.attachment.bindToEntity(owner, traversalId, {
      entityType: "document",
      entityId: doc.id,
      role: "inline",
    });
    await expectInkadeError(instance.services.attachment.downloadAttachment(owner, traversalId), {
      status: 400,
      code: "VALIDATION_ERROR",
      messageIncludes: "Invalid attachment storage key",
    });

    // 2. Tampering with blob bytes on disk triggers SHA-256 verification INTERNAL_ERROR
    const cleanUpload = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "integrity.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("authentic-payload"),
    });
    expect(cleanUpload.createdStorageFile).toBe(true);
    const blobDiskPath = join(dataDir, "attachments", cleanUpload.attachment.storageKey);
    await writeFile(blobDiskPath, new TextEncoder().encode("TAMPERED-payload!"));

    await expectInkadeError(
      instance.services.attachment.downloadAttachment(owner, cleanUpload.attachment.id),
      { status: 500, code: "INTERNAL_ERROR", messageIncludes: "SHA-256" },
    );

    // 3. cleanupOrphans deletes unattached orphan blobs and frees exact byte count, leaving doc-bound attachments intact
    const orphanBytes = new TextEncoder().encode("orphan-attachment-payload-bytes");
    const orphanUpload = await instance.services.attachment.uploadAttachment(owner, {
      filename: "orphan.bin",
      mimeType: "application/octet-stream",
      bytes: orphanBytes,
    });
    const cleanupResult = await instance.services.attachment.cleanupOrphans(owner);
    expect(cleanupResult.deletedIds).toContain(orphanUpload.attachment.id);
    expect(cleanupResult.deletedCount).toBeGreaterThanOrEqual(1);
    expect(cleanupResult.freedBytes).toBeGreaterThanOrEqual(orphanBytes.byteLength);

    await expectInkadeError(
      instance.services.attachment.getAttachment(owner, orphanUpload.attachment.id),
      { status: 404, code: "NOT_FOUND" },
    );
    expect(
      await instance.services.attachment.getAttachment(owner, cleanUpload.attachment.id),
    ).toBeDefined();

    // 4. Downloading HTML and SVG attachments (including filename with quotes/CRLF) enforces attachment disposition, sandbox CSP & nosniff
    const htmlUpload = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: 'evil"\r\nX-Injected:1.html',
      mimeType: "text/html",
      bytes: new TextEncoder().encode("<html><body><script>alert(1)</script></body></html>"),
    });
    const svgUpload = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "vector.svg",
      mimeType: "image/svg+xml",
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    });

    const htmlRes = await fetch(`${baseUrl}/api/v1/attachments/${htmlUpload.attachment.id}/download`);
    expect(htmlRes.status).toBe(200);
    const htmlDisp = htmlRes.headers.get("content-disposition") ?? "";
    expect(htmlDisp.startsWith("attachment;")).toBe(true);
    expect(htmlDisp).not.toContain("\r");
    expect(htmlDisp).not.toContain("\n");
    expect(htmlRes.headers.get("x-injected")).toBeNull();
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(htmlRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    const svgRes = await fetch(`${baseUrl}/api/v1/attachments/${svgUpload.attachment.id}/download`);
    expect(svgRes.status).toBe(200);
    expect((svgRes.headers.get("content-disposition") ?? "").startsWith("attachment;")).toBe(true);
    expect(svgRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svgRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  test("attachment downloads force attachment disposition for spoofed MIME/extension and mismatched magic bytes, while valid PNG/PDF stay inline", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-attachment-spoof-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Spoof Attachment Doc",
      contentMarkdown: "# Attachments",
    });
    const htmlBytes = new TextEncoder().encode("<html><body><script>alert(1)</script></body></html>");
    const upload = (filename: string, mimeType: string, bytes: Uint8Array) =>
      instance.services.attachment.uploadAttachment(owner, {
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
        filename,
        mimeType,
        bytes,
      });
    const svgAsPng = await upload("evil.svg", "image/png", htmlBytes);
    const htmlAsPng = await upload("evil.html", "image/png", htmlBytes);
    const fakePng = await upload("fake.png", "image/png", htmlBytes);
    const txtAsPng = await upload("note.txt", "image/png", new TextEncoder().encode("plain text"));
    const realPng = await upload("ok.png", "image/png", TINY_PNG_BYTES);

    for (const att of [svgAsPng, htmlAsPng, fakePng, txtAsPng]) {
      const res = await fetch(`${baseUrl}/api/v1/attachments/${att.attachment.id}/download`);
      expect(res.status).toBe(200);
      expect((res.headers.get("content-disposition") ?? "").startsWith("attachment;")).toBe(true);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      await res.arrayBuffer();
    }
    const inlineOk = await fetch(`${baseUrl}/api/v1/attachments/${realPng.attachment.id}/download`);
    expect(inlineOk.status).toBe(200);
    expect((inlineOk.headers.get("content-disposition") ?? "").startsWith("inline;")).toBe(true);
    await inlineOk.arrayBuffer();
  });

  test("[P1-9 / Probe 7 REST] unbindFromEntity enforces attachment_meta write scope and unbind/cleanupOrphans purge att:* FTS entries", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-att-p1-9-",
      inMemory: true,
      attachmentDraftLeaseTtlMs: 0,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment FTS Doc",
      contentMarkdown: "host doc",
    });

    const boundUpload = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "bound.txt",
      mimeType: "text/plain",
      extractedText: "uniqueBoundPdfNeedle771",
      bytes: new TextEncoder().encode("bound-bytes"),
    });
    expect(await instance.services.search.search(owner, { q: "uniqueBoundPdfNeedle771" })).toHaveLength(1);

    const docOnlyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["document"],
    });
    await expectInkadeError(
      instance.services.attachment.unbindFromEntity(docOnlyWriter, boundUpload.attachment.id, {
        entityType: "document",
        entityId: doc.id,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(await instance.services.search.search(owner, { q: "uniqueBoundPdfNeedle771" })).toHaveLength(1);

    const unbound = await instance.services.attachment.unbindFromEntity(
      owner,
      boundUpload.attachment.id,
      { entityType: "document", entityId: doc.id },
    );
    expect(unbound.unbound).toBe(true);
    expect(await instance.services.search.search(owner, { q: "uniqueBoundPdfNeedle771" })).toHaveLength(0);

    const orphanUpload = await instance.services.attachment.uploadAttachment(owner, {
      filename: "orphan-ghost.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("orphan-ghost-bytes"),
    });
    await instance.kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${orphanUpload.attachment.id}:${doc.id}`,
      workspaceId: owner.workspaceId,
      entityType: "document",
      entitySubtype: doc.kind,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: null,
      updatedAt: doc.updatedAt,
      title: `${doc.title} (orphan-ghost.txt)`,
      body: "uniqueOrphanPdfNeedle882",
    });
    expect(await instance.services.search.search(owner, { q: "uniqueOrphanPdfNeedle882" })).toHaveLength(1);

    const cleanupRes = await instance.services.attachment.cleanupOrphans(owner);
    expect(cleanupRes.deletedIds).toContain(orphanUpload.attachment.id);
    expect(await instance.services.search.search(owner, { q: "uniqueOrphanPdfNeedle882" })).toHaveLength(0);
  });
});
