import { afterEach, describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { asApiTokenId, asSpaceId, type PdfAnnotation } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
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

    // Document-only token sees zero built-in warnings and omits _inkade/warnings.json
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
    expect(docOnlyExport.warnings).toEqual([]);
    expect(unzipSync(docOnlyExport.bytes)["_inkade/warnings.json"]).toBeUndefined();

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
    expect(tagExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in task(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(tagExport.warnings).toContain(
      "Workspace ZIP export does not include 1 built-in comment(s); use the SQLite database backup for full disaster recovery.",
    );
    expect(tagExport.warnings.some((w) => w.includes("saved view"))).toBe(false);
  });
});
