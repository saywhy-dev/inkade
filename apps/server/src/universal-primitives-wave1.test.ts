import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, expectInkadeError, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

function buildMockOpenAiSse(text: string): Response {
  const chunks = [
    `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(chunks.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Wave 1 — G2A strict-grounded multi-doc synthesis & G1 batch highlight review", () => {
  test("G2A: strictGrounded multi-doc synthesis covers explicit docs + highlights and fails closed on out-of-scope highlights", async () => {
    const capturedBodies: Array<{ readonly system?: string | undefined; readonly prompt?: string | undefined }> = [];
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-wave1-g2a-",
      localAutoAuth: true,
    });
    const mockFetch = (_input: string | URL | Request, init?: RequestInit) => {
      const bodyStr = typeof init?.body === "string" ? init.body : "{}";
      const parsed = JSON.parse(bodyStr) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const system = parsed.messages?.find((m) => m.role === "system")?.content;
      const prompt = parsed.messages?.find((m) => m.role === "user")?.content;
      capturedBodies.push({ system, prompt });
      return Promise.resolve(buildMockOpenAiSse("Grounded comparison [1] vs [2]."));
    };
    instance.services.aiRewrite.setTestTransport({ allowLocalForTest: true, fetchFn: mockFetch });
    instance.services.ask.setTestTransport({ allowLocalForTest: true, fetchFn: mockFetch });
    const sdk = createInkadeClient({ baseUrl });

    const docA = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Architecture Option A",
      contentMarkdown: "# Option A\n\nSQLite WAL handles 10k local reads per second.\n",
    });
    const docB = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Architecture Option B",
      contentMarkdown: "# Option B\n\nIndexedDB supports offline browser capture in 50ms.\n",
    });
    const secretDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Private Inbox Note",
      contentMarkdown: "# Secret\n\nConfidential roadmap item.\n",
    });

    const hlA = await sdk.highlights.create(docA.id, {
      quote: "SQLite WAL handles 10k local reads per second.",
      noteMarkdown: "Key throughput benchmark",
    });
    const hlSecret = await sdk.highlights.create(secretDoc.id, {
      quote: "Confidential roadmap item.",
      noteMarkdown: "Private",
    });

    // Offline strict-grounded synthesis over explicit docs + highlight
    const offlineRes = await sdk.ai.askStream({
      question: "对比这两种方案",
      strictGrounded: true,
      depth: "detailed",
      highlightIds: [hlA.id],
      context: {
        mode: "documents",
        documentIds: [docA.id, docB.id],
      },
    });
    expect(offlineRes.fallbackMode).toBe(true);
    expect(offlineRes.fullText).toContain("严格闭卷");
    const citedDocIds = new Set(offlineRes.citations.map((c) => c.docId));
    expect(citedDocIds.has(docA.id)).toBe(true);
    expect(citedDocIds.has(docB.id)).toBe(true);

    // Enable mock LLM and verify strictGrounded + depth system prompt directives are sent
    await sdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "http://127.0.0.1:19999/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-1234567890",
    });
    const llmRes = await sdk.ai.askStream({
      question: "Compare A and B",
      strictGrounded: true,
      depth: "detailed",
      highlightIds: [hlA.id],
      targetLanguage: "en-US",
      context: {
        mode: "documents",
        documentIds: [docA.id, docB.id],
      },
    });
    expect(llmRes.fallbackMode).toBe(false);
    expect(llmRes.fullText).toContain("Grounded comparison");
    expect(capturedBodies.length).toBe(1);
    expect(capturedBodies[0]?.system).toContain("STRICT CLOSED-BOOK MODE");
    expect(capturedBodies[0]?.system).toContain("DEPTH = DETAILED");
    expect(capturedBodies[0]?.prompt).toContain("Key throughput benchmark");

    // Fail-closed: token restricted to research space cannot synthesize inbox highlight
    const createdToken = await sdk.tokens.create({
      name: "research-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: createdToken.rawToken });
    await expectInkadeError(
      scopedSdk.ai.askStream({
        question: "Summarize private highlight",
        highlightIds: [hlSecret.id],
        strictGrounded: true,
      }),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("G1: batchSend supports agent_dispatch, ai_rewrite with batchId rollback, cross-doc rejection, and outline rejection", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-wave1-g1-",
      localAutoAuth: true,
    });
    instance.services.aiRewrite.setTestTransport({
      allowLocalForTest: true,
      fetchFn: () =>
        Promise.resolve(
          buildMockOpenAiSse(
            "# Spec\n\n## Intro\nSQLite WAL mode with busy_timeout=5000ms.\n\n## Rollout\nRoll out with batchId rollback guard.\n",
          ),
        ),
    });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Spec",
      contentMarkdown:
        "# Spec\n\n## Intro\nSQLite WAL mode.\n\n## Rollout\nDeploy directly.\n",
    });
    const otherDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Other",
      contentMarkdown: "# Other\n\nUnrelated.\n",
    });
    const outlineDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Spec",
    });

    const hlSecond = await sdk.highlights.create(doc.id, {
      quote: "Deploy directly.",
      noteMarkdown: "Add rollback guard",
    });
    const hlFirst = await sdk.highlights.create(doc.id, {
      quote: "SQLite WAL mode.",
      noteMarkdown: "Mention busy_timeout=5000ms",
    });
    const hlOther = await sdk.highlights.create(otherDoc.id, {
      quote: "Unrelated.",
      noteMarkdown: "Other doc",
    });
    const hlOutline = await sdk.highlights.create(outlineDoc.id, {
      quote: "Outline item",
      noteMarkdown: "Note",
    });

    await sdk.highlights.addComment(hlFirst.id, {
      bodyMarkdown: "Prefer 5000ms timeout",
      authorName: "Owner",
    });

    // 1. Cross-document highlight ID must fail closed
    await expectInkadeError(
      sdk.highlights.batchSend(doc.id, {
        highlightIds: [hlFirst.id, hlOther.id],
        mode: "agent_dispatch",
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // 2. agent_dispatch bundles multiple highlights into one sorted wake event and marks comments sent
    const dispatchRes = await sdk.highlights.batchSend(doc.id, {
      highlightIds: [hlSecond.id, hlFirst.id],
      mode: "agent_dispatch",
    });
    expect(dispatchRes.mode).toBe("agent_dispatch");
    expect(dispatchRes.matchedHighlightIds).toEqual([hlSecond.id, hlFirst.id]);
    expect(dispatchRes.wakeEvent).toBeDefined();
    expect(dispatchRes.markdownSummary.indexOf("SQLite WAL mode.")).toBeLessThan(
      dispatchRes.markdownSummary.indexOf("Deploy directly."),
    );
    const commentsAfter = await sdk.highlights.listComments(hlFirst.id);
    expect(commentsAfter.comments[0]?.sentToAgentAt).not.toBeNull();

    // 3. Outline doc must reject ai_rewrite (Dual-Engine Write Integrity)
    await sdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "http://127.0.0.1:19999/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-1234567890",
    });
    await expectInkadeError(
      sdk.highlights.batchSend(outlineDoc.id, {
        highlightIds: [hlOutline.id],
        mode: "ai_rewrite",
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // 4. ai_rewrite updates article with a single batchId revision snapshot & supports rollback
    const rewriteRes = await sdk.highlights.batchSend(doc.id, {
      highlightIds: [hlFirst.id, hlSecond.id],
      mode: "ai_rewrite",
    });
    expect(rewriteRes.mode).toBe("ai_rewrite");
    expect(rewriteRes.batchId).toMatch(/^bat_/);
    expect(rewriteRes.updatedDocument?.version).toBe(doc.version + 1);
    expect(rewriteRes.updatedDocument?.contentMarkdown).toContain("busy_timeout=5000ms");
    const rewriteAuditLogs = await instance.repos.audit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      rewriteRes.batchId!,
    );
    expect(rewriteAuditLogs.some((log) => log.documentId === doc.id && log.reversible)).toBe(true);

    const rollbackRes = await sdk.auditLogs.rollbackBatch(rewriteRes.batchId!);
    expect(rollbackRes.rolledBackCount).toBeGreaterThanOrEqual(1);
    const restoredDoc = await sdk.documents.get(doc.id);
    expect(restoredDoc.contentMarkdown).toContain("Deploy directly.");
  });
});
