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
  test("document-anchored highlights validate cleanly without mutating quote requirements", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-hl-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Highlight Host Doc",
      contentMarkdown: "Long architectural exploration.",
    });

    const docLevel = await owner.highlights.create(doc.id, {
      anchorKind: "document",
      noteMarkdown: "Follow up on section sequencing",
    });
    expect(docLevel.anchorKind).toBe("document");
    expect(docLevel.quote).toBe("");
    expect(docLevel.anchorStatus).toBe("anchored");

    // Quote highlight with blank quote rejects
    await expectInkadeError(
      owner.highlights.create(doc.id, {
        anchorKind: "quote",
        quote: "   ",
        noteMarkdown: "Needs non-empty quote",
      }),
      { status: 400 },
    );

    // Document highlight with blank noteMarkdown rejects
    await expectInkadeError(
      owner.highlights.create(doc.id, {
        anchorKind: "document",
        noteMarkdown: "   ",
      }),
      { status: 400 },
    );
  });

  test("tasks support sourceDocId/sourceHighlightId provenance without mutating source article and filter via docId", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-tasks-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const originalMd = "# Original Spec\n\nParagraph that must never be mutated by task extraction.";
    const article = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Source Article",
      contentMarkdown: originalMd,
    });
    const highlight = await owner.highlights.create(article.id, {
      anchorKind: "quote",
      quote: "must never be mutated",
      noteMarkdown: "Turn into follow-up task",
    });
    const hostOutline = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Task Host Outline",
      contentMarkdown: "",
    });

    const createdTask = await owner.tasks.create({
      documentId: hostOutline.id,
      contentMarkdown: "Verify zero markdown mutation",
      priority: "p1",
      sourceDocId: article.id,
      sourceHighlightId: highlight.id,
    });
    expect(createdTask.node.sourceDocId).toBe(article.id);
    expect(createdTask.node.sourceHighlightId).toBe(highlight.id);

    // Article body and version remain untouched
    const reloadedArticle = await owner.documents.get(article.id);
    expect(reloadedArticle.contentMarkdown).toBe(originalMd);
    expect(reloadedArticle.version).toBe(article.version);

    // GET /api/v1/tasks?docId=... matches both host outline tasks and provenance-linked tasks on article
    const tasksByArticle = await owner.tasks.list({ docId: article.id });
    expect(tasksByArticle.map((t) => t.node.id)).toEqual([createdTask.node.id]);

    const tasksByOutline = await owner.tasks.list({ docId: hostOutline.id });
    expect(tasksByOutline.map((t) => t.node.id)).toEqual([createdTask.node.id]);

    // Scoped token without access to Research receives 404 when linking sourceDocId from Research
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
    await expectInkadeError(
      inboxClient.tasks.create({
        documentId: hostOutline.id,
        contentMarkdown: "Should not probe hidden source doc",
        sourceDocId: article.id,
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

    // 3. Thread waiting item + 4. Highlight reply item
    const hl = await owner.highlights.create(archivedResearch.id, {
      anchorKind: "quote",
      quote: "Generated brief",
      noteMarkdown: "Check accuracy",
    });
    await owner.highlights.addComment(hl.id, { bodyMarkdown: "Please verify figure 2." });
    await owner.threadBindings.upsert({
      documentId: archivedResearch.id,
      title: "Research Review Thread",
      adeKind: "codex",
      externalThreadId: "ext_inbox_wait_1",
      status: "waiting_input",
    });

    const fullFeed = await owner.inbox.feed({ limit: 2 });
    expect(fullFeed.counts.triage).toBe(1);
    expect(fullFeed.counts.agent_update).toBe(1);
    expect(fullFeed.counts.thread_waiting).toBe(1);
    expect(fullFeed.counts.highlight_reply).toBe(1);
    expect(fullFeed.counts.total).toBe(4);
    expect(fullFeed.items.length).toBe(2);
    expect(fullFeed.nextCursor).not.toBeNull();

    const page2 = await owner.inbox.feed({ limit: 2, cursor: fullFeed.nextCursor ?? undefined });
    expect(page2.items.length).toBe(2);
    expect(page2.nextCursor).toBeNull();
    const allKinds = new Set([...fullFeed.items, ...page2.items].map((item) => item.kind));
    expect([...allKinds].sort()).toEqual(["agent_update", "highlight_reply", "thread_waiting", "triage"]);

    // Filter by kind
    const repliesOnly = await owner.inbox.feed({ kind: "highlight_reply" });
    expect(repliesOnly.items).toHaveLength(1);
    expect(repliesOnly.items[0]?.kind).toBe("highlight_reply");

    // Archive clip triage -> hidden unless includeRead=true
    await owner.documents.update(clipDoc.id, {
      expectedVersion: clipDoc.version,
      triage: { archived: true },
    });
    const activeAfterArchive = await owner.inbox.feed({ kind: "triage" });
    expect(activeAfterArchive.items).toHaveLength(0);
    const withRead = await owner.inbox.feed({ kind: "triage", includeRead: true });
    expect(withRead.items.some((item) => item.documentId === clipDoc.id && item.isRead)).toBe(true);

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
    expect(scopedFeed.counts.highlight_reply).toBe(0);
  });

  test("MCP upsert_document, create_highlight, upsert_task, and list_tasks expose Wave 0A fields end-to-end", async () => {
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

    const hlRes = await callMcpToolJson<{
      highlight: { id: string; anchorKind: string; quote: string };
    }>(mcp.client, "create_highlight", {
      documentId: docRes.json.document.id,
      anchorKind: "document",
      noteMarkdown: "MCP document-level review note",
    });
    expect(hlRes.isError).toBe(false);
    expect(hlRes.json.highlight.anchorKind).toBe("document");
    expect(hlRes.json.highlight.quote).toBe("");

    const outlineRes = await callMcpToolJson<{ document: { id: string } }>(mcp.client, "upsert_document", {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "MCP Outline Target",
      contentMarkdown: "",
    });
    expect(outlineRes.isError).toBe(false);

    const taskRes = await callMcpToolJson<{
      node: { id: string; sourceDocId?: string; sourceHighlightId?: string };
    }>(mcp.client, "upsert_task", {
      documentId: outlineRes.json.document.id,
      title: "Task created from MCP highlight",
      sourceDocId: docRes.json.document.id,
      sourceHighlightId: hlRes.json.highlight.id,
    });
    expect(taskRes.isError).toBe(false);
    expect(taskRes.json.node.sourceDocId).toBe(docRes.json.document.id);
    expect(taskRes.json.node.sourceHighlightId).toBe(hlRes.json.highlight.id);

    const listedTasks = await callMcpToolJson<{ tasks: Array<{ id: string }> }>(mcp.client, "list_tasks", {
      docId: docRes.json.document.id,
      status: "open",
    });
    expect(listedTasks.isError).toBe(false);
    expect(listedTasks.json.tasks.map((t) => t.id)).toEqual([taskRes.json.node.id]);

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
});
