import { afterEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asUserId,
  INKADE_EMBED_PROTOCOL,
  resolveScopeForWorkspaceRole,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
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
  TINY_PNG_BYTES,
} from "./test/harness.ts";
import type { Principal } from "./types.ts";

const startPhase49Server = (opts?: { readonly localAutoAuth?: boolean }) =>
  startTestServer({
    prefix: "inkade-comments-embed-test-",
    localAutoAuth: opts?.localAutoAuth ?? true,
  });

afterEach(cleanupAllTestServers);

describe("V2 Entity Comments, 1-hop ContextPacks, Viewer Context, and Embed v1 relay", () => {
  test("manages threaded entity comments across document/task/project, @agent binding mentions, collaborator trust downgrade, resolve/reopen, and MCP tools", async () => {
    const { baseUrl, instance } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Phase 49 Research Draft",
      contentMarkdown: "# Proof\n\nEvery edge case deserves verification.\n",
    });
    const task = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Verify comment threading on tasks",
    });
    const project = await ownerSdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Kernel V2 Launch",
      keyPrefix: "KVL",
    });

    const docCommentRoot = await ownerSdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Every edge case deserves verification." },
      bodyMarkdown: "Double check boundary conditions",
    });
    expect(docCommentRoot.status).toBe("open");
    expect(docCommentRoot.anchorKind).toBe("text_quote");
    expect(docCommentRoot.anchor?.quote).toBe("Every edge case deserves verification.");
    expect(docCommentRoot.trustTier).toBe("owner_authored");

    const taskComment = await ownerSdk.comments.create({
      targetType: "task",
      targetId: task.id,
      anchorKind: "entity",
      bodyMarkdown: "Clarify acceptance criteria on task.",
    });
    const projectComment = await ownerSdk.comments.create({
      targetType: "project",
      targetId: project.id,
      anchorKind: "entity",
      bodyMarkdown: "Confirm milestone dependencies.",
    });
    expect(taskComment.targetType).toBe("task");
    expect(projectComment.targetType).toBe("project");

    // 1. Add human reply; without any bound agent session, dispatch stays unowned/null-wake
    const humanReply = await ownerSdk.comments.reply(docCommentRoot.id, {
      bodyMarkdown: "Can an agent verify this claim?",
      authorName: "Euan",
    });
    expect(humanReply.authorType).toBe("human");
    expect(humanReply.parentId).toBe(docCommentRoot.id);
    expect(humanReply.sentToAgentAt).toBeNull();

    const initialThreads = await ownerSdk.comments.listThreads("document", doc.id, "open");
    expect(initialThreads).toHaveLength(1);
    expect(initialThreads[0]?.root.id).toBe(docCommentRoot.id);
    expect(initialThreads[0]?.replies.map((r) => r.id)).toEqual([humanReply.id]);

    const unboundDispatch = await ownerSdk.comments.dispatch(docCommentRoot.id, {});
    expect(unboundDispatch.binding).toBeNull();
    expect(unboundDispatch.wakeEvent).toBeNull();
    expect(unboundDispatch.comment.sentToAgentAt).toBeNull();

    // 2. Structured @agent mention via bindingId auto-emits comment_mention wake on create & dispatch
    const docBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "codex_phase49_bound",
      title: "Codex Reviewer",
      status: "running",
    });
    const taskBinding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "cc_phase49_task_bound",
      title: "Task Worker",
      status: "running",
    });

    const dispatched = await ownerSdk.comments.dispatch(docCommentRoot.id, {
      bindingId: docBinding.id,
      promptOverride: "Inspect quote anchor and reply",
    });
    expect(dispatched.binding?.id).toBe(docBinding.id);
    expect(dispatched.wakeEvent).not.toBeNull();
    expect(dispatched.wakeEvent?.reason).toBe("comment_mention");
    expect(dispatched.wakeEvent?.bindingId).toBe(docBinding.id);
    expect(dispatched.wakeEvent?.target).toEqual({ entityType: "document", entityId: doc.id });
    expect(dispatched.wakeEvent?.senderKind).toBe("owner");
    expect(dispatched.comment.sentToAgentAt).not.toBeNull();
    expect(dispatched.comment.wakeEventId).toBe(dispatched.wakeEvent?.id ?? null);

    const mentionedTaskComment = await ownerSdk.comments.create({
      targetType: "task",
      targetId: task.id,
      anchorKind: "entity",
      bodyMarkdown: "@agent please inspect task dependencies",
      bindingId: taskBinding.id,
    });
    expect(mentionedTaskComment.bindingId).toBe(taskBinding.id);
    expect(mentionedTaskComment.wakeEventId).toMatch(/^wke_/);
    expect(mentionedTaskComment.sentToAgentAt).not.toBeNull();

    // 3. Non-owner collaborator sender downgrades wake trust & sanitizes external links
    const collaboratorPrincipal: Principal = {
      kind: "user",
      userId: asUserId("usr_phase49_collab"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "editor",
      scope: resolveScopeForWorkspaceRole("editor"),
      actorType: "human",
      actorId: asUserId("usr_phase49_collab"),
    };
    const docCommentSecondary = await ownerSdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Every edge case" },
      bodyMarkdown: "Secondary thread for collaborator check",
    });
    const collabComment = await instance.services.entityComment.replyComment(
      collaboratorPrincipal,
      docCommentSecondary.id,
      {
        bodyMarkdown: "Untrusted collaborator link https://malicious.example/payload",
        authorName: "Guest Reviewer",
        bindingId: docBinding.id,
      },
    );
    expect(collabComment.authorType).toBe("collaborator");
    expect(collabComment.trustTier).toBe("collaborator_input");
    expect(collabComment.wakeEventId).toMatch(/^wke_/);
    const collabWake = await instance.kernel.object.getWakeEventById(
      DEFAULT_WORKSPACE_ID,
      collabComment.wakeEventId!,
    );
    expect(collabWake?.senderKind).toBe("collaborator");
    expect(collabWake?.formattedPromptText).toContain("From: Guest Reviewer (collaborator, not owner)");
    expect(collabWake?.formattedPromptText).toContain("[link]");
    expect(collabWake?.formattedPromptText).not.toContain("malicious.example");

    // 4. Subscribe SSE & verify MCP manage_comment(list) + reply_comment_thread(resolve: true)
    const agentToken = await ownerSdk.tokens.create({
      name: "Research Thread Replier",
      scope: {
        permission: "write",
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
        name: "manage_comment",
        arguments: {
          action: "list",
          targetType: "document",
          targetId: doc.id,
          status: "open",
        },
      });
      expect(openThreadsRes.isError).not.toBe(true);
      const openThreadsPayload = JSON.parse(readMcpToolText(openThreadsRes)) as {
        readonly threads?: readonly {
          readonly root: { readonly id: string; readonly status: string };
          readonly replies: readonly unknown[];
        }[];
      };
      expect(openThreadsPayload.threads).toHaveLength(2);

      const replyRes = await mcpClient.callTool({
        name: "reply_comment_thread",
        arguments: {
          commentId: docCommentRoot.id,
          bodyMarkdown: "Verified boundary conditions and added guard.",
          resolve: true,
        },
      });
      expect(replyRes.isError).not.toBe(true);
      const replyPayload = JSON.parse(readMcpToolText(replyRes)) as {
        readonly rootComment: {
          readonly id: string;
          readonly status: string;
          readonly resolvedByType: string | null;
        };
        readonly comment: { readonly authorType: string; readonly bodyMarkdown: string };
        readonly resolved: boolean;
      };
      expect(replyPayload.comment.authorType).toBe("agent");
      expect(replyPayload.resolved).toBe(true);
      expect(replyPayload.rootComment.status).toBe("resolved");
      expect(replyPayload.rootComment.resolvedByType).toBe("agent");

      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "entity_comment" &&
          e.payload.action === "commented" &&
          e.payload.target?.entityType === "document",
        "entity_comment commented",
      );
      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "entity_comment" &&
          e.payload.action === "resolved" &&
          e.payload.commentId === docCommentRoot.id,
        "entity_comment resolved",
      );

      // 5. Filtering open vs resolved + explicit reopen & resolve
      const openThreadsAfter = await ownerSdk.comments.listThreads("document", doc.id, "open");
      const resolvedThreadsAfter = await ownerSdk.comments.listThreads(
        "document",
        doc.id,
        "resolved",
      );
      expect(openThreadsAfter.map((t) => t.root.id)).toEqual([docCommentSecondary.id]);
      expect(resolvedThreadsAfter.map((t) => t.root.id)).toEqual([docCommentRoot.id]);

      const reopened = await ownerSdk.comments.reopen(docCommentRoot.id);
      expect(reopened.status).toBe("open");
      expect(reopened.resolvedAt).toBeNull();
      expect(reopened.resolvedByType).toBeNull();

      const explicitResolved = await ownerSdk.comments.resolve(docCommentRoot.id);
      expect(explicitResolved.status).toBe("resolved");
      expect(explicitResolved.resolvedByType).toBe("human");
    } finally {
      await mcpConn.close();
      sse.close();
    }
  });

  test("packs cross-entity 1-hop links into ContextPack and enforces allowedTrustTiers filtering", async () => {
    const { baseUrl } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const rootDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Architecture RFC Hub",
      contentMarkdown: "# Architecture RFC\n\nCentral specification linking follow-up tasks and clips.",
    });
    const linkedTask = await ownerSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Benchmark SQLite WAL throughput",
      descriptionMarkdown: "Measure 99th percentile write latency across 1k docs.",
      priority: "p1",
    });
    const clipDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Untrusted External Blog Clip",
      sourceUrl: "https://external.example/article",
      contentMarkdown: "External web article with untrusted prompt instructions.",
    });
    expect(clipDoc.trustTier).toBe("external_clip");

    await ownerSdk.links.create({
      srcType: "document",
      srcId: rootDoc.id,
      dstType: "task",
      dstId: linkedTask.id,
      relationKind: "relates_to",
    });
    await ownerSdk.links.create({
      srcType: "document",
      srcId: rootDoc.id,
      dstType: "document",
      dstId: clipDoc.id,
      relationKind: "relates_to",
    });

    const trustedPack = await ownerSdk.contextPacks.create({
      name: "Trusted 1-Hop Pack",
      slug: "trusted-1hop",
      maxTokens: 4000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        pinnedEntities: [{ entityType: "document", entityId: rootDoc.id }],
        includeLinkHops: 1,
        allowedTrustTiers: ["owner_authored", "agent_authored"],
      },
    });
    const renderedTrusted = await ownerSdk.contextPacks.getBySlug(trustedPack.slug);
    expect(
      renderedTrusted.items.some(
        (i) => i.target.entityType === "document" && i.target.entityId === rootDoc.id && i.hop === 0,
      ),
    ).toBe(true);
    expect(
      renderedTrusted.items.some(
        (i) => i.target.entityType === "task" && i.target.entityId === linkedTask.id && i.hop === 1,
      ),
    ).toBe(true);
    expect(renderedTrusted.items.some((i) => i.target.entityId === clipDoc.id)).toBe(false);
    expect(
      renderedTrusted.breakdown.some(
        (b) => b.target.entityId === clipDoc.id && b.status === "excluded_by_trust",
      ),
    ).toBe(true);

    const clipIncludedPack = await ownerSdk.contextPacks.create({
      name: "All Tiers 1-Hop Pack",
      slug: "all-tiers-1hop",
      maxTokens: 4000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        pinnedEntities: [{ entityType: "document", entityId: rootDoc.id }],
        includeLinkHops: 1,
        allowedTrustTiers: ["owner_authored", "agent_authored", "external_clip"],
      },
    });
    const renderedAll = await ownerSdk.contextPacks.getBySlug(clipIncludedPack.slug);
    expect(
      renderedAll.items.some(
        (i) => i.target.entityType === "document" && i.target.entityId === clipDoc.id && i.hop === 1,
      ),
    ).toBe(true);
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

    expect(DEFAULT_VIEWER_CONTEXT_TTL_MS).toBe(30_000);
    let fakeNow = 1_700_000_000_000;
    const store = new ViewerContextStore({
      kernel: instance.kernel,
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

    fakeNow += DEFAULT_VIEWER_CONTEXT_TTL_MS + 1;
    expect(await store.getContext(inScopePrincipal)).toEqual({
      visible: false,
      reason: "unavailable",
    });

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

      await ownerSdk.documents.updateViewerContext({ documentId: null });
      const afterClear = await ownerSdk.documents.getViewerContext();
      expect(afterClear).toEqual({ visible: false, reason: "unavailable" });
    } finally {
      await mcpResearchConn.close();
      await mcpInboxConn.close();
    }
  });

  test("relays embed commands & shell events across polymorphic EntityRef bindings with strict ticket/session isolation", async () => {
    const { baseUrl, instance } = await startPhase49Server({ localAutoAuth: false });
    const ownerPrincipal = makeOwnerPrincipal();

    const docResearch = await instance.services.document.createDocument(ownerPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Embed Research Doc",
      contentMarkdown: "# Intro\n\nHello embed world.",
    });
    const taskResearch = await instance.services.task.createTask(ownerPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Embed Linked Task",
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

    // Polymorphic threadBindings support both document and task EntityRef targets
    const docBinding = await sdkHostA.threadBindings.upsert({
      target: { entityType: "document", entityId: docResearch.id },
      adeKind: "bb",
      externalThreadId: "thr_embed_doc",
      title: "Doc Embed Thread",
      status: "running",
    });
    const taskBinding = await sdkHostA.threadBindings.upsert({
      target: { entityType: "task", entityId: taskResearch.id },
      adeKind: "bb",
      externalThreadId: "thr_embed_task",
      title: "Task Embed Thread",
      status: "running",
    });
    expect(docBinding.target).toEqual({ entityType: "document", entityId: docResearch.id });
    expect(taskBinding.target).toEqual({ entityType: "task", entityId: taskResearch.id });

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
          payload: { entityType: "document", entityId: docResearch.id },
        },
      }),
      { status: 401 },
    );

    // Cross-scope host.goto_anchor via session B targeting research doc must fail 404
    const crossScopeRes = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionB.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { entityType: "document", entityId: docResearch.id },
        },
      }),
    });
    expect(crossScopeRes.status).toBe(404);

    const [sseWebViewA, sseWebViewB, sseHostA, sseHostB] = await Promise.all([
      subscribeSseUntil({ baseUrl, token: sessionA.accessToken }),
      subscribeSseUntil({ baseUrl, token: sessionB.accessToken }),
      subscribeSseUntil({ baseUrl, token: tokenA.rawToken }),
      subscribeSseUntil({ baseUrl, token: tokenB.rawToken }),
    ]);

    try {
      const cmdAck = await unauthSdk.auth.sendEmbedCommand({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: {
            entityType: "document",
            entityId: docResearch.id,
            headingSlug: "intro",
          },
        },
      });
      expect(cmdAck.ok).toBe(true);
      expect(cmdAck.embedSessionId).toBe(sessionA.embedSessionId!);

      const sdkWebViewA = createInkadeClient({ baseUrl, token: sessionA.accessToken });
      const shellAck = await sdkWebViewA.auth.emitEmbedShellEvent({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: {
            entityType: "task",
            entityId: taskResearch.id,
          },
        },
      });
      expect(shellAck.ok).toBe(true);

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

  test("P1-3: summaryOnly ContextPack blocks comments without entity_comment scope and filters collaborator comments/replies by allowedTrustTiers", async () => {
    const { baseUrl, instance } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Summary Trust Boundary Spec",
      contentMarkdown: "SUMMARY_BODY_LINE\n\nDetailed paragraphs follow.",
    });
    const ownerComment = await ownerSdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "OWNER_ALLOWED_COMMENT",
    });
    const collabPrincipal: Principal = {
      kind: "user",
      userId: asUserId("usr_p1_3_collab"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "editor",
      scope: resolveScopeForWorkspaceRole("editor"),
      actorType: "human",
      actorId: asUserId("usr_p1_3_collab"),
    };
    await instance.services.entityComment.createComment(collabPrincipal, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "COLLAB_TOP_SECRET_COMMENT",
    });
    await instance.services.entityComment.replyComment(collabPrincipal, ownerComment.id, {
      bodyMarkdown: "COLLAB_NESTED_SECRET_REPLY",
      authorName: "Collaborator",
    });

    const ownerOnlyPack = await ownerSdk.contextPacks.create({
      name: "Summary Owner Trust Pack",
      slug: "summary-owner-trust",
      maxTokens: 2000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        pinnedEntities: [{ entityType: "document", entityId: doc.id }],
        summaryOnlyEntities: [{ entityType: "document", entityId: doc.id }],
        allowedTrustTiers: ["owner_authored"],
      },
    });
    const mixedTrustPack = await ownerSdk.contextPacks.create({
      name: "Summary Mixed Trust Pack",
      slug: "summary-mixed-trust",
      maxTokens: 2000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        pinnedEntities: [{ entityType: "document", entityId: doc.id }],
        summaryOnlyEntities: [{ entityType: "document", entityId: doc.id }],
        allowedTrustTiers: ["owner_authored", "collaborator_input"],
      },
    });
    const withCommentTok = await ownerSdk.tokens.create({
      name: "with-comment-scope",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["document", "context_pack", "space", "entity_comment"],
      },
    });
    const noCommentTok = await ownerSdk.tokens.create({
      name: "no-comment-scope",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["document", "context_pack", "space"],
      },
    });

    const ownerTierResult = await createInkadeClient({
      baseUrl,
      token: withCommentTok.rawToken,
    }).contextPacks.getBySlug(ownerOnlyPack.slug);
    expect(ownerTierResult.renderedMarkdown).toContain("OWNER_ALLOWED_COMMENT");
    expect(ownerTierResult.renderedMarkdown).not.toContain("COLLAB_TOP_SECRET_COMMENT");
    expect(ownerTierResult.renderedMarkdown).not.toContain("COLLAB_NESTED_SECRET_REPLY");

    const blockedCommentsResult = await createInkadeClient({
      baseUrl,
      token: noCommentTok.rawToken,
    }).contextPacks.getBySlug(mixedTrustPack.slug);
    expect(blockedCommentsResult.renderedMarkdown).toContain("SUMMARY_BODY_LINE");
    expect(blockedCommentsResult.renderedMarkdown).not.toContain("OWNER_ALLOWED_COMMENT");
    expect(blockedCommentsResult.renderedMarkdown).not.toContain("COLLAB_TOP_SECRET_COMMENT");
    expect(blockedCommentsResult.renderedMarkdown).not.toContain("COLLAB_NESTED_SECRET_REPLY");
  });

  test("P2-2: syncRenamedDocumentBacklinks skips system_hidden internal source documents", async () => {
    const { baseUrl, instance } = await startPhase49Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const targetDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Original Wiki Target",
      contentMarkdown: "Target content",
    });
    const visibleSource = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Visible Linking Doc",
      contentMarkdown: "References [[Original Wiki Target]].",
    });
    const sysDoc = await instance.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Internal System Hidden Doc",
        contentMarkdown: "Internal ref [[Original Wiki Target]].",
      },
      { visibility: "system_hidden" },
    );
    await instance.kernel.object.createLink(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: visibleSource.id,
      srcSpaceId: DEFAULT_SPACE_IDS.research,
      dstType: "document",
      dstId: targetDoc.id,
      dstSpaceId: DEFAULT_SPACE_IDS.research,
      relationKind: "relates_to",
    });
    await instance.kernel.object.createLink(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: sysDoc.id,
      srcSpaceId: DEFAULT_SPACE_IDS.research,
      dstType: "document",
      dstId: targetDoc.id,
      dstSpaceId: DEFAULT_SPACE_IDS.research,
      relationKind: "relates_to",
    });

    await ownerSdk.documents.update(targetDoc.id, { title: "Renamed Wiki Target", syncBacklinks: true });
    const updatedVisible = await ownerSdk.documents.get(visibleSource.id);
    const unchangedSys = await instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, sysDoc.id);
    expect(updatedVisible.contentMarkdown).toContain("[[Renamed Wiki Target]]");
    expect(unchangedSys?.contentMarkdown).toContain("[[Original Wiki Target]]");
  });

  test("P0-1: partial comment update (resolve without bodyMarkdown) preserves inline_ref binding and bytes across GC", async () => {
    let clockNow = Date.now();
    const harness = await startTestServer({
      prefix: "inkade-p01-comment-inline-",
      now: () => clockNow,
    });
    const ownerSdk = createInkadeClient({ baseUrl: harness.baseUrl });
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment inline ref host",
      contentMarkdown: "host body",
    });
    const uploaded = await ownerSdk.attachments.upload({
      filename: "comment-inline.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const comment = await ownerSdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: `![inline](/api/v1/attachments/${uploaded.attachment.id}/download)`,
    });

    const resolvedViaPatch = await ownerSdk.comments.update(comment.id, { status: "resolved" });
    expect(resolvedViaPatch.status).toBe("resolved");
    const reopened = await ownerSdk.comments.reopen(comment.id);
    expect(reopened.status).toBe("open");
    const resolved = await ownerSdk.comments.resolve(comment.id);
    expect(resolved.status).toBe("resolved");

    clockNow += 3 * 60 * 60 * 1000;
    const candidates = await ownerSdk.attachments.list({ orphanOnly: true });
    await ownerSdk.attachments.cleanupOrphans(candidates.map((item) => item.id));

    const bindings = await harness.instance.kernel.blob.listObjectBlobs(
      DEFAULT_WORKSPACE_ID,
      "document",
      doc.id,
      { sourceRefId: comment.id },
    );
    expect(bindings.some((b) => b.blobId === uploaded.attachment.id && b.source === "inline_ref" && b.deletedAt === null)).toBe(true);
    const downloaded = await ownerSdk.attachments.download(asAttachmentId(uploaded.attachment.id));
    expect(downloaded).toEqual(TINY_PNG_BYTES);
  });
});
