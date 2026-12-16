import { afterEach, describe, expect, test } from "bun:test";
import { asAuditBatchId } from "@inkade/core";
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

describe("Wave 1 — G2A strict-grounded multi-entity synthesis & G1 comment agent dispatch + batch rollback", () => {
  test("G2A: strictGrounded multi-entity synthesis covers explicit docs + entity comments and fails closed on out-of-scope comments", async () => {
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

    const cmtA = await sdk.comments.create({
      targetType: "document",
      targetId: docA.id,
      anchorKind: "text_quote",
      anchor: { quote: "SQLite WAL handles 10k local reads per second." },
      bodyMarkdown: "Key throughput benchmark",
    });
    const cmtSecret = await sdk.comments.create({
      targetType: "document",
      targetId: secretDoc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Confidential roadmap item." },
      bodyMarkdown: "Private",
    });
    await sdk.search.reindex();

    // Offline strict-grounded synthesis over explicit docs + entity comment
    const offlineRes = await sdk.ai.askStream({
      question: "对比这两种方案",
      strictGrounded: true,
      depth: "detailed",
      context: {
        mode: "entities",
        entities: [
          { entityType: "document", entityId: docA.id },
          { entityType: "document", entityId: docB.id },
          { entityType: "entity_comment", entityId: cmtA.id },
        ],
      },
    });
    expect(offlineRes.fallbackMode).toBe(true);
    expect(offlineRes.fullText).toContain("严格闭卷");
    const citedDocIds = new Set(offlineRes.citations.map((c) => c.target.entityId));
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
      question: "Compare A and B throughput benchmark",
      strictGrounded: true,
      depth: "detailed",
      targetLanguage: "en-US",
      context: {
        mode: "entities",
        entities: [
          { entityType: "document", entityId: docA.id },
          { entityType: "document", entityId: docB.id },
          { entityType: "entity_comment", entityId: cmtA.id },
        ],
      },
    });
    expect(llmRes.fallbackMode).toBe(false);
    expect(llmRes.fullText).toContain("Grounded comparison");
    expect(capturedBodies.length).toBe(1);
    expect(capturedBodies[0]?.system).toContain("STRICT CLOSED-BOOK MODE");
    expect(capturedBodies[0]?.system).toContain("DEPTH = DETAILED");
    expect(capturedBodies[0]?.prompt).toContain("SQLite WAL handles 10k local reads per second");

    // Fail-closed: token restricted to research space cannot synthesize inbox comment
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
        question: "Summarize private comment",
        context: {
          mode: "entities",
          entities: [{ entityType: "entity_comment", entityId: cmtSecret.id }],
        },
        strictGrounded: true,
      }),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("G1: entityComments.dispatch sends agent wake + batch AI rewrite supports batchId rollback and outline write guard", async () => {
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
    const inboxDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Inbox Doc",
      contentMarkdown: "# Inbox\n\nPrivate note.\n",
    });
    const outlineDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Spec",
    });

    const cmtFirst = await sdk.comments.create({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: "SQLite WAL mode." },
      bodyMarkdown: "Mention busy_timeout=5000ms",
    });
    await sdk.comments.reply(cmtFirst.id, {
      bodyMarkdown: "Prefer 5000ms timeout",
      authorName: "Owner",
    });
    const cmtInbox = await sdk.comments.create({
      targetType: "document",
      targetId: inboxDoc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Private note." },
      bodyMarkdown: "Secret",
    });
    const docBinding = await sdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      title: "Doc Agent Thread",
      adeKind: "codex",
      externalThreadId: "ext_wave1_g1_1",
      status: "running",
    });

    // 1. Out-of-scope token cannot dispatch comment in inbox space (fails closed with 404)
    const researchWriter = await sdk.tokens.create({
      name: "research-writer-g1",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchSdk = createInkadeClient({ baseUrl, token: researchWriter.rawToken });
    await expectInkadeError(
      researchSdk.comments.dispatch(cmtInbox.id),
      { status: 404, code: "NOT_FOUND" },
    );

    // 2. entityComments.dispatch emits a wake event and stamps sentToAgentAt
    const dispatchRes = await sdk.comments.dispatch(cmtFirst.id, {
      bindingId: docBinding.id,
    });
    expect(dispatchRes.wakeEvent).toBeTruthy();
    const afterDispatch = await sdk.comments.get(cmtFirst.id);
    expect(afterDispatch.sentToAgentAt).not.toBeNull();

    // 3. Outline doc rejects article section patching (Dual-Engine Write Integrity)
    await expectInkadeError(
      sdk.documents.patchSection(outlineDoc.id, {
        headingPath: "Root",
        mode: "replace",
        markdown: "Invalid article patch",
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // 4. AI rewrite + batchId document update records reversible audit log & supports batch rollback
    await sdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "http://127.0.0.1:19999/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-1234567890",
    });
    const rewrittenMarkdown = await sdk.ai.rewriteStream({
      documentId: doc.id,
      action: "polish",
      selectedText: doc.contentMarkdown,
    });
    expect(rewrittenMarkdown).toContain("busy_timeout=5000ms");

    const rewriteBatchId = asAuditBatchId("bat_wave1_g1_rewrite");
    const patchRes = await fetch(`${baseUrl}/api/v1/documents/${doc.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${researchWriter.rawToken}`,
        "content-type": "application/json",
        "x-inkade-batch-id": rewriteBatchId,
      },
      body: JSON.stringify({
        contentMarkdown: rewrittenMarkdown,
        expectedVersion: doc.version,
      }),
    });
    expect(patchRes.status).toBe(200);
    const updatedDoc = await sdk.documents.get(doc.id);
    expect(updatedDoc.version).toBe(doc.version + 1);
    expect(updatedDoc.contentMarkdown).toContain("busy_timeout=5000ms");

    const rewriteAuditLogs = await instance.kernel.syncAudit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      rewriteBatchId,
    );
    expect(rewriteAuditLogs.some((log) => log.entityId === doc.id && log.reversible)).toBe(true);

    const rollbackRes = await sdk.auditLogs.rollbackBatch(rewriteBatchId);
    expect(rollbackRes.rolledBackCount).toBeGreaterThanOrEqual(1);
    const restoredDoc = await sdk.documents.get(doc.id);
    expect(restoredDoc.contentMarkdown).toContain("Deploy directly.");
  });
});
