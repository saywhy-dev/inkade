import { describe, expect, test } from "bun:test";
import { asOutlineNodeId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  connectMcpClient,
  expectInkadeError,
  readMcpToolText,
  registerAutoCleanup,
  startTestServer,
} from "./test/harness.ts";

registerAutoCleanup();

describe("Server Security, Scope Audit, Batch Outline & AI Rate-Limit", () => {
  test("Batch outline mutation supports tempId hierarchy, order preservation, and atomic tx rollback", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-batch-outline-" });
    const sdk = createInkadeClient({ baseUrl });

    const daily = await sdk.documents.getDaily("2026-11-24");

    const batchRes = await sdk.outlineNodes.batch({
      documentId: daily.document.id,
      operations: [
        {
          op: "create",
          tempId: "tmp_root",
          parentNodeId: null,
          contentMarkdown: "Parent item #batch-tag",
          noteMarkdown: "Secondary note line",
          checked: false,
        },
        {
          op: "create",
          tempId: "tmp_c1",
          parentNodeId: "tmp_root",
          contentMarkdown: "Child 1",
          checked: false,
        },
        {
          op: "create",
          tempId: "tmp_c2",
          parentNodeId: "tmp_root",
          contentMarkdown: "Child 2",
          checked: true,
        },
        {
          op: "create",
          tempId: "tmp_mirror",
          parentNodeId: null,
          contentMarkdown: "Mirrored node",
          mirrorOfNodeId: "tmp_root",
        },
      ],
    });

    const realRootId = batchRes.tempIdMap.tmp_root;
    const realChild1Id = batchRes.tempIdMap.tmp_c1;
    const realChild2Id = batchRes.tempIdMap.tmp_c2;
    const realMirrorId = batchRes.tempIdMap.tmp_mirror;
    expect(realRootId).toMatch(/^nod_/);
    expect(realChild1Id).toMatch(/^nod_/);
    expect(realChild2Id).toMatch(/^nod_/);
    expect(realMirrorId).toMatch(/^nod_/);

    const child1 = batchRes.nodes.find((n) => n.id === realChild1Id);
    const child2 = batchRes.nodes.find((n) => n.id === realChild2Id);
    const mirror = batchRes.nodes.find((n) => n.id === realMirrorId);
    expect(child1?.parentNodeId).toBe(realRootId);
    expect(child2?.parentNodeId).toBe(realRootId);
    expect((child1?.orderKey ?? "") < (child2?.orderKey ?? "")).toBe(true);
    expect(mirror?.mirrorOfNodeId).toBe(realRootId);

    const updatedDailyDoc = await sdk.documents.get(daily.document.id);
    expect(updatedDailyDoc.tags).toContain("batch-tag");

    // Atomic rollback: valid create followed by non-existent nodeId update leaves DB unchanged
    const countBefore = (await sdk.outlineNodes.list(daily.document.id)).length;
    await expectInkadeError(
      sdk.outlineNodes.batch({
        documentId: daily.document.id,
        operations: [
          {
            op: "create",
            tempId: "tmp_should_rollback",
            parentNodeId: null,
            contentMarkdown: "Must NOT persist",
          },
          {
            op: "update",
            nodeId: asOutlineNodeId("nod_does_not_exist"),
            contentMarkdown: "Boom",
          },
        ],
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    const nodesAfterFailure = await sdk.outlineNodes.list(daily.document.id);
    expect(nodesAfterFailure).toHaveLength(countBefore);
    expect(nodesAfterFailure.some((n) => n.contentMarkdown === "Must NOT persist")).toBe(false);
  });

  test("Concurrent thread binding claim is race-safe and returns 409 Conflict to loser", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-claim-race-" });
    const sdk = createInkadeClient({ baseUrl });

    const daily = await sdk.documents.getDaily("2026-11-24");
    const node = await sdk.outlineNodes.create({
      documentId: daily.document.id,
      contentMarkdown: "Dispatch from mobile",
      checked: false,
    });

    const pendingBinding = await sdk.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: node.id },
      adeKind: "bb",
      externalThreadId: "thr_pending_race_1",
      title: "Pending Mobile Dispatch",
      status: "queued",
    });

    const [resA, resB] = await Promise.allSettled([
      sdk.threadBindings.claim(pendingBinding.id, {
        externalThreadId: "thr_real_worker_a",
        status: "running",
      }),
      sdk.threadBindings.claim(pendingBinding.id, {
        externalThreadId: "thr_real_worker_b",
        status: "running",
      }),
    ]);

    const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
    const rejected = [resA, resB].filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ status: 409, code: "CONFLICT" });

    const bindings = await sdk.threadBindings.list({
      targetType: "outline_node",
      targetId: node.id,
    });
    expect(bindings).toHaveLength(1);
    expect(["thr_real_worker_a", "thr_real_worker_b"]).toContain(
      bindings[0]?.externalThreadId ?? "",
    );
  });

  test("Enforces scope & records audit_logs across summary, tasks, graph, mentions, comments, templates, shares, views, syncBacklinks & MCP", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-scope-audit-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const researchTarget = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Vector Search Spec",
      contentMarkdown: "# Vector Search Spec\n\nCovers BM25 and CJK tokenization. #search",
      tags: ["architecture"],
    });
    expect(researchTarget.tags).toContain("search");

    const researchSource = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Search Overview",
      contentMarkdown: "Links to [[Vector Search Spec]].",
      tags: [],
    });
    const researchMentioner = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Unlinked Mention Source",
      contentMarkdown: "Discusses Vector Search Spec in plain prose.",
      tags: [],
    });

    const inboxSecret = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Private Inbox Clip",
      contentMarkdown: "Mentions Vector Search Spec and [[Vector Search Spec]] privately.",
      tags: ["secret"],
    });

    const daily = await adminSdk.documents.getDaily("2026-11-24");
    await adminSdk.outlineNodes.create({
      documentId: daily.document.id,
      contentMarkdown: "Outline dispatch item #perf",
      checked: false,
    });
    const benchTask = await adminSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Benchmark CJK FTS5",
      tags: ["perf"],
    });
    await adminSdk.threadBindings.upsert({
      target: { entityType: "task", entityId: benchTask.id },
      adeKind: "bb",
      externalThreadId: "thr_attention_1",
      title: "Awaiting user decision",
      status: "waiting_input",
      unreadResult: true,
    });

    const { token: scopedTokenMeta, rawToken: scopedRaw } = await adminSdk.tokens.create({
      name: "scoped-research-daily",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: scopedRaw });

    const adminSummary = await adminSdk.workspace.summary();
    expect(adminSummary.inboxCount).toBe(1);
    expect(adminSummary.attentionThreadsCount).toBe(1);
    expect(adminSummary.dailyActivity).toHaveLength(90);

    const scopedSummary = await scopedSdk.workspace.summary();
    expect(scopedSummary.spaces.some((s) => s.spaceId === DEFAULT_SPACE_IDS.inbox)).toBe(false);
    expect(scopedSummary.inboxCount).toBe(0);

    const openTasks = await scopedSdk.tasks.list({ includeCompleted: false });
    expect(openTasks.some((t) => t.id === benchTask.id)).toBe(true);
    expect(
      await scopedSdk.threadBindings.list({ targetType: "task", targetId: benchTask.id }),
    ).toHaveLength(1);

    const scopedMentions = await scopedSdk.documents.unlinkedMentions(researchTarget.id);
    expect(scopedMentions.some((m) => m.documentId === researchMentioner.id)).toBe(true);
    expect(scopedMentions.some((m) => m.documentId === inboxSecret.id)).toBe(false);

    const scopedGraph = await scopedSdk.documents.graph(researchTarget.id, 2);
    expect(scopedGraph.nodes.some((n) => n.id === researchSource.id)).toBe(true);
    expect(scopedGraph.nodes.some((n) => n.id === inboxSecret.id)).toBe(false);

    // syncBacklinks: true rewrites Research doc, leaves Inbox secret doc untouched
    const renamed = await scopedSdk.documents.update(researchTarget.id, {
      title: "Hybrid Search Spec",
      syncBacklinks: true,
    });
    expect(renamed.title).toBe("Hybrid Search Spec");
    expect((await adminSdk.documents.get(researchSource.id)).contentMarkdown).toContain(
      "[[Hybrid Search Spec]]",
    );
    expect((await adminSdk.documents.get(inboxSecret.id)).contentMarkdown).toContain(
      "[[Vector Search Spec]]",
    );

    const comment = await scopedSdk.comments.create({
      targetType: "document",
      targetId: researchTarget.id,
      anchorKind: "text_quote",
      anchor: { quote: "BM25 and CJK tokenization" },
      color: "emerald",
      bodyMarkdown: "Verify 1-char queries",
    });
    expect(
      (await scopedSdk.comments.list({ targetType: "document", targetId: researchTarget.id })).map(
        (c) => c.id,
      ),
    ).toContain(comment.id);
    await expectInkadeError(
      scopedSdk.comments.create({
        targetType: "document",
        targetId: inboxSecret.id,
        anchorKind: "text_quote",
        anchor: { quote: "Mentions" },
      }),
      {
        status: 404,
        code: "NOT_FOUND",
      },
    );

    const dailyTpl = await adminSdk.templates.create({
      name: "Auto Daily",
      kind: "outline",
      contentMarkdown: "- [ ] Review {{date}} ({{weekday}}) in {{space}}",
      isDefaultDaily: true,
    });
    const newDaily = await scopedSdk.documents.getDaily("2099-03-15");
    expect(newDaily.created).toBe(true);
    expect(newDaily.nodes.some((n) => n.contentMarkdown.includes("Review 2099-03-15"))).toBe(true);

    const appliedArticle = await scopedSdk.templates.apply(
      (await adminSdk.templates.list("article"))[0]!.id,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Applied Brief",
      },
    );
    expect(appliedArticle.document.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    await adminSdk.templates.delete(dailyTpl.id);

    await expectInkadeError(scopedSdk.shareLinks.create({ documentId: researchTarget.id }), {
      status: 403,
      code: "FORBIDDEN",
    });

    const share = await adminSdk.shareLinks.create({ documentId: researchTarget.id });
    const anonSdk = createInkadeClient({ baseUrl });
    const publicPayload = await anonSdk.shareLinks.getPublic(share.token);
    expect(publicPayload.document.title).toBe("Hybrid Search Spec");
    expect((publicPayload as unknown as Record<string, unknown>).workspaceId).toBeUndefined();
    expect((publicPayload.document as unknown as Record<string, unknown>).spaceId).toBeUndefined();

    await adminSdk.shareLinks.revoke(share.id);
    await expectInkadeError(anonSdk.shareLinks.getPublic(share.token), {
      status: 404,
      code: "NOT_FOUND",
    });

    const view = await adminSdk.savedViews.create({
      name: "Research Articles",
      filter: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article" },
    });
    expect((await scopedSdk.savedViews.list()).map((v) => v.id)).toContain(view.id);
    await expectInkadeError(
      scopedSdk.savedViews.create({
        name: "Unauthorized View",
        filter: { spaceId: DEFAULT_SPACE_IDS.inbox },
      }),
      {
        status: 404,
        code: "NOT_FOUND",
      },
    );

    const orphanAtt = await instance.repos.attachment.createAttachment("ws_default" as never, {
      filename: "orphan.txt",
      mimeType: "text/plain",
      byteSize: 12,
      sha256: "0".repeat(64),
      storageKey: "ws_default/att_orphan_clipper_test",
    });
    const cleanupRes = await adminSdk.attachments.cleanupOrphans();
    expect(cleanupRes.deletedIds).toContain(orphanAtt.id);
    expect(cleanupRes.deletedCount).toBeGreaterThanOrEqual(1);

    await expectInkadeError(scopedSdk.auditLogs.list(), {
      status: 403,
      code: "FORBIDDEN",
    });
    const logs = await adminSdk.auditLogs.list({ tokenId: scopedTokenMeta.id });
    expect(logs.some((l) => l.decision === "allowed")).toBe(true);
    expect(logs.some((l) => l.decision === "denied")).toBe(true);

    const mcpConn = await connectMcpClient(baseUrl, {
      name: "inkade-scope-audit-mcp",
      token: scopedRaw,
    });
    try {
      const tasksRes = await mcpConn.client.callTool({
        name: "query_entities",
        arguments: { entityTypes: ["task"], q: "Benchmark" },
      });
      expect(tasksRes.isError).not.toBe(true);
      expect(readMcpToolText(tasksRes)).toContain("Benchmark CJK FTS5");

      const batchMcpRes = await mcpConn.client.callTool({
        name: "batch_mutate_outline",
        arguments: {
          documentId: daily.document.id,
          operations: [
            {
              op: "create",
              tempId: "mcp_t1",
              parentNodeId: null,
              contentMarkdown: "Batch via MCP",
            },
          ],
        },
      });
      expect(batchMcpRes.isError).not.toBe(true);
      expect(readMcpToolText(batchMcpRes)).toContain("Batch via MCP");

      const cmtMcpRes = await mcpConn.client.callTool({
        name: "manage_comment",
        arguments: {
          action: "create",
          targetType: "document",
          targetId: researchTarget.id,
          anchorKind: "text_quote",
          anchor: { quote: "CJK tokenization" },
          color: "amber",
        },
      });
      expect(cmtMcpRes.isError).not.toBe(true);

      const listCmtMcpRes = await mcpConn.client.callTool({
        name: "manage_comment",
        arguments: {
          action: "list",
          targetType: "document",
          targetId: researchTarget.id,
        },
      });
      expect(readMcpToolText(listCmtMcpRes)).toContain("CJK tokenization");

      const listTplRes = await mcpConn.client.callTool({
        name: "list_templates",
        arguments: { kind: "article" },
      });
      const tpls = JSON.parse(readMcpToolText(listTplRes)) as {
        templates: Array<{ id: string }>;
      };
      expect(tpls.templates.length).toBeGreaterThan(0);

      const fromTplRes = await mcpConn.client.callTool({
        name: "create_from_template",
        arguments: {
          templateId: tpls.templates[0]!.id,
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "MCP Template Article",
        },
      });
      expect(fromTplRes.isError).not.toBe(true);
      expect(readMcpToolText(fromTplRes)).toContain("MCP Template Article");

      const deniedAuditRes = await mcpConn.client.callTool({
        name: "get_audit_logs",
        arguments: {},
      });
      expect(deniedAuditRes.isError).toBe(true);
      expect(readMcpToolText(deniedAuditRes)).toContain("FORBIDDEN");
    } finally {
      await mcpConn.close();
    }

    const mcpLogs = await adminSdk.auditLogs.list({ transport: "mcp", tokenId: scopedTokenMeta.id });
    expect(mcpLogs.some((l) => l.action === "batch_mutate_outline" && l.decision === "allowed")).toBe(
      true,
    );
    expect(mcpLogs.some((l) => l.action === "get_audit_logs" && l.decision === "denied")).toBe(
      true,
    );
  });

  test("AI rewrite/stream enforces per-actor sliding-window 429 rate limit", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-ai-ratelimit-" });
    const adminSdk = createInkadeClient({ baseUrl });

    instance.services.aiRewrite.setTestTransport({
      allowLocalForTest: true,
      fetchFn: () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`,
              ),
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      },
    });

    await adminSdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.example/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-secret-1234",
    });

    const researchDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "AI Rewrite Target",
      contentMarkdown: "Draft content.",
    });

    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "ai-writer-ratelimit",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const writeSdk = createInkadeClient({ baseUrl, token: writeToken });

    instance.services.aiRewrite.setRateLimitForTest({ maxRequests: 2, windowMs: 60_000 });
    expect(
      await writeSdk.ai.rewriteStream({
        documentId: researchDoc.id,
        action: "polish",
        selectedText: "Text 1",
      }),
    ).toBe("ok");
    expect(
      await writeSdk.ai.rewriteStream({
        documentId: researchDoc.id,
        action: "polish",
        selectedText: "Text 2",
      }),
    ).toBe("ok");

    await expectInkadeError(
      writeSdk.ai.rewriteStream({
        documentId: researchDoc.id,
        action: "polish",
        selectedText: "Text 3",
      }),
      { status: 429 },
    );
  });
});
