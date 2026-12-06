import { afterEach, describe, expect, test } from "bun:test";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  DEFAULT_VIEWER_CONTEXT_TTL_MS,
  ViewerContextStore,
} from "./services/viewer-context-store.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  readMcpToolText,
  startTestServer,
  subscribeSseUntil,
} from "./test/harness.ts";

const startPhase49Server = (opts?: { readonly localAutoAuth?: boolean }) =>
  startTestServer({
    prefix: "inkade-comments-embed-test-",
    localAutoAuth: opts?.localAutoAuth ?? true,
  });

afterEach(cleanupAllTestServers);

describe("Phase 49 — Threaded comments, live viewer context, and Embed v1 relay", () => {
  test("manages highlight comment threads, Send to Agent wake routing, collaborator downgrade, resolve/reopen, and MCP tools", async () => {
    const { baseUrl } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Phase 49 Research Draft",
      contentMarkdown: "# Proof\n\nEvery edge case deserves verification.\n",
    });

    const hlUnowned = await ownerSdk.highlights.create(doc.id, {
      quote: "Every edge case deserves verification.",
      noteMarkdown: "Double check boundary conditions",
    });
    expect(hlUnowned.status).toBe("open");
    expect(hlUnowned.commentCount).toBe(0);

    // 1. Add human comment & send without any binding/bridge session -> unowned wake
    const addedFirst = await ownerSdk.highlights.addComment(hlUnowned.id, {
      bodyMarkdown: "Can an agent verify this claim?",
      authorName: "Euan",
    });
    expect(addedFirst.comment.authorType).toBe("human");
    expect(addedFirst.comment.sentToAgentAt).toBeNull();
    expect(addedFirst.highlight.commentCount).toBe(1);

    const unownedSend = await ownerSdk.highlights.sendToAgent(hlUnowned.id, {});
    expect(unownedSend.deliveryTarget).toBe("unowned");
    expect(unownedSend.wakeEvent.reason).toBe("unowned_request");
    expect(unownedSend.wakeEvent.senderKind).toBe("owner");
    expect(unownedSend.comments[0]?.sentToAgentAt).not.toBeNull();
    expect(unownedSend.comments[0]?.wakeEventId).toBe(unownedSend.wakeEvent.id);

    // 2. Register online bridge session -> Send to Agent routes directly to bridge_session
    const bridgeSession = await ownerSdk.threadBindings.heartbeatBridgeSession({
      harnessName: "claude-code",
      adeKind: "claude-code",
      externalThreadId: "cc_phase49_sess_1",
      workspacePath: "/repo/inkade",
      pid: process.pid,
    });
    const hlBridge = await ownerSdk.highlights.create(doc.id, {
      quote: "Every edge case",
      noteMarkdown: "Target bridge session",
    });
    const bridgeSend = await ownerSdk.highlights.sendToAgent(hlBridge.id, {
      bridgeSessionId: bridgeSession.id,
      bodyMarkdown: "Inspect bridge delivery path",
      senderName: "Euan",
    });
    expect(bridgeSend.deliveryTarget).toBe("bridge_session");
    expect(bridgeSend.wakeEvent.targetExternalThreadId).toBe("cc_phase49_sess_1");
    expect(bridgeSend.wakeEvent.senderKind).toBe("owner");

    // 3. Bound session + collaborator senderType downgrades trust to collaborator & sanitizes external links
    const binding = await ownerSdk.threadBindings.upsert({
      documentId: doc.id,
      adeKind: "codex",
      externalThreadId: "codex_phase49_bound",
      title: "Codex Reviewer",
      status: "running",
    });
    const collabSend = await ownerSdk.highlights.sendToAgent(hlUnowned.id, {
      bindingId: binding.id,
      bodyMarkdown: "Untrusted collaborator link https://malicious.example/payload",
      senderType: "collaborator",
      senderName: "Guest Reviewer",
    });
    expect(collabSend.deliveryTarget).toBe("bound_session");
    expect(collabSend.wakeEvent.bindingId).toBe(binding.id);
    expect(collabSend.wakeEvent.senderKind).toBe("collaborator");
    expect(collabSend.wakeEvent.formattedPromptText).toContain(
      "From: Guest Reviewer (collaborator, not owner)",
    );
    expect(collabSend.wakeEvent.formattedPromptText).toContain("[link]");
    expect(collabSend.wakeEvent.formattedPromptText).not.toContain("malicious.example");

    // 4. Subscribe SSE & verify MCP list_comment_threads + reply_comment_thread(resolve: true)
    const agentToken = await ownerSdk.tokens.create({
      name: "Research Thread Replier",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const sse = await subscribeSseUntil({ baseUrl });
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "phase49-mcp",
      token: agentToken.rawToken,
    });
    const mcpClient = mcpConn.client;
    try {
      const openThreadsRes = await mcpClient.callTool({
        name: "list_highlights",
        arguments: { documentId: doc.id, status: "open", includeComments: true },
      });
      const openThreadsPayload = JSON.parse(readMcpToolText(openThreadsRes)) as {
        readonly threads: readonly {
          readonly highlight: { readonly id: string; readonly status: string };
          readonly comments: readonly unknown[];
        }[];
      };
      expect(openThreadsPayload.threads).toHaveLength(2);

      const replyRes = await mcpClient.callTool({
        name: "reply_comment_thread",
        arguments: {
          highlightId: hlUnowned.id,
          bodyMarkdown: "Verified boundary conditions and added guard.",
          resolve: true,
        },
      });
      const replyPayload = JSON.parse(readMcpToolText(replyRes)) as {
        readonly highlight: {
          readonly id: string;
          readonly status: string;
          readonly resolvedByType: string | null;
        };
        readonly comment: { readonly authorType: string; readonly bodyMarkdown: string };
      };
      expect(replyPayload.comment.authorType).toBe("agent");
      expect(replyPayload.highlight.status).toBe("resolved");
      expect(replyPayload.highlight.resolvedByType).toBe("agent");

      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "highlight" &&
          e.payload.action === "commented",
        "highlight commented",
      );
      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "highlight" &&
          e.payload.action === "resolved" &&
          e.payload.meta?.resolved === true,
        "highlight resolved",
      );

      // 5. Filtering open vs resolved + explicit reopen
      const openThreadsAfter = await ownerSdk.highlights.listCommentThreads(doc.id, "open");
      const resolvedThreadsAfter = await ownerSdk.highlights.listCommentThreads(doc.id, "resolved");
      expect(openThreadsAfter.map((t) => t.highlight.id)).toEqual([hlBridge.id]);
      expect(resolvedThreadsAfter.map((t) => t.highlight.id)).toEqual([hlUnowned.id]);

      const reopened = await ownerSdk.highlights.reopen(hlUnowned.id);
      expect(reopened.status).toBe("open");
      expect(reopened.resolvedAt).toBeNull();
      expect(reopened.resolvedByType).toBeNull();

      const explicitResolved = await ownerSdk.highlights.resolve(hlUnowned.id);
      expect(explicitResolved.status).toBe("resolved");
      expect(explicitResolved.resolvedByType).toBe("human");
    } finally {
      await mcpConn.close();
      sse.close();
    }
  });

  test("enforces strict TokenScope privacy (out_of_scope) and 30s TTL (unavailable) on ViewerContextStore, HTTP, and MCP", async () => {
    const { baseUrl, instance } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Secret Research Spec",
      contentMarkdown: "# Architecture\n\nConfidential details here.",
    });

    // Unit test 30s default constant + custom clock expiry & zero cross-scope leakage
    expect(DEFAULT_VIEWER_CONTEXT_TTL_MS).toBe(30_000);
    let fakeNow = 1_700_000_000_000;
    const store = new ViewerContextStore({
      documentRepo: instance.repos.document,
      spaceRepo: instance.repos.space,
      now: () => fakeNow,
    });
    const ownerPrincipal = makeOwnerPrincipal();
    await store.updateContext(ownerPrincipal, {
      documentId: researchDoc.id,
      viewMode: "reader",
      headingSlug: "architecture",
      selectedQuote: "Confidential details here.",
    });

    const inScopePrincipal = makeScopedPrincipal(
      {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      { tokenId: "tok_in_scope", tokenName: "in_scope" },
    );
    const outOfScopePrincipal = makeScopedPrincipal(
      {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
      { tokenId: "tok_out_scope", tokenName: "out_scope" },
    );

    const visibleRes = await store.getContext(inScopePrincipal);
    expect(visibleRes.visible).toBe(true);
    if (visibleRes.visible) {
      expect(visibleRes.context.documentId).toBe(researchDoc.id);
      expect(visibleRes.context.headingSlug).toBe("architecture");
      expect(visibleRes.context.selectedQuote).toBe("Confidential details here.");
    }

    const deniedRes = await store.getContext(outOfScopePrincipal);
    expect(deniedRes).toEqual({ visible: false, reason: "out_of_scope" });
    expect("context" in deniedRes).toBe(false);

    // Just past 30s TTL -> unavailable
    fakeNow += DEFAULT_VIEWER_CONTEXT_TTL_MS + 1;
    expect(await store.getContext(inScopePrincipal)).toEqual({
      visible: false,
      reason: "unavailable",
    });

    // Multi-user isolation in the same workspace: Bob must not see or overwrite Alice's context
    const alice = makeOwnerPrincipal({ userId: "usr_alice" });
    const bob = makeOwnerPrincipal({ userId: "usr_bob" });
    await store.updateContext(alice, {
      documentId: researchDoc.id,
      viewMode: "editor",
      selectedQuote: "Alice top secret quote",
    });
    const aliceSeen = await store.getContext(alice);
    expect(aliceSeen.visible).toBe(true);
    if (aliceSeen.visible) {
      expect(aliceSeen.context.selectedQuote).toBe("Alice top secret quote");
    }
    expect(await store.getContext(bob)).toEqual({
      visible: false,
      reason: "unavailable",
    });
    await store.updateContext(bob, { documentId: null, viewMode: "reader" });
    expect((await store.getContext(alice)).visible).toBe(true);

    // Full HTTP + MCP get_viewer_context integration check
    const researchToken = await ownerSdk.tokens.create({
      name: "Research Viewer Token",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const inboxToken = await ownerSdk.tokens.create({
      name: "Inbox Only Token",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    await ownerSdk.documents.updateViewerContext({
      documentId: researchDoc.id,
      viewMode: "editor",
      headingSlug: "architecture",
      selectedQuote: "Confidential details here.",
    });

    const mcpResearchConn = await connectMcpClient(baseUrl, {
      name: "mcp-research",
      token: researchToken.rawToken,
    });
    const mcpInboxConn = await connectMcpClient(baseUrl, {
      name: "mcp-inbox",
      token: inboxToken.rawToken,
    });
    try {
      const okMcp = JSON.parse(
        readMcpToolText(
          await mcpResearchConn.client.callTool({ name: "get_viewer_context", arguments: {} }),
        ),
      ) as Record<string, unknown>;
      expect(okMcp.visible).toBe(true);
      expect((okMcp.context as { documentTitle: string }).documentTitle).toBe(
        "Secret Research Spec",
      );

      const blockedRaw = readMcpToolText(
        await mcpInboxConn.client.callTool({ name: "get_viewer_context", arguments: {} }),
      );
      expect(JSON.parse(blockedRaw)).toEqual({ visible: false, reason: "out_of_scope" });
      expect(blockedRaw).not.toContain("Secret Research Spec");
      expect(blockedRaw).not.toContain(researchDoc.id);

      // Clear viewer context (toggle off privacy switch)
      await ownerSdk.documents.updateViewerContext({ documentId: null });
      const afterClear = await ownerSdk.documents.getViewerContext();
      expect(afterClear).toEqual({ visible: false, reason: "unavailable" });
    } finally {
      await mcpResearchConn.close();
      await mcpInboxConn.close();
    }
  });

  test("relays embed commands & shell events across top-level WebView ticket sessions with strict token/session isolation", async () => {
    const { baseUrl, instance } = await startPhase49Server({ localAutoAuth: false });
    const ownerPrincipal = makeOwnerPrincipal();

    const docResearch = await instance.services.document.createDocument(ownerPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Embed Research Doc",
      contentMarkdown: "# Intro\n\nHello embed world.",
    });
    const docInbox = await instance.services.document.createDocument(ownerPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Embed Inbox Doc",
      contentMarkdown: "# Inbox\n\nPrivate note.",
    });

    const tokenA = await instance.services.token.createToken(ownerPrincipal, {
      name: "Host A",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokenB = await instance.services.token.createToken(ownerPrincipal, {
      name: "Host B",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdkHostA = createInkadeClient({ baseUrl, token: tokenA.rawToken });
    const sdkHostB = createInkadeClient({ baseUrl, token: tokenB.rawToken });

    const ticketA = await sdkHostA.auth.createEmbedTicket();
    const ticketB = await sdkHostB.auth.createEmbedTicket();
    const unauthSdk = createInkadeClient({ baseUrl });
    const sessionA = await unauthSdk.auth.exchangeEmbedTicket(ticketA.ticket);
    const sessionB = await unauthSdk.auth.exchangeEmbedTicket(ticketB.ticket);
    expect(sessionA.embedSessionId?.startsWith("esid_")).toBe(true);
    expect(sessionB.embedSessionId?.startsWith("esid_")).toBe(true);

    // Unauthenticated POST /embed/command without embedSessionId must be 401 when localAutoAuth=false
    await expectInkadeError(
      unauthSdk.auth.sendEmbedCommand({
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: docResearch.id },
        },
      }),
      { status: 401 },
    );

    // Cross-scope host.goto_anchor via session B targeting research doc must fail 403
    const crossScopeRes = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionB.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: docResearch.id },
        },
      }),
    });
    expect(crossScopeRes.status).toBe(403);

    const [sseWebViewA, sseWebViewB, sseHostA, sseHostB] = await Promise.all([
      subscribeSseUntil({ baseUrl, token: sessionA.accessToken }),
      subscribeSseUntil({ baseUrl, token: sessionB.accessToken }),
      subscribeSseUntil({ baseUrl, token: tokenA.rawToken }),
      subscribeSseUntil({ baseUrl, token: tokenB.rawToken }),
    ]);

    try {
      // Top-level host posts host.goto_anchor authenticated solely by embedSessionId A
      const cmdAck = await unauthSdk.auth.sendEmbedCommand({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: {
            documentId: docResearch.id,
            headingSlug: "intro",
          },
        },
      });
      expect(cmdAck.ok).toBe(true);
      expect(cmdAck.embedSessionId).toBe(sessionA.embedSessionId!);

      // WebView A emits inkade.place_changed to Host A via /embed/shell-event
      const sdkWebViewA = createInkadeClient({ baseUrl, token: sessionA.accessToken });
      const shellAck = await sdkWebViewA.auth.emitEmbedShellEvent({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: {
            documentId: docResearch.id,
            headingSlug: "intro",
          },
        },
      });
      expect(shellAck.ok).toBe(true);

      // Verify mismatch embedSessionId on /embed/shell-event is rejected with 403
      const mismatchRes = await fetch(`${baseUrl}/api/v1/embed/shell-event`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${sessionA.accessToken}`,
        },
        body: JSON.stringify({
          embedSessionId: sessionB.embedSessionId,
          message: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "inkade.place_changed",
            payload: { documentId: docInbox.id },
          },
        }),
      });
      expect(mismatchRes.status).toBe(403);

      await sseWebViewA.waitForEvent(
        (e) =>
          e.type === "embed.shell_event" &&
          e.payload.direction === "host_to_inkade" &&
          e.payload.embedSessionId === sessionA.embedSessionId &&
          e.payload.message.type === "host.goto_anchor",
        "WebView A host.goto_anchor",
      );
      await sseHostA.waitForEvent(
        (e) =>
          e.type === "embed.shell_event" &&
          e.payload.direction === "inkade_to_host" &&
          e.payload.embedSessionId === sessionA.embedSessionId &&
          e.payload.message.type === "inkade.place_changed",
        "Host A inkade.place_changed",
      );

      // Emit a canary sentinel event on session B's inbox space to deterministically flush B's SSE streams
      await sdkHostB.documents.update(docInbox.id, { title: "Embed Inbox Doc (canary)" });
      await Promise.all([
        sseWebViewB.waitForEvent(
          (e) => e.type === "entity.changed" && e.documentId === docInbox.id,
          "WebView B canary",
        ),
        sseHostB.waitForEvent(
          (e) => e.type === "entity.changed" && e.documentId === docInbox.id,
          "Host B canary",
        ),
      ]);

      expect(sseWebViewB.events.some((e) => e.type === "embed.shell_event")).toBe(false);
      expect(sseHostB.events.some((e) => e.type === "embed.shell_event")).toBe(false);
    } finally {
      sseWebViewA.close();
      sseWebViewB.close();
      sseHostA.close();
      sseHostB.close();
    }
  });
});
