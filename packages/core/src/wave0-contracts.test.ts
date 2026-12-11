import { describe, expect, it } from "bun:test";
import {
  HIGHLIGHT_ANCHOR_KINDS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  InboxFeedQuerySchema,
  SYNC_CLASS_A_ENTITY_TYPES,
  asDocumentId,
  asHighlightId,
  asSpaceId,
  asWorkspaceId,
  bindAttachmentDocumentInputSchema,
  buildDocumentExportFrontmatter,
  createDocumentHighlightInputSchema,
  createDocumentInputSchema,
  createTaskInputSchema,
  importMarkdownWithFrontmatter,
  listTasksQuerySchema,
  serializeMarkdownWithFrontmatter,
  syncMutationOpSchema,
  tagParamSchema,
  updateDocumentInputSchema,
  upsertWorkspaceTagInputSchema,
  type ArticleDocument,
} from "./index.ts";

describe("Wave 0A core domain contracts", () => {
  it("enforces highlight anchorKind rules consistently in domain schema and MCP tool", () => {
    expect(HIGHLIGHT_ANCHOR_KINDS).toEqual(["quote", "document"]);
    expect(() =>
      createDocumentHighlightInputSchema.parse({ anchorKind: "quote", quote: "   " }),
    ).toThrow();
    expect(() =>
      createDocumentHighlightInputSchema.parse({ anchorKind: "document", noteMarkdown: "  " }),
    ).toThrow();

    const parsedDocDiscussion = createDocumentHighlightInputSchema.parse({
      anchorKind: "document",
      noteMarkdown: "Please summarize the key claims in section 2.",
    });
    expect(parsedDocDiscussion.anchorKind).toBe("document");
    expect(parsedDocDiscussion.quote).toBe("");

    const mcpTool = INKADE_TOOL_DEFINITIONS_BY_NAME.create_highlight;
    expect(() =>
      mcpTool.inputSchema.parse({
        documentId: "doc_abc12345",
        anchorKind: "document",
        noteMarkdown: "",
      }),
    ).toThrow();
    const mcpParsed = mcpTool.inputSchema.parse({
      documentId: "doc_abc12345",
      anchorKind: "document",
      noteMarkdown: "Document-level feedback",
    });
    expect(mcpParsed.anchorKind).toBe("document");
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

  it("validates task provenance, attachment bind, inbox feed query, and new sync ops", () => {
    const query = listTasksQuerySchema.parse({ docId: "doc_12345678", status: "open" });
    expect(query.docId).toBe(asDocumentId("doc_12345678"));

    const taskInput = createTaskInputSchema.parse({
      title: "Verify claim",
      sourceDocId: "doc_12345678",
      sourceHighlightId: "hl_12345678",
    });
    expect(taskInput.sourceDocId).toBe(asDocumentId("doc_12345678"));
    expect(taskInput.sourceHighlightId).toBe(asHighlightId("hl_12345678"));

    expect(
      bindAttachmentDocumentInputSchema.parse({ documentId: "doc_12345678" }).documentId,
    ).toBe(asDocumentId("doc_12345678"));

    const inboxQuery = InboxFeedQuerySchema.parse({
      limit: "25",
      includeRead: "true",
      kind: "highlight_reply",
    });
    expect(inboxQuery).toEqual({
      limit: 25,
      includeRead: true,
      kind: "highlight_reply",
    });

    expect(SYNC_CLASS_A_ENTITY_TYPES).toContain("workspace_tag");
    expect(
      syncMutationOpSchema.parse({
        kind: "tag.upsert_meta",
        entityId: "#roadmap",
        input: { color: "#10b981", description: "Launch items" },
      }),
    ).toEqual({
      kind: "tag.upsert_meta",
      entityId: "roadmap",
      input: { color: "#10b981", description: "Launch items" },
    });
    expect(
      syncMutationOpSchema.parse({
        kind: "attachment.bind_document",
        entityId: "att_12345678",
        documentId: "doc_12345678",
      }).kind,
    ).toBe("attachment.bind_document");
  });
});
