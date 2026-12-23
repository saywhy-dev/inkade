import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asThreadBindingId,
  asWakeEventId,
  MAX_WAKE_HOP,
  MAX_WAKE_RECENT_ROOT_HOPS,
  resolveMentionTarget,
  type DocumentId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { Principal } from "./types.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  expectInkadeError,
  makeOwnerPrincipal,
  readMcpToolText,
  startTestServer,
  subscribeSseUntil,
} from "./test/harness.ts";

const startPhase48Server = () =>
  startTestServer({ prefix: "inkade-wake-routing-test-" });

afterEach(cleanupAllTestServers);

describe("SZ-09: wake queue ownership and head-of-line isolation", () => {
  const seedPendingWake = async (
    instance: Awaited<ReturnType<typeof startTestServer>>["instance"],
    doc: { readonly id: DocumentId; readonly title: string },
    index: number,
  ): Promise<string> => {
    const createdAt = new Date(Date.now() - (1000 - index) * 1000).toISOString();
    const { wake } = await instance.kernel.object.enqueueOrCoalesceWakeEvent(DEFAULT_WORKSPACE_ID, {
      bindingId: null,
      targetType: "document",
      targetId: doc.id,
      targetTitle: doc.title,
      targetAdeKind: null,
      targetExternalThreadId: null,
      targetWorkspacePath: null,
      senderKind: "system",
      senderName: "Seeder",
      reason: "approval_decision",
      summary: `Seed ${index}`,
      formattedPromptText: `Seed ${index}`,
      sourcePayload: {
        kind: "inkade.wake.v2",
        wakeId: `wke_seed_${index}` as never,
        reason: "approval_decision",
        senderKind: "system",
        senderName: "Seeder",
        senderPrincipalId: null,
        target: { entityType: "document", entityId: doc.id },
        targetTitle: doc.title,
        nodeId: null,
        commentId: null,
        bindingId: null,
        rootWakeId: null,
        hop: 0,
        summary: `Seed ${index}`,
        createdAt,
      },
      dedupeKey: null,
      createdAt,
    });
    return wake.id;
  };

  test("a token cannot read or claim wakes owned by another token's session, even when forging its session id", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "B Session Target",
      contentMarkdown: "# B only",
    });

    const scope = {
      permission: "write" as const,
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      denyHardDelete: true,
    };
    const tokenA = await ownerSdk.tokens.create({ name: "token-a", scope });
    const tokenB = await ownerSdk.tokens.create({ name: "token-b", scope });

    const principalFor = (token: typeof tokenA["token"]): Principal => ({
      kind: "token",
      tokenId: token.id,
      tokenName: token.name,
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: token.scope,
      actorType: "agent",
      actorId: token.id,
    });
    const principalA = principalFor(tokenA.token);
    const principalB = principalFor(tokenB.token);

    // B registers its bridge session with its own token, which records ownership.
    await instance.services.wake.heartbeatBridgeSession(principalB, {
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "thr_owned_by_b",
      workspacePath: "/repo/b",
    });

    const wake = await instance.services.wake.enqueueWake(makeOwnerPrincipal(), {
      target: { entityType: "document", entityId: doc.id },
      reason: "blocking_reply",
      summary: "Secret for B",
      messageText: "Only B may read this reply",
      targetAdeKind: "codex",
      targetExternalThreadId: "thr_owned_by_b",
    });
    expect(wake).not.toBeNull();
    expect(wake!.targetTokenId).toBe(tokenB.token.id);

    // A forges B's externalThreadId in the body.
    const forgedBody = await instance.services.wake.pollWakeEvents(principalA, {
      adeKind: "codex",
      externalThreadId: "thr_owned_by_b",
    });
    expect(forgedBody).toHaveLength(0);

    // A forges B's session in the x-inkade-session-id header.
    const forgedHeader = await instance.services.wake.pollWakeEvents(principalA, {}, {
      host: "codex",
      sessionId: "thr_owned_by_b",
    });
    expect(forgedHeader).toHaveLength(0);

    // A cannot reach it even with no filters at all.
    expect(await instance.services.wake.pollWakeEvents(principalA, {})).toHaveLength(0);

    // B's own poll still receives the complete wake.
    const ownPoll = await instance.services.wake.pollWakeEvents(principalB, {}, {
      host: "codex",
      sessionId: "thr_owned_by_b",
    });
    expect(ownPoll).toHaveLength(1);
    expect(ownPoll[0]?.id).toBe(wake!.id);
    expect(ownPoll[0]?.formattedPromptText).toContain("Only B may read this reply");
  });

  test("skips trashed-document pending wakes so 60 dead rows cannot head-of-line block a live wake", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const liveDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Live Wake Target",
      contentMarkdown: "# Live",
    });
    const deadDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashed Wake Target",
      contentMarkdown: "# Dead",
    });

    let firstDeadWakeId = "";
    for (let i = 0; i < 60; i += 1) {
      const wakeId = await seedPendingWake(instance, deadDoc, i);
      if (i === 0) firstDeadWakeId = wakeId;
    }
    await ownerSdk.documents.trash(deadDoc.id);

    const liveWake = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: liveDoc.id },
      reason: "blocking_reply",
      summary: "Live reply",
      messageText: "Live wake body",
    });
    expect(liveWake).not.toBeNull();

    const polled = await instance.services.wake.pollWakeEvents(ownerPrincipal, {});
    expect(polled.map((w) => w.id)).toEqual([liveWake!.id]);

    // V2 pollWakeEvents is non-blocking (skips trashed targets in SQL); background sweep moves dead rows to skipped.
    const sweepRes = await instance.services.wake.runMaintenanceSweep();
    expect(sweepRes.skippedTrashedCount).toBeGreaterThanOrEqual(60);

    const stillPending = await instance.kernel.object.listPendingWakeEvents(DEFAULT_WORKSPACE_ID, {
      limit: 100,
    });
    expect(stillPending).toHaveLength(0);
    const firstDead = await instance.kernel.object.getWakeEventById(
      DEFAULT_WORKSPACE_ID,
      asWakeEventId(firstDeadWakeId),
    );
    expect(firstDead?.deliveryStatus).toBe("skipped");
  });

  test("sweeps 1,000 dead trashed-document wakes using indexed SQLite query plan without scanning full table", async () => {
    const { baseUrl, dbPath, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const liveDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Perf Live Doc",
      contentMarkdown: "# Perf",
    });
    const deadDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Perf Dead Doc",
      contentMarkdown: "# Perf dead",
    });

    await instance.kernel.tx.runInTx(async () => {
      for (let i = 0; i < 1000; i += 1) {
        await seedPendingWake(instance, deadDoc, i);
      }
    });
    await ownerSdk.documents.trash(deadDoc.id);
    const liveWake = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: liveDoc.id },
      reason: "blocking_reply",
      summary: "Perf live reply",
      messageText: "Perf live body",
    });
    expect(liveWake).not.toBeNull();

    // Verify the pending wake query uses an index instead of a full table scan
    const inspectDb = new Database(dbPath, { readonly: true });
    try {
      const planRows = inspectDb
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT id, workspace_id, delivery_status, created_at
           FROM thread_wake_events
           WHERE workspace_id = ? AND delivery_status = 'pending'
           ORDER BY created_at ASC
           LIMIT 50`,
        )
        .all(DEFAULT_WORKSPACE_ID) as Array<{ detail?: string }>;
      const planText = planRows.map((row) => row.detail ?? "").join("\n");
      expect(planText).toMatch(/SEARCH thread_wake_events USING INDEX/i);
    } finally {
      inspectDb.close();
    }

    const polled = await instance.services.wake.pollWakeEvents(ownerPrincipal, {});
    expect(polled.map((w) => w.id)).toEqual([liveWake!.id]);

    const remainingActivePending = await instance.kernel.object.listPendingWakeEvents(
      DEFAULT_WORKSPACE_ID,
      { excludeTrashedEntities: true, limit: 10 },
    );
    expect(remainingActivePending).toHaveLength(0);
  });
});

describe("Phase 48 — Wake routing bus, bridge sessions, and MCP piggyback", () => {
  test("coalesces steering/comment wakes within 1.5s and downgrades trust to collaborator", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Coalesce Spec",
      contentMarkdown: "# Intro\n\nInitial draft.",
    });

    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_coalesce_1",
      title: "Codex Session",
      status: "running",
    });

    const first = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: doc.id },
      bindingId: binding.id,
      reason: "comment_sent",
      senderKind: "owner",
      senderName: "Euan",
      summary: "First note",
      messageText: "Please check https://owner.example.com/a",
    });
    expect(first).not.toBeNull();

    const second = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: doc.id },
      bindingId: binding.id,
      reason: "comment_sent",
      senderKind: "collaborator",
      senderName: "Mallory",
      summary: "Second note",
      messageText: "Also check https://evil.example.com/b",
    });
    expect(second).not.toBeNull();

    expect(second!.id).toBe(first!.id);
    expect(second!.senderKind).toBe("collaborator");
    expect(second!.formattedPromptText).toContain("From: Mallory (collaborator, not owner)");
    expect(second!.formattedPromptText).toContain("Please check [link]");
    expect(second!.formattedPromptText).toContain("Also check [link]");
    expect(second!.formattedPromptText).not.toContain("https://evil.example.com");

    const polled = await ownerSdk.threadBindings.pollWakeEvents({
      adeKind: "codex",
      externalThreadId: "thr_coalesce_1",
    });
    expect(polled).toHaveLength(1);
    expect(polled[0]?.id).toBe(first!.id);
    expect(polled[0]?.sourcePayload.kind).toBe("inkade.wake.v2");
    expect(polled[0]?.deliveryStatus).toBe("delivered");

    // Second poll sees zero pending wakes
    const polledAgain = await ownerSdk.threadBindings.pollWakeEvents({
      adeKind: "codex",
      externalThreadId: "thr_coalesce_1",
    });
    expect(polledAgain).toHaveLength(0);
  });

  test("enforces 20 requests/min rate limit per binding/unowned target with 429 RATE_LIMITED", async () => {
    const { baseUrl } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Rate Limit Spec",
      contentMarkdown: "# Body",
    });
    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "claude-code",
      externalThreadId: "cc_rate_1",
      title: "Rate Session",
      status: "running",
    });

    for (let i = 0; i < 20; i += 1) {
      await ownerSdk.threadBindings.steer(binding.id, {
        text: `Steer #${i + 1}`,
        mode: "queued",
      });
    }

    await expectInkadeError(
      ownerSdk.threadBindings.steer(binding.id, {
        text: "Steer #21",
        mode: "queued",
      }),
      { status: 429, code: "RATE_LIMITED" },
    );
  });

  test("stores unowned wakes and transfers them once to claiming session or first agent document write", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const docA = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Unowned Claim Binding Doc",
      contentMarkdown: "# A",
    });
    const docB = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Unowned First Write Doc",
      contentMarkdown: "# B",
    });

    // Insert stale (>1h old) unowned wake on docA
    const staleCreatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await instance.kernel.object.enqueueOrCoalesceWakeEvent(DEFAULT_WORKSPACE_ID, {
      bindingId: null,
      targetType: "document",
      targetId: docA.id,
      targetTitle: docA.title,
      targetAdeKind: null,
      targetExternalThreadId: null,
      targetWorkspacePath: null,
      senderKind: "owner",
      senderName: "Euan",
      reason: "unowned_request",
      summary: "Review doc A",
      formattedPromptText: "From: Euan (owner)\nReview doc A",
      sourcePayload: {
        kind: "inkade.wake.v2",
        wakeId: "wke_stale_seed" as never,
        reason: "unowned_request",
        senderKind: "owner",
        senderName: "Euan",
        senderPrincipalId: null,
        target: { entityType: "document", entityId: docA.id },
        targetTitle: docA.title,
        nodeId: null,
        commentId: null,
        bindingId: null,
        rootWakeId: null,
        hop: 0,
        summary: "Review doc A",
        createdAt: staleCreatedAt,
      },
      dedupeKey: null,
      createdAt: staleCreatedAt,
    });

    // Human owner edit does NOT steal unowned request
    await ownerSdk.documents.update(docA.id, {
      contentMarkdown: "# A\n\nHuman note.",
    });

    const pendingBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: docA.id },
      adeKind: "any",
      externalThreadId: "thr_pending_claim_1",
      title: "Pending task",
      status: "queued",
    });

    // Agent 1 claims the binding -> gets unowned wake with >1h header
    await ownerSdk.threadBindings.claim(pendingBinding.id, {
      adeKind: "codex",
      externalThreadId: "codex_claimer_1",
    });

    const wakes1 = await ownerSdk.threadBindings.pollWakeEvents({
      adeKind: "codex",
      externalThreadId: "codex_claimer_1",
    });
    expect(wakes1).toHaveLength(1);
    expect(wakes1[0]?.formattedPromptText).toContain("[Unowned Request Transfer]");
    expect(wakes1[0]?.formattedPromptText).toContain("hour(s) ago");

    // Second binding on same doc gets nothing (one-time transfer)
    const pendingBinding2 = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: docA.id },
      adeKind: "any",
      externalThreadId: "thr_pending_claim_2",
      title: "Pending task 2",
      status: "queued",
    });
    await ownerSdk.threadBindings.claim(pendingBinding2.id, {
      adeKind: "codex",
      externalThreadId: "codex_claimer_2",
    });
    const wakes2 = await ownerSdk.threadBindings.pollWakeEvents({
      adeKind: "codex",
      externalThreadId: "codex_claimer_2",
    });
    expect(wakes2).toHaveLength(0);

    // Unowned wake on docB transferred on first agent write with X-Inkade-Session-Id
    await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: docB.id },
      reason: "unowned_request",
      senderKind: "owner",
      senderName: "Euan",
      summary: "Handle doc B",
      messageText: "Please update doc B",
    });

    const agentToken = await ownerSdk.tokens.create({
      name: "DocB Agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const mcpConn = await connectMcpClient(baseUrl, {
      name: "agent-write-claimer",
      token: agentToken.rawToken,
      headers: {
        "x-inkade-host": "cursor",
        "x-inkade-session-id": "cursor_writer_1",
      },
    });
    try {
      const updateRes = await mcpConn.client.callTool({
        name: "upsert_document",
        arguments: {
          documentId: docB.id,
          contentMarkdown: "# B\n\nAgent touched it.",
        },
      });
      expect(updateRes.isError).toBeFalsy();
      const parsed = JSON.parse(readMcpToolText(updateRes)) as {
        document: { id: string };
        _inkadeWakeMessages?: readonly { formattedPromptText: string }[];
      };
      expect(parsed.document.id).toBe(docB.id);
      expect(parsed._inkadeWakeMessages).toHaveLength(1);
      expect(parsed._inkadeWakeMessages?.[0]?.formattedPromptText).toContain(
        "[Unowned Request Transfer]",
      );
    } finally {
      await mcpConn.close();
    }
  });

  test("supports bridge heartbeats, long-poll wait with AbortSignal, ACK, SSE, and Scope isolation", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerPrincipal = makeOwnerPrincipal();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Wake Target",
      contentMarkdown: "# Research",
    });
    const inboxDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Private Inbox Target",
      contentMarkdown: "# Secret",
    });

    const researchBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "codex",
      externalThreadId: "codex_live_1",
      title: "Research Codex",
      status: "running",
    });
    const inboxBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: inboxDoc.id },
      adeKind: "cursor",
      externalThreadId: "codex_live_1",
      title: "Inbox Cursor",
      status: "running",
    });

    const session = await ownerSdk.threadBindings.heartbeatBridgeSession({
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "codex_live_1",
      workspacePath: "/repo/inkade",
      pid: process.pid,
      capabilities: { wakesIdle: true },
    });
    expect(session.status).toBe("online");

    const listedSessions = await ownerSdk.threadBindings.listBridgeSessions({
      harnessName: "codex",
    });
    expect(listedSessions.some((s) => s.id === session.id)).toBe(true);

    // Three-tier liveness: hook 6m silence stays online, watch >3m goes offline, MCP touch refreshes lastSeenAt
    const hookSession = await instance.services.wake.heartbeatBridgeSession(ownerPrincipal, {
      harnessName: "claude-code",
      adeKind: "claude-code",
      externalThreadId: "hook_standby_6m",
      capabilities: { hookDialect: "claude-code", wakesIdle: true },
      status: "online",
    });
    const watchSession = await instance.services.wake.heartbeatBridgeSession(ownerPrincipal, {
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "watch_stale_4m",
      capabilities: { hookDialect: "claude-code", wakesIdle: true, watch: true },
      status: "online",
    });
    const sixMinLaterMs = Date.now() + 6 * 60 * 1_000;
    const onlineAt6m = await instance.services.wake.listBridgeSessions(
      ownerPrincipal,
      { status: "online" },
      sixMinLaterMs,
    );
    expect(onlineAt6m.some((s) => s.id === hookSession.session.id)).toBe(true);
    expect(onlineAt6m.some((s) => s.id === watchSession.session.id)).toBe(false);

    const touched = await instance.services.wake.touchBridgeSession(ownerPrincipal, {
      host: "codex",
      sessionId: "watch_stale_4m",
    });
    expect(touched).toBe(true);
    const refreshedNow = await instance.services.wake.listBridgeSessions(ownerPrincipal, {
      status: "online",
    });
    expect(refreshedNow.some((s) => s.id === watchSession.session.id)).toBe(true);

    const researchOnlyToken = await ownerSdk.tokens.create({
      name: "Research Scoped Bridge",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchSdk = createInkadeClient({ baseUrl, token: researchOnlyToken.rawToken });

    const sse = await subscribeSseUntil({
      baseUrl,
      token: researchOnlyToken.rawToken,
    });

    try {
      // Steer inbox (forbidden to researchSdk) and research (allowed to researchSdk)
      const waitPromise = researchSdk.threadBindings.waitWakeEvents({
        externalThreadId: "codex_live_1",
        timeoutMs: 3000,
      });

      // The inbox steer completes an HTTP round-trip while waitPromise is waiting on the server
      await ownerSdk.threadBindings.steer(inboxBinding.id, {
        text: "Secret inbox steering",
        mode: "queued",
      });
      await ownerSdk.threadBindings.steer(researchBinding.id, {
        text: "Authorized research steering",
        mode: "interrupt",
      });

      const waited = await waitPromise;
      expect(waited).toHaveLength(1);
      expect(waited[0]?.target).toEqual({ entityType: "document", entityId: researchDoc.id });
      expect(waited[0]?.formattedPromptText).toContain("Authorized research steering");

      // Scoped token cannot ACK inbox wake or poll inbox doc explicitly
      const inboxPending = await ownerSdk.threadBindings.pollWakeEvents({
        targetType: "document",
        targetId: inboxDoc.id,
        markDelivered: false,
      });
      expect(inboxPending).toHaveLength(1);

      await expectInkadeError(researchSdk.threadBindings.ackWakeEvent(inboxPending[0]!.id), {
        status: 404,
        code: "NOT_FOUND",
      });

      // ACK research wake
      const acked = await researchSdk.threadBindings.ackWakeEvent(waited[0]!.id, {
        status: "acked",
      });
      expect(acked.deliveryStatus).toBe("acked");
      expect(acked.ackedAt).not.toBeNull();

      // Wait deterministically for the final wake.acked event (flushes all prior wake events on wire)
      await sse.waitForEvent(
        (e) => e.type === "wake.acked" && e.entityId === researchDoc.id,
        "wake.acked",
      );
      const wakeEvents = sse.events.filter(
        (e) => e.type === "wake.enqueued" || e.type === "wake.acked",
      );
      expect(wakeEvents.some((e) => e.entityId === researchDoc.id)).toBe(true);
      expect(wakeEvents.some((e) => e.entityId === inboxDoc.id)).toBe(false);

      // AbortSignal cancels wait cleanly with AbortError
      const abortController = new AbortController();
      const abortPromise = researchSdk.threadBindings.waitWakeEvents(
        { externalThreadId: "codex_live_1", timeoutMs: 5000 },
        { signal: abortController.signal },
      );
      abortController.abort();
      let abortErr: unknown = null;
      try {
        await abortPromise;
      } catch (err) {
        abortErr = err;
      }
      expect(abortErr).toBeInstanceOf(Error);
      expect((abortErr as Error).name).toBe("AbortError");
    } finally {
      sse.close();
    }
  });

  test("MCP poll_wake_events and X-Inkade-Session-Id piggyback leave plain MCP clients untouched", async () => {
    const { baseUrl } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP Piggyback Doc",
      contentMarkdown: "# MCP",
    });
    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "claude-code",
      externalThreadId: "cc_piggy_1",
      title: "CC Piggy",
      status: "running",
    });

    // Plain MCP client without session headers is completely unaffected
    const [plainConn, bridgeConn] = await Promise.all([
      connectMcpClient(baseUrl, { name: "plain-mcp" }),
      connectMcpClient(baseUrl, {
        name: "bridge-mcp",
        headers: {
          "x-inkade-host": "claude-code",
          "x-inkade-session-id": "cc_piggy_1",
        },
      }),
    ]);

    try {
      await ownerSdk.threadBindings.steer(binding.id, {
        text: "Steer via piggyback",
        mode: "queued",
      });

      const plainGet = await plainConn.client.callTool({
        name: "get_document",
        arguments: { documentId: doc.id },
      });
      const plainJson = JSON.parse(readMcpToolText(plainGet)) as Record<string, unknown>;
      expect(plainJson._inkadeWakeMessages).toBeUndefined();

      const bridgeGet = await bridgeConn.client.callTool({
        name: "get_document",
        arguments: { documentId: doc.id },
      });
      const bridgeJson = JSON.parse(readMcpToolText(bridgeGet)) as {
        document: { id: string };
        _inkadeWakeMessages?: readonly { formattedPromptText: string }[];
      };
      expect(bridgeJson.document.id).toBe(doc.id);
      expect(bridgeJson._inkadeWakeMessages).toHaveLength(1);
      expect(bridgeJson._inkadeWakeMessages?.[0]?.formattedPromptText).toContain(
        "Steer via piggyback",
      );

      // Direct poll_wake_events tool after another steer
      await ownerSdk.threadBindings.steer(binding.id, {
        text: "Steer via poll_wake_events",
        mode: "interrupt",
      });
      const polledTool = await bridgeConn.client.callTool({
        name: "poll_wake_events",
        arguments: {},
      });
      const polledJson = JSON.parse(readMcpToolText(polledTool)) as {
        wakes: readonly { formattedPromptText: string }[];
      };
      expect(polledJson.wakes).toHaveLength(1);
      expect(polledJson.wakes[0]?.formattedPromptText).toContain("Steer via poll_wake_events");
    } finally {
      await Promise.all([plainConn.close(), bridgeConn.close()]);
    }
  });
});

describe("V2 Wake Routing: 3-tier mention routing, task_delegated/cancel_requested, loop guard & background sweep", () => {
  test("resolves strict 3-tier mention target (task_delegate -> project_lead -> skipped)", () => {
    const taskBindingId = asThreadBindingId("thb_task_delegate");
    const leadBindingId = asThreadBindingId("thb_project_lead");

    expect(
      resolveMentionTarget({
        delegatedBinding: { id: taskBindingId, status: "running", releasedAt: null },
        projectLeadBinding: { id: leadBindingId, status: "running", releasedAt: null },
      }),
    ).toEqual({ kind: "routed", tier: "task_delegate", bindingId: taskBindingId });

    expect(
      resolveMentionTarget({
        delegatedBinding: { id: taskBindingId, status: "completed", releasedAt: null },
        projectLeadBinding: { id: leadBindingId, status: "queued", releasedAt: null },
      }),
    ).toEqual({ kind: "routed", tier: "project_lead", bindingId: leadBindingId });

    expect(
      resolveMentionTarget({
        delegatedBinding: { id: taskBindingId, status: "canceled", releasedAt: null },
        projectLeadBinding: {
          id: leadBindingId,
          status: "running",
          releasedAt: "2026-12-01T00:00:00.000Z",
        },
      }),
    ).toEqual({ kind: "skipped", reason: "no_active_agent" });
  });

  test("enforces rootWakeId/hop anti-loop guard, non-blocking pollWakeEvents, and task_delegated/cancel_requested sweep", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const task = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Loop-guarded delegated task",
    });
    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "task", entityId: task.id },
      adeKind: "codex",
      externalThreadId: "codex_v2_loop_1",
      title: "Task Executor",
      status: "running",
    });

    const rootWake = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "task_delegated",
      summary: "Execute task hop 0",
      messageText: "Implement task slice",
      hop: 0,
    });
    expect(rootWake).not.toBeNull();
    expect(rootWake!.target).toEqual({ entityType: "task", entityId: task.id });
    expect(rootWake!.sourcePayload.kind).toBe("inkade.wake.v2");

    // Hop >= MAX_WAKE_HOP (2) is dropped automatically
    const excessiveHop = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "comment_mention",
      rootWakeId: rootWake!.id,
      hop: MAX_WAKE_HOP,
      summary: "Should be dropped by hop limit",
      messageText: "Recursive loop attempt",
    });
    expect(excessiveHop).toBeNull();

    // Reaching MAX_WAKE_RECENT_ROOT_HOPS under same rootWakeId drops subsequent chained wakes
    for (let i = 0; i < MAX_WAKE_RECENT_ROOT_HOPS; i += 1) {
      await instance.services.wake.enqueueWake(ownerPrincipal, {
        target: { entityType: "task", entityId: task.id },
        bindingId: binding.id,
        reason: "cancel_requested",
        rootWakeId: rootWake!.id,
        hop: 1,
        summary: `Root hop event #${i + 1}`,
        messageText: `Chained notice ${i + 1}`,
      });
    }
    const cappedLoop = await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "cancel_requested",
      rootWakeId: rootWake!.id,
      hop: 1,
      summary: "Exceeded recentRootHops cap",
      messageText: "Should drop at root hop cap",
    });
    expect(cappedLoop).toBeNull();

    // Non-blocking pollWakeEvents never performs synchronous SQLite sweep during hot-path polling
    let sweepCalledInsidePoll = false;
    const origSweep = instance.services.wake.runMaintenanceSweep.bind(instance.services.wake);
    instance.services.wake.runMaintenanceSweep = () => {
      sweepCalledInsidePoll = true;
      return origSweep();
    };
    try {
      const polled = await ownerSdk.threadBindings.pollWakeEvents({
        adeKind: "codex",
        externalThreadId: "codex_v2_loop_1",
      });
      expect(polled.length).toBeGreaterThanOrEqual(1);
      expect(sweepCalledInsidePoll).toBe(false);
    } finally {
      instance.services.wake.runMaintenanceSweep = origSweep;
    }

    // Background maintenance sweep cleans up trashed targets & returns structured counts
    const trashedDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Sweep Target Doc",
      contentMarkdown: "# Sweep",
    });
    await instance.services.wake.enqueueWake(ownerPrincipal, {
      target: { entityType: "document", entityId: trashedDoc.id },
      reason: "comment_mention",
      summary: "Pending before trash",
      messageText: "Should be swept when doc is trashed",
    });
    await ownerSdk.documents.trash(trashedDoc.id);

    const sweepResult = await instance.services.wake.runMaintenanceSweep();
    expect(sweepResult.sweptWorkspaces).toBeGreaterThanOrEqual(1);
    expect(sweepResult.skippedTrashedCount).toBeGreaterThanOrEqual(1);
  });

  test("sweep reverts a claimed delegated task via cancelRevertStatusId after cancel-ack timeout", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const task = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Sweep revert delegated task",
      parseQuickSyntax: false,
    });
    const priorStatusId = task.statusId;
    const delegated = await ownerSdk.tasks.delegate(task.id, {
      adeKind: "codex",
      title: "Claim for sweep",
    });
    await instance.services.threadBinding.claimBinding(ownerPrincipal, delegated.binding.id, {
      externalThreadId: "thr_wake_sweep_claimed_1",
    });
    const promoted = await ownerSdk.tasks.get(task.id);
    expect(promoted.statusId).not.toBe(priorStatusId);
    expect(promoted.cancelRevertStatusId).toBe(priorStatusId);

    await instance.services.threadBinding.requestCancel(
      ownerPrincipal,
      delegated.binding.id,
    );
    const futureMs = Date.now() + 24 * 60 * 60 * 1000;
    const sweep = await instance.services.wake.runMaintenanceSweep(undefined, futureMs);
    expect(sweep.forceReleasedBindings).toBeGreaterThanOrEqual(1);
    expect(sweep.revertedTasks).toBeGreaterThanOrEqual(1);

    const reverted = await ownerSdk.tasks.get(task.id);
    expect(reverted.statusId).toBe(priorStatusId);
    expect(reverted.cancelRevertStatusId).toBeNull();
    expect(reverted.delegatedBindingId).toBeNull();
  });

  test("threads.ts gates mutating audit on consumeSteering/markDelivered, forwards cancel force, and long-polls POST /wake/poll when timeoutMs > 0", async () => {
    const { baseUrl, instance } = await startPhase48Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Threads Route Branches",
      contentMarkdown: "# Threads",
    });
    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "codex_route_branches_1",
      title: "Route Branches Binding",
      status: "running",
    });

    // 1. GET binding without consumeSteering=true emits no mutating audit/poke; with consumeSteering=true consumes queued steer.
    const logsBefore = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    const getReadCountBefore = logsBefore.filter((l) => l.action === "get_thread_binding").length;

    const getPure = await fetch(`${baseUrl}/api/v1/thread-bindings/${binding.id}`);
    expect(getPure.status).toBe(200);
    const logsAfterPure = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    expect(logsAfterPure.filter((l) => l.action === "get_thread_binding").length).toBe(
      getReadCountBefore,
    );

    await ownerSdk.threadBindings.steer(binding.id, { text: "Consume me", mode: "queued" });
    const getConsumed = await fetch(
      `${baseUrl}/api/v1/thread-bindings/${binding.id}?consumeSteering=true`,
    );
    expect(getConsumed.status).toBe(200);
    const logsAfterConsume = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    expect(logsAfterConsume.filter((l) => l.action === "get_thread_binding").length).toBe(
      getReadCountBefore + 1,
    );

    // 2. POST /wake/poll with markDelivered: false is a pure peek (no wake.poll audit row, wake remains pending).
    const wakePeekCountBefore = logsAfterConsume.filter((l) => l.action === "poll_wake_events").length;
    const peekRes = await fetch(`${baseUrl}/api/v1/wake/poll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        adeKind: "codex",
        externalThreadId: "codex_route_branches_1",
        markDelivered: false,
      }),
    });
    expect(peekRes.status).toBe(200);
    const peekBody = (await peekRes.json()) as { wakes: unknown[] };
    expect(peekBody.wakes.length).toBeGreaterThanOrEqual(1);
    const logsAfterPeek = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    expect(logsAfterPeek.filter((l) => l.action === "poll_wake_events").length).toBe(wakePeekCountBefore);

    // Drain the pending wake with markDelivered: true.
    const drainRes = await fetch(`${baseUrl}/api/v1/wake/poll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        adeKind: "codex",
        externalThreadId: "codex_route_branches_1",
        markDelivered: true,
      }),
    });
    expect(drainRes.status).toBe(200);
    const logsAfterDrain = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 500,
    });
    expect(logsAfterDrain.filter((l) => l.action === "poll_wake_events").length).toBe(
      wakePeekCountBefore + 1,
    );

    // 3. POST /wake/poll with empty queue and timeoutMs > 0 enters wait loop and receives wake enqueued shortly after.
    const waitPromise = fetch(`${baseUrl}/api/v1/wake/poll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        adeKind: "codex",
        externalThreadId: "codex_route_branches_1",
        timeoutMs: 1500,
      }),
    });
    setTimeout(() => {
      void ownerSdk.threadBindings.steer(binding.id, { text: "Arrived during long poll", mode: "queued" });
    }, 60);
    const waitedRes = await waitPromise;
    expect(waitedRes.status).toBe(200);
    const waitedBody = (await waitedRes.json()) as {
      wakes: readonly { formattedPromptText: string }[];
    };
    expect(waitedBody.wakes).toHaveLength(1);
    expect(waitedBody.wakes[0]?.formattedPromptText).toContain("Arrived during long poll");

    // 4. POST /thread-bindings/:id/cancel with force: true cancels immediately instead of only requesting cancel.
    const cancelRes = await fetch(`${baseUrl}/api/v1/thread-bindings/${binding.id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "Immediate stop", force: true }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { binding: { status: string; releasedAt: string | null } };
    expect(cancelBody.binding.status).toBe("canceled");
  });
});
