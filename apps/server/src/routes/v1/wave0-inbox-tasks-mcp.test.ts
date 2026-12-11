import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  callMcpToolJson,
  connectMcpClient,
  expectInkadeError,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("Wave 0A routes & MCP: document highlights, task provenance/docId, and inbox feed", () => {
  test("entity-anchored comments validate cleanly without mutating quote requirements", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-hl-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment Host Doc",
      contentMarkdown: "Long architectural exploration.",
    });

    const docLevel = await owner.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Follow up on section sequencing",
    });
    expect(docLevel.anchorKind).toBe("entity");
    expect(docLevel.anchor).toBeNull();

    // Text-quote comment with blank quote rejects
    await expectInkadeError(
      owner.comments.create({
        targetType: "document",
        targetId: doc.id,
        anchorKind: "text_quote",
        anchor: { quote: "   " },
        bodyMarkdown: "Needs non-empty quote",
      }),
      { status: 400 },
    );

    // Entity comment with blank bodyMarkdown rejects
    await expectInkadeError(
      owner.comments.create({
        targetType: "document",
        targetId: doc.id,
        anchorKind: "entity",
        bodyMarkdown: "   ",
      }),
      { status: 400 },
    );
  });

  test("tasks link provenance to documents/comments without mutating source article and enforce space scope", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-tasks-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const originalMd = "# Original Spec\n\nParagraph that must never be mutated by task extraction.";
    const article = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Source Article",
      contentMarkdown: originalMd,
    });
    const comment = await owner.comments.create({
      targetType: "document",
      targetId: article.id,
      anchorKind: "text_quote",
      anchor: { quote: "must never be mutated" },
      bodyMarkdown: "Turn into follow-up task",
    });

    const createdTask = await owner.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Verify zero markdown mutation",
      priority: "p1",
    });
    const docLink = await owner.links.create({
      srcType: "task",
      srcId: createdTask.id,
      dstType: "document",
      dstId: article.id,
      relationKind: "derived_from",
    });
    expect(docLink.dstId).toBe(article.id);
    expect(comment.targetId).toBe(article.id);

    // Article body and version remain untouched
    const reloadedArticle = await owner.documents.get(article.id);
    expect(reloadedArticle.contentMarkdown).toBe(originalMd);
    expect(reloadedArticle.version).toBe(article.version);

    const tasksInInbox = await owner.tasks.list({ spaceId: DEFAULT_SPACE_IDS.inbox });
    expect(tasksInInbox.map((t) => t.id)).toEqual([createdTask.id]);

    const linkedToArticle = await owner.links.list({
      srcType: "task",
      dstType: "document",
      dstId: article.id,
    });
    expect(linkedToArticle.map((l) => l.srcId)).toEqual([createdTask.id]);

    // Scoped token without access to Research receives 404 when linking provenance to Research doc
    const inboxToken = await owner.tokens.create({
      name: "inbox-only-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const inboxClient = createInkadeClient({ baseUrl: harness.baseUrl, token: inboxToken.rawToken });
    const scopedTask = await inboxClient.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Scoped inbox task",
    });
    await expectInkadeError(
      inboxClient.links.create({
        srcType: "task",
        srcId: scopedTask.id,
        dstType: "document",
        dstId: article.id,
        relationKind: "derived_from",
      }),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("GET /api/v1/inbox/feed aggregates all 4 kinds with cursor pagination, filters, counts, and scope isolation", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-inbox-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    // 1. Triage item (clip in inbox)
    const clipDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Inbox Clip Triage",
      contentMarkdown: "Clip content",
    });

    // 2. Agent update item + archived triage (when includeRead=true)
    const archivedResearch = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Agent Brief Doc",
      contentMarkdown: "Generated brief",
    });
    const agentUpdaterToken = await owner.tokens.create({
      name: "agent-brief-updater",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const agentClient = createInkadeClient({ baseUrl: harness.baseUrl, token: agentUpdaterToken.rawToken });
    await agentClient.documents.update(archivedResearch.id, {
      expectedVersion: archivedResearch.version,
      contentMarkdown: "Generated brief (agent updated)",
    });

    // 3. Thread waiting item + 4. Comment reply item
    const comment = await owner.comments.create({
      targetType: "document",
      targetId: archivedResearch.id,
      anchorKind: "text_quote",
      anchor: { quote: "Generated brief" },
      bodyMarkdown: "Check accuracy",
    });
    await owner.comments.reply(comment.id, { bodyMarkdown: "Please verify figure 2." });
    await owner.threadBindings.upsert({
      target: { entityType: "document", entityId: archivedResearch.id },
      title: "Research Review Thread",
      adeKind: "codex",
      externalThreadId: "ext_inbox_wait_1",
      status: "waiting_input",
    });

    const fullFeed = await owner.inbox.feed({ limit: 3 });
    expect(fullFeed.counts.triage).toBe(1);
    expect(fullFeed.counts.agent_update).toBe(1);
    expect(fullFeed.counts.thread_waiting).toBe(1);
    expect(fullFeed.counts.comment_reply).toBe(2);
    expect(fullFeed.counts.total).toBe(5);
    expect(fullFeed.items.length).toBe(3);
    expect(fullFeed.nextCursor).not.toBeNull();

    const page2 = await owner.inbox.feed({ limit: 3, cursor: fullFeed.nextCursor ?? undefined });
    expect(page2.items.length).toBe(2);
    expect(page2.nextCursor).toBeNull();
    const allKinds = new Set([...fullFeed.items, ...page2.items].map((item) => item.kind));
    expect([...allKinds].sort()).toEqual(["agent_update", "comment_reply", "thread_waiting", "triage"]);

    // Filter by kind
    const repliesOnly = await owner.inbox.feed({ kind: "comment_reply" });
    expect(repliesOnly.items).toHaveLength(2);
    expect(repliesOnly.items.every((item) => item.kind === "comment_reply")).toBe(true);

    // Archive clip triage -> hidden unless includeRead=true
    await owner.documents.update(clipDoc.id, {
      expectedVersion: clipDoc.version,
      triage: { archived: true },
    });
    const activeAfterArchive = await owner.inbox.feed({ kind: "triage" });
    expect(activeAfterArchive.items).toHaveLength(0);
    const withRead = await owner.inbox.feed({ kind: "triage", includeRead: true });
    expect(
      withRead.items.some((item) => item.kind === "triage" && item.documentId === clipDoc.id && item.isRead),
    ).toBe(true);

    // Scope isolation: inbox-only token sees only inbox triage items, zero research items
    const inboxToken = await owner.tokens.create({
      name: "inbox-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const inboxClient = createInkadeClient({ baseUrl: harness.baseUrl, token: inboxToken.rawToken });
    const scopedFeed = await inboxClient.inbox.feed({ includeRead: true });
    expect(scopedFeed.items.every((item) => item.spaceId === DEFAULT_SPACE_IDS.inbox)).toBe(true);
    expect(scopedFeed.counts.agent_update).toBe(0);
    expect(scopedFeed.counts.thread_waiting).toBe(0);
    expect(scopedFeed.counts.comment_reply).toBe(0);
  });

  test("MCP upsert_document, manage_comment, manage_task, and query_entities expose V2 fields end-to-end", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-mcp-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const tokenRes = await owner.tokens.create({
      name: "mcp-wave0-writer",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const mcp = await connectMcpClient(harness.baseUrl, { token: tokenRes.rawToken });

    const docRes = await callMcpToolJson<{
      document: { id: string; icon?: string; docStatus?: string };
    }>(mcp.client, "upsert_document", {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP Icon Doc",
      contentMarkdown: "MCP research notes",
      icon: "🧪",
      docStatus: "draft",
    });
    expect(docRes.isError).toBe(false);
    expect(docRes.json.document.icon).toBe("🧪");
    expect(docRes.json.document.docStatus).toBe("draft");

    const commentRes = await callMcpToolJson<{
      comment: { id: string; anchorKind: string; targetType: string; targetId: string };
    }>(mcp.client, "manage_comment", {
      action: "create",
      targetType: "document",
      targetId: docRes.json.document.id,
      anchorKind: "entity",
      bodyMarkdown: "MCP document-level review note",
    });
    expect(commentRes.isError).toBe(false);
    expect(commentRes.json.comment.anchorKind).toBe("entity");
    expect(commentRes.json.comment.targetId).toBe(docRes.json.document.id);

    const taskRes = await callMcpToolJson<{
      task: { id: string; spaceId: string; title: string };
    }>(mcp.client, "manage_task", {
      action: "create",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Task created from MCP comment",
    });
    expect(taskRes.isError).toBe(false);
    expect(taskRes.json.task.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);

    const linkRes = await callMcpToolJson<{
      link: { id: string; dstType: string; dstId: string | null };
    }>(mcp.client, "manage_entity_link", {
      action: "create",
      srcType: "task",
      srcId: taskRes.json.task.id,
      dstType: "document",
      dstId: docRes.json.document.id,
      relationKind: "derived_from",
    });
    expect(linkRes.isError).toBe(false);
    expect(linkRes.json.link.dstId).toBe(docRes.json.document.id);

    const listedTasks = await callMcpToolJson<{ items: Array<{ id: string }> }>(
      mcp.client,
      "query_entities",
      {
        entityTypes: ["task"],
        spaceId: DEFAULT_SPACE_IDS.inbox,
      },
    );
    expect(listedTasks.isError).toBe(false);
    expect(listedTasks.json.items.map((t) => t.id)).toEqual([taskRes.json.task.id]);

    await mcp.close();
  });

  test("GET /api/v1/inbox/feed returns older unread/inbox/triage docs buried behind 520 newer normal articles", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-inbox-pushdown-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const buriedInboxDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Buried Inbox Triage Note",
      contentMarkdown: "Older inbox note",
    });
    const buriedUnreadAgentDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Buried Unread Agent Update",
      contentMarkdown: "Initial draft",
    });
    const agentToken = await owner.tokens.create({
      name: "buried-agent-writer",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], includeDescendants: true, denyHardDelete: true },
    });
    const agentClient = createInkadeClient({ baseUrl: harness.baseUrl, token: agentToken.rawToken });
    await agentClient.documents.update(buriedUnreadAgentDoc.id, {
      expectedVersion: buriedUnreadAgentDoc.version,
      contentMarkdown: "Updated by agent",
    });

    const createdMarkedUnreadDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Buried Marked Unread Article",
      contentMarkdown: "Triage marked unread",
    });
    const buriedMarkedUnreadDoc = await owner.documents.update(createdMarkedUnreadDoc.id, {
      expectedVersion: createdMarkedUnreadDoc.version,
      triage: { markedUnread: true },
    });

    // Guarantee all three candidates are strictly older than the 520 newer normal articles.
    harness.instance.sqlite
      .query("UPDATE documents SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id IN (?, ?, ?)")
      .run(buriedInboxDoc.id, buriedUnreadAgentDoc.id, buriedMarkedUnreadDoc.id);

    for (let i = 0; i < 520; i += 1) {
      await harness.instance.repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Normal Research Note ${i}`,
        contentMarkdown: `Body ${i}`,
      });
    }

    const top500 = await harness.instance.repos.document.listDocuments(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    expect(top500.some((d) => d.id === buriedInboxDoc.id)).toBe(false);
    expect(top500.some((d) => d.id === buriedUnreadAgentDoc.id)).toBe(false);
    expect(top500.some((d) => d.id === buriedMarkedUnreadDoc.id)).toBe(false);

    const feed = await owner.inbox.feed({ limit: 50 });
    expect(feed.counts.total).toBe(3);
    expect(feed.items.some((i) => i.kind === "triage" && i.documentId === buriedInboxDoc.id)).toBe(true);
    expect(feed.items.some((i) => i.kind === "agent_update" && i.documentId === buriedUnreadAgentDoc.id)).toBe(true);
    expect(feed.items.some((i) => i.kind === "triage" && i.documentId === buriedMarkedUnreadDoc.id)).toBe(true);
  });

  test("[R2 P2-1] InboxFeedService filters out waiting_input bindings targeting archived or deleted projects", async () => {
    const harness = await startTestServer({ prefix: "inkade-r2-p2-1-inbox-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const prjActive = await owner.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Active Project",
    });
    const prjToArchive = await owner.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Archived Project",
    });
    const prjToDelete = await owner.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Deleted Project",
    });

    await owner.threadBindings.upsert({
      target: { entityType: "project", entityId: prjActive.id },
      title: "Active Project Thread",
      adeKind: "codex",
      externalThreadId: "ext_prj_wait_active",
      status: "waiting_input",
    });
    await owner.threadBindings.upsert({
      target: { entityType: "project", entityId: prjToArchive.id },
      title: "Archived Project Thread",
      adeKind: "codex",
      externalThreadId: "ext_prj_wait_archived",
      status: "waiting_input",
    });
    await owner.threadBindings.upsert({
      target: { entityType: "project", entityId: prjToDelete.id },
      title: "Deleted Project Thread",
      adeKind: "codex",
      externalThreadId: "ext_prj_wait_deleted",
      status: "waiting_input",
    });

    const beforeFeed = await owner.inbox.feed({ includeRead: true, kind: "thread_waiting" });
    expect(beforeFeed.counts.thread_waiting).toBe(3);

    await owner.projects.archive(prjToArchive.id);
    await harness.instance.repos.project.deleteProject(DEFAULT_WORKSPACE_ID, prjToDelete.id);

    const afterFeed = await owner.inbox.feed({ includeRead: true, kind: "thread_waiting" });
    expect(afterFeed.counts.thread_waiting).toBe(1);
    expect(afterFeed.items.map((i) => i.kind === "thread_waiting" ? i.target.entityId : null)).toEqual([prjActive.id]);
  });
});
