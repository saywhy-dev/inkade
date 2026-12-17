import { afterEach, describe, expect, test } from "bun:test";
import { asApprovalId, type ApiTokenId } from "@inkade/core";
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
