import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  asId,
  createOrderKeyBetween,
  ID_PREFIXES,
  MCP_TOOLSETS,
  type BrandedId,
  type IdPrefix,
  type InkadeToolArgsMap,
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
    activeToolsets: [...MCP_TOOLSETS],
  });
});

afterAll(async () => {
  await harness.cleanup();
});

describe("manage_comment handler", () => {
  test("creates, replies (commentId and parentId), updates, resolves, lists, and deletes threads", async () => {
    const doc = await createDoc("Comment Behavior Doc");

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
      },
      mcpCtx().ctx,
    );
    expect(created.action).toBe("create");
    const rootId = requireId(ID_PREFIXES.entityComment, created.comment?.id, "created comment id");
    expect(created.comment?.bodyMarkdown).toBe("First observation");
    expect(created.comment?.anchorKind).toBe("text_quote");

    const { ctx: replyCtx, sink: replySink } = mcpCtx();
    const reply = await handlers.manage_comment(
      principal,
      { action: "reply", commentId: rootId, bodyMarkdown: "Reply via commentId" },
      replyCtx,
    );
    expect(reply.action).toBe("reply");
    expect(reply.comment?.parentId).toBe(rootId);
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
        status: "resolved",
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("update");
    expect(updated.comment?.bodyMarkdown).toBe("Revised reply body");
    expect(updated.comment?.status).toBe("resolved");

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
      { action: "list", spaceId: "research", limit: 1 },
      mcpCtx().ctx,
    );
    expect(spaceScoped.action).toBe("list");
    expect(spaceScoped.comments?.length).toBeLessThanOrEqual(1);
    expect(spaceScoped.threads).toBeUndefined();

    const openThreadsOnly = await handlers.manage_comment(
      principal,
      { action: "list", targetType: "document", targetId: doc.id, status: "open" },
      mcpCtx().ctx,
    );
    expect(
      openThreadsOnly.threads?.every((t) => requireRecord(t.root, "thread root").status === "open"),
    ).toBe(true);

    const deleted = await handlers.manage_comment(
      principal,
      { action: "delete", commentId: requireId(ID_PREFIXES.entityComment, replyViaParent.comment?.id, "parent reply id") },
      mcpCtx().ctx,
    );
    expect(deleted.action).toBe("delete");
    expect(deleted.deleted).toBe(true);
  });

  test("rejects missing required arguments with VALIDATION_ERROR", async () => {
    const ctx = mcpCtx().ctx;
    await expectInkadeError(handlers.manage_comment(principal, { action: "create" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "targetType is required",
    });
    await expectInkadeError(
      handlers.manage_comment(principal, { action: "create", targetType: "document" }, ctx),
      { code: "VALIDATION_ERROR", messageIncludes: "targetId is required" },
    );
    await expectInkadeError(handlers.manage_comment(principal, { action: "reply" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "commentId or parentId is required",
    });
    await expectInkadeError(
      handlers.manage_comment(
        principal,
        { action: "reply", commentId: asId(ID_PREFIXES.entityComment, "cmt_missing") },
        ctx,
      ),
      { code: "VALIDATION_ERROR", messageIncludes: "bodyMarkdown is required" },
    );
    for (const action of ["update", "resolve", "delete"] as const) {
      await expectInkadeError(handlers.manage_comment(principal, { action }, ctx), {
        code: "VALIDATION_ERROR",
        messageIncludes: "commentId is required when action is",
      });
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
    const task = await harness.instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Link target task",
    });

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

    const dstFiltered = await handlers.manage_entity_link(
      principal,
      { action: "list", dstType: "task", dstId: task.id, includeUnresolved: true },
      mcpCtx().ctx,
    );
    expect(dstFiltered.links?.map((l) => String(l.id))).toEqual([linkId]);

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

  test("rejects create/update/delete calls that omit required identifiers", async () => {
    const ctx = mcpCtx().ctx;
    await expectInkadeError(handlers.manage_entity_link(principal, { action: "create" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "srcType is required",
    });
    await expectInkadeError(
      handlers.manage_entity_link(principal, { action: "create", srcType: "document" }, ctx),
      { code: "VALIDATION_ERROR", messageIncludes: "srcId is required" },
    );
    await expectInkadeError(
      handlers.manage_entity_link(
        principal,
        { action: "create", srcType: "document", srcId: "doc_placeholder" },
        ctx,
      ),
      { code: "VALIDATION_ERROR", messageIncludes: "dstType is required" },
    );
    await expectInkadeError(handlers.manage_entity_link(principal, { action: "update" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "linkId is required when action is 'update'",
    });
    await expectInkadeError(handlers.manage_entity_link(principal, { action: "delete" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "linkId is required when action is 'delete'",
    });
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

    const mixed = await handlers.query_entities(
      principal,
      {
        entityTypes: ["document", "task", "project", "entity_comment", "entity_link"],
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
      "document",
      "entity_comment",
      "entity_link",
      "project",
      "task",
    ]);
    expect(itemsOf("document").find((item) => item.id === doc.id)?.title).toBe("Mixed Query Doc");
    expect(itemsOf("task").find((item) => item.id === task.id)?.title).toBe("Mixed query task");
    expect(itemsOf("project").find((item) => item.id === project.id)?.name).toBe(
      "Mixed Query Project",
    );
    const commentItem = itemsOf("entity_comment").find((item) => item.id === comment.id);
    expect(commentItem?.targetId).toBe(doc.id);
    expect(commentItem?.bodyMarkdown).toBe("Mixed query comment body");
    const linkItem = itemsOf("entity_link").find((item) => item.id === link.id);
    expect(linkItem?.srcId).toBe(doc.id);
    expect(linkItem?.dstId).toBe(task.id);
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

    const statusScoped = await handlers.query_entities(
      principal,
      { entityTypes: ["task"], statusId: tagged.statusId, limit: 50, responseFormat: "concise" },
      mcpCtx().ctx,
    );
    expect(statusScoped.items.map((item) => String(item.id))).toContain(tagged.id);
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

    const explicitOrderKey = createOrderKeyBetween(null, null);
    const reorderWithOrderKey: InkadeToolArgsMap["manage_task"] & { orderKey: string } = {
      action: "reorder",
      taskId,
      orderKey: explicitOrderKey,
    };
    const reordered = await handlers.manage_task(principal, reorderWithOrderKey, mcpCtx().ctx);
    expect(reordered.action).toBe("reorder");
    expect(reordered.task?.orderKey).toBe(explicitOrderKey);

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

  test("rejects create/update calls that omit required arguments", async () => {
    const ctx = mcpCtx().ctx;
    await expectInkadeError(handlers.manage_task(principal, { action: "create" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "spaceId is required when action is 'create'",
    });
    await expectInkadeError(
      handlers.manage_task(principal, { action: "create", spaceId: "projects" }, ctx),
      { code: "VALIDATION_ERROR", messageIncludes: "title is required when action is 'create'" },
    );
    for (const action of ["get", "update", "delete", "complete", "reorder"] as const) {
      await expectInkadeError(handlers.manage_task(principal, { action }, ctx), {
        code: "VALIDATION_ERROR",
        messageIncludes: "taskId is required when action is",
      });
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
    expect(createSink.resource).toBe(`project:${projectId}`);

    const fetched = await handlers.manage_project(
      principal,
      { action: "get", projectId },
      mcpCtx().ctx,
    );
    expect(fetched.action).toBe("get");
    expect(fetched.project?.id).toBe(projectId);
    expect(fetched.milestones).toEqual([]);

    const updated = await handlers.manage_project(
      principal,
      {
        action: "update",
        projectId,
        name: "Project Behavior Subject (revised)",
        summary: "Revised summary",
        status: "paused",
      },
      mcpCtx().ctx,
    );
    expect(updated.action).toBe("update");
    expect(updated.project?.name).toBe("Project Behavior Subject (revised)");
    expect(updated.project?.status).toBe("paused");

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

  test("rejects create/update/milestone calls that omit required arguments", async () => {
    const ctx = mcpCtx().ctx;
    await expectInkadeError(handlers.manage_project(principal, { action: "create" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "spaceId is required when action is 'create'",
    });
    await expectInkadeError(
      handlers.manage_project(principal, { action: "create", spaceId: "projects" }, ctx),
      { code: "VALIDATION_ERROR", messageIncludes: "name is required when action is 'create'" },
    );
    for (const action of ["get", "update", "archive", "upsert_milestone"] as const) {
      await expectInkadeError(handlers.manage_project(principal, { action }, ctx), {
        code: "VALIDATION_ERROR",
        messageIncludes: "projectId is required when action is",
      });
    }
    await expectInkadeError(handlers.manage_project(principal, { action: "delete_milestone" }, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "milestoneId is required when action is 'delete_milestone'",
    });
    await expectInkadeError(
      handlers.manage_project(
        principal,
        { action: "upsert_milestone", projectId: asId(ID_PREFIXES.project, "prj_placeholder") },
        ctx,
      ),
      { code: "VALIDATION_ERROR", messageIncludes: "Milestone name is required" },
    );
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

  test("rejects artifact payloads that fail the strict handler schema", async () => {
    const ctx = mcpCtx().ctx;
    await expectInkadeError(handlers.upsert_document_artifact(principal, {}, ctx), {
      code: "VALIDATION_ERROR",
      messageIncludes: "Invalid upsert_document_artifact arguments",
    });
    await expectInkadeError(
      handlers.upsert_document_artifact(
        principal,
        { artifactId: asId(ID_PREFIXES.documentArtifact, "art_placeholder") },
        ctx,
      ),
      { code: "VALIDATION_ERROR", messageIncludes: "Invalid upsert_document_artifact arguments" },
    );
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
  test("requires identifiers for get/update/delete subactions", async () => {
    await expectInkadeError(
      handlers.manage_object_type(principal, { action: "get" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object_type(principal, { action: "update" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object_type(principal, { action: "delete" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object(principal, { action: "get" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object(principal, { action: "update" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object(principal, { action: "trash" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object(principal, { action: "restore" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.manage_object(principal, { action: "hard_delete" }, mcpCtx().ctx),
      { code: "VALIDATION_ERROR" },
    );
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
        allowAgentWrite: true,
      },
      mcpCtx().ctx,
    );
    expect(createdType.action).toBe("create");
    expect(createdType.objectType?.typeId).toBe(typeId);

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
      { action: "update", typeId, name: "MCP behavior asset v2", expectedVersion: 1 },
      mcpCtx().ctx,
    );
    expect(updatedType.objectType?.name).toBe("MCP behavior asset v2");
    const listedTypes = await handlers.manage_object_type(
      principal,
      { action: "list" },
      mcpCtx().ctx,
    );
    expect(listedTypes.objectTypes?.map((type) => String(type.typeId))).toContain(typeId);

    const created = await handlers.manage_object(
      principal,
      {
        action: "create",
        typeId,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "MCP behavior object",
        summary: "Summary",
        data: { color: "amber" },
      },
      mcpCtx().ctx,
    );
    const objectId = requireId(ID_PREFIXES.object, created.object?.id, "created object id");
    expect(created.action).toBe("create");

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
      { action: "list", trustTier: "owner_authored" },
      mcpCtx().ctx,
    );
    expect(byTrust.objects?.map((object) => String(object.id))).toContain(objectId);

    const updated = await handlers.manage_object(
      principal,
      {
        action: "update",
        objectId,
        title: "MCP behavior object v2",
        expectedVersion: 1,
      },
      mcpCtx().ctx,
    );
    expect(updated.object?.title).toBe("MCP behavior object v2");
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
