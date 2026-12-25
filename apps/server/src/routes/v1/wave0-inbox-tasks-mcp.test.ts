import { describe, expect, test } from "bun:test";
import { asApprovalId, type EntityCommentId } from "@inkade/core";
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

    // 3. Thread waiting item + 4. Comment reply item (self-authored stays on doc, agent reply enters inbox)
    const comment = await owner.comments.create({
      targetType: "document",
      targetId: archivedResearch.id,
      anchorKind: "text_quote",
      anchor: { quote: "Generated brief" },
      bodyMarkdown: "Check accuracy",
    });
    await owner.comments.reply(comment.id, { bodyMarkdown: "Self note on figure 2." });
    await agentClient.comments.reply(comment.id, { bodyMarkdown: "Agent verified figure 2." });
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
    expect(fullFeed.counts.comment_reply).toBe(1);
    expect(fullFeed.counts.total).toBe(4);
    expect(fullFeed.items.length).toBe(3);
    expect(fullFeed.nextCursor).not.toBeNull();

    const page2 = await owner.inbox.feed({ limit: 3, cursor: fullFeed.nextCursor ?? undefined });
    expect(page2.items.length).toBe(1);
    expect(page2.nextCursor).toBeNull();
    const allKinds = new Set([...fullFeed.items, ...page2.items].map((item) => item.kind));
    expect([...allKinds].sort()).toEqual(["agent_update", "comment_reply", "thread_waiting", "triage"]);

    // Filter by kind: only the agent reply enters comment_reply, while self-authored comments stay on doc
    const repliesOnly = await owner.inbox.feed({ kind: "comment_reply" });
    expect(repliesOnly.items).toHaveLength(1);
    expect(repliesOnly.items.every((item) => item.kind === "comment_reply" && item.authorType === "agent")).toBe(true);
    const docComments = await owner.comments.list({ targetType: "document", targetId: archivedResearch.id });
    expect(docComments.some((c) => c.id === comment.id)).toBe(true);
    expect(docComments).toHaveLength(3);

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
      await harness.instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Normal Research Note ${i}`,
        contentMarkdown: `Body ${i}`,
      });
    }

    const top500 = await harness.instance.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, {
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
    await harness.instance.kernel.work.deleteProject(DEFAULT_WORKSPACE_ID, prjToDelete.id);

    const afterFeed = await owner.inbox.feed({ includeRead: true, kind: "thread_waiting" });
    expect(afterFeed.counts.thread_waiting).toBe(1);
    expect(afterFeed.items.map((i) => i.kind === "thread_waiting" ? i.target.entityId : null)).toEqual([prjActive.id]);
  });

  test("InboxFeedService validates cursor shape, paginates same-timestamp cross-stream ties, honors read/approval states, and filters outline_node targets", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-inbox-edge-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    // Non-object JSON cursor (array) must be rejected with 400 VALIDATION_ERROR
    const arrayCursor = Buffer.from("[]", "utf8").toString("base64url");
    await expectInkadeError(owner.inbox.feed({ cursor: arrayCursor }), {
      status: 400,
      code: "VALIDATION_ERROR",
    });

    // Build same-timestamp triage + agent_update + comment_reply items to test cross-stream cursor ties
    const tiedTs = "2026-06-01T12:00:00.000Z";
    const tiedClip = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Tied Clip",
      contentMarkdown: "Tied inbox clip",
    });
    const tiedAgentDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tied Agent Doc",
      contentMarkdown: "Initial",
    });
    const humanOnlyDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Human Edited Only Doc",
      contentMarkdown: "Edited by human only",
    });
    const agentTok = await owner.tokens.create({
      name: "edge-agent-writer",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    const agentClient = createInkadeClient({ baseUrl: harness.baseUrl, token: agentTok.rawToken });
    await agentClient.documents.update(tiedAgentDoc.id, {
      expectedVersion: tiedAgentDoc.version,
      contentMarkdown: "Agent edit",
    });
    const tiedComment = await owner.comments.create({
      targetType: "document",
      targetId: tiedAgentDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Tied owner comment",
    });
    const tiedAgentReply = await agentClient.comments.reply(tiedComment.id, {
      bodyMarkdown: "Tied agent reply",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET updated_at = ? WHERE id IN (?, ?)")
      .run(tiedTs, tiedClip.id, tiedAgentDoc.id);
    harness.instance.sqlite
      .query("UPDATE entity_comments SET updated_at = ? WHERE id IN (?, ?)")
      .run(tiedTs, tiedComment.id, tiedAgentReply.id);

    // Walk limit=1 across tied timestamps: every eligible item appears exactly once in deterministic desc order
    const seenIds: string[] = [];
    let cursor: string | undefined;
    for (let step = 0; step < 6; step += 1) {
      const page = await owner.inbox.feed({ limit: 1, ...(cursor ? { cursor } : {}) });
      for (const item of page.items) seenIds.push(item.id);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seenIds.length).toBe(3);
    expect(new Set(seenIds).size).toBe(3);
    expect(seenIds).toEqual([...seenIds].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0)));
    expect(seenIds).toContain(`triage:${tiedClip.id}`);
    expect(seenIds).toContain(`agent_update:${tiedAgentDoc.id}`);
    expect(seenIds).toContain(tiedAgentReply.id);
    expect(seenIds).not.toContain(tiedComment.id);

    // Exact limit equal to total eligible items must not report a bogus nextCursor
    const exactPage = await owner.inbox.feed({ limit: 3 });
    expect(exactPage.items).toHaveLength(3);
    expect(exactPage.nextCursor).toBeNull();

    // Mark agent update read: hidden when includeRead=false, visible as isRead=true when includeRead=true;
    // human-edited doc must never leak into agent_update even when includeRead=true.
    await owner.documents.markAgentUpdateRead(tiedAgentDoc.id);
    const unreadAgentFeed = await owner.inbox.feed({ kind: "agent_update", includeRead: false });
    expect(unreadAgentFeed.items).toHaveLength(0);
    const readAgentFeed = await owner.inbox.feed({ kind: "agent_update", includeRead: true });
    expect(readAgentFeed.items.map((i) => i.kind === "agent_update" ? i.documentId : null)).toEqual([
      tiedAgentDoc.id,
    ]);
    expect(readAgentFeed.items[0]?.isRead).toBe(true);
    expect(readAgentFeed.items.some((i) => i.kind === "agent_update" && i.documentId === humanOnlyDoc.id)).toBe(false);

    // Thread bindings with pendingApproval: undecided shows as unread; decided shows only when includeRead=true
    const decidedBinding = await owner.threadBindings.upsert({
      target: { entityType: "document", entityId: tiedAgentDoc.id },
      title: "Decided Approval Thread",
      adeKind: "codex",
      externalThreadId: "ext_decided_approval",
      status: "running",
      pendingApproval: {
        id: asApprovalId("apr_decided_1"),
        action: "Publish spec",
        risk: "low",
        decision: "approved",
        decidedAt: "2026-06-01T12:05:00.000Z",
      },
    });
    const pendingBinding = await owner.threadBindings.upsert({
      target: { entityType: "document", entityId: tiedAgentDoc.id },
      title: "Undecided Approval Thread",
      adeKind: "codex",
      externalThreadId: "ext_undecided_approval",
      status: "running",
      pendingApproval: {
        id: asApprovalId("apr_pending_1"),
        action: "Deploy schema",
        risk: "high",
        decision: null,
      },
    });
    const unreadWaiting = await owner.inbox.feed({ kind: "thread_waiting", includeRead: false });
    expect(unreadWaiting.items.map((i) => i.kind === "thread_waiting" ? i.bindingId : null)).toEqual([
      pendingBinding.id,
    ]);
    expect(unreadWaiting.items[0]?.isRead).toBe(false);

    const allWaiting = await owner.inbox.feed({ kind: "thread_waiting", includeRead: true });
    expect(allWaiting.items.some((i) => i.kind === "thread_waiting" && i.bindingId === decidedBinding.id && i.isRead)).toBe(true);
    expect(allWaiting.items.some((i) => i.kind === "thread_waiting" && i.bindingId === pendingBinding.id && !i.isRead)).toBe(true);

    // Outline node waiting bindings respect live node, soft-deleted node, and trashed host document
    const outlineDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Host",
      contentMarkdown: "",
    });
    const activeNode = await owner.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Active outline task",
    });
    const deletedNode = await owner.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Deleted outline task",
    });
    const activeNodeBinding = await owner.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: activeNode.id },
      title: "Active Outline Thread",
      adeKind: "cursor",
      externalThreadId: "ext_outline_active",
      status: "waiting_input",
    });
    const deletedNodeBinding = await owner.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: deletedNode.id },
      title: "Deleted Outline Thread",
      adeKind: "cursor",
      externalThreadId: "ext_outline_deleted",
      status: "waiting_input",
    });
    harness.instance.sqlite
      .query("UPDATE outline_nodes SET deleted_at = '2026-06-01T12:10:00.000Z' WHERE id = ?")
      .run(deletedNode.id);

    const withOutlineWaiting = await owner.inbox.feed({ kind: "thread_waiting", includeRead: false });
    expect(withOutlineWaiting.items.some((i) => i.kind === "thread_waiting" && i.bindingId === activeNodeBinding.id)).toBe(true);
    expect(withOutlineWaiting.items.some((i) => i.kind === "thread_waiting" && i.bindingId === deletedNodeBinding.id)).toBe(false);

    await owner.documents.trash(outlineDoc.id);
    const afterTrashOutline = await owner.inbox.feed({ kind: "thread_waiting", includeRead: false });
    expect(afterTrashOutline.items.some((i) => i.kind === "thread_waiting" && i.bindingId === activeNodeBinding.id)).toBe(false);
  });

  test("[K04] 101 self-authored annotations stay on document, exit inbox counts, and never bury subsequent capture or agent reply", async () => {
    const harness = await startTestServer({ prefix: "inkade-k04-self-notes-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const capture = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Important Buried Capture",
      contentMarkdown: "Capture body",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?")
      .run(capture.id);

    const article = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Annotated Research Paper",
      contentMarkdown: "Research body with many self-annotations.",
    });

    const agentTok = await owner.tokens.create({
      name: "k04-agent",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], includeDescendants: true, denyHardDelete: true },
    });
    const agentClient = createInkadeClient({ baseUrl: harness.baseUrl, token: agentTok.rawToken });

    // Create 101 self-authored annotations strictly newer than the capture.
    const selfCommentIds: EntityCommentId[] = [];
    for (let i = 0; i < 101; i += 1) {
      const cmt = await owner.comments.create({
        targetType: "document",
        targetId: article.id,
        anchorKind: "entity",
        bodyMarkdown: `Self reading note #${i}`,
      });
      selfCommentIds.push(cmt.id);
      const ts = new Date(Date.parse("2026-12-01T00:00:00.000Z") + i * 1000).toISOString();
      harness.instance.sqlite
        .query("UPDATE entity_comments SET updated_at = ? WHERE id = ?")
        .run(ts, cmt.id);
    }

    const agentReply = await agentClient.comments.reply(selfCommentIds[0]!, {
      bodyMarkdown: "Agent answer on note #0",
    });
    harness.instance.sqlite
      .query("UPDATE entity_comments SET updated_at = '2026-06-01T00:00:00.000Z' WHERE id = ?")
      .run(agentReply.id);

    const feed = await owner.inbox.feed({ limit: 50 });
    expect(feed.counts.triage).toBe(1);
    expect(feed.counts.comment_reply).toBe(1);
    expect(feed.counts.actionableCount).toBe(1);
    expect(feed.counts.commentUnread).toBe(1);
    expect(feed.items.some((i) => i.kind === "triage" && i.documentId === capture.id)).toBe(true);
    expect(feed.items.some((i) => i.kind === "comment_reply" && i.commentId === agentReply.id)).toBe(true);
    expect(
      feed.items.some((i) => i.kind === "comment_reply" && selfCommentIds.includes(i.commentId)),
    ).toBe(false);

    // Original 101 self-authored annotations remain fully intact on the document.
    const listed = await owner.comments.list({ targetType: "document", targetId: article.id, limit: 200 });
    expect(listed.length).toBe(102);
  });

  test("[K04] mixed-stream pagination with allowedTrustTiers pushdown stays strictly descending with zero cross-page duplicates", async () => {
    const harness = await startTestServer({ prefix: "inkade-k04-watermark-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const ownerOnlyTok = await owner.tokens.create({
      name: "k04-owner-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
    });
    const scopedReader = createInkadeClient({ baseUrl: harness.baseUrl, token: ownerOnlyTok.rawToken });

    // Create 3 newest agent_authored clips + 2 owner_authored clips (2026-12-07 / 2026-12-06)
    const agentClipIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const d = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: `Agent Clip #${i}`,
        contentMarkdown: "Agent clip body",
      });
      agentClipIds.push(d.id);
      const ts = `2026-12-1${i}T00:00:00.000Z`;
      harness.instance.sqlite
        .query("UPDATE documents SET trust_tier = 'agent_authored', updated_at = ? WHERE id = ?")
        .run(ts, d.id);
    }

    const ownerDocA = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Owner Clip Dec 7",
      contentMarkdown: "Owner A",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET trust_tier = 'owner_authored', updated_at = '2026-12-07T00:00:00.000Z' WHERE id = ?")
      .run(ownerDocA.id);

    const ownerDocB = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Owner Clip Dec 6",
      contentMarkdown: "Owner B",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET trust_tier = 'owner_authored', updated_at = '2026-12-06T00:00:00.000Z' WHERE id = ?")
      .run(ownerDocB.id);

    const researchDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Note",
      contentMarkdown: "Research",
    });
    const oldComment = await owner.comments.create({
      targetType: "document",
      targetId: researchDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Older owner_authored comment",
    });
    harness.instance.sqlite
      .query("UPDATE entity_comments SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?")
      .run(oldComment.id);

    const page1 = await scopedReader.inbox.feed({ limit: 2 });
    expect(page1.counts.triage).toBe(2);
    expect(page1.items.map((i) => i.id)).toEqual([`triage:${ownerDocA.id}`, `triage:${ownerDocB.id}`]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await scopedReader.inbox.feed({ limit: 2, cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.id)).toEqual([oldComment.id]);
    expect(page2.nextCursor).toBeNull();

    const combinedIds = [...page1.items, ...page2.items].map((i) => i.id);
    expect(new Set(combinedIds).size).toBe(combinedIds.length);
  });

  test("thread_waiting passes document/outline/task trustTier through scope checks under allowedTrustTiers", async () => {
    const harness = await startTestServer({ prefix: "inkade-inbox-trust-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const scopedToken = await owner.tokens.create({
      name: "trust-scoped-inbox",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
      },
    });
    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Waiting Doc",
      contentMarkdown: "body",
    });
    const outlineDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Waiting Outline",
      contentMarkdown: "",
    });
    const node = await owner.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Waiting node",
    });
    const task = await owner.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Waiting Task",
      parseQuickSyntax: false,
    });
    for (const target of [
      { entityType: "document" as const, entityId: doc.id },
      { entityType: "outline_node" as const, entityId: node.id },
      { entityType: "task" as const, entityId: task.id },
    ]) {
      await owner.threadBindings.upsert({
        target,
        title: `Waiting ${target.entityType}`,
        adeKind: "codex",
        externalThreadId: `ext_wait_${target.entityType}_${target.entityId}`,
        status: "waiting_input",
      });
    }
    const scoped = createInkadeClient({ baseUrl: harness.baseUrl, token: scopedToken.rawToken });
    const feed = await scoped.inbox.feed({ kind: "thread_waiting", includeRead: true });
    expect(feed.counts.thread_waiting).toBe(3);
    expect(
      new Set(
        feed.items
          .filter((item) => item.kind === "thread_waiting")
          .map((item) => item.target.entityType),
      ),
    ).toEqual(new Set(["document", "outline_node", "task"]));
  });
});
