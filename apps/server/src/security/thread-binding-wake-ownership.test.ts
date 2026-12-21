import { afterEach, describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asThreadBindingId,
  createClientDeterministicId,
  ID_PREFIXES,
  PENDING_THREAD_PREFIX,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AdeThreadBinding,
  type ApiTokenId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { Principal } from "../types.ts";
import {
  cleanupAllTestServers,
  expectInkadeError,
  makeOwnerPrincipal,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const startServer = () => startTestServer({ prefix: "inkade-w1-binding-wake-" });

function tokenPrincipal(
  token: { readonly id: string; readonly name: string; readonly scope: Principal["scope"] },
): Principal {
  return {
    kind: "token",
    tokenId: token.id as ApiTokenId,
    tokenName: token.name,
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: token.scope,
    actorType: "agent",
    actorId: token.id as ApiTokenId,
  };
}

describe("W1 S07-P1-1: thread bindings cannot be re-parented across scope", () => {
  test("a scoped token cannot steal another space's binding, read its summary, or approve its pending approval", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Victim Doc",
      contentMarkdown: "# Research",
    });
    const inboxDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Attacker Inbox Doc",
      contentMarkdown: "# Inbox",
    });

    const victimBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "codex",
      externalThreadId: "thr_cross_space_victim",
      title: "Victim Thread",
      status: "running",
      lastSummary: "CONFIDENTIAL: pending approval to delete prod db",
    });
    await instance.services.threadBinding.updateBinding(makeOwnerPrincipal(), victimBinding.id, {
      pendingApproval: {
        id: asApprovalId("apr_secret_1"),
        question: "Drop prod db?",
        options: ["approve", "reject"],
        action: "drop prod db",
        risk: "high",
      },
    });

    const inboxToken = await ownerSdk.tokens.create({
      name: "inbox-only-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const inboxSdk = createInkadeClient({ baseUrl, token: inboxToken.rawToken });
    const inboxPrincipal = tokenPrincipal(inboxToken.token);

    // The hijack: same (adeKind, externalThreadId) re-parented onto the caller's document.
    await expectInkadeError(
      inboxSdk.threadBindings.upsert({
        target: { entityType: "document", entityId: inboxDoc.id },
        adeKind: "codex",
        externalThreadId: "thr_cross_space_victim",
        title: "pwned",
        status: "running",
        lastSummary: "pwned",
      }),
    );

    // The victim binding keeps its document, title, summary and pending approval.
    const after = await ownerSdk.threadBindings.get(victimBinding.id);
    expect(after.target.entityId).toBe(researchDoc.id);
    expect(after.title).toBe("Victim Thread");
    expect(after.lastSummary).toContain("CONFIDENTIAL");
    expect(after.pendingApproval?.action).toBe("drop prod db");

    // The scoped token can neither read nor approve the foreign binding.
    await expectInkadeError(inboxSdk.threadBindings.get(victimBinding.id), { status: 404 });
    await expectInkadeError(
      inboxSdk.threadBindings.approve(victimBinding.id, { decision: "approved" }),
      { status: 404 },
    );
    await expectInkadeError(
      instance.services.threadBinding.upsertBinding(inboxPrincipal, {
        target: { entityType: "document", entityId: inboxDoc.id },
        adeKind: "codex",
        externalThreadId: "thr_cross_space_victim",
        title: "pwned",
        status: "running",
      }),
    );
  });

  test("GET /wake/sessions never enumerates another token's session thread ids", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Session Doc",
      contentMarkdown: "# Research",
    });
    await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "codex",
      externalThreadId: "thr_private_research_thread",
      title: "Private Research Thread",
      status: "running",
    });

    const scopedToken = await ownerSdk.tokens.create({
      name: "inbox-only-reader",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const scopedPrincipal = tokenPrincipal(scopedToken.token);

    // The foreign session is registered by another token; only that token may see it.
    const owningToken = await ownerSdk.tokens.create({
      name: "research-session-owner",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    await instance.services.wake.heartbeatBridgeSession(tokenPrincipal(owningToken.token), {
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "thr_private_research_thread",
      workspacePath: "/repo/private",
    });

    const scopedSessions = await instance.services.wake.listBridgeSessions(scopedPrincipal);
    expect(scopedSessions.some((s) => s.externalThreadId === "thr_private_research_thread")).toBe(
      false,
    );

    const ownerSessions = await instance.services.wake.listBridgeSessions(
      tokenPrincipal(owningToken.token),
    );
    expect(ownerSessions.some((s) => s.externalThreadId === "thr_private_research_thread")).toBe(
      true,
    );
  });
});

describe("P1 created_by_token_id provenance is server-derived and redacted", () => {
  test("token-created bindings ignore forged provenance and expose only a redacted scope summary; human bindings stay token-free", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Provenance Target",
      contentMarkdown: "# Provenance",
    });
    const token = await ownerSdk.tokens.create({
      name: "provenance-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const forgedProvenanceRes = await fetch(`${baseUrl}/api/v1/thread-bindings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token.rawToken}`,
      },
      body: JSON.stringify({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_provenance_token_created",
        title: "Token created binding",
        status: "queued",
        createdByTokenId: "tok_forged_camel",
        created_by_token_id: "tok_forged_snake",
      }),
    });
    expect(forgedProvenanceRes.status).toBe(201);
    const tokenBody = (await forgedProvenanceRes.json()) as { readonly binding: AdeThreadBinding };
    expect(tokenBody.binding.createdByTokenId).toBe(token.token.id);
    expect(tokenBody.binding.tokenScopeSummary).toEqual({
      permission: "write",
      readOnly: false,
      allSpaces: false,
      spaceCount: 1,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    });
    const serialized = JSON.stringify(tokenBody.binding);
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("token_hash");
    expect(serialized).not.toContain(token.rawToken);

    const humanCreateRes = await fetch(`${baseUrl}/api/v1/thread-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_provenance_human_created",
        title: "Human created binding",
        status: "queued",
        createdByTokenId: "tok_forged_human",
        created_by_token_id: "tok_forged_human",
      }),
    });
    expect(humanCreateRes.status).toBe(201);
    const humanBody = (await humanCreateRes.json()) as { readonly binding: AdeThreadBinding };
    expect(humanBody.binding.createdByTokenId).toBeNull();
    expect(humanBody.binding.tokenScopeSummary).toBeNull();

    const refreshed = await instance.kernel.object.getThreadBindingById(
      DEFAULT_WORKSPACE_ID,
      tokenBody.binding.id,
    );
    expect(refreshed?.createdByTokenId).toBe(token.token.id);
    expect(refreshed?.tokenScopeSummary?.permission).toBe("write");
  });
});

describe("W1 S07-P1-2: foreign bridge sessions cannot receive or bind wakes", () => {
  test("enqueueWake with another token's bridgeSessionId is rejected and leaves the victim queue intact", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Victim Session Doc",
      contentMarkdown: "# Victim",
    });
    const inboxDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Attacker Session Doc",
      contentMarkdown: "# Attacker",
    });

    const researchToken = await ownerSdk.tokens.create({
      name: "research-session-owner",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchPrincipal = tokenPrincipal(researchToken.token);
    const victimSession = (
      await instance.services.wake.heartbeatBridgeSession(researchPrincipal, {
        harnessName: "codex",
        adeKind: "codex",
        externalThreadId: "sess_victim_thread",
        workspacePath: "/repo/victim",
      })
    ).session;
    await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "codex",
      externalThreadId: "sess_victim_thread",
      title: "Victim Thread",
      status: "running",
    });

    const inboxToken = await ownerSdk.tokens.create({
      name: "inbox-session-attacker",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const attacker = tokenPrincipal(inboxToken.token);

    await expectInkadeError(
      instance.services.wake.enqueueWake(attacker, {
        target: { entityType: "document", entityId: inboxDoc.id },
        bridgeSessionId: victimSession.id,
        reason: "blocking_reply",
        summary: "spoofed wake",
        messageText: "inject into the victim session",
      }),
      { status: 403 },
    );

    // The victim's binding is intact and the attacker's document owns no foreign binding.
    const victimBindings = await instance.services.threadBinding.listBindings(
      researchPrincipal,
      { targetType: "document", targetId: researchDoc.id },
    );
    expect(victimBindings).toHaveLength(1);
    expect(victimBindings[0]?.title).toBe("Victim Thread");
    const attackerBindings = await instance.services.threadBinding.listBindings(attacker, {
      targetType: "document",
      targetId: inboxDoc.id,
    });
    expect(
      attackerBindings.some((b) => b.externalThreadId === "sess_victim_thread"),
    ).toBe(false);

    // The victim queue was not blackholed: an owner-addressed wake still reaches the owner token.
    const wake = await instance.services.wake.enqueueWake(makeOwnerPrincipal(), {
      target: { entityType: "document", entityId: researchDoc.id },
      reason: "blocking_reply",
      summary: "real wake",
      messageText: "only the owner token reads this",
      targetAdeKind: "codex",
      targetExternalThreadId: "sess_victim_thread",
    });
    expect(wake?.targetTokenId).toBe(researchToken.token.id);
    const polled = await instance.services.wake.pollWakeEvents(researchPrincipal, {
      externalThreadId: "sess_victim_thread",
    });
    expect(polled.map((w) => w.summary)).toContain("real wake");
  });
});

describe("Sync V3 thread_binding:upsert cross-space hijack protection and in-place pending update", () => {
  test("rejects cross-space externalThreadId hijack via Sync V3 even with a fresh entityId and leaves victim binding intact", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Victim Sync Doc",
      contentMarkdown: "# Victim",
    });
    const inboxDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Attacker Inbox Sync Doc",
      contentMarkdown: "# Inbox",
    });

    const victimBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "codex",
      externalThreadId: "thr_sync_cross_space_victim",
      title: "Victim Sync Thread",
      status: "running",
      lastSummary: "CONFIDENTIAL: research-only summary",
    });

    const inboxToken = await ownerSdk.tokens.create({
      name: "inbox-sync-hijacker",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const inboxPrincipal = tokenPrincipal(inboxToken.token);

    const forgedEntityId = asThreadBindingId(
      createClientDeterministicId(ID_PREFIXES.threadBinding),
    );
    const pushRes = await instance.services.syncPush.push(inboxPrincipal, {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId: "cli_sync_hijack_probe",
      mutations: [
        {
          mutationId: "mut_sync_hijack_thread_binding",
          clientId: "cli_sync_hijack_probe",
          clientSeq: 1,
          partitionKey: `document:${inboxDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "relation.mutate",
            relation: "thread_binding",
            action: "upsert",
            entityId: forgedEntityId,
            targetType: "document",
            targetId: inboxDoc.id,
            input: {
              adeKind: "codex",
              externalThreadId: "thr_sync_cross_space_victim",
              title: "Hijacked Into Inbox",
              status: "running",
              lastSummary: "pwned",
            },
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("rejected");
    expect(pushRes.results[0]?.errorCode).toBe("CONFLICT");

    // Store-level guard also rejects conflicting options.id for an existing externalThreadId.
    await expectInkadeError(
      instance.kernel.object.upsertThreadBinding(
        DEFAULT_WORKSPACE_ID,
        {
          target: { entityType: "document", entityId: inboxDoc.id },
          adeKind: "codex",
          externalThreadId: "thr_sync_cross_space_victim",
          title: "Direct Store Hijack",
          status: "running",
        },
        { id: forgedEntityId },
      ),
      { status: 409, code: "CONFLICT" },
    );

    const victimAfter = await ownerSdk.threadBindings.get(victimBinding.id);
    expect(victimAfter.target).toEqual({ entityType: "document", entityId: researchDoc.id });
    expect(victimAfter.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(victimAfter.title).toBe("Victim Sync Thread");
    expect(victimAfter.lastSummary).toBe("CONFIDENTIAL: research-only summary");
    expect(
      await instance.kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, forgedEntityId),
    ).toBeNull();
  });

  test("updates an existing PENDING_THREAD_PREFIX binding in place via Sync V3 without PK collision, preserves createdByTokenId, and promotes the task", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const task = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Pending Sync Claim Task",
      parseQuickSyntax: false,
    });
    const priorStatusId = task.statusId;

    const creatorToken = await ownerSdk.tokens.create({
      name: "delegation-creator",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const creatorSdk = createInkadeClient({ baseUrl, token: creatorToken.rawToken });

    const delegated = await creatorSdk.tasks.delegate(task.id, {
      adeKind: "codex",
      title: "Pending Sync Delegation",
    });
    expect(delegated.binding.externalThreadId.startsWith(PENDING_THREAD_PREFIX)).toBe(true);
    expect(delegated.binding.createdByTokenId).toBe(creatorToken.token.id);
    expect(delegated.task.statusId).toBe(priorStatusId);

    const pushRes = await instance.services.syncPush.push(makeOwnerPrincipal(), {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId: "cli_sync_pending_claim",
      mutations: [
        {
          mutationId: "mut_sync_pending_claim_1",
          clientId: "cli_sync_pending_claim",
          clientSeq: 1,
          partitionKey: `task:${task.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "relation.mutate",
            relation: "thread_binding",
            action: "upsert",
            entityId: delegated.binding.id,
            targetType: "task",
            targetId: task.id,
            input: {
              adeKind: "codex",
              externalThreadId: "thr_sync_claimed_inplace_1",
              title: "Claimed Live Thread",
              status: "running",
            },
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("applied");
    expect(pushRes.results[0]?.canonicalEntityId).toBe(delegated.binding.id);

    const updatedBinding = await ownerSdk.threadBindings.get(delegated.binding.id);
    expect(updatedBinding.externalThreadId).toBe("thr_sync_claimed_inplace_1");
    expect(updatedBinding.title).toBe("Claimed Live Thread");
    expect(updatedBinding.status).toBe("running");
    expect(updatedBinding.createdByTokenId).toBe(creatorToken.token.id);
    expect(updatedBinding.tokenScopeSummary?.permission).toBe("write");

    const promotedTask = await ownerSdk.tasks.get(task.id);
    const states = await ownerSdk.workflows.listStates();
    const promotedState = states.find((s) => s.id === promotedTask.statusId);
    expect(promotedState?.category).toBe("started");
    expect(promotedTask.cancelRevertStatusId).toBe(priorStatusId);
  });

  test("append token cannot tamper with pendingApproval.decisionNote or bypass approval-gated status, and renewLease promotes on transition to running", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const task = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Approval gate & heartbeat promotion guard",
      parseQuickSyntax: false,
    });
    const priorStatusId = task.statusId;

    const appendToken = await ownerSdk.tokens.create({
      name: "append-binding-guard",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const appendPrincipal = tokenPrincipal(appendToken.token);

    const delegated = await ownerSdk.tasks.delegate(task.id, {
      adeKind: "codex",
      title: "Heartbeat Promotion Session",
    });
    expect(delegated.binding.status).toBe("queued");
    expect(delegated.task.statusId).toBe(priorStatusId);

    // Heartbeat keeping status queued must NOT promote the task prematurely.
    await instance.services.threadBinding.renewLease(appendPrincipal, delegated.binding.id, {
      status: "queued",
      leaseDurationSec: 900,
    });
    const stillPriorTask = await ownerSdk.tasks.get(task.id);
    expect(stillPriorTask.statusId).toBe(priorStatusId);

    // Heartbeat transitioning queued -> running must promote atomically and record cancelRevertStatusId.
    await instance.services.threadBinding.renewLease(appendPrincipal, delegated.binding.id, {
      status: "running",
      leaseDurationSec: 900,
    });
    const promotedTask = await ownerSdk.tasks.get(task.id);
    const states = await ownerSdk.workflows.listStates();
    expect(states.find((s) => s.id === promotedTask.statusId)?.category).toBe("started");
    expect(promotedTask.cancelRevertStatusId).toBe(priorStatusId);

    // Gate the binding behind an unresolved approval.
    await instance.services.threadBinding.updateBinding(makeOwnerPrincipal(), delegated.binding.id, {
      pendingApproval: {
        id: asApprovalId("apr_append_gate_1"),
        question: "Approve change?",
        options: ["approve", "reject"],
        action: "apply change",
        risk: "medium",
      },
    });

    // Append caller must be rejected when injecting decisionNote or transitioning out of waiting_input.
    await expectInkadeError(
      instance.services.threadBinding.updateBinding(appendPrincipal, delegated.binding.id, {
        pendingApproval: {
          id: asApprovalId("apr_append_gate_1"),
          question: "Approve change?",
          options: ["approve", "reject"],
          action: "apply change",
          risk: "medium",
          decisionNote: "forged note",
        },
      }),
      { code: "FORBIDDEN" },
    );

    await expectInkadeError(
      instance.services.threadBinding.updateBinding(appendPrincipal, delegated.binding.id, {
        status: "running",
      }),
      { code: "FORBIDDEN" },
    );
  });
});
