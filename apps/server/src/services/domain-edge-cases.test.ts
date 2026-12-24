import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asAuditBatchId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { assertMergedOutlineDocumentLimits } from "./outline/types.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../test/harness.ts";

registerAutoCleanup();

describe("Core domain services: edge cases, invariants, and transactional rollbacks", () => {
  test("outline-service: batchMutate INVALID_PARENT_CYCLE rolls back entire batch; rollover idempotency, checked-parent promotion & cross-doc mirror 403 rollback", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-domain-outline-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    const outlineDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Invariants Doc",
      contentMarkdown: "",
    });

    // 1. batchMutate with INVALID_PARENT_CYCLE (self-mirror) rolls back earlier create/update in the same batch
    const seedNode = await instance.services.outline.createNode(owner, {
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Seed outline node",
    });
    const beforeBatchNodes = await instance.services.outline.listNodes(owner, outlineDoc.id);
    const beforeCount = beforeBatchNodes.length;
    await expectInkadeError(
      instance.services.outline.batchMutate(owner, {
        documentId: outlineDoc.id,
        operations: [
          {
            op: "create",
            tempId: "tmp_rollback_check",
            parentNodeId: null,
            contentMarkdown: "MUST_ROLL_BACK_NODE",
          },
          {
            op: "update",
            nodeId: seedNode.id,
            mirrorOfNodeId: seedNode.id,
          },
        ],
      }),
      { status: 422, code: "INVALID_PARENT_CYCLE" },
    );

    const afterFailedBatchNodes = await instance.services.outline.listNodes(owner, outlineDoc.id);
    expect(afterFailedBatchNodes).toHaveLength(beforeCount);
    expect(afterFailedBatchNodes.some((n) => n.contentMarkdown === "MUST_ROLL_BACK_NODE")).toBe(
      false,
    );

    // 2. rolloverUncheckedNodesInTx: same-doc idempotency (returns []) & unchecked child under checked parent promoted to top-level
    const sameDocRolled = await instance.services.outline.rolloverUncheckedNodes(
      owner,
      outlineDoc.id,
      outlineDoc.id,
    );
    expect(sameDocRolled).toEqual([]);

    const sourceDay = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Source Day",
      contentMarkdown: "",
    });
    const targetDay = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Target Day",
      contentMarkdown: "",
    });

    const checkedParent = await instance.services.outline.createNode(owner, {
      documentId: sourceDay.id,
      parentNodeId: null,
      contentMarkdown: "Completed parent epic",
      checked: true,
    });
    await instance.services.outline.createNode(owner, {
      documentId: sourceDay.id,
      parentNodeId: checkedParent.id,
      contentMarkdown: "Remaining child task",
      checked: false,
    });

    const rolled = await instance.services.outline.rolloverUncheckedNodes(
      owner,
      sourceDay.id,
      targetDay.id,
    );
    expect(rolled).toHaveLength(1);
    expect(rolled[0]!.contentMarkdown).toBe("Remaining child task");
    expect(rolled[0]!.parentNodeId).toBeNull();

    // 4. Mirror across documents: a token with write on Research but NO write on Inbox keeps its own
    // edit and the out-of-scope mirror target is skipped (parity with the sync-push mirror path).
    const inboxOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Inbox Mirror Target",
      contentMarkdown: "",
    });
    const researchOrigin = await instance.services.outline.createNode(owner, {
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Original mirror text",
      checked: false,
    });
    const mirrorCreated = await instance.services.outline.createMirrorNode(
      owner,
      researchOrigin.id,
      { targetDocumentId: inboxOutline.id, parentNodeId: null },
    );
    expect(mirrorCreated.node.mirrorOfNodeId).toBe(researchOrigin.id);

    const researchOnlyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });

    const updatedOrigin = await instance.services.outline.updateNode(
      researchOnlyWriter,
      researchOrigin.id,
      { contentMarkdown: "AUTHORIZED_SOURCE_EDIT" },
    );
    expect(updatedOrigin.contentMarkdown).toBe("AUTHORIZED_SOURCE_EDIT");

    const originAfterSkip = (
      await instance.services.outline.listNodes(owner, outlineDoc.id)
    ).find((n) => n.id === researchOrigin.id);
    const mirrorAfterSkip = (
      await instance.services.outline.listNodes(owner, inboxOutline.id)
    ).find((n) => n.id === mirrorCreated.node.id);
    expect(originAfterSkip?.contentMarkdown).toBe("AUTHORIZED_SOURCE_EDIT");
    expect(mirrorAfterSkip?.contentMarkdown).toBe("Original mirror text");
  });

  test("document-service: inline #tag triggers tagAllowlist 403; promote(keepLink:true) on read-only source 403; task creation respects space write scope boundaries", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-domain-document-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    // 1. Inline #tag in markdown body is evaluated against tagAllowlist (403 on #secret only; allowed when inline #work matches)
    const workTagToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });

    await expectInkadeError(
      instance.services.document.createDocument(workTagToken, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Inline Tag Bypass Attempt",
        contentMarkdown: "Body mentions #secret inline tag only",
        tags: [],
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const inlineAllowedDoc = await instance.services.document.createDocument(workTagToken, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Inline Tag Allowed Doc",
      contentMarkdown: "Body carries inline #work tag",
      tags: [],
    });
    expect(inlineAllowedDoc.id).toBeTruthy();

    // 2. promoteOutlineSubtreeToArticle(keepLinkInNode: true) fails 403 when token only has read on source doc
    const sourceOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      title: "Daily Source Outline",
      contentMarkdown: "",
    });
    const subNode = await instance.services.outline.createNode(owner, {
      documentId: sourceOutline.id,
      parentNodeId: null,
      contentMarkdown: "Idea worth promoting",
    });

    // Token has write on Research, but cannot write to Daily -> read-only source fails with keepLinkInNode=true
    const readOnlyToken = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      instance.services.document.promoteOutlineSubtreeToArticle(readOnlyToken, subNode.id, {
        documentId: sourceOutline.id,
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        keepLinkInNode: true,
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Token with write ONLY on Research (no access to Daily) sees the hidden source as absent.
    const researchWriteOnly = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      instance.services.document.promoteOutlineSubtreeToArticle(researchWriteOnly, subNode.id, {
        documentId: sourceOutline.id,
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        keepLinkInNode: true,
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // 3. Task creation respects space write scope boundaries and rejects read-only principals
    const dailyOnlyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.daily],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const dailyTask = await instance.services.task.createTask(dailyOnlyWriter, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      title: "Scoped daily task",
    });
    expect(dailyTask.spaceId).toBe(DEFAULT_SPACE_IDS.daily);

    await expectInkadeError(
      instance.services.task.createTask(dailyOnlyWriter, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Out-of-scope task",
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const readOnlyNoWrite = makeScopedPrincipal({
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      instance.services.task.createTask(readOnlyNoWrite, {
        spaceId: DEFAULT_SPACE_IDS.daily,
        title: "Read-only should fail",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
  });

  test("task-service: sequential recurring tasks advance dates accurately and preserve edited spawned occurrences on uncomplete", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-domain-md-tasks-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    const firstTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "First recurring task",
      scheduledDate: "2026-12-06",
      recurrenceRule: "daily",
      parseQuickSyntax: false,
    });
    const secondTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Second recurring task",
      scheduledDate: "2026-12-06",
      recurrenceRule: "weekly",
      parseQuickSyntax: false,
    });

    const firstRes = await instance.services.task.completeTask(owner, firstTask.id, true);
    expect(firstRes.completedAt).not.toBeNull();
    expect(firstRes.spawnedNextTaskId).not.toBeNull();
    const firstSpawned = await instance.services.task.getTask(owner, firstRes.spawnedNextTaskId!);
    expect(firstSpawned.scheduledDate).toBe("2026-12-07");

    // Editing the spawned occurrence (version > 1) preserves it if source task is uncompleted
    const editedSpawned = await instance.services.task.updateTask(owner, firstSpawned.id, {
      title: "First recurring task (edited notes)",
    });
    expect(editedSpawned.version).toBeGreaterThan(1);
    await instance.services.task.completeTask(owner, firstTask.id, false);
    const preserved = await instance.services.task.getTask(owner, firstSpawned.id);
    expect(preserved.trashedAt).toBeNull();
    expect(preserved.title).toBe("First recurring task (edited notes)");

    const secondRes = await instance.services.task.completeTask(owner, secondTask.id, true);
    expect(secondRes.completedAt).not.toBeNull();
    expect(secondRes.spawnedNextTaskId).not.toBeNull();
    const secondSpawned = await instance.services.task.getTask(owner, secondRes.spawnedNextTaskId!);
    expect(secondSpawned.scheduledDate).toBe("2026-12-13");
  });

  test("ingest-service: webhook 61st call 429 rate limit, RSS partial-failure isolation, >25MB audio 400, >1MB webhook 400 & unauth /ingest/audio 401", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-domain-ingest-",
      localAutoAuth: false,
    });
    const owner = makeOwnerPrincipal();

    // 1. Webhook rate limit: 60 succeed, 61st returns 429 RATE_LIMITED
    const webhookRes = await instance.services.ingest.createWebhook(owner, {
      name: "Rate Limit Hook",
      targetSpaceId: DEFAULT_SPACE_IDS.inbox,
      defaultKind: "clip",
    });

    for (let i = 1; i <= 60; i += 1) {
      await instance.services.ingest.ingestByWebhookToken(webhookRes.rawToken, {
        title: `Hook Item ${i}`,
        contentMarkdown: `Body ${i}`,
        tags: [],
      });
    }
    await expectInkadeError(
      instance.services.ingest.ingestByWebhookToken(webhookRes.rawToken, {
        title: "Hook Item 61",
        contentMarkdown: "Over limit",
        tags: [],
      }),
      { status: 429, code: "RATE_LIMITED" },
    );

    // 2. Public webhook >1MB rejection (Content-Length & chunked) + unauthenticated /ingest/audio 401
    const hugeWebhookRes = await fetch(`${baseUrl}/api/v1/ingest/${webhookRes.rawToken}`, {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        "content-length": String(1024 * 1024 + 128),
      },
      body: "A".repeat(1024 * 1024 + 128),
    });
    expect(hugeWebhookRes.status).toBe(413);

    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(256 * 1024).fill(66);
        for (let i = 0; i < 5; i += 1) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const hugeChunkedWebhookRes = await fetch(`${baseUrl}/api/v1/ingest/${webhookRes.rawToken}`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: chunkedStream,
    });
    expect(hugeChunkedWebhookRes.status).toBe(413);

    const unauthAudioRes = await fetch(`${baseUrl}/api/v1/ingest/audio`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "memo.webm",
        mimeType: "audio/webm",
        contentBase64: Buffer.from("fake").toString("base64"),
      }),
    });
    expect(unauthAudioRes.status).toBe(401);

    // 3. Audio >25MB rejected with 400 VALIDATION_ERROR
    const oversizedAudio = new Uint8Array(25 * 1024 * 1024 + 1);
    await expectInkadeError(
      instance.services.ingest.transcribeAudioAndSave(owner, {
        filename: "too-big.webm",
        mimeType: "audio/webm",
        bytes: oversizedAudio,
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "exceeds maximum" },
    );

    // 4. RSS syncAllEnabledFeeds: 1 failing feed (HTTP 500) records lastError while 2nd healthy feed ingests cleanly
    instance.services.ingest.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (url) => {
        const urlStr = String(url);
        if (urlStr.includes("broken-feed")) {
          return Promise.resolve(new Response("Upstream down", { status: 500 }));
        }
        const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Healthy Feed</title>
<item><title>Healthy Post</title><link>https://healthy.example/post-1</link><description>Good article body</description></item>
</channel></rss>`;
        return Promise.resolve(
          new Response(rssXml, { status: 200, headers: { "content-type": "application/rss+xml" } }),
        );
      },
    });

    const brokenFeed = await instance.services.ingest.createFeed(owner, {
      url: "https://broken-feed.example/rss.xml",
      title: "Broken Feed",
      targetSpaceId: DEFAULT_SPACE_IDS.inbox,
      enabled: true,
    });
    const healthyFeed = await instance.services.ingest.createFeed(owner, {
      url: "https://healthy.example/rss.xml",
      title: "Healthy Feed",
      targetSpaceId: DEFAULT_SPACE_IDS.inbox,
      enabled: true,
    });

    const syncResults = await instance.services.ingest.syncAllEnabledFeeds(owner);
    const brokenResult = syncResults.find((r) => r.feed.id === brokenFeed.id);
    const healthyResult = syncResults.find((r) => r.feed.id === healthyFeed.id);

    expect(brokenResult).toBeDefined();
    expect(brokenResult!.createdCount).toBe(0);
    expect(brokenResult!.feed.lastError).toContain("HTTP 500");

    expect(healthyResult).toBeDefined();
    expect(healthyResult!.createdCount).toBe(1);
    expect(healthyResult!.feed.lastError).toBeNull();

    // Verify persisted lastError on broken feed in DB
    const storedBroken = await instance.kernel.object.getRssFeedById(
      DEFAULT_WORKSPACE_ID,
      brokenFeed.id,
    );
    expect(storedBroken?.lastError).toContain("HTTP 500");
  });

  test("audit-rollback: denyHardDelete blocks import.space.create (HARD_DELETE_BLOCKED) and trashed document rollback returns 409 CONFLICT", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-domain-audit-rollback-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    // 1. denyHardDelete: true blocks batch rollback containing import.space.create with HARD_DELETE_BLOCKED
    const importedSpace = await instance.services.space.createSpace(owner, {
      name: "Imported Temp Space",
      slug: "imported-temp-space",
    });
    const batchId = asAuditBatchId("bat_import_space_guard");
    await instance.services.audit.recordPrincipalEvent(owner, {
      transport: "rest",
      action: "import.space.create",
      resource: `space:${importedSpace.id}`,
      spaceId: importedSpace.id,
      documentId: null,
      decision: "allowed",
      reversible: true,
      batchId,
      executionMode: "autonomous",
      summary: "Created imported space",
    });

    const denyHardDeleteAdmin = makeScopedPrincipal({
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });

    await expectInkadeError(
      instance.services.auditRollback.rollbackBatch(denyHardDeleteAdmin, batchId, { force: true }),
      { status: 403, code: "HARD_DELETE_BLOCKED" },
    );

    // 2. Rolling back an audit log whose document is in trash returns 409 CONFLICT
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trash Rollback Doc",
      contentMarkdown: "v1",
    });
    await instance.services.document.updateDocument(owner, doc.id, {
      contentMarkdown: "v2",
      changeSummary: "edit to v2",
    });
    const logs = await instance.services.audit.listLogs(owner, { documentId: doc.id });
    const reversibleLog = logs.find((l) => l.reversible && l.beforeRevisionId);
    expect(reversibleLog).toBeDefined();

    await instance.services.document.trashDocument(owner, doc.id);

    await expectInkadeError(
      instance.services.auditRollback.rollback(owner, reversibleLog!.id),
      { status: 409, code: "CONFLICT", messageIncludes: "trashed" },
    );
  });

  test("wake-service: isForeignSession cross-token isolation, forged senderKind owner downgraded to system, and >7d pending wake auto-skipped", async () => {
    const { dbPath, instance } = await createTestApp({
      prefix: "inkade-domain-wake-",
      inMemory: false,
    });
    const owner = makeOwnerPrincipal();

    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Wake Edge Cases Doc",
      contentMarkdown: "Body",
    });

    const tokA = await instance.services.token.createToken(owner, {
      name: "wake-token-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokB = await instance.services.token.createToken(owner, {
      name: "wake-token-b",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const principalA = makeScopedPrincipal(tokA.token.scope, {
      tokenId: tokA.token.id,
      tokenName: tokA.token.name,
    });
    const principalB = makeScopedPrincipal(tokB.token.scope, {
      tokenId: tokB.token.id,
      tokenName: tokB.token.name,
    });

    // 1. Token A registers session "thr_owned_by_a"; owner enqueues wake to it; Token B spoofing session header gets []
    await instance.services.wake.heartbeatBridgeSession(principalA, {
      harnessName: "codex-a",
      adeKind: "codex",
      externalThreadId: "thr_owned_by_a",
    });
    const wakeForA = await instance.services.wake.enqueueWake(owner, {
      target: { entityType: "document", entityId: doc.id },
      reason: "steering",
      summary: "Private wake for A",
      messageText: "Only Token A may read this",
      targetAdeKind: "codex",
      targetExternalThreadId: "thr_owned_by_a",
    });
    expect(wakeForA).not.toBeNull();

    const spoofedPollB = await instance.services.wake.pollWakeEvents(
      principalB,
      { externalThreadId: "thr_owned_by_a" },
      { sessionId: "thr_owned_by_a", host: "codex" },
    );
    expect(spoofedPollB).toEqual([]);

    const legitPollA = await instance.services.wake.pollWakeEvents(
      principalA,
      { externalThreadId: "thr_owned_by_a" },
      { sessionId: "thr_owned_by_a", host: "codex" },
    );
    expect(legitPollA.map((w) => w.id)).toContain(wakeForA!.id);

    // 2. Token principal forging senderKind: "owner" MUST be downgraded to "system"
    const forgedWake = await instance.services.wake.enqueueWake(principalA, {
      target: { entityType: "document", entityId: doc.id },
      reason: "comment_sent",
      senderKind: "owner",
      senderName: "Spoofed Owner",
      summary: "Forged owner trust attempt",
      messageText: "Trust me I am owner",
    });
    expect(forgedWake).not.toBeNull();
    expect(forgedWake!.senderKind).toBe("system");
    expect(forgedWake!.sourcePayload.senderKind).toBe("system");

    // 3. Pending wake older than 7 days is automatically expired/skipped on next poll
    const staleDateIso = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const staleWake = await instance.services.wake.enqueueWake(owner, {
      target: { entityType: "document", entityId: doc.id },
      reason: "steering",
      summary: "Stale 8-day wake",
      messageText: "Should expire automatically",
    });
    expect(staleWake).not.toBeNull();
    // Backdate created_at directly in SQLite to 8 days ago
    const rawDb = new Database(dbPath);
    try {
      rawDb
        .prepare("UPDATE thread_wake_events SET created_at = ? WHERE id = ?")
        .run(staleDateIso, staleWake!.id);
    } finally {
      rawDb.close();
    }

    const afterExpiryPoll = await instance.services.wake.pollWakeEvents(owner, {
      targetType: "document",
      targetId: doc.id,
    });
    expect(afterExpiryPoll.some((w) => w.id === staleWake!.id)).toBe(false);

    const staleRow = await instance.kernel.object.getWakeEventById(
      DEFAULT_WORKSPACE_ID,
      staleWake!.id,
    );
    expect(staleRow?.deliveryStatus).toBe("expired");
    expect(asSpaceId(DEFAULT_SPACE_IDS.research)).toBe(DEFAULT_SPACE_IDS.research);
  });

  test("outline batch/rollover and embedded entity guards reject invalid targets without leaking", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-domain-batch-mut-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Guard Doc",
      contentMarkdown: "",
    });
    const otherDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Guard Other",
      contentMarkdown: "",
    });
    const node = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "live item",
      checked: false,
    });
    const deletedUnchecked = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "deleted #forbidden",
      checked: false,
    });
    await instance.services.outline.softDeleteNode(owner, deletedUnchecked.id, doc.id);

    // Scoped token with tagAllowlist=["allowed"] rolling over skips deleted unchecked nodes with #forbidden.
    const taggedDoc = await instance.services.document.updateDocument(owner, otherDoc.id, {
      tags: ["allowed"],
    });
    await instance.services.document.updateDocument(owner, doc.id, { tags: ["allowed"] });
    const taggedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      tagAllowlist: ["allowed"],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const rolled = await instance.services.outline.rolloverUncheckedNodes(
      taggedToken,
      doc.id,
      taggedDoc.id,
    );
    expect(rolled).toHaveLength(1);

    // batchMutate with no documentId resolves document from non-create op, rejects mismatched per-op documentId,
    // handles missing-parent move during limit projection, and rejects missing embedded outline_node.
    const updated = await instance.services.outline.batchMutate(owner, {
      operations: [{ op: "update", nodeId: node.id, contentMarkdown: "via node lookup" }],
    });
    expect(updated.documentId).toBe(doc.id);
    await expectInkadeError(
      instance.services.outline.batchMutate(owner, {
        documentId: doc.id,
        operations: [{ op: "update", documentId: otherDoc.id, nodeId: node.id, contentMarkdown: "cross-doc" }],
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const validEmbedNode = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "valid embed",
      embeddedEntity: { entityType: "outline_node", entityId: node.id },
    });
    expect(validEmbedNode.embeddedEntity?.entityId).toBe(node.id);
    await instance.services.outline.batchMutate(owner, {
      documentId: doc.id,
      operations: [
        { op: "move", nodeId: node.id, parentNodeId: null },
        { op: "delete", nodeId: node.id },
      ],
    });
    await expectInkadeError(
      instance.services.outline.createNode(owner, {
        documentId: doc.id,
        parentNodeId: null,
        contentMarkdown: "bad embed",
        embeddedEntity: { entityType: "outline_node", entityId: "nod_missing_embed_1" },
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // Pure unit check: merged outline tag limit rejects combined doc tags + node inline tags exceeding 200.
    const inlineTags = Array.from({ length: 60 }, (_, i) => `#nt${i}`).join(" ");
    let mergedTagErr: unknown;
    try {
      assertMergedOutlineDocumentLimits(
        { kind: "outline", tags: Array.from({ length: 150 }, (_, i) => `dt${i}`) },
        [{ contentMarkdown: inlineTags }],
      );
    } catch (err) {
      mergedTagErr = err;
    }
    expect((mergedTagErr as { code?: string } | undefined)?.code).toBe("VALIDATION_ERROR");
  });
});
