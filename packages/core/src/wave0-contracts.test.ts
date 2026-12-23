import { describe, expect, it } from "bun:test";
import { buildDocumentExportFrontmatter, importMarkdownWithFrontmatter, serializeMarkdownWithFrontmatter } from "./frontmatter.ts";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
} from "./ids.ts";
import { syncMutationOpSchema } from "./sync/schemas.ts";
import {
  COMMENT_ANCHOR_KINDS,
  InboxFeedQuerySchema,
  SYNC_CLASS_A_ENTITY_TYPES,
  bindEntityAttachmentInputSchema,
  createDocumentInputSchema,
  createEntityCommentInputSchema,
  createTaskInputSchema,
  listTasksQuerySchema,
  tagParamSchema,
  updateDocumentInputSchema,
  upsertWorkspaceTagInputSchema,
  type ArticleDocument,
  type WorkspaceAttachmentBinding,
} from "./types/index.ts";

describe("V2 Core Domain Contracts", () => {
  it("enforces EntityComment anchorKind rules cleanly in domain schemas", () => {
    expect(COMMENT_ANCHOR_KINDS.values).toEqual(["entity", "text_quote", "pdf_region"]);
    expect(() =>
      createEntityCommentInputSchema.parse({
        targetType: "document",
        targetId: "doc_12345678",
        anchorKind: "text_quote",
        anchor: { quote: "   " },
        bodyMarkdown: "Comment",
      }),
    ).toThrow();
    expect(() =>
      createEntityCommentInputSchema.parse({
        targetType: "task",
        targetId: "tsk_12345678",
        anchorKind: "entity",
        bodyMarkdown: "  ",
      }),
    ).toThrow();

    const parsedDiscussion = createEntityCommentInputSchema.parse({
      targetType: "task",
      targetId: "tsk_12345678",
      anchorKind: "entity",
      bodyMarkdown: "Please confirm the SLA threshold on step 2.",
    });
    expect(parsedDiscussion.anchorKind).toBe("entity");
    expect(parsedDiscussion.anchor).toBeUndefined();
    expect(parsedDiscussion.targetType).toBe("task");

    const parsedQuote = createEntityCommentInputSchema.parse({
      targetType: "document",
      targetId: "doc_12345678",
      anchorKind: "text_quote",
      anchor: { quote: "key claims in section 2" },
      bodyMarkdown: "Verify this citation.",
    });
    expect(parsedQuote.anchorKind).toBe("text_quote");
    expect(parsedQuote.anchor?.quote).toBe("key claims in section 2");
  });

  it("validates workspace tag schemas and normalizes tag parameters", () => {
    expect(tagParamSchema.parse("#Project/Alpha")).toBe("Project/Alpha");
    const parsed = upsertWorkspaceTagInputSchema.parse({
      displayName: "Project Alpha",
      color: "#3b82f6",
      icon: "bookmark",
      description: "Core architecture notes",
      renameTo: "#Project/Beta",
    });
    expect(parsed.renameTo).toBe("Project/Beta");
  });

  it("targets outline node attachment bindings with optional entityType and nodeId", () => {
    const nodeId = asOutlineNodeId("nod_12345678");
    const binding: WorkspaceAttachmentBinding = {
      documentPath: "spaces/research/doc.md",
      documentId: "doc_12345678",
      source: "entity_attachment",
      role: "inline",
      entityType: "outline_node",
      nodeId,
    };
    expect(binding.entityType).toBe("outline_node");
    expect(binding.nodeId).toBe(nodeId);
    const legacyShape: WorkspaceAttachmentBinding = {
      documentPath: "spaces/research/doc.md",
      documentId: "doc_12345678",
      source: "markdown_ref",
    };
    expect(legacyShape.entityType).toBeUndefined();
    expect(legacyShape.nodeId).toBeUndefined();
    const taskBinding: WorkspaceAttachmentBinding = {
      entityType: "task",
      entityId: "tsk_12345678",
      source: "entity_attachment",
      role: "inline",
    };
    expect(taskBinding.entityType).toBe("task");
    expect(taskBinding.entityId).toBe("tsk_12345678");
  });

  it("supports document icon and docStatus in schemas and frontmatter roundtrip", () => {
    const createParsed = createDocumentInputSchema.parse({
      spaceId: "spc_12345678",
      kind: "article",
      title: "Architecture",
      icon: "🧭",
      docStatus: "evergreen",
    });
    expect(createParsed.icon).toBe("🧭");
    expect(createParsed.docStatus).toBe("evergreen");

    const patchParsed = updateDocumentInputSchema.parse({
      icon: null,
      docStatus: "archived",
    });
    expect(patchParsed.icon).toBeNull();
    expect(patchParsed.docStatus).toBe("archived");

    const doc: ArticleDocument = {
      id: asDocumentId("doc_12345678"),
      workspaceId: asWorkspaceId("ws_12345678"),
      spaceId: asSpaceId("spc_12345678"),
      kind: "article",
      title: "Architecture",
      icon: "🧭",
      docStatus: "active",
      slug: "architecture",
      dailyDate: null,
      excerpt: "Body",
      tags: ["core"],
      properties: {},
      version: 2,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T01:00:00.000Z",
      contentMarkdown: "# Architecture\n\nBody",
      contentText: "Architecture Body",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
    };
    const { frontmatter, keyOrder } = buildDocumentExportFrontmatter(doc, "root");
    const exported = serializeMarkdownWithFrontmatter({
      bodyMarkdown: doc.contentMarkdown,
      frontmatter,
      keyOrder,
    });
    const imported = importMarkdownWithFrontmatter(exported);
    expect(imported.icon).toBe("🧭");
    expect(imported.docStatus).toBe("active");
    expect(imported.properties.icon).toBeUndefined();
    expect(imported.properties.docStatus).toBeUndefined();
  });

  it("validates first-class task contracts, generalized entity attachment bind, inbox feed query, and Sync V3 ops", () => {
    const query = listTasksQuerySchema.parse({ spaceId: "spc_12345678", statusCategory: "started" });
    expect(query.spaceId).toBe(asSpaceId("spc_12345678"));
    expect(query.statusCategory).toBe("started");

    const taskInput = createTaskInputSchema.parse({
      spaceId: "spc_12345678",
      title: "Verify claim",
      sourceKind: "native",
      dueTimeMin: 1020,
    });
    expect(taskInput.sourceKind).toBe("native");
    expect(taskInput.dueTimeMin).toBe(1020);
    expect(asEntityCommentId("cmt_12345678")).toBe("cmt_12345678" as ReturnType<typeof asEntityCommentId>);

    expect(
      bindEntityAttachmentInputSchema.parse({
        entityType: "task",
        entityId: "tsk_12345678",
      }),
    ).toEqual({
      entityType: "task",
      entityId: "tsk_12345678",
      role: "inline",
    });

    const inboxQuery = InboxFeedQuerySchema.parse({
      limit: "25",
      includeRead: "true",
      kind: "comment_reply",
    });
    expect(inboxQuery).toEqual({
      limit: 25,
      includeRead: true,
      kind: "comment_reply",
    });

    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toContain("entity_tag");
    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toContain("object_blob");
    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toContain("task");
    expect(
      syncMutationOpSchema.parse({
        op: "object.upsert",
        entityType: "workspace_tag",
        entityId: "#roadmap",
        payload: { color: "#10b981", description: "Launch items" },
      }),
    ).toEqual({
      op: "object.upsert",
      entityType: "workspace_tag",
      entityId: "roadmap",
      payload: { color: "#10b981", description: "Launch items" },
    });
    const parsedBlobBind = syncMutationOpSchema.parse({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: "eat_12345678",
      blobId: "att_12345678",
      targetType: "task",
      targetId: "tsk_12345678",
      role: "inline",
    });
    expect(parsedBlobBind.op).toBe("relation.mutate");
    if (parsedBlobBind.op === "relation.mutate") {
      expect(parsedBlobBind.relation).toBe("object_blob");
      expect(parsedBlobBind.action).toBe("bind");
    }
    expect(
      syncMutationOpSchema.safeParse({
        kind: "tag.upsert_meta",
        entityId: "#roadmap",
        input: { color: "#10b981" },
      }).success,
    ).toBe(false);
  });
});
