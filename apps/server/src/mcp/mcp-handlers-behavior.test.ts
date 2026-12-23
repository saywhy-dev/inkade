import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  asId,
  computeBoundCursorScopeHash,
  ID_PREFIXES,
  InkadeError,
  manageCommentStrictSchema,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
  manageProjectStrictSchema,
  manageTaskStrictSchema,
  MCP_TOOLSETS,
  upsertDocumentArtifactStrictSchema,
  type BrandedId,
  type IdPrefix,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createExecutionContext,
  type AuditSink,
  type ExecutionContext,
} from "../application/execution-context.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  type TestAppHarness,
} from "../test/harness.ts";
import { createMcpToolHandlers, type McpToolHandlerMap } from "./handlers.ts";
import {
  executeEnsureSpacePath,
  executeUpsertDocument,
  resolveDocumentRefForMcp,
  resolveSpaceRefForMcp,
} from "./resolvers.ts";

let harness: TestAppHarness;
let handlers: McpToolHandlerMap;

const principal = makeOwnerPrincipal();

/** Fresh MCP execution context with an audit sink so every handler stamp is observable. */
function mcpCtx(): { readonly ctx: ExecutionContext; readonly sink: AuditSink } {
  const sink: AuditSink = {};
  return { ctx: createExecutionContext({ transport: "mcp", auditSink: sink }), sink };
}

/** MCP projections are untyped records; ids still have to be real non-empty strings. */
function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected ${label} to be a non-empty string, got ${String(value)}`);
  }
  return value;
}

function requireId<P extends IdPrefix>(prefix: P, value: unknown, label: string): BrandedId<P> {
  return asId(prefix, requireString(value, label));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function requireRecord(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new Error(`Expected ${label} to be an object`);
  }
  return value;
}

async function createDoc(title: string) {
  return await harness.instance.services.document.createDocument(principal, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title,
    contentMarkdown: `# ${title}\n\nBehavior coverage body.\n`,
  });
}

beforeAll(async () => {
  harness = await createTestApp({ prefix: "inkade-mcp-behavior-", inMemory: true });
  handlers = createMcpToolHandlers({
    services: harness.instance.services,
    kernel: harness.instance.kernel,
    activeToolsets: [...MCP_TOOLSETS.values],
  });
});

afterAll(async () => {
  await harness.cleanup();
});

describe("manage_comment handler", () => {
  test("creates, replies (commentId and parentId), updates, resolves, lists, and deletes threads", async () => {
    const doc = await createDoc("Comment Behavior Doc");
    const otherSpaceDoc = await harness.instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Other Space Comment Doc",
      contentMarkdown: "# Other Space\n",
    });
    const binding = await harness.instance.services.threadBinding.upsertBinding(
      principal,
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "ext-comment-bind",
        title: "Comment binding",
        status: "running",
      },
      mcpCtx().ctx,
    );

    const created = await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: doc.id,
        anchorKind: "text_quote",
        anchor: { quote: "Behavior coverage body." },
        color: "amber",
        bodyMarkdown: "First observation",
        mentionBindingId: binding.id,
      },
      mcpCtx().ctx,
    );
    expect(created.action).toBe("create");
    const rootId = requireId(ID_PREFIXES.entityComment, created.comment?.id, "created comment id");
    expect(created.comment?.bodyMarkdown).toBe("First observation");
    expect(created.comment?.anchorKind).toBe("text_quote");
    expect(created.comment?.bindingId).toBe(binding.id);

    const otherSpaceComment = await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: otherSpaceDoc.id,
        bodyMarkdown: "Projects-space comment",
      },
      mcpCtx().ctx,
    );
    const otherSpaceCommentId = requireId(
      ID_PREFIXES.entityComment,
      otherSpaceComment.comment?.id,
      "other space comment id",
    );

    const createWithParent = await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: doc.id,
        parentId: rootId,
        bodyMarkdown: "Child via create parentId",
      },
      mcpCtx().ctx,
    );
    expect(createWithParent.comment?.parentId).toBe(rootId);

    const { ctx: replyCtx, sink: replySink } = mcpCtx();
    const reply = await handlers.manage_comment(
      principal,
      {
        action: "reply",
        commentId: rootId,
        bodyMarkdown: "Reply via commentId",
        mentionBindingId: binding.id,
      },
      replyCtx,
    );
    expect(reply.action).toBe("reply");
    expect(reply.comment?.parentId).toBe(rootId);
    expect(reply.comment?.bindingId).toBe(binding.id);
    const replyId = requireId(ID_PREFIXES.entityComment, reply.comment?.id, "reply id");
    expect(replySink.resource).toBe(`entity_comment:${replyId}`);

    const replyViaParent = await handlers.manage_comment(
      principal,
      { action: "reply", parentId: rootId, bodyMarkdown: "Reply via parentId" },
      mcpCtx().ctx,
    );
    expect(replyViaParent.action).toBe("reply");
    expect(replyViaParent.comment?.parentId).toBe(rootId);

    const updated = await handlers.manage_comment(
      principal,
      {
        action: "update",
        commentId: replyId,
        bodyMarkdown: "Revised reply body",
        color: "violet",
        anchor: { quote: "Revised anchor quote." },
        status: "resolved",
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("update");
    expect(updated.comment?.bodyMarkdown).toBe("Revised reply body");
    expect(updated.comment?.anchor).toEqual({ quote: "Revised anchor quote." });
    expect(updated.comment?.status).toBe("resolved");

    const reopened = await handlers.manage_comment(
      principal,
      { action: "update", commentId: replyId, status: "open" },
      mcpCtx().ctx,
    );
    expect(reopened.action).toBe("update");
    expect(reopened.comment?.status).toBe("open");

    const resolved = await handlers.manage_comment(
      principal,
      { action: "resolve", commentId: rootId },
      mcpCtx().ctx,
    );
    expect(resolved.action).toBe("resolve");
    expect(resolved.comment?.status).toBe("resolved");

    const listed = await handlers.manage_comment(
      principal,
      { action: "list", targetType: "document", targetId: doc.id, status: "all" },
      mcpCtx().ctx,
    );
    expect(listed.action).toBe("list");
    expect(listed.comments?.map((c) => String(c.id))).toContain(rootId);
    expect(listed.threads?.map((t) => String(requireRecord(t.root, "thread root").id))).toContain(
      rootId,
    );
    expect(listed.total).toBeGreaterThanOrEqual(1);
    expect(listed.hasMore).toBe(false);

    const spaceScoped = await handlers.manage_comment(
      principal,
      { action: "list", spaceId: "research", limit: 50 },
      mcpCtx().ctx,
    );
    expect(spaceScoped.action).toBe("list");
    expect(spaceScoped.comments?.map((c) => String(c.id))).toContain(rootId);
    expect(spaceScoped.comments?.map((c) => String(c.id))).not.toContain(otherSpaceCommentId);
    expect(spaceScoped.threads).toBeUndefined();

    const openThreadsOnly = await handlers.manage_comment(
      principal,
      { action: "list", targetType: "document", targetId: doc.id, status: "open" },
      mcpCtx().ctx,
    );
    expect(openThreadsOnly.comments?.every((c) => c.status === "open")).toBe(true);
    expect(openThreadsOnly.comments?.map((c) => String(c.id))).not.toContain(rootId);
    expect(
      openThreadsOnly.threads?.every((t) => requireRecord(t.root, "thread root").status === "open"),
    ).toBe(true);

    const resolvedOnly = await handlers.manage_comment(
      principal,
      { action: "list", targetType: "document", targetId: doc.id, status: "resolved" },
      mcpCtx().ctx,
    );
    expect(resolvedOnly.comments?.map((c) => String(c.id))).toContain(rootId);
    expect(resolvedOnly.comments?.map((c) => String(c.id))).not.toContain(replyId);

    const deleted = await handlers.manage_comment(
      principal,
      { action: "delete", commentId: requireId(ID_PREFIXES.entityComment, replyViaParent.comment?.id, "parent reply id") },
      mcpCtx().ctx,
    );
    expect(deleted.action).toBe("delete");
    expect(deleted.deleted).toBe(true);
  });

  test("strict schema rejects missing required arguments with validation issues", () => {
    expect(manageCommentStrictSchema.safeParse({ action: "create" }).success).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({ action: "create", targetType: "document" }).success,
    ).toBe(false);
    expect(manageCommentStrictSchema.safeParse({ action: "reply" }).success).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "reply",
        commentId: asId(ID_PREFIXES.entityComment, "cmt_missing"),
      }).success,
    ).toBe(false);
    for (const action of ["update", "resolve", "delete"] as const) {
      expect(manageCommentStrictSchema.safeParse({ action }).success).toBe(false);
    }
  });

  test("reply_comment_thread resolves the thread only when resolve is true", async () => {
    const doc = await createDoc("Reply Thread Doc");
    const root = await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: doc.id,
        bodyMarkdown: "Thread root awaiting an agent reply",
      },
      mcpCtx().ctx,
    );
    const rootId = requireId(ID_PREFIXES.entityComment, root.comment?.id, "thread root id");

    const resolvedReply = await handlers.reply_comment_thread(
      principal,
      { commentId: rootId, bodyMarkdown: "Fixed in the patch", resolve: true },
      mcpCtx().ctx,
    );
    expect(resolvedReply.comment?.parentId).toBe(rootId);
    expect(resolvedReply.rootComment?.status).toBe("resolved");
    expect(resolvedReply.resolved).toBe(true);

    const openRoot = await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: doc.id,
        bodyMarkdown: "Thread root kept open",
      },
      mcpCtx().ctx,
    );
    const openReply = await handlers.reply_comment_thread(
      principal,
      {
        commentId: requireId(ID_PREFIXES.entityComment, openRoot.comment?.id, "open thread root id"),
        bodyMarkdown: "Answered, thread stays open",
        resolve: false,
      },
      mcpCtx().ctx,
    );
    expect(openReply.rootComment?.status).toBe("open");
    expect(openReply.resolved).toBe(false);
  });
});

describe("manage_entity_link handler", () => {
  test("creates, lists (filtered), updates, and deletes links with audit stamps", async () => {
    const doc = await createDoc("Link Source Doc");
    const otherDoc = await createDoc("Other Link Source Doc");
    const task = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Link target task",
    });

    await handlers.manage_entity_link(
      principal,
      {
        action: "create",
        srcType: "document",
        srcId: otherDoc.id,
        dstType: "task",
        dstId: task.id,
        relationKind: "relates_to",
      },
      mcpCtx().ctx,
    );

    const unresolved = await handlers.manage_entity_link(
      principal,
      {
        action: "create",
        srcType: "document",
        srcId: otherDoc.id,
        dstType: "document",
        dstUnresolvedKey: "future/unresolved-target",
        relationKind: "relates_to",
      },
      mcpCtx().ctx,
    );
    expect(unresolved.action).toBe("create");
    expect(unresolved.link?.dstUnresolvedKey).toBe("future/unresolved-target");
    const unresolvedId = requireId(ID_PREFIXES.link, unresolved.link?.id, "unresolved link id");

    const excludeUnresolved = await handlers.manage_entity_link(
      principal,
      { action: "list", srcType: "document", srcId: otherDoc.id, includeUnresolved: false },
      mcpCtx().ctx,
    );
    expect(excludeUnresolved.links?.map((l) => String(l.id))).not.toContain(unresolvedId);

    const includeUnresolved = await handlers.manage_entity_link(
      principal,
      { action: "list", srcType: "document", srcId: otherDoc.id, includeUnresolved: true },
      mcpCtx().ctx,
    );
    expect(includeUnresolved.links?.map((l) => String(l.id))).toContain(unresolvedId);

    const { ctx: createCtx, sink: createSink } = mcpCtx();
    const created = await handlers.manage_entity_link(
      principal,
      {
        action: "create",
        srcType: "document",
        srcId: doc.id,
        dstType: "task",
        dstId: task.id,
        relationKind: "relates_to",
        anchor: { anchorText: "Behavior coverage body." },
      },
      createCtx,
    );
    expect(created.action).toBe("create");
    const linkId = requireId(ID_PREFIXES.link, created.link?.id, "created link id");
    expect(created.link?.srcId).toBe(doc.id);
    expect(created.link?.dstId).toBe(task.id);
    expect(createSink.resource).toBe(`entity_link:${linkId}`);

    const listed = await handlers.manage_entity_link(
      principal,
      {
        action: "list",
        srcType: "document",
        srcId: doc.id,
        relationKind: "relates_to",
        includeUnresolved: false,
        limit: 10,
      },
      mcpCtx().ctx,
    );
    expect(listed.action).toBe("list");
    expect(listed.links?.map((l) => String(l.id))).toEqual([linkId]);

    const taskSrcOnly = await handlers.manage_entity_link(
      principal,
      {
        action: "list",
        srcType: "task",
        includeUnresolved: true,
        limit: 50,
      },
      mcpCtx().ctx,
    );
    expect(taskSrcOnly.links?.map((l) => String(l.id))).not.toContain(linkId);

    const dstFiltered = await handlers.manage_entity_link(
      principal,
      { action: "list", dstType: "task", dstId: task.id, includeUnresolved: true },
      mcpCtx().ctx,
    );
    expect(dstFiltered.links?.map((l) => String(l.id))).toContain(linkId);

    const { ctx: updateCtx, sink: updateSink } = mcpCtx();
    const updated = await handlers.manage_entity_link(
      principal,
      {
        action: "update",
        linkId,
        dstId: null,
        dstUnresolvedKey: "unresolved/task-target",
        reanchorStatus: "orphaned",
        anchor: null,
      },
      updateCtx,
    );
    expect(updated.action).toBe("update");
    // The entity-link projection drops null-valued fields instead of emitting explicit nulls.
    expect(updated.link).not.toHaveProperty("dstId");
    expect(updated.link?.dstUnresolvedKey).toBe("unresolved/task-target");
    expect(updated.link?.reanchorStatus).toBe("orphaned");
    expect(updateSink.spaceId).toBe(doc.spaceId);

    const deleted = await handlers.manage_entity_link(
      principal,
      { action: "delete", linkId },
      mcpCtx().ctx,
    );
    expect(deleted.action).toBe("delete");
    expect(deleted.deleted).toBe(true);
  });

  test("strict schema rejects create/update/delete calls that omit required identifiers", () => {
    expect(manageEntityLinkStrictSchema.safeParse({ action: "create" }).success).toBe(false);
    expect(
      manageEntityLinkStrictSchema.safeParse({ action: "create", srcType: "document" }).success,
    ).toBe(false);
    expect(
      manageEntityLinkStrictSchema.safeParse({
        action: "create",
        srcType: "document",
        srcId: "doc_placeholder",
      }).success,
    ).toBe(false);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "update" }).success).toBe(false);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "delete" }).success).toBe(false);
  });
});

describe("query_entities handler", () => {
  test("projects documents, tasks, projects, comments, and links in one mixed response", async () => {
    const doc = await createDoc("Mixed Query Doc");
    const task = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Mixed query task",
      tags: ["mixed-query"],
    });
    const project = await harness.instance.services.project.createProject(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Mixed Query Project",
      keyPrefix: "MQP",
      summary: "Project projection coverage",
    });
    const comment = await harness.instance.services.entityComment.createComment(principal, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Mixed query comment body",
    });
    const link = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: doc.id,
      dstType: "task",
      dstId: task.id,
      relationKind: "relates_to",
    });
    const customTypeId = "custom:query_projection_probe";
    await handlers.manage_object_type(
      principal,
      { action: "create", typeId: customTypeId, name: "Query Probe", pluralName: "Query Probes" },
      mcpCtx().ctx,
    );
    const customObj = await handlers.manage_object(
      principal,
      {
        action: "create",
        typeId: customTypeId,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Custom Query Probe",
      },
      mcpCtx().ctx,
    );

    const mixed = await handlers.query_entities(
      principal,
      {
        entityTypes: ["document", "task", "project", "entity_comment", "entity_link", customTypeId],
        sortBy: "updatedAt",
        sortDir: "desc",
        limit: 100,
        responseFormat: "detailed",
      },
      mcpCtx().ctx,
    );

    const itemsOf = (entityType: string) =>
      mixed.items.filter((item) => item.entityType === entityType);
    expect([...new Set(mixed.items.map((item) => String(item.entityType)))].sort()).toEqual([
      customTypeId,
      "document",
      "entity_comment",
      "entity_link",
      "project",
      "task",
    ]);
    expect(itemsOf("document").find((item) => item.id === doc.id)?.title).toBe("Mixed Query Doc");
    expect(itemsOf("task").find((item) => item.id === task.id)?.title).toBe("Mixed query task");
    const projectItem = itemsOf("project").find((item) => item.id === project.id);
    expect(projectItem?.name).toBe("Mixed Query Project");
    expect(projectItem?.uri).toBe(`inkade://entity/project/${project.id}`);
    expect(projectItem).not.toHaveProperty("workspaceId");
    const commentItem = itemsOf("entity_comment").find((item) => item.id === comment.id);
    expect(commentItem?.targetId).toBe(doc.id);
    expect(commentItem).not.toHaveProperty("bodyMarkdown");
    expect(commentItem?.bodyExcerpt).toBe("Mixed query comment body");
    expect(commentItem?.bodyChars).toBe("Mixed query comment body".length);
    expect(commentItem?.bodyTruncated).toBe(false);
    expect(commentItem?.uri).toBe(`inkade://entity/entity_comment/${comment.id}`);
    expect(commentItem).not.toHaveProperty("workspaceId");
    const linkItem = itemsOf("entity_link").find((item) => item.id === link.id);
    expect(linkItem?.srcId).toBe(doc.id);
    expect(linkItem?.dstId).toBe(task.id);
    const customItem = itemsOf(customTypeId).find((item) => item.id === customObj.object?.id);
    expect(customItem?.title).toBe("Custom Query Probe");
    expect(customItem?.uri).toBeUndefined();
    expect(mixed.hasMore).toBe(false);
    expect(mixed.nextCursor).toBeNull();
  });

  test("filters by space slug, project, tags, and text while paginating with a cursor", async () => {
    const project = await harness.instance.services.project.createProject(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      name: "Filtered Query Project",
      keyPrefix: "FQP",
    });
    const tagged = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Filtered query tagged task",
      projectId: project.id,
      tags: ["filtered-query"],
    });
    const sibling = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Filtered query sibling task",
      projectId: project.id,
      tags: ["filtered-query"],
    });
    await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Unrelated tag holder",
      tags: ["filtered-query"],
    });
    await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Filtered query untagged task",
    });

    const bySpaceAndTag = await handlers.query_entities(
      principal,
      {
        entityTypes: ["task"],
        spaceId: "projects",
        tags: ["filtered-query"],
        q: "Filtered query",
        limit: 50,
        responseFormat: "concise",
      },
      mcpCtx().ctx,
    );
    expect(bySpaceAndTag.items.map((item) => String(item.id)).sort()).toEqual(
      [tagged.id, sibling.id].sort(),
    );

    const byProject = await handlers.query_entities(
      principal,
      { entityTypes: ["task"], projectId: project.id, limit: 1, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    expect(byProject.items.length).toBe(1);
    expect(byProject.hasMore).toBe(true);
    const cursor = requireString(byProject.nextCursor, "task page cursor");

    const nextPage = await handlers.query_entities(
      principal,
      {
        entityTypes: ["task"],
        projectId: project.id,
        limit: 1,
        cursor,
        responseFormat: "concise",
      },
      mcpCtx().ctx,
    );
    expect(nextPage.items.length).toBe(1);
    expect(nextPage.items[0]?.id).not.toBe(byProject.items[0]?.id);
    expect(nextPage.hasMore).toBe(false);

    const workflowStates = await harness.instance.kernel.work.listWorkflowStates(
      principal.workspaceId,
    );
    const otherOpenState = workflowStates.find(
      (s) => s.id !== tagged.statusId && s.category !== "completed" && s.category !== "canceled",
    );
    if (!otherOpenState) {
      throw new Error("Expected at least two open workflow states");
    }
    const movedSibling = await harness.instance.services.task.updateTask(principal, sibling.id, {
      statusId: otherOpenState.id,
    });
    expect(movedSibling.statusId).toBe(otherOpenState.id);

    const statusScoped = await handlers.query_entities(
      principal,
      {
        entityTypes: ["task"],
        statusId: otherOpenState.id,
        limit: 50,
        responseFormat: "concise",
      },
      mcpCtx().ctx,
    );
    expect(statusScoped.items.map((item) => String(item.id))).toContain(sibling.id);
    expect(statusScoped.items.map((item) => String(item.id))).not.toContain(tagged.id);

    const scopedSchema = await handlers.discover_schema(
      principal,
      {
        spaceId: "research",
        includeGuidanceMeta: false,
        includeWorkflowStates: false,
        includePropertySchemas: false,
      },
      mcpCtx().ctx,
    );
    expect(scopedSchema.spaces.map((s) => String(s.id))).toEqual([DEFAULT_SPACE_IDS.research]);
  });

  test("falls back to safe workspaceId-stripped projection for incomplete project or link records", async () => {
    const viewQuery = harness.instance.services.viewQuery;
    const origQueryEntities = viewQuery.queryEntities.bind(viewQuery);
    viewQuery.queryEntities = () =>
      Promise.resolve({
        items: [
          {
            entityType: "project",
            id: "prj_incomplete",
            spaceId: DEFAULT_SPACE_IDS.research,
            workspaceId: "ws_secret",
          },
          {
            entityType: "entity_link",
            id: "lnk_incomplete",
            srcSpaceId: DEFAULT_SPACE_IDS.research,
            workspaceId: "ws_secret",
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
    try {
      const res = await handlers.query_entities(
        principal,
        { limit: 10, responseFormat: "concise" },
        mcpCtx().ctx,
      );
      expect(res.items).toHaveLength(2);
      expect(res.items[0]).not.toHaveProperty("uri");
      expect(res.items[0]).not.toHaveProperty("workspaceId");
      expect(res.items[1]).not.toHaveProperty("uri");
      expect(res.items[1]).not.toHaveProperty("workspaceId");
    } finally {
      viewQuery.queryEntities = origQueryEntities;
    }
  });

  test("enforces dst_type, dst tagAllowlist, and trust-tier pushdown on entity_link slices and binds allowedTrustTiers into cursor scopeHash", async () => {
    const space = await harness.instance.services.space.createSpace(principal, {
      name: "Link Scope Regression",
      slug: "link-scope-regression",
    });
    const customType = "custom:link_dst_secret";
    await handlers.manage_object_type(
      principal,
      { action: "create", typeId: customType, name: "Secret Target", pluralName: "Secret Targets" },
      mcpCtx().ctx,
    );
    const srcAllowed = await harness.instance.services.document.createDocument(principal, {
      spaceId: space.id,
      kind: "article",
      title: "Link Src Allowed",
      contentMarkdown: "src",
      tags: ["allow-dest"],
    });
    const dstAllowed = await harness.instance.services.document.createDocument(principal, {
      spaceId: space.id,
      kind: "article",
      title: "Link Dst Allowed",
      contentMarkdown: "dst",
      tags: ["allow-dest"],
    });
    const dstUntagged = await harness.instance.services.document.createDocument(principal, {
      spaceId: space.id,
      kind: "article",
      title: "Link Dst Untagged",
      contentMarkdown: "dst untagged",
    });
    const dstClip = await harness.instance.kernel.proseTree.createDocument(
      principal.workspaceId,
      {
        spaceId: space.id,
        kind: "clip",
        title: "Link Dst Clip",
        contentMarkdown: "untrusted",
        tags: ["allow-dest"],
      },
      { trustTier: "external_clip" },
    );
    const dstTask = await harness.instance.services.task.createTask(principal, {
      spaceId: space.id,
      title: "Link Dst Task",
      tags: ["allow-dest"],
    });
    const dstCustomRes = await handlers.manage_object(
      principal,
      {
        action: "create",
        typeId: customType,
        spaceId: space.id,
        title: "Link Dst Custom",
      },
      mcpCtx().ctx,
    );
    const dstCustomId = requireString(dstCustomRes.object?.id, "custom destination object id");
    await harness.instance.services.tag.attachTag(principal, {
      entityType: customType,
      entityId: dstCustomId,
      tagKey: "allow-dest",
    });

    const linkToAllowed = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: srcAllowed.id,
      dstType: "document",
      dstId: dstAllowed.id,
      relationKind: "relates_to",
    });
    const linkToUntagged = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: srcAllowed.id,
      dstType: "document",
      dstId: dstUntagged.id,
      relationKind: "relates_to",
    });
    const linkToClip = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: srcAllowed.id,
      dstType: "document",
      dstId: dstClip.id,
      relationKind: "relates_to",
    });
    const linkToTask = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: srcAllowed.id,
      dstType: "task",
      dstId: dstTask.id,
      relationKind: "relates_to",
    });
    const linkToCustom = await harness.instance.services.entityLink.createLink(principal, {
      srcType: "document",
      srcId: srcAllowed.id,
      dstType: customType,
      dstId: dstCustomId,
      relationKind: "relates_to",
    });
    const linkProject = await harness.instance.services.project.createProject(principal, {
      spaceId: space.id,
      name: "Link Scope Project",
      keyPrefix: "LSR",
    });

    const makeScopedPrincipal = (scope: Partial<typeof principal.scope>) => ({
      ...principal,
      scope: { ...principal.scope, ...scope },
    });

    // (1) allowedEntityTypes: ["entity_link", "document"] blocks task and custom:* destinations.
    const byType = await handlers.query_entities(
      makeScopedPrincipal({ allowedEntityTypes: ["entity_link", "document"] }),
      { entityTypes: ["entity_link"], spaceId: space.id, limit: 50, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    const byTypeIds = byType.items.map((item) => String(item.id));
    expect(byTypeIds).toContain(linkToAllowed.id);
    expect(byTypeIds).not.toContain(linkToTask.id);
    expect(byTypeIds).not.toContain(linkToCustom.id);

    // (2) tagAllowlist blocks links pointing to non-allowlisted destinations.
    const byTag = await handlers.query_entities(
      makeScopedPrincipal({ tagAllowlist: ["allow-dest"] }),
      { entityTypes: ["entity_link"], spaceId: space.id, limit: 50, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    const byTagIds = byTag.items.map((item) => String(item.id));
    expect(byTagIds).toContain(linkToAllowed.id);
    expect(byTagIds).not.toContain(linkToUntagged.id);

    // (3) allowedTrustTiers blocks links pointing to external_clip targets even though entity_link is not trust-scoped.
    const byTrust = await handlers.query_entities(
      makeScopedPrincipal({ allowedTrustTiers: ["owner_authored"] }),
      { entityTypes: ["entity_link"], spaceId: space.id, limit: 50, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    const byTrustIds = byTrust.items.map((item) => String(item.id));
    expect(byTrustIds).toContain(linkToAllowed.id);
    expect(byTrustIds).not.toContain(linkToClip.id);

    // (4) Changing allowedTrustTiers invalidates old cursor even when entityTypes starts with entity_link or project.
    const wideTrust = makeScopedPrincipal({ allowedTrustTiers: ["owner_authored", "external_clip"] });
    const narrowTrust = makeScopedPrincipal({ allowedTrustTiers: ["owner_authored"] });
    const linkTaskPage = await handlers.query_entities(
      wideTrust,
      { entityTypes: ["entity_link", "task"], spaceId: space.id, limit: 1, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    const linkTaskCursor = requireString(linkTaskPage.nextCursor, "entity_link+task cursor");
    await expectInkadeError(
      handlers.query_entities(
        narrowTrust,
        {
          entityTypes: ["entity_link", "task"],
          spaceId: space.id,
          limit: 1,
          cursor: linkTaskCursor,
          responseFormat: "concise",
        },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );

    const projectDocPage = await handlers.query_entities(
      wideTrust,
      { entityTypes: ["project", "document"], spaceId: space.id, limit: 1, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    expect(linkProject.id.length).toBeGreaterThan(0);
    const projectDocCursor = requireString(projectDocPage.nextCursor, "project+document cursor");
    await expectInkadeError(
      handlers.query_entities(
        narrowTrust,
        {
          entityTypes: ["project", "document"],
          spaceId: space.id,
          limit: 1,
          cursor: projectDocCursor,
          responseFormat: "concise",
        },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );
    expect(
      computeBoundCursorScopeHash({ workspaceId: "ws_check", allowedTrustTiers: ["owner_authored"] }),
    ).not.toBe(
      computeBoundCursorScopeHash({ workspaceId: "ws_check", allowedTrustTiers: ["external_clip"] }),
    );
  });
});

describe("manage_task handler", () => {
  test("creates, reads, updates, reorders, completes, and deletes tasks", async () => {
    const project = await harness.instance.services.project.createProject(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      name: "Task Behavior Project",
      keyPrefix: "TBP",
    });

    const { ctx: createCtx, sink: createSink } = mcpCtx();
    const created = await handlers.manage_task(
      principal,
      {
        action: "create",
        spaceId: "projects",
        projectId: project.id,
        title: "Task behavior subject",
        priority: "p1",
        dueDate: "2030-01-31",
        scheduledDate: "2030-01-20",
        descriptionMarkdown: "Body for the behavior task",
        tags: ["task-behavior"],
      },
      createCtx,
    );
    expect(created.action).toBe("create");
    const taskId = requireId(ID_PREFIXES.task, created.task?.id, "created task id");
    expect(created.task?.title).toBe("Task behavior subject");
    expect(created.task?.priority).toBe("p1");
    expect(created.task?.dueDate).toBe("2030-01-31");
    expect(created.task?.scheduledDate).toBe("2030-01-20");
    expect(created.task?.descriptionMarkdown).toBe("Body for the behavior task");
    expect(created.task?.projectId).toBe(project.id);
    expect(createSink.resource).toBe(`task:${taskId}`);

    const fetched = await handlers.manage_task(principal, { action: "get", taskId }, mcpCtx().ctx);
    expect(fetched.action).toBe("get");
    expect(fetched.task?.id).toBe(taskId);

    const updated = await handlers.manage_task(
      principal,
      {
        action: "update",
        taskId,
        title: "Task behavior subject (revised)",
        priority: "p3",
        descriptionMarkdown: "Revised body",
        tags: ["task-behavior", "revised"],
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("update");
    expect(updated.task?.title).toBe("Task behavior subject (revised)");
    expect(updated.task?.priority).toBe("p3");
    expect(updated.task?.descriptionMarkdown).toBe("Revised body");

    const delegated = await handlers.delegate_task(
      principal,
      {
        taskId,
        adeKind: "codex",
        title: "Delegated task binding title",
      },
      mcpCtx().ctx,
    );
    expect(delegated.binding?.title).toBe("Delegated task binding title");
    await handlers.cancel_task(
      principal,
      { taskId, force: true, revertToPriorStatus: true },
      mcpCtx().ctx,
    );

    const parent = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Task behavior parent",
    });
    const reorderedByParent = await handlers.manage_task(
      principal,
      { action: "reorder", taskId, parentTaskId: parent.id },
      mcpCtx().ctx,
    );
    expect(reorderedByParent.action).toBe("reorder");
    expect(reorderedByParent.task?.parentTaskId).toBe(parent.id);

    const completed = await handlers.manage_task(
      principal,
      { action: "complete", taskId },
      mcpCtx().ctx,
    );
    expect(completed.action).toBe("complete");
    expect(completed.task?.completedAt).not.toBeNull();

    const deleted = await handlers.manage_task(
      principal,
      { action: "delete", taskId },
      mcpCtx().ctx,
    );
    expect(deleted.action).toBe("delete");
    expect(deleted.deleted).toBe(true);
  });

  test("strict schema rejects create/update calls that omit required arguments", () => {
    expect(manageTaskStrictSchema.safeParse({ action: "create" }).success).toBe(false);
    expect(
      manageTaskStrictSchema.safeParse({ action: "create", spaceId: "projects" }).success,
    ).toBe(false);
    for (const action of ["get", "update", "delete", "complete", "reorder"] as const) {
      expect(manageTaskStrictSchema.safeParse({ action }).success).toBe(false);
    }
  });
});

describe("manage_project handler", () => {
  test("creates, reads, updates, milestones, and archives projects", async () => {
    const doc = await createDoc("Project Guidance Doc");
    const guidanceDoc = await createDoc("Project Attested Guidance Doc");
    await harness.instance.services.document.attestOwnerDocument(principal, guidanceDoc.id);

    const { ctx: createCtx, sink: createSink } = mcpCtx();
    const created = await handlers.manage_project(
      principal,
      {
        action: "create",
        spaceId: "projects",
        name: "Project Behavior Subject",
        keyPrefix: "PBS",
        status: "planned",
        summary: "Behavior coverage summary",
        targetDate: "2030-06-30",
        descriptionDocId: doc.id,
        guidanceDocId: guidanceDoc.id,
      },
      createCtx,
    );
    expect(created.action).toBe("create");
    const projectId = requireId(ID_PREFIXES.project, created.project?.id, "created project id");
    expect(created.project?.name).toBe("Project Behavior Subject");
    expect(created.project?.keyPrefix).toBe("PBS");
    expect(created.project?.targetDate).toBe("2030-06-30");
    expect(created.project?.guidanceDocId).toBe(guidanceDoc.id);
    expect(created.project?.descriptionDocId).toBe(doc.id);
    expect(createSink.resource).toBe(`project:${projectId}`);

    const fetched = await handlers.manage_project(
      principal,
      { action: "get", projectId },
      mcpCtx().ctx,
    );
    expect(fetched.action).toBe("get");
    expect(fetched.project?.id).toBe(projectId);
    expect(fetched.milestones).toEqual([]);

    const updatedDescDoc = await createDoc("Project Updated Description Doc");
    const updated = await handlers.manage_project(
      principal,
      {
        action: "update",
        projectId,
        name: "Project Behavior Subject (revised)",
        summary: "Revised summary",
        status: "paused",
        descriptionDocId: updatedDescDoc.id,
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("update");
    expect(updated.project?.name).toBe("Project Behavior Subject (revised)");
    expect(updated.project?.status).toBe("paused");
    expect(updated.project?.descriptionDocId).toBe(updatedDescDoc.id);

    const newMilestone = await handlers.manage_project(
      principal,
      {
        action: "upsert_milestone",
        projectId,
        name: "Milestone One",
        summary: "First milestone description",
        targetDate: "2030-03-15",
      },
      mcpCtx().ctx,
    );
    expect(newMilestone.action).toBe("upsert_milestone");
    expect(newMilestone.milestone?.name).toBe("Milestone One");
    expect(newMilestone.milestone?.description).toBe("First milestone description");
    expect(newMilestone.milestone?.targetDate).toBe("2030-03-15");
    // An incomplete milestone has no `completedAt`, so the projection omits the field entirely.
    expect(newMilestone.milestone).not.toHaveProperty("completedAt");

    const milestoneId = requireId(
      ID_PREFIXES.projectMilestone,
      newMilestone.milestone?.id,
      "created milestone id",
    );
    const completedMilestone = await handlers.manage_project(
      principal,
      {
        action: "upsert_milestone",
        projectId,
        milestoneId,
        summary: "First milestone description (revised)",
        completed: true,
      },
      mcpCtx().ctx,
    );
    expect(completedMilestone.action).toBe("upsert_milestone");
    expect(completedMilestone.milestone?.id).toBe(milestoneId);
    expect(completedMilestone.milestone?.description).toBe("First milestone description (revised)");
    expect(typeof completedMilestone.milestone?.completedAt).toBe("string");

    const withMilestones = await handlers.manage_project(
      principal,
      { action: "get", projectId },
      mcpCtx().ctx,
    );
    expect(withMilestones.milestones?.map((m) => String(m.id))).toEqual([milestoneId]);

    const archived = await handlers.manage_project(
      principal,
      { action: "archive", projectId },
      mcpCtx().ctx,
    );
    expect(archived.action).toBe("archive");
    expect(archived.project?.archivedAt).not.toBeNull();

    const deletedMilestone = await handlers.manage_project(
      principal,
      { action: "delete_milestone", milestoneId },
      mcpCtx().ctx,
    );
    expect(deletedMilestone.action).toBe("delete_milestone");
    expect(deletedMilestone.deleted).toBe(true);
  });

  test("strict schema rejects create/update/milestone calls that omit required arguments", () => {
    expect(manageProjectStrictSchema.safeParse({ action: "create" }).success).toBe(false);
    expect(
      manageProjectStrictSchema.safeParse({ action: "create", spaceId: "projects" }).success,
    ).toBe(false);
    for (const action of ["get", "update", "archive", "upsert_milestone"] as const) {
      expect(manageProjectStrictSchema.safeParse({ action }).success).toBe(false);
    }
    expect(manageProjectStrictSchema.safeParse({ action: "delete_milestone" }).success).toBe(false);
    expect(
      manageProjectStrictSchema.safeParse({
        action: "upsert_milestone",
        projectId: asId(ID_PREFIXES.project, "prj_placeholder"),
      }).success,
    ).toBe(false);
  });
});

describe("artifact admin handlers", () => {
  const validHtml = "<html><head><title>Behavior Chart</title></head><body><p>ok</p></body></html>";

  test("validates artifact HTML before and after a create/update cycle", async () => {
    const valid = await handlers.validate_document_artifact(
      principal,
      { htmlSource: validHtml, capabilities: { theme: true } },
      mcpCtx().ctx,
    );
    expect(valid.valid).toBe(true);
    expect(valid.byteSize).toBeGreaterThan(0);
    expect(valid.title).toBe("Behavior Chart");

    const invalid = await handlers.validate_document_artifact(
      principal,
      { htmlSource: "<body>no title element</body>" },
      mcpCtx().ctx,
    );
    expect(invalid.valid).toBe(false);
    expect(invalid.title).toBeNull();
    expect(invalid.errors.length).toBeGreaterThan(0);

    const doc = await createDoc("Artifact Host Doc");
    const created = await handlers.upsert_document_artifact(
      principal,
      {
        documentId: doc.id,
        title: "Behavior Chart",
        htmlSource: validHtml,
        fallbackMarkdown: "Chart fallback text",
        capabilities: { theme: true },
        heightPx: 320,
      },
      mcpCtx().ctx,
    );
    expect(created.action).toBe("created");
    expect(created.artifact?.title).toBe("Behavior Chart");
    expect(created.document?.id).toBe(doc.id);
    expect(created.fenceMarkdown).toBeDefined();
    expect(created.validation?.valid).toBe(true);

    const artifactId = requireId(
      ID_PREFIXES.documentArtifact,
      created.artifact?.id,
      "created artifact id",
    );
    const sha256 = requireString(created.artifact?.sha256, "created artifact sha256");
    const updated = await handlers.upsert_document_artifact(
      principal,
      {
        artifactId,
        ifMatchSha256: sha256,
        title: "Behavior Chart v2",
        htmlSource: "<html><head><title>Behavior Chart v2</title></head><body>v2</body></html>",
        fallbackMarkdown: "Chart fallback text v2",
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("updated");
    expect(updated.artifact?.title).toBe("Behavior Chart v2");
    expect(updated.artifact?.version).toBeGreaterThan(Number(created.artifact?.version));

    const { ctx: detachedCtx, sink: detachedSink } = mcpCtx();
    const detached = await handlers.upsert_document_artifact(
      principal,
      {
        documentId: doc.id,
        title: "Detached Behavior Chart",
        htmlSource:
          "<html><head><title>Detached Behavior Chart</title></head><body>detached</body></html>",
        fallbackMarkdown: "Detached chart fallback text",
        appendFenceToDocument: false,
      },
      detachedCtx,
    );
    expect(detached.action).toBe("created");
    // Without the fence embed there is no document receipt, so the sink carries the doc id alone.
    expect(detached.document).toBeUndefined();
    expect(detachedSink.documentId).toBe(doc.id);
  });

  test("strict schema rejects artifact payloads that omit required fields", () => {
    expect(upsertDocumentArtifactStrictSchema.safeParse({}).success).toBe(false);
    expect(
      upsertDocumentArtifactStrictSchema.safeParse({
        artifactId: asId(ID_PREFIXES.documentArtifact, "art_placeholder"),
      }).success,
    ).toBe(false);
  });

  test("lists audit logs with transport and action filters", async () => {
    const doc = await createDoc("Audit Log Doc");
    // A sink short-circuits `captureOrRecord`, so record through a sinkless context to persist rows.
    await handlers.manage_comment(
      principal,
      {
        action: "create",
        targetType: "document",
        targetId: doc.id,
        bodyMarkdown: "Audited comment body",
      },
      createExecutionContext({ transport: "mcp" }),
    );

    const logs = await handlers.get_audit_logs(
      principal,
      { transport: "mcp", action: "entity_comment.create", limit: 10, offset: 0 },
      mcpCtx().ctx,
    );
    expect(Array.isArray(logs.auditLogs)).toBe(true);
    expect(logs.auditLogs.every((log) => log.transport === "mcp")).toBe(true);
    expect(logs.auditLogs.some((log) => log.action === "entity_comment.create")).toBe(true);
  });
});

describe("manage_object handlers", () => {
  test("strict schemas require identifiers for get/update/delete subactions", () => {
    for (const action of ["get", "update", "delete"] as const) {
      expect(manageObjectTypeStrictSchema.safeParse({ action }).success).toBe(false);
    }
    for (const action of ["get", "update", "trash", "restore", "hard_delete"] as const) {
      expect(manageObjectStrictSchema.safeParse({ action }).success).toBe(false);
    }
  });

  test("governs custom object types and lists filtered objects", async () => {
    const typeId = "custom:mcp_behavior_asset";
    const createdType = await handlers.manage_object_type(
      principal,
      {
        action: "create",
        typeId,
        name: "MCP behavior asset",
        pluralName: "MCP behavior assets",
        icon: "database",
        description: "Behavior test type",
        capabilities: ["tags"],
        defaultLayout: "cards",
        allowAgentWrite: true,
      },
      mcpCtx().ctx,
    );
    expect(createdType.action).toBe("create");
    expect(createdType.objectType?.typeId).toBe(typeId);
    expect(createdType.objectType?.icon).toBe("database");
    expect(createdType.objectType?.description).toBe("Behavior test type");
    expect(createdType.objectType?.capabilities).toEqual(["tags"]);
    expect(createdType.objectType?.defaultLayout).toBe("cards");
    expect(createdType.objectType?.allowAgentWrite).toBe(true);

    const fetchedType = await handlers.manage_object_type(
      principal,
      { action: "get", typeId },
      mcpCtx().ctx,
    );
    expect(fetchedType.objectType?.typeId).toBe(typeId);
    await expectInkadeError(
      handlers.manage_object_type(
        principal,
        { action: "update", typeId, name: "Stale", expectedVersion: 99 },
        mcpCtx().ctx,
      ),
      { code: "VERSION_CONFLICT" },
    );
    const updatedType = await handlers.manage_object_type(
      principal,
      {
        action: "update",
        typeId,
        name: "MCP behavior asset v2",
        pluralName: "MCP behavior assets v2",
        icon: "file-text",
        description: "Updated desc",
        capabilities: ["tags", "links"],
        defaultLayout: "board",
        allowAgentWrite: false,
        expectedVersion: 1,
      },
      mcpCtx().ctx,
    );
    expect(updatedType.objectType?.name).toBe("MCP behavior asset v2");
    expect(updatedType.objectType?.pluralName).toBe("MCP behavior assets v2");
    expect(updatedType.objectType?.icon).toBe("file-text");
    expect(updatedType.objectType?.description).toBe("Updated desc");
    expect(updatedType.objectType?.capabilities).toEqual(["tags", "links"]);
    expect(updatedType.objectType?.defaultLayout).toBe("board");
    expect(updatedType.objectType?.allowAgentWrite).toBe(false);
    const listedTypes = await handlers.manage_object_type(
      principal,
      { action: "list" },
      mcpCtx().ctx,
    );
    expect(listedTypes.objectTypes?.map((type) => String(type.typeId))).toContain(typeId);

    const cover = await harness.instance.services.attachment.uploadAttachment(principal, {
      filename: "cover.png",
      mimeType: "image/png",
      bytes: new TextEncoder().encode("cover-bytes"),
    });
    const created = await handlers.manage_object(
      principal,
      {
        action: "create",
        typeId,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "MCP behavior object",
        summary: "Summary",
        icon: "Bookmark",
        coverBlobId: cover.attachment.id,
        trustTier: "collaborator_input",
        visibility: "user",
        data: { color: "amber" },
      },
      mcpCtx().ctx,
    );
    const objectId = requireId(ID_PREFIXES.object, created.object?.id, "created object id");
    expect(created.action).toBe("create");
    expect(created.object?.summary).toBe("Summary");
    expect(created.object?.icon).toBe("Bookmark");
    expect(created.object?.coverBlobId).toBe(cover.attachment.id);
    expect(created.object?.trustTier).toBe("collaborator_input");
    expect(created.object?.visibility).toBe("user");
    expect(created.object?.data).toEqual({ color: "amber" });

    const fetched = await handlers.manage_object(
      principal,
      { action: "get", objectId },
      mcpCtx().ctx,
    );
    expect(fetched.object?.id).toBe(objectId);
    const otherTypeId = "custom:mcp_behavior_other";
    await handlers.manage_object_type(
      principal,
      { action: "create", typeId: otherTypeId, name: "Other", pluralName: "Others" },
      mcpCtx().ctx,
    );
    await handlers.manage_object(
      principal,
      { action: "create", typeId: otherTypeId, spaceId: DEFAULT_SPACE_IDS.research, title: "Other object" },
      mcpCtx().ctx,
    );
    const byType = await handlers.manage_object(
      principal,
      { action: "list", typeId },
      mcpCtx().ctx,
    );
    expect(byType.objects?.map((object) => String(object.id))).toEqual([objectId]);
    const bySpace = await handlers.manage_object(
      principal,
      { action: "list", spaceId: DEFAULT_SPACE_IDS.research },
      mcpCtx().ctx,
    );
    expect(bySpace.objects?.map((object) => String(object.id))).toContain(objectId);
    const byTrust = await handlers.manage_object(
      principal,
      { action: "list", trustTier: "collaborator_input" },
      mcpCtx().ctx,
    );
    expect(byTrust.objects?.map((object) => String(object.id))).toContain(objectId);

    const updated = await handlers.manage_object(
      principal,
      {
        action: "update",
        objectId,
        title: "MCP behavior object v2",
        summary: "Summary v2",
        icon: "Star",
        coverBlobId: null,
        trustTier: "external_ingest",
        data: { color: "blue" },
        expectedVersion: 1,
      },
      mcpCtx().ctx,
    );
    expect(updated.object?.title).toBe("MCP behavior object v2");
    expect(updated.object?.summary).toBe("Summary v2");
    expect(updated.object?.icon).toBe("Star");
    expect(updated.object?.coverBlobId).toBeNull();
    expect(updated.object?.trustTier).toBe("external_ingest");
    expect(updated.object?.data).toEqual({ color: "blue" });
    const trashed = await handlers.manage_object(
      principal,
      { action: "trash", objectId },
      mcpCtx().ctx,
    );
    expect(trashed.action).toBe("trash");
    const restored = await handlers.manage_object(
      principal,
      { action: "restore", objectId },
      mcpCtx().ctx,
    );
    expect(restored.restored).toBe(true);
    const hardDeleted = await handlers.manage_object(
      principal,
      { action: "hard_delete", objectId },
      mcpCtx().ctx,
    );
    expect(hardDeleted.deleted).toBe(true);
    const deletedType = await handlers.manage_object_type(
      principal,
      { action: "delete", typeId },
      mcpCtx().ctx,
    );
    expect(deletedType.deleted).toBe(true);
  });
});

describe("core-spaces handlers", () => {
  test("ensure_space_path stamps created vs resolved audit summaries and update_space updates/preserves/clears every field", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const parentName = `CoreParent-${suffix}`;
    const childName = `CoreChild-${suffix}`;
    const altParentName = `CoreAltParent-${suffix}`;
    const guidanceDoc = await createDoc(`Guidance-${suffix}`);
    await harness.instance.services.document.attestOwnerDocument(principal, guidanceDoc.id);

    const ensureCreated = mcpCtx();
    const first = await handlers.ensure_space_path(
      principal,
      { path: [parentName, childName] },
      ensureCreated.ctx,
    );
    const firstLeafId = requireId(ID_PREFIXES.space, first.leafSpace.id, "first leafSpace id");
    expect(first.createdCount).toBe(2);
    expect(ensureCreated.sink.spaceId).toBe(firstLeafId);
    expect(ensureCreated.sink.resource).toBe(`space:${firstLeafId}`);
    expect(ensureCreated.sink.summary).toBe(
      `Ensured space path "${parentName}/${childName}" (created 2)`,
    );

    const ensureExisting = mcpCtx();
    const second = await handlers.ensure_space_path(
      principal,
      { path: [parentName, childName] },
      ensureExisting.ctx,
    );
    expect(second.createdCount).toBe(0);
    expect(second.leafSpace.id).toBe(first.leafSpace.id);
    expect(ensureExisting.sink.summary).toBe(
      `Resolved existing space path "${parentName}/${childName}"`,
    );

    const altParent = await harness.instance.services.space.createSpace(principal, {
      name: altParentName,
      slug: `core-alt-${suffix}`,
    });

    const newSlug = `core-updated-${suffix}`;
    const updateAll = mcpCtx();
    const updatedAll = await handlers.update_space(
      principal,
      {
        spaceId: String(first.leafSpace.id),
        parentId: altParent.slug,
        name: `Renamed-${suffix}`,
        slug: newSlug,
        icon: "compass",
        color: "#123456",
        defaultKind: "outline",
        guidanceDocId: guidanceDoc.id,
        sortOrder: 77,
      },
      updateAll.ctx,
    );
    expect(updateAll.sink.spaceId).toBe(firstLeafId);
    expect(updateAll.sink.resource).toBe(`space:${firstLeafId}`);
    expect(updateAll.sink.summary).toBe(`Updated space "Renamed-${suffix}"`);
    expect(updatedAll.space).toMatchObject({
      id: first.leafSpace.id,
      parentId: altParent.id,
      name: `Renamed-${suffix}`,
      slug: newSlug,
      icon: "compass",
      color: "#123456",
      defaultKind: "outline",
      guidanceDocId: guidanceDoc.id,
      sortOrder: 77,
    });

    // Updating only name leaves every omitted field untouched (parentId/slug/icon/color/defaultKind/guidanceDocId/sortOrder).
    const updatedNameOnly = await handlers.update_space(
      principal,
      { spaceId: newSlug, name: `RenamedAgain-${suffix}` },
      mcpCtx().ctx,
    );
    expect(updatedNameOnly.space).toMatchObject({
      id: first.leafSpace.id,
      parentId: altParent.id,
      name: `RenamedAgain-${suffix}`,
      slug: newSlug,
      icon: "compass",
      color: "#123456",
      defaultKind: "outline",
      guidanceDocId: guidanceDoc.id,
      sortOrder: 77,
    });

    // Explicit null clears parentId and guidanceDocId back to root / unset.
    const cleared = await handlers.update_space(
      principal,
      { spaceId: newSlug, parentId: null, guidanceDocId: null },
      mcpCtx().ctx,
    );
    expect(cleared.space.parentId).toBeNull();
    expect(cleared.space.guidanceDocId ?? null).toBeNull();
    expect(
      (await harness.instance.services.space.getSpace(principal, firstLeafId)).guidanceDocId,
    ).toBeNull();
    expect(cleared.space.slug).toBe(newSlug);
    expect(cleared.space.icon).toBe("compass");
    expect(cleared.space.color).toBe("#123456");
    expect(cleared.space.defaultKind).toBe("outline");
    expect(cleared.space.sortOrder).toBe(77);
  });
});

describe("mcp resolvers", () => {
  test("resolveSpaceRefForMcp and resolveDocumentRefForMcp handle empty, paths, slugs, names, and ambiguity", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    await expectInkadeError(resolveSpaceRefForMcp(harness.instance.services, principal, "   "), {
      code: "VALIDATION_ERROR",
    });
    await expectInkadeError(resolveDocumentRefForMcp(harness.instance.services, principal, "   "), {
      code: "VALIDATION_ERROR",
    });

    const p1 = await harness.instance.services.space.createSpace(principal, {
      name: `DisplayParent-${suffix}`,
      slug: `dp-slug-${suffix}`,
    });
    const p2 = await harness.instance.services.space.createSpace(principal, {
      name: `OtherParent-${suffix}`,
      slug: `op-slug-${suffix}`,
    });
    const c1 = await harness.instance.services.space.createSpace(principal, {
      parentId: p1.id,
      name: `SharedChild-${suffix}`,
      slug: `unique-child-slug-${suffix}`,
    });
    const c2 = await harness.instance.services.space.createSpace(principal, {
      parentId: p2.id,
      name: `SharedChild-${suffix}`,
      slug: `other-child-slug-${suffix}`,
    });

    // Display-name slash path resolves unambiguously via namePathOf.
    expect(
      await resolveSpaceRefForMcp(
        harness.instance.services,
        principal,
        `DisplayParent-${suffix}/SharedChild-${suffix}`,
      ),
    ).toBe(c1.id);
    // Exact slug match (case-insensitive) resolves.
    expect(
      await resolveSpaceRefForMcp(
        harness.instance.services,
        principal,
        `UNIQUE-CHILD-SLUG-${suffix}`.toUpperCase(),
      ),
    ).toBe(c1.id);
    // Unique display name resolves.
    expect(
      await resolveSpaceRefForMcp(harness.instance.services, principal, `DisplayParent-${suffix}`),
    ).toBe(p1.id);
    // Ambiguous display name throws CONFLICT.
    await expectInkadeError(
      resolveSpaceRefForMcp(harness.instance.services, principal, `SharedChild-${suffix}`),
      { code: "CONFLICT" },
    );
    // Missing space throws NOT_FOUND.
    await expectInkadeError(
      resolveSpaceRefForMcp(harness.instance.services, principal, `no-such-space-${suffix}`),
      { code: "NOT_FOUND" },
    );

    // Ambiguous document slug across two spaces throws CONFLICT; space-qualified path resolves.
    const dupSlug = `dup-doc-${suffix}`;
    const doc1 = await harness.instance.services.document.createDocument(principal, {
      spaceId: c1.id,
      kind: "article",
      title: `Dup 1 ${suffix}`,
      slug: dupSlug,
      contentMarkdown: "one",
    });
    await harness.instance.services.document.createDocument(principal, {
      spaceId: c2.id,
      kind: "article",
      title: `Dup 2 ${suffix}`,
      slug: dupSlug,
      contentMarkdown: "two",
    });
    await expectInkadeError(resolveDocumentRefForMcp(harness.instance.services, principal, dupSlug), {
      code: "CONFLICT",
    });
    expect(
      await resolveDocumentRefForMcp(
        harness.instance.services,
        principal,
        `unique-child-slug-${suffix}/${dupSlug}`,
      ),
    ).toBe(doc1.id);
    expect(
      await resolveDocumentRefForMcp(harness.instance.services, principal, String(doc1.id)),
    ).toBe(doc1.id);
  });

  test("executeEnsureSpacePath respects parentId, leaf-only options, slug fallback matching, and scoping by parent", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const guidanceDoc = await createDoc(`EnsureGuidance-${suffix}`);
    await harness.instance.services.document.attestOwnerDocument(principal, guidanceDoc.id);
    const parentA = await harness.instance.services.space.createSpace(principal, {
      name: `EnsureA-${suffix}`,
      slug: `ensure-a-${suffix}`,
    });
    const parentB = await harness.instance.services.space.createSpace(principal, {
      name: `EnsureB-${suffix}`,
      slug: `ensure-b-${suffix}`,
    });
    const childUnderB = await harness.instance.services.space.createSpace(principal, {
      parentId: parentB.id,
      name: `Branch-${suffix}`,
      slug: `branch-b-${suffix}`,
    });

    // Multi-level creation under parentA must NOT reuse childUnderB and must apply leaf-only fields only to leaf.
    const created = await executeEnsureSpacePath(
      harness.instance.services,
      principal,
      {
        parentId: parentA.slug,
        path: [`Branch-${suffix}`, `Leaf-${suffix}`],
        slug: `leaf-custom-${suffix}`,
        icon: "layers",
        color: "#00aa88",
        guidanceDocId: guidanceDoc.id,
        sortOrder: 42,
      },
      mcpCtx().ctx,
    );
    expect(created.createdCount).toBe(2);
    const mid = created.spaces[0]!;
    const leaf = created.leafSpace;
    expect(mid.id).not.toBe(childUnderB.id);
    expect(mid.parentId).toBe(parentA.id);
    expect(mid.slug).not.toBe(`leaf-custom-${suffix}`);
    expect(mid.icon).toBeNull();
    expect(mid.guidanceDocId).toBeNull();
    expect(mid.sortOrder).toBe(0);
    expect(leaf.parentId).toBe(mid.id);
    expect(leaf.slug).toBe(`leaf-custom-${suffix}`);
    expect(leaf.icon).toBe("layers");
    expect(leaf.guidanceDocId).toBe(guidanceDoc.id);
    expect(leaf.sortOrder).toBe(42);

    // Matches existing space by name alone when slug differs completely.
    const nameOnlySpace = await harness.instance.services.space.createSpace(principal, {
      name: `NameOnlyMatch-${suffix}`,
      slug: `totally-unrelated-${suffix}`,
    });
    const matchedByName = await executeEnsureSpacePath(
      harness.instance.services,
      principal,
      { path: [`NameOnlyMatch-${suffix}`] },
      mcpCtx().ctx,
    );
    expect(matchedByName.createdCount).toBe(0);
    expect(matchedByName.leafSpace.id).toBe(nameOnlySpace.id);

    // Passing parentId: null creates at root.
    const rootRes = await executeEnsureSpacePath(
      harness.instance.services,
      principal,
      { parentId: null, path: [`RootSeg-${suffix}`] },
      mcpCtx().ctx,
    );
    expect(rootRes.leafSpace.parentId).toBeNull();

    // Matches existing space by slug === segmentLower even when name and args.slug both differ.
    const customNamed = await harness.instance.services.space.createSpace(principal, {
      name: `Totally Different ${suffix}`,
      slug: `literal-slug-${suffix}`,
    });
    const matchedBySlug = await executeEnsureSpacePath(
      harness.instance.services,
      principal,
      {
        path: [`literal-slug-${suffix}`],
        slug: `override-leaf-${suffix}`,
      },
      mcpCtx().ctx,
    );
    expect(matchedBySlug.createdCount).toBe(0);
    expect(matchedBySlug.leafSpace.id).toBe(customNamed.id);

    // Empty path throws VALIDATION_ERROR.
    await expectInkadeError(
      executeEnsureSpacePath(harness.instance.services, principal, { path: [] }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
  });

  test("executeUpsertDocument validates inputs, creates with icon/docStatus, updates all patch fields, preserves omitted fields, and retries slug races", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    // Missing both documentId and spaceId -> VALIDATION_ERROR.
    await expectInkadeError(
      executeUpsertDocument(
        harness.instance.services,
        principal,
        { title: "Orphan upsert" },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );

    const slug = `upsert-slug-${suffix}`;
    const created = await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Upsert v1 ${suffix}`,
        slug,
        icon: "sparkles",
        docStatus: "draft",
        contentMarkdown: "Initial body",
      },
      mcpCtx().ctx,
    );
    expect(created.action).toBe("created");
    expect(created.document.icon).toBe("sparkles");
    expect(created.document.docStatus).toBe("draft");

    // Upsert by slug updates every field including docStatus, sourceUrl, pinned, contentMarkdown, and changeSummary.
    const updated = await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug,
        title: `Upsert v2 ${suffix}`,
        docStatus: "evergreen",
        contentMarkdown: "Updated body v2",
        sourceUrl: "https://example.com/upsert-v2",
        pinned: true,
        changeSummary: "Promoted to evergreen",
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("updated");
    expect(updated.document.id).toBe(created.document.id);
    expect(updated.document.title).toBe(`Upsert v2 ${suffix}`);
    expect(updated.document.docStatus).toBe("evergreen");
    expect(updated.document.contentMarkdown).toBe("Updated body v2");
    expect(updated.document.sourceUrl).toBe("https://example.com/upsert-v2");
    expect(updated.document.pinned).toBe(true);
    const revs = await harness.instance.services.document.listRevisionsPage(
      principal,
      created.document.id,
      {},
    );
    expect(revs.revisions.some((r) => r.changeSummary === "Promoted to evergreen")).toBe(true);

    // Upsert by slug with only title preserves omitted fields.
    const partial = await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug,
        title: `Upsert v3 ${suffix}`,
      },
      mcpCtx().ctx,
    );
    expect(partial.action).toBe("updated");
    expect(partial.document.title).toBe(`Upsert v3 ${suffix}`);
    expect(partial.document.docStatus).toBe("evergreen");
    expect(partial.document.contentMarkdown).toBe("Updated body v2");
    expect(partial.document.sourceUrl).toBe("https://example.com/upsert-v2");
    expect(partial.document.pinned).toBe(true);

    // Upsert by slug with stale expectedVersion rejects with VERSION_CONFLICT.
    await expectInkadeError(
      executeUpsertDocument(
        harness.instance.services,
        principal,
        { spaceId: DEFAULT_SPACE_IDS.research, slug, title: "Stale", expectedVersion: 99 },
        mcpCtx().ctx,
      ),
      { code: "VERSION_CONFLICT" },
    );

    // Upsert renaming with syncBacklinks: true updates wikilinks in referencing document.
    const backlinkRefDoc = await harness.instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `RefDoc-${suffix}`,
      contentMarkdown: `See [[Upsert v3 ${suffix}]] for details.`,
    });
    await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug,
        title: `Upsert v4 ${suffix}`,
        syncBacklinks: true,
      },
      mcpCtx().ctx,
    );
    const refreshedRef = await harness.instance.services.document.getDocument(principal, backlinkRefDoc.id);
    expect(refreshedRef.contentMarkdown).toContain(`[[Upsert v4 ${suffix}]]`);

    // Create with dailyDate passes dailyDate through to createDocument.
    const dailyCreated = await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "outline",
        title: `Daily ${suffix}`,
        dailyDate: "2026-08-15",
      },
      mcpCtx().ctx,
    );
    expect(dailyCreated.action).toBe("created");
    expect(dailyCreated.document.dailyDate).toBe("2026-08-15");

    // Direct upsert without slug creates a separate document (never matches by slug).
    const noSlugCreated = await executeUpsertDocument(
      harness.instance.services,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `No slug ${suffix}`,
        contentMarkdown: "No slug body",
      },
      mcpCtx().ctx,
    );
    expect(noSlugCreated.action).toBe("created");
    expect(noSlugCreated.document.id).not.toBe(created.document.id);

    // Concurrent slug CONFLICT triggers single bounded retry and resolves to updated.
    const raceSlug = `upsert-race-${suffix}`;
    let createAttempts = 0;
    const raceDoc = Object.create(harness.instance.services.document) as typeof harness.instance.services.document;
    Object.defineProperty(raceDoc, "createDocument", {
      value: async (
        p: typeof principal,
        input: Parameters<typeof harness.instance.services.document.createDocument>[1],
        ctx: ExecutionContext | undefined,
        parsed?: Parameters<typeof harness.instance.services.document.createDocument>[3],
      ) => {
        createAttempts += 1;
        if (createAttempts === 1) {
          await harness.instance.services.document.createDocument(p, {
            ...input,
            title: `Race Winner ${suffix}`,
          });
          throw new InkadeError("CONFLICT", "Document slug already exists");
        }
        return harness.instance.services.document.createDocument(p, input, ctx, parsed);
      },
    });
    const raceServices: typeof harness.instance.services = {
      ...harness.instance.services,
      document: raceDoc,
    };
    const raced = await executeUpsertDocument(
      raceServices,
      principal,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug: raceSlug,
        title: `Race Retry ${suffix}`,
        contentMarkdown: "Retried body",
      },
      mcpCtx().ctx,
    );
    expect(createAttempts).toBe(1);
    expect(raced.action).toBe("updated");
    expect(raced.document.title).toBe(`Race Retry ${suffix}`);

    // Without slug, CONFLICT must NOT retry and must bubble up directly.
    const nonRetryDoc = Object.create(harness.instance.services.document) as typeof harness.instance.services.document;
    Object.defineProperty(nonRetryDoc, "createDocument", {
      value: () => Promise.reject(new InkadeError("CONFLICT", "Non-slug conflict")),
    });
    const nonRetryServices: typeof harness.instance.services = {
      ...harness.instance.services,
      document: nonRetryDoc,
    };
    await expectInkadeError(
      executeUpsertDocument(
        nonRetryServices,
        principal,
        { spaceId: DEFAULT_SPACE_IDS.research, title: `No Retry ${suffix}` },
        mcpCtx().ctx,
      ),
      { code: "CONFLICT" },
    );

    // Non-Inkade errors (even with code: "CONFLICT"), non-CONFLICT InkadeErrors, and daily outline conflicts are never retried.
    const plainErrorDoc = Object.create(harness.instance.services.document) as typeof harness.instance.services.document;
    Object.defineProperty(plainErrorDoc, "createDocument", {
      value: () => Promise.reject(Object.assign(new Error("boom"), { code: "CONFLICT" })),
    });
    const plainErrorServices: typeof harness.instance.services = {
      ...harness.instance.services,
      document: plainErrorDoc,
    };
    let plainErr: unknown;
    try {
      await executeUpsertDocument(
        plainErrorServices,
        principal,
        { spaceId: DEFAULT_SPACE_IDS.research, slug: `err-${suffix}`, title: "Boom" },
        mcpCtx().ctx,
      );
    } catch (err) {
      plainErr = err;
    }
    expect(plainErr).toBeInstanceOf(Error);
    expect((plainErr as Error).message).toBe("boom");

    const validationErrorDoc = Object.create(harness.instance.services.document) as typeof harness.instance.services.document;
    Object.defineProperty(validationErrorDoc, "createDocument", {
      value: () => Promise.reject(new InkadeError("VALIDATION_ERROR", "not-a-conflict")),
    });
    const validationErrorServices: typeof harness.instance.services = {
      ...harness.instance.services,
      document: validationErrorDoc,
    };
    await expectInkadeError(
      executeUpsertDocument(
        validationErrorServices,
        principal,
        { spaceId: DEFAULT_SPACE_IDS.research, slug: `val-${suffix}`, title: "Val" },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );
  });
});
