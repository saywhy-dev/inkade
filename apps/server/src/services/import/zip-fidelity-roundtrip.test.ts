import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { asApiTokenId, asSpaceId, type PdfAnnotation } from "@inkade/core";
import { DEFAULT_SPACE_IDS, INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const encoder = new TextEncoder();

function sqlTimestamp(instance: Awaited<ReturnType<typeof createTestApp>>["instance"], table: string, id: string, createdAt: string, updatedAt: string): void {
  instance.kernel.sqlite
    .query(`UPDATE ${table} SET created_at = ?, updated_at = ? WHERE id = ?`)
    .run(createdAt, updatedAt, id);
}

describe("Wave 1B workspace ZIP fidelity round-trip", () => {
  test("preserves frontmatter system fields, PDF asset metadata, custom object space/timestamps, document schemas, outline node bindings, and lossy-export warnings", async () => {
    const source = await createTestApp({
      prefix: "inkade-w1b-fidelity-source-",
      inMemory: false,
    });
    const sourceOwner = makeOwnerPrincipal();
    const services = source.instance.services;
    const kernel = source.instance.kernel;

    const childSpace = await services.space.createSpace(sourceOwner, {
      parentId: asSpaceId(DEFAULT_SPACE_IDS.research),
      name: "Field Notes",
      slug: "field-notes",
    });
    const customRoot = await services.space.createSpace(sourceOwner, {
      parentId: null,
      name: "Archive Vault",
      slug: "archive-vault",
    });

    await kernel.object.upsertPropertySchema(sourceOwner.workspaceId, {
      entityType: "document",
      scopeType: "workspace",
      fields: [
        {
          key: "stage",
          label: "Stage",
          type: "select",
          options: [{ value: "alpha", label: "Alpha" }],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });
    await kernel.object.upsertPropertySchema(sourceOwner.workspaceId, {
      entityType: "document",
      scopeType: "space",
      scopeId: childSpace.id,
      fields: [
        {
          key: "priority",
          label: "Priority",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });

    const articleCreatedAt = "2025-01-02T03:04:05.000Z";
    const articleUpdatedAt = "2025-02-03T04:05:06.000Z";
    const article = await services.document.createDocument(sourceOwner, {
      spaceId: childSpace.id,
      kind: "article",
      title: "Fidelity Article",
      icon: "🧭",
      docStatus: "evergreen",
      slug: "fidelity-article",
      dailyDate: "2025-01-15",
      tags: ["fidelity"],
      properties: { priority: 3, stage: "alpha" },
      contentMarkdown: "# Fidelity Article\n\nRound-trip body.\n",
    });
    sqlTimestamp(source.instance, "documents", article.id, articleCreatedAt, articleUpdatedAt);
    sqlTimestamp(source.instance, "objects", article.id, articleCreatedAt, articleUpdatedAt);

    const pdfCompanion = await services.document.createDocument(sourceOwner, {
      spaceId: childSpace.id,
      kind: "article",
      title: "PDF Companion Doc",
      contentMarkdown: "# PDF Companion\n",
    });
    const pdfBytes = buildMinimalPdfBytes("FIDELITY_PDF_PAGE_ONE");
    const pdfAttachment = await services.attachment.uploadAttachment(sourceOwner, {
      filename: "fidelity-paper.pdf",
      mimeType: "application/pdf",
      bytes: pdfBytes,
    });
    const annotation: PdfAnnotation = {
      id: "ann_fidelity_1",
      page: 1,
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }],
      quote: "Fidelity quote",
      color: "amber",
      noteNodeId: null,
      noteDocumentId: pdfCompanion.id,
      createdAt: "2025-03-01T00:00:00.000Z",
      updatedAt: "2025-03-01T00:00:00.000Z",
    };
    await kernel.blob.createDocumentAsset(sourceOwner.workspaceId, {
      attachmentId: pdfAttachment.attachment.id,
      companionDocumentId: pdfCompanion.id,
      assetKind: "pdf",
      pageCount: 3,
      annotations: [annotation],
      extractedPages: [
        { page: 1, text: "FIDELITY_PDF_PAGE_ONE" },
        { page: 2, text: "FIDELITY_PDF_PAGE_TWO" },
        { page: 3, text: "FIDELITY_PDF_PAGE_THREE" },
      ],
    });

    const objectTypeId = "custom:fidelity_asset" as const;
    await kernel.object.createObjectType(sourceOwner.workspaceId, {
      typeId: objectTypeId,
      name: "Fidelity asset",
      pluralName: "Fidelity assets",
      allowAgentWrite: true,
    });
    await kernel.object.upsertPropertySchema(sourceOwner.workspaceId, {
      entityType: objectTypeId,
      scopeType: "workspace",
      fields: [
        {
          key: "rating",
          label: "Rating",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });
    const objectCreatedAt = "2025-04-05T06:07:08.000Z";
    const objectUpdatedAt = "2025-05-06T07:08:09.000Z";
    const customObject = await kernel.object.createObject(sourceOwner.workspaceId, {
      typeId: objectTypeId,
      spaceId: customRoot.id,
      title: "Roundtrip Custom Asset",
      data: { rating: 5 },
    });
    await kernel.object.replaceTagsForEntity(
      sourceOwner.workspaceId,
      customRoot.id,
      { entityType: objectTypeId, entityId: customObject.id },
      ["roundtrip"],
    );
    sqlTimestamp(source.instance, "objects", customObject.id, objectCreatedAt, objectUpdatedAt);

    const outlineDoc = await services.document.createDocument(sourceOwner, {
      spaceId: childSpace.id,
      kind: "outline",
      title: "Fidelity Outline",
      slug: "fidelity-outline",
      contentMarkdown: "",
    });
    const outlineNode = await kernel.proseTree.createOutlineNode(
      sourceOwner.workspaceId,
      {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Outline node with attachment",
        checked: null,
        collapsed: false,
        authorType: "human",
      },
      { actorType: "human", actorId: sourceOwner.actorId },
    );
    const nodeAttachmentBytes = encoder.encode("node-bound-attachment-body");
    const nodeAttachment = await services.attachment.uploadAttachment(sourceOwner, {
      filename: "node-attachment.txt",
      mimeType: "text/plain",
      bytes: nodeAttachmentBytes,
    });
    await kernel.blob.bindEntityAttachment(sourceOwner.workspaceId, {
      spaceId: childSpace.id,
      entityType: "outline_node",
      entityId: outlineNode.id,
      attachmentId: nodeAttachment.attachment.id,
      role: "inline",
    });

    await services.task.createTask(sourceOwner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "ZIP excluded task",
    });
    await services.project.createProject(sourceOwner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "ZIP excluded project",
      keyPrefix: "ZEX",
    });
    await services.entityComment.createComment(sourceOwner, {
      targetType: "document",
      targetId: article.id,
      anchorKind: "entity",
      bodyMarkdown: "ZIP excluded comment",
    });
    await services.savedView.createView(sourceOwner, {
      name: "ZIP excluded view",
      displayMode: "table",
      filter: {},
    });

    const exported = await services.export.exportWorkspaceZip(sourceOwner);
    const warningText = exported.warnings.join("\n");
    expect(warningText).toMatch(/task/i);
    expect(warningText).toMatch(/project/i);
    expect(warningText).toMatch(/comment/i);
    expect(warningText).toMatch(/saved view/i);
    const exportedEntries = unzipSync(exported.bytes);
    expect(exportedEntries["_inkade/warnings.json"]).toBeDefined();
    const attachmentManifest = JSON.parse(
      strFromU8(exportedEntries["_inkade/attachments.json"]!),
    ) as {
      readonly attachments: readonly {
        readonly attachmentId: string;
        readonly bindings: readonly {
          readonly source: string;
          readonly entityType?: string;
          readonly nodeId?: string;
        }[];
      }[];
    };
    const nodeEntry = attachmentManifest.attachments.find(
      (item) => item.attachmentId === nodeAttachment.attachment.id,
    );
    expect(
      nodeEntry?.bindings.some(
        (binding) => binding.entityType === "outline_node" && binding.nodeId === outlineNode.id,
      ),
    ).toBe(true);

    const target = await createTestApp({
      prefix: "inkade-w1b-fidelity-target-",
      inMemory: false,
    });
    const targetOwner = makeOwnerPrincipal();
    const imported = await target.instance.services.importHub.commitImport(targetOwner, {
      format: "obsidian",
      filename: "fidelity.zip",
      payloadBase64: Buffer.from(exported.bytes).toString("base64"),
      conflictPolicy: "rename",
    });
    const importedWarningText = imported.warnings.join("\n");
    expect(importedWarningText).toMatch(/task/i);
    expect(importedWarningText).toMatch(/project/i);
    expect(importedWarningText).toMatch(/comment/i);
    expect(importedWarningText).toMatch(/saved view/i);

    const targetKernel = target.instance.kernel;
    const targetServices = target.instance.services;
    const summaries = await targetKernel.proseTree.listDocumentSummaries(targetOwner.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
      limit: null,
    });
    const importedArticleSummary = summaries.find((doc) => doc.title === "Fidelity Article");
    expect(importedArticleSummary).toBeDefined();
    const importedArticle = await targetKernel.proseTree.getDocumentById(
      targetOwner.workspaceId,
      importedArticleSummary!.id,
    );
    expect(importedArticle?.icon).toBe("🧭");
    expect(importedArticle?.docStatus).toBe("evergreen");
    expect(importedArticle?.slug).toBe("fidelity-article");
    expect(importedArticle?.dailyDate).toBe("2025-01-15");
    expect(importedArticle?.createdAt).toBe(articleCreatedAt);
    expect(importedArticle?.updatedAt).toBe(articleUpdatedAt);
    expect(importedArticle?.properties?.priority).toBe(3);

    const targetSchemas = await targetKernel.object.listPropertySchemas(
      targetOwner.workspaceId,
      "document",
    );
    expect(
      targetSchemas.some(
        (schema) =>
          schema.scopeType === "workspace" &&
          schema.fields.some((field) => field.key === "stage"),
      ),
    ).toBe(true);
    const importedChildSpace = await targetKernel.workspaceAuth.listSpaces(
      targetOwner.workspaceId,
      { includeArchived: true },
    );
    expect(importedChildSpace.some((space) => space.id === childSpace.id)).toBe(true);
    expect(
      targetSchemas.some(
        (schema) =>
          schema.scopeType === "space" &&
          schema.scopeId === childSpace.id &&
          schema.fields.some((field) => field.key === "priority"),
      ),
    ).toBe(true);

    const importedPdfSummary = summaries.find((doc) => doc.title === "PDF Companion Doc");
    expect(importedPdfSummary).toBeDefined();
    const importedAsset = await targetKernel.blob.getDocumentAssetByDocumentId(
      targetOwner.workspaceId,
      importedPdfSummary!.id,
    );
    expect(importedAsset?.assetKind).toBe("pdf");
    expect(importedAsset?.pageCount).toBe(3);
    expect(importedAsset?.annotations).toHaveLength(1);
    expect(importedAsset?.annotations[0]?.quote).toBe("Fidelity quote");
    expect(importedAsset?.extractedPages?.map((page) => page.text)).toEqual([
      "FIDELITY_PDF_PAGE_ONE",
      "FIDELITY_PDF_PAGE_TWO",
      "FIDELITY_PDF_PAGE_THREE",
    ]);
    const importedPdfBytes = await targetServices.attachment.downloadAttachment(
      targetOwner,
      importedAsset!.attachmentId,
    );
    expect(importedPdfBytes.bytes).toEqual(pdfBytes);

    const importedObject = await targetKernel.object.getObjectById(
      targetOwner.workspaceId,
      customObject.id,
    );
    expect(importedObject).not.toBeNull();
    expect(importedObject?.spaceId).toBe(customRoot.id);
    expect(importedObject?.createdAt).toBe(objectCreatedAt);
    expect(importedObject?.updatedAt).toBe(objectUpdatedAt);
    expect(importedObject?.data.rating).toBe(5);

    const importedOutlineSummary = summaries.find((doc) => doc.title === "Fidelity Outline");
    expect(importedOutlineSummary).toBeDefined();
    const importedNodes = (await targetKernel.proseTree.listOutlineNodes(importedOutlineSummary!.id))
      .filter((node) => node.deletedAt === null);
    expect(importedNodes).toHaveLength(1);
    const nodeBindings = await targetKernel.blob.listBindingsForEntity(
      targetOwner.workspaceId,
      { entityType: "outline_node", entityId: importedNodes[0]!.id },
    );
    expect(nodeBindings.length).toBeGreaterThan(0);
    const importedNodeAttachment = await targetServices.attachment.downloadAttachment(
      targetOwner,
      nodeBindings[0]!.attachmentId,
    );
    expect(importedNodeAttachment.bytes).toEqual(nodeAttachmentBytes);
  });

  test("exportWorkspaceZip scopes _inkade/warnings.json counts to restricted token permissions without leaking unauthorized entities", async () => {
    const app = await createTestApp({
      prefix: "inkade-export-warn-scope-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const { services } = app.instance;
    const researchDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Doc",
      contentMarkdown: "research body",
      tags: ["public"],
    });
    const inboxDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Inbox Doc",
      contentMarkdown: "inbox body",
    });

    await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Research Public Task",
      tags: ["public"],
    });
    await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Research Private Task",
    });
    await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Inbox Secret Task",
    });
    await services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Research Project",
      keyPrefix: "RSP",
    });
    await services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Inbox Project",
      keyPrefix: "INP",
    });
    await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: researchDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Research comment",
    });
    await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: inboxDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Inbox comment",
    });
    await services.savedView.createView(owner, {
      name: "Workspace Saved View",
      displayMode: "table",
      filter: {},
    });

    // Space-scoped token sees only research task/project/comment counts and NEVER saved view count
    const spaceToken: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_warn_space"),
      tokenName: "space-reader",
      workspaceId: owner.workspaceId,
      actorType: "agent",
      actorId: asApiTokenId("tok_warn_space"),
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const spaceExport = await services.export.exportWorkspaceZip(spaceToken);
    expect(spaceExport.completeness).toBe("partial");
    expect(spaceExport.warnings).toContain(
      "Workspace ZIP export does not include 2 built-in task(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(spaceExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in project(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(spaceExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in comment(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(spaceExport.warnings.some((w) => w.includes("saved view"))).toBe(false);

    // Document-only token is still restricted scope (marked partial) and omits built-in warnings
    const docOnlyToken: Principal = {
      ...spaceToken,
      tokenId: asApiTokenId("tok_warn_doc"),
      actorId: asApiTokenId("tok_warn_doc"),
      scope: {
        permission: "read",
        spaceIds: "*",
        allowedEntityTypes: ["document"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const docOnlyExport = await services.export.exportWorkspaceZip(docOnlyToken);
    expect(docOnlyExport.completeness).toBe("partial");
    expect(docOnlyExport.warnings.some((w) => /task|project|comment|saved view/i.test(w))).toBe(false);
    expect(docOnlyExport.warnings.some((w) => /restricted permission scope/i.test(w))).toBe(true);
    const docOnlyManifest = JSON.parse(
      strFromU8(unzipSync(docOnlyExport.bytes)["_inkade/backup-manifest.json"]!),
    ) as { readonly completeness: string };
    expect(docOnlyManifest.completeness).toBe("partial");

    // Tag-restricted token counts only matching tagged task/comment in research (not untagged task/comment)
    const tagToken: Principal = {
      ...spaceToken,
      tokenId: asApiTokenId("tok_warn_tag"),
      actorId: asApiTokenId("tok_warn_tag"),
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        tagAllowlist: ["public"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const tagExport = await services.export.exportWorkspaceZip(tagToken);
    expect(tagExport.completeness).toBe("partial");
    expect(tagExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in task(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(tagExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in comment(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(tagExport.warnings.some((w) => w.includes("saved view"))).toBe(false);
  });

  test("isolated empty SQLite restore round-trips space tree, article/clip, multi-level outline, entity links, blobs SHA-256, and warns on excluded tasks while rejecting invalid manifests", async () => {
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const source = await createTestApp({
      prefix: "inkade-s41-src-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const srcServices = source.instance.services;
    const srcKernel = source.instance.kernel;

    const parentSpace = await srcServices.space.createSpace(owner, {
      parentId: asSpaceId(DEFAULT_SPACE_IDS.research),
      name: "Projects Tree",
      slug: "projects-tree",
    });
    const childSpace = await srcServices.space.createSpace(owner, {
      parentId: parentSpace.id,
      name: "Deep Specs",
      slug: "deep-specs",
    });

    const inlineImg = await srcServices.attachment.uploadAttachment(owner, {
      filename: "diagram.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const docBlobBytes = encoder.encode("s41-bound-document-blob-payload");
    const docBlob = await srcServices.attachment.uploadAttachment(owner, {
      filename: "spec-data.txt",
      mimeType: "text/plain",
      bytes: docBlobBytes,
    });

    const task = await srcServices.task.createTask(owner, {
      spaceId: childSpace.id,
      title: "Scheduled Release Task",
      dueDate: "2026-12-31",
      scheduledDate: "2026-12-24",
    });
    await srcServices.task.createTask(owner, {
      spaceId: childSpace.id,
      title: "Subtask Step 1",
      parentTaskId: task.id,
    });

    const articleBody = [
      "# Architecture Spec",
      "",
      "Cross-reference: [[Web Clip Reference]] and [[Nested Outline]].",
      "",
      "```inkade-task",
      `id: ${task.id}`,
      "```",
      "",
      `![Diagram](/api/v1/attachments/${inlineImg.attachment.id}/download)`,
      "",
    ].join("\n");
    const article = await srcServices.document.createDocument(owner, {
      spaceId: childSpace.id,
      kind: "article",
      title: "Architecture Spec",
      slug: "architecture-spec",
      contentMarkdown: articleBody,
    });
    await srcKernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: childSpace.id,
      entityType: "document",
      entityId: article.id,
      attachmentId: docBlob.attachment.id,
      role: "inline",
    });

    await srcServices.document.createDocument(owner, {
      spaceId: childSpace.id,
      kind: "clip",
      title: "Web Clip Reference",
      slug: "web-clip-reference",
      sourceUrl: "https://example.com/s41-spec",
      contentMarkdown: "# Web Clip Reference\n\nBacklink: [[Architecture Spec]]\n",
    });

    const outlineDoc = await srcServices.document.createDocument(owner, {
      spaceId: childSpace.id,
      kind: "outline",
      title: "Nested Outline",
      slug: "nested-outline",
      contentMarkdown: "",
    });
    const rootNode = await srcKernel.proseTree.createOutlineNode(
      owner.workspaceId,
      {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Root section",
        authorType: "human",
      },
      { actorType: "human", actorId: owner.actorId },
    );
    const childNode = await srcKernel.proseTree.createOutlineNode(
      owner.workspaceId,
      {
        documentId: outlineDoc.id,
        parentNodeId: rootNode.id,
        contentMarkdown: "Nested detail referencing [[Architecture Spec]]",
        authorType: "human",
      },
      { actorType: "human", actorId: owner.actorId },
    );
    const nodeBlobBytes = encoder.encode("s41-outline-node-blob");
    const nodeBlob = await srcServices.attachment.uploadAttachment(owner, {
      filename: "node-note.txt",
      mimeType: "text/plain",
      bytes: nodeBlobBytes,
    });
    await srcKernel.blob.bindEntityAttachment(owner.workspaceId, {
      spaceId: childSpace.id,
      entityType: "outline_node",
      entityId: childNode.id,
      attachmentId: nodeBlob.attachment.id,
      role: "inline",
    });

    const relTypeId = "custom:s41_reference" as const;
    await srcKernel.object.createObjectType(owner.workspaceId, {
      typeId: relTypeId,
      name: "Reference",
      pluralName: "References",
      allowAgentWrite: true,
    });
    const refA = await srcKernel.object.createObject(owner.workspaceId, {
      typeId: relTypeId,
      spaceId: childSpace.id,
      title: "Ref A",
      data: { rank: 1 },
    });
    const refB = await srcKernel.object.createObject(owner.workspaceId, {
      typeId: relTypeId,
      spaceId: childSpace.id,
      title: "Ref B",
      data: { rank: 2 },
    });
    await srcKernel.object.createLink(owner.workspaceId, {
      srcType: relTypeId,
      srcId: refA.id,
      srcSpaceId: childSpace.id,
      dstType: relTypeId,
      dstId: refB.id,
      dstSpaceId: childSpace.id,
      relationKind: "relates_to",
    });

    const exported = await srcServices.export.exportWorkspaceZip(owner);
    const zipEntries = unzipSync(exported.bytes);
    const manifest = JSON.parse(
      strFromU8(zipEntries["_inkade/backup-manifest.json"]!),
    ) as {
      readonly manifestVersion: number;
      readonly syncProtocolVersion: number;
      readonly dbSchemaJournalIdx: number;
      readonly exportedAt: string;
      readonly completeness: string;
    };
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.syncProtocolVersion).toBe(4);
    expect(manifest.dbSchemaJournalIdx).toBe(
      INLINE_MIGRATION_JOURNAL.entries.at(-1)?.idx ?? -1,
    );
    expect(Number.isNaN(Date.parse(manifest.exportedAt))).toBe(false);
    expect(manifest.completeness).toBe("complete");
    expect(exported.warnings.some((w) => /2 built-in task\(s\)/i.test(w))).toBe(true);

    // Restore into a completely isolated empty SQLite database via CommandPipeline.
    const target = await createTestApp({
      prefix: "inkade-s41-dst-",
      inMemory: true,
    });
    const targetOwner = makeOwnerPrincipal();
    let pipelineCalls = 0;
    const origRunBulk = target.instance.services.commandPipeline.runBulkChunked.bind(
      target.instance.services.commandPipeline,
    );
    target.instance.services.commandPipeline.runBulkChunked = (...args) => {
      pipelineCalls += 1;
      return origRunBulk(...args);
    };

    const imported = await target.instance.services.importHub.commitImport(targetOwner, {
      format: "obsidian",
      filename: "s41-full.zip",
      payloadBase64: Buffer.from(exported.bytes).toString("base64"),
      conflictPolicy: "rename",
    });
    expect(pipelineCalls).toBeGreaterThan(0);
    expect(
      (imported.manifestDiagnostics ?? []).filter((d) => d.severity === "error"),
    ).toEqual([]);
    expect(imported.completeness).toBe("complete");
    expect(imported.warnings.some((w) => /2 built-in task\(s\)/i.test(w))).toBe(true);

    const dstKernel = target.instance.kernel;
    const dstServices = target.instance.services;
    const dstSummaries = await dstKernel.proseTree.listDocumentSummaries(targetOwner.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
      limit: null,
    });
    const restoredArticle = await dstKernel.proseTree.getDocumentById(
      targetOwner.workspaceId,
      dstSummaries.find((d) => d.title === "Architecture Spec")!.id,
    );
    expect(restoredArticle?.contentMarkdown).toContain("[[Web Clip Reference]]");
    expect(restoredArticle?.contentMarkdown).toContain("[[Nested Outline]]");
    expect(restoredArticle?.contentMarkdown).toContain("```inkade-task");
    expect(restoredArticle?.contentMarkdown).toContain(`id: ${task.id}`);

    const imgMatch = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/.exec(
      restoredArticle!.contentMarkdown,
    );
    expect(imgMatch?.[1]).toBeTruthy();
    const restoredImg = await dstServices.attachment.downloadAttachment(
      targetOwner,
      imgMatch![1]! as Parameters<typeof dstServices.attachment.downloadAttachment>[1],
    );
    expect(sha256(restoredImg.bytes)).toBe(sha256(TINY_PNG_BYTES));

    const docBindings = await dstKernel.blob.listBindingsForEntity(targetOwner.workspaceId, {
      entityType: "document",
      entityId: restoredArticle!.id,
    });
    const docBindingHashes = await Promise.all(
      docBindings.map(async (b) =>
        sha256((await dstServices.attachment.downloadAttachment(targetOwner, b.attachmentId)).bytes),
      ),
    );
    expect(docBindingHashes).toContain(sha256(docBlobBytes));

    const restoredClip = await dstKernel.proseTree.getDocumentById(
      targetOwner.workspaceId,
      dstSummaries.find((d) => d.title === "Web Clip Reference")!.id,
    );
    expect(restoredClip?.kind).toBe("clip");
    expect(restoredClip?.sourceUrl).toBe("https://example.com/s41-spec");
    expect(restoredClip?.contentMarkdown).toContain("[[Architecture Spec]]");

    const restoredOutline = dstSummaries.find((d) => d.title === "Nested Outline")!;
    const restoredNodes = (await dstKernel.proseTree.listOutlineNodes(restoredOutline.id)).filter(
      (n) => n.deletedAt === null,
    );
    expect(restoredNodes).toHaveLength(2);
    const restoredRoot = restoredNodes.find((n) => n.parentNodeId === null);
    const restoredChild = restoredNodes.find((n) => n.parentNodeId === restoredRoot?.id);
    expect(restoredRoot?.contentMarkdown).toContain("Root section");
    expect(restoredChild?.contentMarkdown).toContain("[[Architecture Spec]]");
    const nodeBindings = await dstKernel.blob.listBindingsForEntity(targetOwner.workspaceId, {
      entityType: "outline_node",
      entityId: restoredChild!.id,
    });
    const restoredNodeBlob = await dstServices.attachment.downloadAttachment(
      targetOwner,
      nodeBindings[0]!.attachmentId,
    );
    expect(sha256(restoredNodeBlob.bytes)).toBe(sha256(nodeBlobBytes));

    const restoredLinks = await dstKernel.object.listLinks(targetOwner.workspaceId, {
      srcType: relTypeId,
      srcId: refA.id,
    });
    expect(restoredLinks.some((l) => l.dstId === refB.id && l.relationKind === "relates_to")).toBe(
      true,
    );

    // Negative controls: future manifest / malformed manifest reject writes with 0 docs created.
    const emptyTarget = await createTestApp({
      prefix: "inkade-s41-neg-",
      inMemory: true,
    });
    const negOwner = makeOwnerPrincipal();
    const beforeNeg = (
      await emptyTarget.instance.kernel.proseTree.listDocumentSummaries(negOwner.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;

    const futureZip = zipSync({
      "research/nope.md": encoder.encode("---\ntitle: Nope\nkind: article\n---\n\nnope\n"),
      "_inkade/backup-manifest.json": encoder.encode(
        JSON.stringify({ ...manifest, manifestVersion: 99 }),
      ),
    });
    await expectInkadeError(
      emptyTarget.instance.services.importHub.commitImport(negOwner, {
        format: "obsidian",
        filename: "future.zip",
        payloadBase64: Buffer.from(futureZip).toString("base64"),
      }),
      { code: "VALIDATION_ERROR" },
    );

    const corruptZip = zipSync({
      "research/nope2.md": encoder.encode("---\ntitle: Nope2\nkind: article\n---\n\nnope\n"),
      "_inkade/backup-manifest.json": encoder.encode("{broken-json"),
    });
    await expectInkadeError(
      emptyTarget.instance.services.importHub.commitImport(negOwner, {
        format: "obsidian",
        filename: "corrupt.zip",
        payloadBase64: Buffer.from(corruptZip).toString("base64"),
      }),
      { code: "VALIDATION_ERROR" },
    );
    const afterNeg = (
      await emptyTarget.instance.kernel.proseTree.listDocumentSummaries(negOwner.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).length;
    expect(afterNeg).toBe(beforeNeg);

    // Missing attachment ZIP imports as partial with itemized diagnostic (never silent success).
    const missingAttEntries = { ...zipEntries };
    const firstAttPath = Object.keys(missingAttEntries).find((p) => p.startsWith("_attachments/"));
    expect(firstAttPath).toBeDefined();
    delete missingAttEntries[firstAttPath!];
    const partialRes = await emptyTarget.instance.services.importHub.commitImport(negOwner, {
      format: "obsidian",
      filename: "missing-att.zip",
      payloadBase64: Buffer.from(zipSync(missingAttEntries)).toString("base64"),
    });
    expect(partialRes.completeness).toBe("partial");
    expect(
      (partialRes.manifestDiagnostics ?? []).some(
        (d) =>
          d.manifestPath === "_inkade/attachments.json" &&
          d.code === "missing_file" &&
          d.severity === "error",
      ),
    ).toBe(true);
  });

  test("S6.4 D10-6: full workspace ZIP exports & restores projects, tasks, and task-document links while failing closed on restricted scope", async () => {
    const src = await createTestApp();
    const owner = makeOwnerPrincipal();
    const privateSpace = await src.instance.services.space.createSpace(owner, {
      name: "Vault Private",
      slug: "vault-private",
    });

    const docAllowed = await src.instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "clip",
      title: "WAL Backup Clip",
      contentMarkdown: "Key excerpt for backup restore.",
    });
    const docPrivate = await src.instance.services.document.createDocument(owner, {
      spaceId: privateSpace.id,
      kind: "article",
      title: "SECRET_OUT_OF_SCOPE_DOC",
      contentMarkdown: "Private body.",
    });
    const project = await src.instance.services.project.createProject(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      name: "Backup Fidelity Project",
    });
    const taskAllowed = await src.instance.services.task.createTask(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      projectId: project.id,
      title: "Verify restored task due date",
      dueDate: "2026-12-30",
      dueTimeMin: 1020,
      parseQuickSyntax: false,
    });
    await src.instance.services.task.createTask(owner, {
      spaceId: privateSpace.id,
      title: "SECRET_OUT_OF_SCOPE_TASK",
      parseQuickSyntax: false,
    });
    await src.instance.services.entityLink.createLink(owner, {
      srcType: "task",
      srcId: taskAllowed.id,
      dstType: "document",
      dstId: docAllowed.id,
      relationKind: "derived_from",
      anchor: { quote: "Key excerpt for backup restore." },
    });
    await src.instance.services.entityLink.createLink(owner, {
      srcType: "task",
      srcId: taskAllowed.id,
      dstType: "document",
      dstId: docPrivate.id,
      relationKind: "relates_to",
    });

    // 1. Restricted token export must exclude private space tasks, docs, and cross-space links.
    const restrictedPrincipal: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_d10_restricted"),
      tokenName: "d10-space-reader",
      workspaceId: owner.workspaceId,
      actorType: "agent",
      actorId: asApiTokenId("tok_d10_restricted"),
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const scopedZip = await src.instance.services.export.exportWorkspaceZip(restrictedPrincipal);
    const scopedEntries = unzipSync(scopedZip.bytes);
    expect(scopedZip.completeness).toBe("partial");
    const scopedTasksText = scopedEntries["_inkade/tasks.json"]
      ? new TextDecoder().decode(scopedEntries["_inkade/tasks.json"])
      : "";
    const scopedRelText = scopedEntries["_inkade/relations.json"]
      ? new TextDecoder().decode(scopedEntries["_inkade/relations.json"])
      : "";
    expect(scopedTasksText).toContain("Verify restored task due date");
    expect(scopedTasksText).not.toContain("SECRET_OUT_OF_SCOPE_TASK");
    expect(scopedRelText).not.toContain(docPrivate.id);

    // 2. Owner export restores projects, tasks (with dueDate/dueTimeMin), and derived_from backlink into empty DB.
    const fullZip = await src.instance.services.export.exportWorkspaceZip(owner);
    const emptyDst = await createTestApp();
    const dstOwner = makeOwnerPrincipal();
    await emptyDst.instance.services.importHub.commitImport(dstOwner, {
      format: "obsidian",
      filename: fullZip.filename,
      payloadBase64: Buffer.from(fullZip.bytes).toString("base64"),
      conflictPolicy: "rename",
    });

    const restoredProjects = await emptyDst.instance.services.project.listProjects(dstOwner);
    expect(restoredProjects.some((p) => p.name === "Backup Fidelity Project")).toBe(true);
    const restoredTasks = await emptyDst.instance.services.task.listTasks(dstOwner, {
      includeCompleted: true,
      limit: 50,
    });
    const restoredTask = restoredTasks.find((t) => t.title === "Verify restored task due date");
    expect(restoredTask).toBeDefined();
    expect(restoredTask?.dueDate).toBe("2026-12-30");
    expect(restoredTask?.dueTimeMin).toBe(1020);
    const restoredDocs = await emptyDst.instance.services.document.listDocuments(dstOwner, { limit: 50 });
    const restoredClip = restoredDocs.find((d) => d.title === "WAL Backup Clip");
    expect(restoredClip).toBeDefined();
    const restoredLinks = await emptyDst.instance.services.entityLink.listLinks(dstOwner, {
      srcType: "task",
      srcId: restoredTask!.id,
    });
    expect(
      restoredLinks.some(
        (l) => l.dstType === "document" && l.dstId === restoredClip!.id && l.relationKind === "derived_from",
      ),
    ).toBe(true);
  });
});
