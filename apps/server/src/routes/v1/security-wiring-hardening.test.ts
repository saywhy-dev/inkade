import { afterEach, describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asUserId,
  createClientDeterministicId,
  ID_PREFIXES,
  resolveScopeForWorkspaceRole,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  connectMcpClient,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  readMcpToolText,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";

registerAutoCleanup();
afterEach(cleanupAllTestServers);

describe("W1B security hardening and server/SDK wiring", () => {
  test("1.4 briefing schedule rejects empty sources.spaceIds instead of expanding to '*'", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-briefing-empty-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    const err = await expectInkadeError(
      instance.services.briefing.createJob(owner, {
        name: "Invalid Empty Sources",
        cronExpr: "0 8 * * *",
        timezone: "UTC",
        executionPath: "builtin_rag",
        promptTemplate: "Summarize",
        sources: {
          spaceIds: [],
          includeClipsLastDays: 1,
          includeRssFeeds: true,
          includeTasks: true,
        },
        target: {
          mode: "space_article",
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          tags: ["briefing"],
        },
      }),
    );
    expect(err.message).toMatch(/at least one space/i);
  });

  test("1.5 thread-bindings PATCH strips approval/status fields; POST /retry enqueues wake; POST /undo-approval requires write + audits", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-w1b-thread-sm-" });
    const ownerSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Thread State Machine Target",
      contentMarkdown: "# Target",
    });

    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_sm_1",
      title: "Initial Thread",
      status: "running",
    });

    // Inject a pending approval via internal service (MCP/agent path)
    await instance.services.threadBinding.updateBinding(owner, binding.id, {
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_sm_1"),
        action: "Publish report",
        risk: "medium",
      },
    });

    const { rawToken: appendToken } = await ownerSdk.tokens.create({
      name: "append-worker",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: writeToken } = await ownerSdk.tokens.create({
      name: "write-worker",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // Append-only token cannot mutate pendingApproval or status via PATCH
    const patchApprovalRes = await fetch(`${baseUrl}/api/v1/thread-bindings/${binding.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${appendToken}`,
      },
      body: JSON.stringify({
        pendingApproval: {
          id: "apr_sm_1",
          action: "Publish report",
          risk: "medium",
          decision: "approved",
        },
      }),
    });
    expect(patchApprovalRes.status).toBe(400);

    const patchStatusRes = await fetch(`${baseUrl}/api/v1/thread-bindings/${binding.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${appendToken}`,
      },
      body: JSON.stringify({ status: "completed" }),
    });
    expect(patchStatusRes.status).toBe(400);

    // Allowed metadata rename works through PATCH
    const appendSdk = createInkadeClient({ baseUrl, token: appendToken });
    const renamed = await appendSdk.threadBindings.update(binding.id, { title: "Renamed Thread" });
    expect(renamed.title).toBe("Renamed Thread");
    expect(renamed.status).toBe("waiting_input");

    // Append-only token cannot call /retry or /undo-approval (403 FORBIDDEN)
    await expectInkadeError(appendSdk.threadBindings.retry(binding.id));
    await ownerSdk.threadBindings.approve(binding.id, {
      approvalId: "apr_sm_1",
      decision: "denied",
      note: "Need edits",
    });
    await expectInkadeError(appendSdk.threadBindings.undoApproval(binding.id));

    // Write token can undo approval + records audit log
    const writeSdk = createInkadeClient({ baseUrl, token: writeToken });
    const undone = await writeSdk.threadBindings.undoApproval(binding.id);
    expect(undone.status).toBe("waiting_input");
    expect(undone.pendingApproval?.decision).toBeNull();

    const auditsAfterUndo = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 20,
    });
    expect(auditsAfterUndo.some((log) => log.action === "thread.binding.undo_approval")).toBe(true);

    // Fail the binding, then POST /retry atomically resets state and enqueues a wake.enqueued event
    await instance.services.threadBinding.updateBinding(owner, binding.id, {
      status: "failed",
      pendingApproval: null,
    });
    const publishedWakes: string[] = [];
    const unsubscribe = instance.sseHub.onPublish((envelope) => {
      if (envelope.type === "wake.enqueued") {
        const wakePayload = envelope.payload as { readonly wake?: { readonly bindingId?: string | null } };
        if (wakePayload.wake?.bindingId) {
          publishedWakes.push(wakePayload.wake.bindingId);
        }
      }
    });
    try {
      const retried = await writeSdk.threadBindings.retry(binding.id);
      expect(retried.status).toBe("queued");
      expect(retried.runningSince).toBeNull();
      expect(publishedWakes).toContain(binding.id);

      const polled = await ownerSdk.threadBindings.pollWakeEvents({
        bindingId: binding.id,
        markDelivered: true,
        timeoutMs: 0,
      });
      expect(polled.length).toBeGreaterThanOrEqual(1);
    } finally {
      unsubscribe();
    }
  });

  test("1.6a dispatchCommentToAgent passes bridgeSessionId and sync-push populates mention wake & resolvedByType", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-w1b-comment-wake-" });
    const ownerSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Bridge Session Wake Target",
      contentMarkdown: "# Wake Target",
    });
    const session = await ownerSdk.threadBindings.heartbeatBridgeSession({
      harnessName: "codex-bridge",
      adeKind: "codex",
      externalThreadId: "thr_bridge_direct_1",
      workspacePath: "/tmp/inkade-bridge",
      status: "online",
      capabilities: { supportsWakesIdle: true },
    });
    const comment = await ownerSdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Please check this bridge session directly",
    });

    const dispatched = await ownerSdk.comments.dispatch(comment.id, {
      bridgeSessionId: session.id,
      promptOverride: "Handle comment via bridge session",
    });
    expect(dispatched.wakeEvent).not.toBeNull();
    expect(dispatched.binding?.externalThreadId).toBe("thr_bridge_direct_1");
    expect(dispatched.comment.wakeEventId).toBe(dispatched.wakeEvent!.id);
    expect(typeof dispatched.comment.sentToAgentAt).toBe("string");

    // Sync push entity_comment.create with bindingId emits mention wake, and update sets resolvedByType
    const syncCommentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const nowIso = new Date().toISOString();
    const clientId = "sync-client-comment-test";
    const pushRes = await instance.services.syncPush.push(owner, {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId,
      mutations: [
        {
          mutationId: "mut_sync_cmt_create",
          clientId,
          clientSeq: 1,
          partitionKey: `document:${doc.id}`,
          createdAt: nowIso,
          op: {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "create",
            entityId: syncCommentId,
            targetType: "document",
            targetId: doc.id,
            input: {
              targetType: "document",
              targetId: doc.id,
              anchorKind: "entity",
              bodyMarkdown: "Mention via offline sync",
              bindingId: dispatched.binding!.id,
            },
          },
        },
        {
          mutationId: "mut_sync_cmt_resolve",
          clientId,
          clientSeq: 2,
          partitionKey: `document:${doc.id}`,
          createdAt: nowIso,
          op: {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "update",
            entityId: syncCommentId,
            patch: { status: "resolved" },
          },
        },
      ],
    });
    expect(pushRes.results.every((r) => r.status === "applied")).toBe(true);
    const saved = await instance.kernel.object.getCommentById(DEFAULT_WORKSPACE_ID, syncCommentId);
    expect(saved?.wakeEventId).toBeTruthy();
    expect(saved?.sentToAgentAt).toBeTruthy();
    expect(saved?.status).toBe("resolved");
    expect(saved?.resolvedByType).toBe("human");
  });

  test("1.6b non-admin deleteReminder passes taskId, ICS feed uses token query auth, and viewer-context skips audit bloat", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-w1b-sdk-ics-audit-",
      localAutoAuth: false,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();

    const adminTok = await services.token.createToken(owner, {
      name: "test-admin",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
        allowGovernanceMutation: true,
      },
    });
    const writerTok = await services.token.createToken(owner, {
      name: "non-admin-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const writerSdk = createInkadeClient({ baseUrl, token: writerTok.rawToken });

    const task = await writerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Scoped ICS Task",
      scheduledDate: "2026-06-15",
      scheduledStartMin: 600,
      durationMin: 30,
    });
    const reminder = await writerSdk.tasks.createReminder(task.id, {
      taskId: task.id,
      fireAt: "2026-06-15T09:45:00.000Z",
      channel: "in_app",
    });

    // Omitting taskId as non-admin still fails closed with 403
    const noTaskIdRes = await fetch(`${baseUrl}/api/v1/task-reminders/${reminder.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${writerTok.rawToken}` },
    });
    expect(noTaskIdRes.status).toBe(403);

    // Passing taskId via SDK succeeds for non-admin with write access to the task
    await writerSdk.tasks.deleteReminder(reminder.id, task.id);
    expect(await writerSdk.tasks.listReminders(task.id)).toHaveLength(0);

    // ICS feed rejects unauthenticated requests, blocks non-governed callers from minting
    // feed tokens, authenticates GET /calendar/feed.ics via expiring feed-only ?token=,
    // rejects using that feed credential as Bearer or on any non-ICS endpoint, and invalidates
    // it when the issuer's workspace membership or parent token is revoked.
    const unauthFeed = await fetch(`${baseUrl}/api/v1/calendar/feed.ics?start=2026-06-01&end=2026-06-30`);
    expect(unauthFeed.status).toBe(401);

    await expectInkadeError(
      writerSdk.calendar.createFeedToken({
        start: "2026-06-01",
        end: "2026-06-30",
      }),
    );

    // General ink_ admin/write tokens are rejected in ?token= on /calendar/feed.ics (CWE-598)
    const generalAdminQueryFeed = await fetch(
      `${baseUrl}/api/v1/calendar/feed.ics?start=2026-06-01&end=2026-06-30&token=${encodeURIComponent(adminTok.rawToken)}`,
    );
    expect(generalAdminQueryFeed.status).toBe(401);

    const generalWriteQueryFeed = await fetch(
      `${baseUrl}/api/v1/calendar/feed.ics?start=2026-06-01&end=2026-06-30&token=${encodeURIComponent(writerTok.rawToken)}`,
    );
    expect(generalWriteQueryFeed.status).toBe(401);

    const adminSdk = createInkadeClient({ baseUrl, token: adminTok.rawToken });
    // getFeedIcsUrl() never falls back to embedding config.token (general admin Bearer credential)
    const defaultFeedUrl = adminSdk.calendar.getFeedIcsUrl({
      start: "2026-06-01",
      end: "2026-06-30",
    });
    expect(defaultFeedUrl).not.toContain("token=");
    expect(defaultFeedUrl).not.toContain(adminTok.rawToken);

    const feedCred = await adminSdk.calendar.createFeedToken({
      start: "2026-06-01",
      end: "2026-06-30",
    });
    expect(feedCred.rawToken.startsWith("ink_feed_")).toBe(true);
    expect(Date.parse(feedCred.expiresAt)).toBeGreaterThan(Date.now());
    const storedFeedToken = await instance.kernel.workspaceAuth.getApiTokenById(
      DEFAULT_WORKSPACE_ID,
      feedCred.tokenId,
    );
    expect(storedFeedToken?.name).toBe("Calendar ICS Feed");
    expect(storedFeedToken?.issuerRef).toBe(`token:${adminTok.token.id}`);

    // Renaming or mutating an ink_feed_ credential cannot silently break its issuer binding
    const renameFeedErr = await expectInkadeError(
      adminSdk.tokens.update(feedCred.tokenId, { name: "Renamed Calendar Feed" }),
    );
    expect(renameFeedErr.code).toBe("VALIDATION_ERROR");

    const authedFeed = await fetch(feedCred.feedUrl);
    expect(authedFeed.status).toBe(200);
    const icsText = await authedFeed.text();
    expect(icsText).toContain("Scoped ICS Task");

    // Feed credential cannot be used as a general Bearer token (on /tasks or /feed.ics)
    const bearerAbuseOnTasks = await fetch(`${baseUrl}/api/v1/tasks`, {
      headers: { Authorization: `Bearer ${feedCred.rawToken}` },
    });
    expect(bearerAbuseOnTasks.status).toBe(401);

    const abuseQueryTokenOnTasks = await fetch(
      `${baseUrl}/api/v1/tasks?token=${encodeURIComponent(feedCred.rawToken)}`,
    );
    expect(abuseQueryTokenOnTasks.status).toBe(401);

    // Revoking the issuing parent admin token immediately invalidates its feed credential
    await adminSdk.tokens.revoke(adminTok.token.id);
    const afterParentRevoke = await fetch(feedCred.feedUrl);
    expect(afterParentRevoke.status).toBe(401);

    // Downgrading an active parent API token's scope via PATCH /tokens/:id immediately invalidates its delegated ink_feed_ credential (CWE-284)
    const adminScope = { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true, allowGovernanceMutation: true } as const;
    const governanceTok = await services.token.createToken(owner, { name: "governance-admin", scope: adminScope });
    const downgradedAdminTok = await services.token.createToken(owner, { name: "downgraded-parent-admin", scope: adminScope });
    const governanceSdk = createInkadeClient({ baseUrl, token: governanceTok.rawToken });
    const downgradedAdminSdk = createInkadeClient({ baseUrl, token: downgradedAdminTok.rawToken });
    const delegatedFeed = await downgradedAdminSdk.calendar.createFeedToken({ start: "2026-06-01", end: "2026-06-30" });
    expect((await fetch(delegatedFeed.feedUrl)).status).toBe(200);

    for (const downgradedScope of [
      { permission: "read" as const, spaceIds: [DEFAULT_SPACE_IDS.research], includeDescendants: true, denyHardDelete: true },
      { permission: "admin" as const, spaceIds: "*" as const, includeDescendants: true, denyHardDelete: true, allowGovernanceMutation: false },
      { permission: "admin" as const, spaceIds: [DEFAULT_SPACE_IDS.research], includeDescendants: true, denyHardDelete: true, allowGovernanceMutation: true },
    ]) {
      await governanceSdk.tokens.update(downgradedAdminTok.token.id, { scope: downgradedScope });
      expect((await fetch(delegatedFeed.feedUrl)).status).toBe(403);
    }

    // Removing a SaaS admin member immediately invalidates feed credentials they issued
    const saasAdminId = asUserId("usr_feed_admin");
    await kernel.workspaceAuth.upsertWorkspaceMember(DEFAULT_WORKSPACE_ID, saasAdminId, "admin");
    const saasAdminPrincipal = {
      kind: "user" as const,
      userId: saasAdminId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "admin" as const,
      scope: resolveScopeForWorkspaceRole("admin"),
      actorType: "human" as const,
      actorId: saasAdminId,
    };
    const memberFeedCred = await services.calendar.createFeedToken(saasAdminPrincipal);
    const memberFeedUrl = `${baseUrl}/api/v1/calendar/feed.ics?start=2026-06-01&end=2026-06-30&token=${encodeURIComponent(memberFeedCred.rawToken)}`;
    expect((await fetch(memberFeedUrl)).status).toBe(200);
    await services.workspaceSaas.removeMember(owner, DEFAULT_WORKSPACE_ID, saasAdminId);
    expect((await fetch(memberFeedUrl)).status).toBe(403);

    // Re-issue a fresh governance admin SDK for viewer-context audit check
    const adminTok2 = await services.token.createToken(owner, {
      name: "test-admin-2",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    const adminSdk2 = createInkadeClient({ baseUrl, token: adminTok2.rawToken });
    const viewDoc = await adminSdk2.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Viewer Context Target",
      contentMarkdown: "# Context",
    });
    const auditBefore = (await kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, { limit: 100 })).length;
    await adminSdk2.documents.updateViewerContext({ documentId: viewDoc.id, viewMode: "editor" });
    await adminSdk2.documents.updateViewerContext({ documentId: viewDoc.id, viewMode: "reader" });
    const auditAfter = (await kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, { limit: 100 })).length;
    expect(auditAfter).toBe(auditBefore);
  });

  test("1.6c import-hub runs through CommandPipeline, restoreRevision enforces expectedVersion & inline tag scope, and batchUpdate spawns recurrence", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-w1b-rev-batch-import-" });
    const ownerSdk = createInkadeClient({ baseUrl });

    // Import commit runs through CommandPipeline (records import.document.create audit on success
    // and pipeline denial audit on scope rejection).
    const importRes = await fetch(`${baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        filename: "imported.md",
        payloadText: "# Imported Note\n\nBody.",
      }),
    });
    expect(importRes.status).toBe(201);
    const auditLogs = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 20,
    });
    expect(auditLogs.some((log) => log.action === "import.document.create")).toBe(true);

    // restoreRevision enforces expectedVersion (409 on stale) and inline #tags allowlist (403 on unauthorized tag)
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged History Doc",
      contentMarkdown: "Revision 1 with #secret and #work",
      tags: ["work"],
    });
    const docV2 = await ownerSdk.documents.update(doc.id, {
      contentMarkdown: "Revision 2 clean #work",
      tags: ["work"],
    });
    expect(docV2.version).toBe(2);

    const { rawToken: workOnlyToken } = await ownerSdk.tokens.create({
      name: "work-tag-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        tagAllowlist: ["work"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const workOnlySdk = createInkadeClient({ baseUrl, token: workOnlyToken });

    // Stale expectedVersion returns 409 CONFLICT
    await expectInkadeError(
      ownerSdk.documents.restoreRevision(doc.id, 1, { expectedVersion: 1 }),
    );
    // Restoring v1 containing #secret fails for work-only tagAllowlist token
    await expectInkadeError(
      workOnlySdk.documents.restoreRevision(doc.id, 1, { expectedVersion: 2 }),
    );

    // Matching expectedVersion by unrestricted owner succeeds
    const restored = await ownerSdk.documents.restoreRevision(doc.id, 1, { expectedVersion: 2 });
    expect(restored.contentMarkdown).toContain("#secret");
    expect(restored.version).toBe(3);

    // CWE-200: unauthorized callers get 404 NOT_FOUND (never 409 CONFLICT or actualVersion leak)
    // even when passing a stale expectedVersion or targeting a trashed document outside their scope.
    const { rawToken: dailyOnlyToken } = await ownerSdk.tokens.create({
      name: "daily-only-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const probeStale = await fetch(
      `${baseUrl}/api/v1/documents/${doc.id}/revisions/1/restore`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${dailyOnlyToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expectedVersion: 999 }),
      },
    );
    expect(probeStale.status).toBe(404);
    const probeStaleBody = await probeStale.text();
    expect(probeStaleBody).not.toContain("actualVersion");

    const trashedSecret = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashed Secret Doc",
      contentMarkdown: "v1 secret",
    });
    await ownerSdk.documents.trash(trashedSecret.id);
    const probeTrashed = await fetch(
      `${baseUrl}/api/v1/documents/${trashedSecret.id}/revisions/1/restore`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${dailyOnlyToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expectedVersion: 1 }),
      },
    );
    expect(probeTrashed.status).toBe(404);

    // Outline revision restore enforces atomic expectedVersion inside the transaction (no TOCTOU).
    const outlineDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Restore Optimistic Lock",
    });
    const nodeRes = await ownerSdk.outlineNodes.batch({
      documentId: outlineDoc.id,
      operations: [{ op: "create", contentMarkdown: "Initial bullet" }],
    });
    const outlineNodeId = nodeRes.created[0]!.id;
    await ownerSdk.outlineNodes.batch({
      documentId: outlineDoc.id,
      operations: [{ op: "update", nodeId: outlineNodeId, contentMarkdown: "Updated bullet" }],
    });
    const outlineCurrent = await ownerSdk.documents.get(outlineDoc.id);
    const outlineRevs = await ownerSdk.documents.listRevisions(outlineDoc.id);
    const earlierOutlineRev = outlineRevs.find((r) => r.version < outlineCurrent.version)!;
    expect(earlierOutlineRev).toBeDefined();

    const outlineStaleRes = await fetch(
      `${baseUrl}/api/v1/documents/${outlineDoc.id}/revisions/${earlierOutlineRev.version}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: outlineCurrent.version - 1 }),
      },
    );
    expect(outlineStaleRes.status).toBe(409);

    const outlineRestored = await ownerSdk.documents.restoreRevision(
      outlineDoc.id,
      earlierOutlineRev.version,
      { expectedVersion: outlineCurrent.version },
    );
    expect(outlineRestored.version).toBeGreaterThan(outlineCurrent.version);

    // batchUpdateTasksOp completes recurring task and spawns next occurrence
    const completedState = (await ownerSdk.workflows.listStates()).find(
      (s) => s.category === "completed",
    )!;
    const recurringTask = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Batch Weekly Review",
      scheduledDate: "2026-07-01",
      recurrenceRule: "weekly",
      parseQuickSyntax: false,
    });
    const batchRes = await ownerSdk.tasks.batchUpdate({
      taskIds: [recurringTask.id],
      statusId: completedState.id,
    });
    expect(batchRes.updated).toHaveLength(1);
    expect(batchRes.updated[0]?.spawnedNextTaskId).toBeTruthy();
    const spawned = await ownerSdk.tasks.get(batchRes.updated[0]!.spawnedNextTaskId!);
    expect(spawned.scheduledDate).toBe("2026-07-08");
    expect(spawned.recurrenceRule).toBe("weekly");
  });

  test("1.5b append-only callers cannot forge approval decisions or bypass waiting_input via POST /thread-bindings or MCP manage_thread_binding", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-w1b-append-approval-guard-" });
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Approval Guard Target",
      contentMarkdown: "# Guard",
    });

    const { rawToken: appendToken } = await ownerSdk.tokens.create({
      name: "append-approval-probe",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const appendSdk = createInkadeClient({ baseUrl, token: appendToken });

    // Append-only token CAN create a binding with an undecided approval request
    const requestedBinding = await appendSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_append_req_1",
      title: "Needs Approval",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_append_req_1"),
        action: "Publish draft",
        risk: "medium",
        decision: null,
      },
    });
    expect(requestedBinding.status).toBe("waiting_input");
    expect(requestedBinding.pendingApproval?.decision ?? null).toBeNull();

    // Append-only token CANNOT create a binding with pre-decided approval via POST /thread-bindings
    await expectInkadeError(
      appendSdk.threadBindings.upsert({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_forged_new",
        title: "Forged New",
        status: "running",
        pendingApproval: {
          id: asApprovalId("apr_forged_new"),
          action: "Delete everything",
          risk: "high",
          decision: "approved",
          decidedAt: new Date().toISOString(),
        },
      }),
      { status: 403 },
    );

    // Append-only token CANNOT clear/replace pendingApproval or bypass waiting_input via POST /thread-bindings
    for (const payload of [
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_req_1",
        title: "Forged Approve",
        status: "running",
        pendingApproval: {
          id: "apr_append_req_1",
          action: "Publish draft",
          risk: "medium",
          decision: "approved",
          decisionNote: "self-approved",
          decidedAt: new Date().toISOString(),
        },
      },
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_req_1",
        title: "Cleared Approval",
        status: "running",
        pendingApproval: null,
      },
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_req_1",
        title: "Replaced Approval",
        status: "waiting_input",
        pendingApproval: {
          id: "apr_append_other",
          action: "Harmless action",
          risk: "low",
        },
      },
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_req_1",
        title: "Default Queued Reset",
      },
      {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_req_1",
        title: "Status Bypass",
        status: "completed",
      },
    ]) {
      const res = await fetch(`${baseUrl}/api/v1/thread-bindings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${appendToken}`,
        },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(403);
    }

    // Append-only token CANNOT bypass waiting_input via POST /thread-bindings/:id/release with status
    const releaseBypassRes = await fetch(
      `${baseUrl}/api/v1/thread-bindings/${requestedBinding.id}/release`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${appendToken}`,
        },
        body: JSON.stringify({ status: "completed" }),
      },
    );
    expect(releaseBypassRes.status).toBe(403);

    // Owner/write callers CAN still upsert pre-decided approvals
    const ownerDecided = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_owner_decided_1",
      title: "Owner Pre-Decided",
      status: "running",
      pendingApproval: {
        id: asApprovalId("apr_owner_decided_1"),
        action: "Publish spec",
        risk: "low",
        decision: "approved",
        decidedAt: new Date().toISOString(),
      },
    });
    expect(ownerDecided.pendingApproval?.decision).toBe("approved");

    // MCP manage_thread_binding with append-only token enforces the exact same boundaries
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "append-mcp-approval-guard",
      token: appendToken,
    });
    try {
      const forbiddenMcpPayloads: readonly Record<string, unknown>[] = [
        {
          action: "bind",
          targetType: "document",
          targetId: doc.id,
          adeKind: "codex",
          externalThreadId: "thr_mcp_forged_new",
          title: "Forged MCP Bind",
          status: "running",
          pendingApproval: {
            id: "apr_mcp_forged_new",
            action: "Deploy",
            risk: "high",
            decision: "approved",
          },
        },
        {
          action: "bind",
          targetType: "document",
          targetId: doc.id,
          adeKind: "codex",
          externalThreadId: "thr_append_req_1",
          title: "MCP Rebind Clear",
          pendingApproval: null,
        },
        {
          action: "update",
          bindingId: requestedBinding.id,
          status: "running",
          pendingApproval: {
            id: "apr_append_req_1",
            action: "Publish draft",
            risk: "medium",
            decision: "approved",
          },
        },
        {
          action: "update",
          bindingId: requestedBinding.id,
          pendingApproval: null,
        },
        {
          action: "update",
          bindingId: requestedBinding.id,
          pendingApproval: {
            id: "apr_append_replaced",
            action: "Other",
            risk: "low",
          },
        },
        {
          action: "update",
          bindingId: requestedBinding.id,
          status: "completed",
        },
      ];

      for (const args of forbiddenMcpPayloads) {
        const res = await mcpConn.client.callTool({
          name: "manage_thread_binding",
          arguments: args,
        });
        expect(res.isError).toBe(true);
      }

      // Safe metadata update while waiting_input succeeds without altering pendingApproval
      const safeUpdateRes = await mcpConn.client.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "update",
          bindingId: requestedBinding.id,
          title: "Still Waiting Safely",
        },
      });
      expect(safeUpdateRes.isError).not.toBe(true);
      const safeParsed = JSON.parse(readMcpToolText(safeUpdateRes)) as {
        binding: { title: string; status: string; pendingApproval?: { decision?: string | null } };
      };
      expect(safeParsed.binding.title).toBe("Still Waiting Safely");
      expect(safeParsed.binding.status).toBe("waiting_input");
      expect(safeParsed.binding.pendingApproval?.decision ?? null).toBeNull();

      // Append-only MCP caller CAN request a new undecided approval on a running binding
      const runningBinding = await appendSdk.threadBindings.upsert({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_append_running_1",
        title: "Running Thread",
        status: "running",
      });
      const askApprovalRes = await mcpConn.client.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "update",
          bindingId: runningBinding.id,
          pendingApproval: {
            id: "apr_append_ask_2",
            action: "Confirm rename",
            risk: "low",
          },
        },
      });
      expect(askApprovalRes.isError).not.toBe(true);
      const askParsed = JSON.parse(readMcpToolText(askApprovalRes)) as {
        binding: { status: string; pendingApproval?: { id: string; decision?: string | null } };
      };
      expect(askParsed.binding.status).toBe("waiting_input");
      expect(askParsed.binding.pendingApproval?.id).toBe("apr_append_ask_2");
      expect(askParsed.binding.pendingApproval?.decision ?? null).toBeNull();
    } finally {
      await mcpConn.close();
    }

    const finalState = await ownerSdk.threadBindings.get(requestedBinding.id);
    expect(finalState.status).toBe("waiting_input");
    expect(finalState.pendingApproval?.id).toBe(asApprovalId("apr_append_req_1"));
    expect(finalState.pendingApproval?.decision ?? null).toBeNull();
  });
});
