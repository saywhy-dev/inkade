import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { zipSync } from "fflate";
import { asApprovalId, asAuditBatchId, asSpaceId, quietModeToScopePatch } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient, InkadeApiError } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  connectMcpClient,
  expectInkadeError,
  readMcpToolText,
  startTestServer,
  subscribeSseUntil,
} from "./test/harness.ts";

const startPhase18Server = () =>
  startTestServer({ prefix: "inkade-agent-control-ledger-test-" });

afterEach(cleanupAllTestServers);

describe("Phase 18 Server Control Plane, Away Summary, Storage Buckets & Reversible Ledger", () => {
  test("approve & steer thread bindings enforce scopes, emit SSE events, and record audit logs", async () => {
    const { baseUrl } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const researchDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Phase 18 Control Spec",
      contentMarkdown: "# Control Spec\n\nInitial content.",
      tags: ["control"],
    });
    const secretInboxDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Private Inbox",
      contentMarkdown: "Confidential note",
      tags: ["private"],
    });

    const binding = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: researchDoc.id },
      adeKind: "bb",
      externalThreadId: "thr_ctrl_1",
      title: "Rewrite Control Spec",
      status: "waiting_input",
      unreadResult: true,
      pendingApproval: {
        id: asApprovalId("apr_ctrl_1"),
        action: "Replace Overview section",
        risk: "medium",
        diffPreview: { oldSnippet: "Initial content.", newSnippet: "Updated spec." },
      },
    });
    const inboxBinding = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: secretInboxDoc.id },
      adeKind: "bb",
      externalThreadId: "thr_inbox_secret",
      title: "Secret Inbox Thread",
      status: "waiting_input",
    });

    // Subscribe SSE to verify live control events
    const sse = await subscribeSseUntil({ baseUrl });
    try {
      // Tokens for read ("ask"), append ("draft"), and out-of-space write
      const { rawToken: askToken } = await adminSdk.tokens.create({
        name: "ask-token",
        scope: {
          ...quietModeToScopePatch("read_only"),
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
        },
      });
      const { rawToken: draftToken } = await adminSdk.tokens.create({
        name: "draft-token",
        scope: {
          ...quietModeToScopePatch("sandbox_only"),
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
        },
      });
      const { rawToken: otherSpaceToken } = await adminSdk.tokens.create({
        name: "daily-only-token",
        scope: {
          ...quietModeToScopePatch("autonomous"),
          spaceIds: [DEFAULT_SPACE_IDS.daily],
          includeDescendants: true,
        },
      });

      const askSdk = createInkadeClient({ baseUrl, token: askToken });
      const draftSdk = createInkadeClient({ baseUrl, token: draftToken });
      const otherSdk = createInkadeClient({ baseUrl, token: otherSpaceToken });

      // Read-only and draft tokens cannot approve; out-of-space token cannot approve or steer
      await expectInkadeError(askSdk.threadBindings.approve(binding.id, { decision: "approved" }), {
        status: 403,
        code: "FORBIDDEN",
      });
      await expectInkadeError(
        draftSdk.threadBindings.approve(binding.id, { decision: "approved" }),
        { status: 403, code: "FORBIDDEN" },
      );
      await expectInkadeError(
        otherSdk.threadBindings.approve(binding.id, { decision: "approved" }),
        { status: 404, code: "NOT_FOUND" },
      );
      await expectInkadeError(
        otherSdk.threadBindings.steer(binding.id, { text: "Nope", mode: "queued" }),
        { status: 404, code: "NOT_FOUND" },
      );
      await expectInkadeError(
        askSdk.threadBindings.steer(binding.id, { text: "Nope", mode: "queued" }),
        { status: 403, code: "FORBIDDEN" },
      );

      const { rawToken: writeResearchToken } = await adminSdk.tokens.create({
        name: "research-write-token",
        scope: {
          ...quietModeToScopePatch("autonomous"),
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
        },
      });
      const writeResearchSdk = createInkadeClient({ baseUrl, token: writeResearchToken });

      // Append-only token without governance authorization CANNOT steer (P1-7c)
      await expectInkadeError(
        draftSdk.threadBindings.steer(binding.id, { text: "Nope", mode: "queued" }),
        { status: 403, code: "FORBIDDEN" },
      );

      // Write-scoped token CAN steer within its allowed space; whitespace steering fails validation
      await expectInkadeError(
        writeResearchSdk.threadBindings.steer(binding.id, { text: "   ", mode: "queued" }),
        { status: 400, code: "VALIDATION_ERROR" },
      );

      const steered = await writeResearchSdk.threadBindings.steer(binding.id, {
        text: "Keep SQLite invariants intact",
        mode: "interrupt",
      });
      expect(steered.steeringQueue).toHaveLength(1);
      // Legacy `"interrupt"` steering notes normalize to `"queued"` on read.
      expect(steered.steeringQueue?.[0]?.mode).toBe("queued");
      expect(steered.steeringQueue?.[0]?.deliveredAt).toBeNull();

      // Admin approves with adjustment note -> status becomes running & decision persisted
      const approved = await adminSdk.threadBindings.approve(binding.id, {
        approvalId: "apr_ctrl_1",
        decision: "adjusted",
        note: "Use concise headings",
        alwaysAllow: false,
      });
      expect(approved.status).toBe("running");
      expect(approved.unreadResult).toBe(false);
      expect(approved.pendingApproval?.decision).toBe("adjusted");
      expect(approved.pendingApproval?.decisionNote).toBe("Use concise headings");
      expect(typeof approved.pendingApproval?.decidedAt).toBe("string");
      expect(Number.isFinite(Date.parse(approved.pendingApproval!.decidedAt!))).toBe(true);

      // A late decision answers only the prompt it saw: changed, missing, expired, or already answered
      const staleBinding = await adminSdk.threadBindings.upsert({
        target: { entityType: "document", entityId: researchDoc.id },
        adeKind: "bb",
        externalThreadId: "thr_ctrl_stale",
        title: "Stale Prompt",
        status: "waiting_input",
        pendingApproval: { id: asApprovalId("apr_stale_1"), action: "Drop the table", risk: "high" },
      });
      await expectInkadeError(
        adminSdk.threadBindings.approve(staleBinding.id, {
          approvalId: "apr_stale_0",
          decision: "approved",
        }),
        { status: 409, code: "CONFLICT" },
      );
      await expectInkadeError(
        adminSdk.threadBindings.approve(staleBinding.id, { decision: "approved" }),
        { status: 409, code: "CONFLICT" },
      );
      await expectInkadeError(
        adminSdk.threadBindings.approve(binding.id, {
          approvalId: "apr_ctrl_1",
          decision: "approved",
        }),
        { status: 409, code: "CONFLICT" },
      );
      const expiredBinding = await adminSdk.threadBindings.upsert({
        target: { entityType: "document", entityId: researchDoc.id },
        adeKind: "bb",
        externalThreadId: "thr_ctrl_expired",
        title: "Expired Prompt",
        status: "waiting_input",
        pendingApproval: {
          id: asApprovalId("apr_expired_1"),
          action: "Ship it",
          risk: "low",
          expiresAt: "2020-01-01T00:00:00.000Z",
        },
      });
      await expectInkadeError(
        adminSdk.threadBindings.approve(expiredBinding.id, {
          approvalId: "apr_expired_1",
          decision: "approved",
        }),
        { status: 409, code: "CONFLICT" },
      );

      // Admin denies inboxBinding -> status transitions cleanly to failed
      const denied = await adminSdk.threadBindings.approve(inboxBinding.id, {
        decision: "denied",
        note: "Too risky",
      });
      expect(denied.status).toBe("failed");
      expect(denied.pendingApproval?.decision).toBe("denied");

      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "thread_binding" &&
          e.payload.action === "steered",
        "thread_binding steered",
      );
      await sse.waitForEvent(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "thread_binding" &&
          e.payload.action === "approved",
        "thread_binding approved",
      );
    } finally {
      sse.close();
    }

    const logs = await adminSdk.auditLogs.list({ documentId: researchDoc.id });
    expect(logs.some((l) => l.action === "thread.binding.steer" && l.decision === "allowed")).toBe(
      true,
    );
    expect(logs.some((l) => l.action === "thread.binding.approve" && l.decision === "allowed")).toBe(
      true,
    );
  });

  test("storage-buckets aggregates counts and byte sizes accurately with scope boundary", async () => {
    const { baseUrl } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const oldDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Older Research Doc",
      contentMarkdown: "Older content",
      tags: ["public"],
    });
    const recentDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Recent Agent Report",
      contentMarkdown: "Agent generated draft",
      tags: ["public"],
    });
    await adminSdk.documents.update(recentDoc.id, {
      contentMarkdown: "Agent generated draft v2",
      unreadAgentUpdate: true,
    });

    const secretInboxDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Secret Inbox Clip",
      contentMarkdown: "Secret clip body",
      tags: ["secret"],
    });
    await adminSdk.attachments.upload({
      documentId: oldDoc.id,
      filename: "chart.png",
      mimeType: "image/png",
      data: new Uint8Array(512),
    });
    await adminSdk.attachments.upload({
      documentId: secretInboxDoc.id,
      filename: "secret.png",
      mimeType: "image/png",
      data: new Uint8Array(4096),
    });

    // Create scoped token restricted to Research + tag "public"
    const { rawToken } = await adminSdk.tokens.create({
      name: "scoped-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });

    // Storage buckets aggregate counts & byte sizes with scope boundary
    const adminBuckets = await adminSdk.workspace.storageBuckets();
    const scopedBuckets = await scopedSdk.workspace.storageBuckets();
    expect(adminBuckets.clipCount).toBe(1);
    expect(adminBuckets.articleCount).toBeGreaterThanOrEqual(2);
    expect(adminBuckets.outlineCount).toBeGreaterThanOrEqual(1);
    expect(adminBuckets.attachmentBytes).toBe(512 + 4096);
    expect(adminBuckets.quotaLimitBytes).toBeGreaterThan(0);
    expect(adminBuckets.remainingPercent).toBeLessThanOrEqual(100);
    expect(adminBuckets.buckets).toHaveLength(5);

    expect(scopedBuckets.clipCount).toBe(0);
    expect(scopedBuckets.attachmentBytes).toBe(512);
  });

  test("dual-engine audit rollback preserves outline nodeId & bindings, restores articles, computes cascade, and blocks unauthorized/irreversible entries", async () => {
    const { baseUrl, instance } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    // --- 1. Article edit + downstream cascade + rollback + rollback-of-rollback ---
    const article = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Reversible Article",
      contentMarkdown: "# Reversible Article\n\n## Section A\n\nOriginal paragraph.",
      tags: ["reversible"],
    });
    const patched1 = await adminSdk.documents.patchSection(article.id, {
      headingPath: "Section A",
      mode: "replace",
      markdown: "First agent edit.",
      expectedVersion: article.version,
      changeSummary: "First edit",
    });
    await adminSdk.documents.patchSection(article.id, {
      headingPath: "Section A",
      mode: "append",
      markdown: "Second downstream edit.",
      expectedVersion: patched1.version,
      changeSummary: "Second edit",
    });

    const articleLogs = await adminSdk.auditLogs.list({ documentId: article.id });
    const firstEditLog = articleLogs.find((l) => l.summary === "First edit");
    const secondEditLog = articleLogs.find((l) => l.summary === "Second edit");
    const createLog = articleLogs.find((l) => l.action === "create_document");

    const articleRevisions = await instance.kernel.proseTree.listRevisions(article.id);
    const articleRevisionIds = new Set(articleRevisions.map((r) => r.id));

    expect(firstEditLog?.reversible).toBe(true);
    expect(typeof firstEditLog?.beforeRevisionId).toBe("string");
    expect(typeof firstEditLog?.afterRevisionId).toBe("string");
    expect(firstEditLog!.beforeRevisionId).not.toBe(firstEditLog!.afterRevisionId);
    expect(articleRevisionIds.has(firstEditLog!.beforeRevisionId!)).toBe(true);
    expect(articleRevisionIds.has(firstEditLog!.afterRevisionId!)).toBe(true);
    expect(firstEditLog?.diffPreview?.oldSnippet).toContain("Original paragraph.");
    expect(firstEditLog?.diffPreview?.newSnippet).toContain("First agent edit.");
    expect(createLog?.reversible).toBe(false);
    expect(typeof createLog?.irreversibleReason).toBe("string");
    expect(createLog!.irreversibleReason!.trim().length).toBeGreaterThan(0);

    // Scoped tokens: read-only, draft, and out-of-space write cannot rollback articleLog
    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "read-only",
      scope: {
        ...quietModeToScopePatch("read_only"),
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
      },
    });
    const { rawToken: wrongSpaceToken } = await adminSdk.tokens.create({
      name: "daily-write",
      scope: {
        ...quietModeToScopePatch("autonomous"),
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
      },
    });
    const { rawToken: researchWriteToken } = await adminSdk.tokens.create({
      name: "research-write",
      scope: {
        ...quietModeToScopePatch("autonomous"),
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
      },
    });

    await expectInkadeError(
      createInkadeClient({ baseUrl, token: readToken }).auditLogs.rollback(firstEditLog!.id),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      createInkadeClient({ baseUrl, token: wrongSpaceToken }).auditLogs.rollback(firstEditLog!.id),
      { status: 404, code: "NOT_FOUND" },
    );

    // Irreversible creation entry cannot be rolled back
    await expectInkadeError(adminSdk.auditLogs.rollback(createLog!.id), {
      status: 409,
      code: "CONFLICT",
    });

    // Authorized research write token rolls back firstEditLog -> cascade includes secondEditLog!
    const rollbackRes = await createInkadeClient({
      baseUrl,
      token: researchWriteToken,
    }).auditLogs.rollback(firstEditLog!.id);
    expect(rollbackRes.restoredRevisionId).toBe(firstEditLog!.beforeRevisionId);
    expect(rollbackRes.affectedAuditIds).toContain(secondEditLog!.id);
    expect(rollbackRes.document?.contentMarkdown).toContain("Original paragraph.");
    expect(rollbackRes.document?.contentMarkdown).not.toContain("First agent edit.");
    expect(rollbackRes.rollbackAuditLog.reversible).toBe(true);
    expect(rollbackRes.rollbackAuditLog.action).toBe("audit.rollback");

    // Export logs are recorded with reversible: false and reject rollback
    await adminSdk.documents.exportMarkdown(article.id);
    const afterExportLogs = await adminSdk.auditLogs.list({ documentId: article.id });
    const exportLog = afterExportLogs.find((l) => l.action === "document.export.markdown");
    expect(exportLog?.reversible).toBe(false);
    expect(typeof exportLog?.irreversibleReason).toBe("string");
    expect(exportLog!.irreversibleReason!.trim().length).toBeGreaterThan(0);
    await expectInkadeError(adminSdk.auditLogs.rollback(exportLog!.id), {
      status: 409,
      code: "CONFLICT",
    });

    // --- 2. Outline rollback via stable nodeId preserving AdeThreadBinding ---
    const daily = await adminSdk.documents.getDaily("2026-11-24");
    const rootNode = await adminSdk.outlineNodes.create({
      documentId: daily.document.id,
      contentMarkdown: "Original Outline Node",
      checked: false,
    });
    const bound = await adminSdk.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: rootNode.id },
      adeKind: "bb",
      externalThreadId: "thr_outline_keep",
      title: "Bound to Outline Node",
      status: "running",
    });

    // Mutate via MCP (also verifies MCP audit revision diff capture & progressSteps/pendingApproval!)
    const { rawToken: mcpWriteToken } = await adminSdk.tokens.create({
      name: "mcp-outline-agent",
      scope: {
        ...quietModeToScopePatch("autonomous"),
        spaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
      },
    });
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "inkade-phase18-mcp",
      token: mcpWriteToken,
    });
    const mcpClient = mcpConn.client;
    try {
      const updateNodeRes = await mcpClient.callTool({
        name: "batch_mutate_outline",
        arguments: {
          documentId: daily.document.id,
          operations: [
            {
              op: "update",
              nodeId: rootNode.id,
              contentMarkdown: "Mutated by MCP Agent",
              checked: true,
            },
          ],
        },
      });
      expect(updateNodeRes.isError).not.toBe(true);

      const childRes = await mcpClient.callTool({
        name: "append_outline_node",
        arguments: {
          documentId: daily.document.id,
          parentNodeId: rootNode.id,
          contentMarkdown: "Extra child from MCP",
        },
      });
      expect(childRes.isError).not.toBe(true);

      // Update binding with progressSteps & pendingApproval via MCP
      const mcpBindingRes = await mcpClient.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "update",
          bindingId: bound.id,
          progressSteps: [
            {
              id: "stp_mcp_1",
              label: "Inspect outline",
              status: "completed",
              durationMs: 95,
              sources: [{ label: "Daily · 2026-11-24", kind: "outline" }],
            },
            {
              id: "stp_mcp_2",
              label: "Confirm rewrite",
              status: "running",
            },
          ],
          pendingApproval: {
            id: "apr_mcp_1",
            action: "Finalize outline rewrite",
            risk: "low",
          },
        },
      });
      expect(mcpBindingRes.isError).not.toBe(true);
      const parsedMcpBinding = JSON.parse(readMcpToolText(mcpBindingRes)) as {
        binding: { status: string; progressSteps?: unknown[]; pendingApproval?: { action: string } };
      };
      expect(parsedMcpBinding.binding.status).toBe("waiting_input");
      expect(parsedMcpBinding.binding.progressSteps).toHaveLength(2);
      expect(parsedMcpBinding.binding.pendingApproval?.action).toBe("Finalize outline rewrite");

      // Scope enforcement via MCP: daily+research token cannot bind to secret Inbox doc
      const inboxDoc = await adminSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Forbidden Inbox",
        contentMarkdown: "nope",
      });
      const forbiddenBind = await mcpClient.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "bind",
          targetType: "document",
          targetId: inboxDoc.id,
          adeKind: "bb",
          externalThreadId: "thr_forbidden_mcp",
          title: "Should fail",
        },
      });
      expect(forbiddenBind.isError).toBe(true);
      expect(readMcpToolText(forbiddenBind)).toMatch(/FORBIDDEN|NOT_FOUND/);
    } finally {
      await mcpConn.close();
    }

    const dailyLogs = await adminSdk.auditLogs.list({ documentId: daily.document.id });
    const dailyRevisionIds = new Set(
      (await instance.kernel.proseTree.listRevisions(daily.document.id)).map((r) => r.id),
    );
    const mcpNodeEditLog = dailyLogs.find(
      (l) => l.transport === "mcp" && l.action === "batch_mutate_outline",
    );
    expect(mcpNodeEditLog?.reversible).toBe(true);
    expect(typeof mcpNodeEditLog?.beforeRevisionId).toBe("string");
    expect(typeof mcpNodeEditLog?.afterRevisionId).toBe("string");
    expect(mcpNodeEditLog!.beforeRevisionId).not.toBe(mcpNodeEditLog!.afterRevisionId);
    expect(dailyRevisionIds.has(mcpNodeEditLog!.beforeRevisionId!)).toBe(true);
    expect(dailyRevisionIds.has(mcpNodeEditLog!.afterRevisionId!)).toBe(true);
    expect(mcpNodeEditLog?.diffPreview?.oldSnippet).toContain("Original Outline Node");
    expect(mcpNodeEditLog?.diffPreview?.newSnippet).toContain("Mutated by MCP Agent");

    const outlineRollback = await adminSdk.auditLogs.rollback(mcpNodeEditLog!.id);
    expect(outlineRollback.document?.kind).toBe("outline");
    expect(outlineRollback.nodes?.find((n) => n.id === rootNode.id)?.contentMarkdown).toBe(
      "Original Outline Node",
    );
    expect(outlineRollback.nodes?.find((n) => n.id === rootNode.id)?.checked).toBe(false);
    expect(
      outlineRollback.nodes?.some((n) => n.contentMarkdown === "Extra child from MCP"),
    ).toBe(false);

    // Binding reference on stable nodeId MUST still be intact!
    const preservedBindings = await adminSdk.threadBindings.list({
      targetType: "outline_node",
      targetId: rootNode.id,
    });
    expect(preservedBindings).toHaveLength(1);
    expect(preservedBindings[0]?.id).toBe(bound.id);
    expect(preservedBindings[0]?.target).toEqual({
      entityType: "outline_node",
      entityId: rootNode.id,
    });
  });

  test("P0-5: ConflictRadar detects real concurrent edits beyond 500-row audit window and blocks rollback on trashed/version-conflicted documents", async () => {
    const { baseUrl, dbPath } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Large Ledger Doc",
      contentMarkdown: "v1 original",
    });

    const writeToken = await adminSdk.tokens.create({
      name: "batch-writer-520",
      scope: {
        ...quietModeToScopePatch("autonomous"),
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
      },
    });

    const batchId = asAuditBatchId("bat_early_520");
    const patchRes = await fetch(`${baseUrl}/api/v1/documents/${doc.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${writeToken.rawToken}`,
        "content-type": "application/json",
        "x-inkade-batch-id": batchId,
      },
      body: JSON.stringify({ contentMarkdown: "v2 batch edit" }),
    });
    expect(patchRes.status).toBe(200);

    // Deterministically place the batch entry strictly before subsequent edits without sleeping
    const backdatedBatchIso = new Date(Date.now() - 10_000).toISOString();
    const prepDb = new Database(dbPath);
    try {
      prepDb
        .prepare(`UPDATE audit_logs SET created_at = ? WHERE batch_id = ?`)
        .run(backdatedBatchIso, batchId);
    } finally {
      prepDb.close();
    }

    // Subsequent external human edit right after the batch
    const v3Doc = await adminSdk.documents.update(doc.id, {
      contentMarkdown: "v3 human edit to protect",
    });

    // Push earliest batch entry & external edit past the 500-row listAuditLogs window (520 total rows)
    const baseMs = Date.now() + 10_000;
    const rawDb = new Database(dbPath);
    try {
      const insertStmt = rawDb.prepare(
        `INSERT INTO audit_logs
           (id, workspace_id, principal_kind, transport, action, resource, space_id, document_id, decision,
            batch_id, reversed_by_audit_id, created_at)
         VALUES (?, ?, 'user', 'rest', 'document.read', ?, ?, ?, 'allowed', NULL, NULL, ?)`,
      );
      rawDb.transaction(() => {
        for (let i = 0; i < 520; i += 1) {
          insertStmt.run(
            `aud_noise_${String(i).padStart(4, "0")}`,
            DEFAULT_WORKSPACE_ID,
            `document:${doc.id}`,
            DEFAULT_SPACE_IDS.research,
            doc.id,
            new Date(baseMs + i).toISOString(),
          );
        }
      })();
    } finally {
      rawDb.close();
    }

    const conflictResult = await adminSdk.auditLogs.rollbackBatch(batchId, { force: false });
    expect(conflictResult.rolledBackCount).toBe(0);
    expect(conflictResult.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(conflictResult.conflicts[0]?.target.entityId).toBe(doc.id);
    expect(conflictResult.conflicts[0]?.conflictingAuditIds.length).toBeGreaterThanOrEqual(1);

    const preservedDoc = await adminSdk.documents.get(doc.id);
    expect(preservedDoc.contentMarkdown).toBe("v3 human edit to protect");
    expect(preservedDoc.version).toBe(v3Doc.version);

    // Real SQLite concurrent version conflict: racing two optimistic updates against the same version
    const concurrentDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Concurrent Conflict Doc",
      contentMarkdown: "# Concurrent\n\n## Status\n\nInitial state.",
    });
    const concurrentBatchId = asAuditBatchId("bat_concurrent_real");
    const agentPatchRes = await fetch(`${baseUrl}/api/v1/documents/${concurrentDoc.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${writeToken.rawToken}`,
        "content-type": "application/json",
        "x-inkade-batch-id": concurrentBatchId,
      },
      body: JSON.stringify({
        contentMarkdown: "# Concurrent\n\n## Status\n\nAgent batch update.",
        expectedVersion: concurrentDoc.version,
      }),
    });
    expect(agentPatchRes.status).toBe(200);
    const afterAgentDoc = await adminSdk.documents.get(concurrentDoc.id);

    // Backdate agent batch audit entry deterministically before racing concurrent human writes
    const racePrepDb = new Database(dbPath);
    try {
      racePrepDb
        .prepare(`UPDATE audit_logs SET created_at = ? WHERE batch_id = ?`)
        .run(new Date(Date.now() - 5_000).toISOString(), concurrentBatchId);
    } finally {
      racePrepDb.close();
    }

    const raceResults = await Promise.allSettled([
      adminSdk.documents.patchSection(concurrentDoc.id, {
        headingPath: "Status",
        mode: "replace",
        markdown: "Concurrent human writer A.",
        expectedVersion: afterAgentDoc.version,
      }),
      adminSdk.documents.patchSection(concurrentDoc.id, {
        headingPath: "Status",
        mode: "replace",
        markdown: "Concurrent human writer B.",
        expectedVersion: afterAgentDoc.version,
      }),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === "fulfilled");
    const rejected = raceResults.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = rejected[0]!.reason as unknown;
    expect(reason).toBeInstanceOf(InkadeApiError);
    expect((reason as InkadeApiError).status).toBe(409);
    expect((reason as InkadeApiError).code).toBe("VERSION_CONFLICT");

    // ConflictRadar catches the winning real concurrent write and refuses non-forced rollback
    const realConflict = await adminSdk.auditLogs.rollbackBatch(concurrentBatchId, {
      force: false,
    });
    expect(realConflict.rolledBackCount).toBe(0);
    expect(realConflict.conflicts).toHaveLength(1);
    expect(realConflict.conflicts[0]?.target.entityId).toBe(concurrentDoc.id);

    // Trashing the target document causes real 409 CONFLICT even with force=true
    await adminSdk.documents.delete(concurrentDoc.id);
    await expectInkadeError(
      adminSdk.auditLogs.rollbackBatch(concurrentBatchId, { force: true }),
      { status: 409, code: "CONFLICT" },
    );
  });

  test("P1-7c: steerBinding enforces governance/write permission and per-actor rate limit", async () => {
    const { baseUrl, instance } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Steer Hardening Spec",
      contentMarkdown: "# Steer",
    });
    const bindingA = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_steer_a",
      title: "Session A",
      status: "running",
    });
    const bindingB = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_steer_b",
      title: "Session B",
      status: "running",
    });

    // append + allowGovernanceMutation: true IS allowed; read + allowGovernanceMutation: true is DENIED
    const { rawToken: governedAppendToken } = await adminSdk.tokens.create({
      name: "governed-append",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
        allowGovernanceMutation: true,
      },
    });
    const { rawToken: governedReadToken } = await adminSdk.tokens.create({
      name: "governed-read",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
        allowGovernanceMutation: true,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "write-actor",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const governedReadSdk = createInkadeClient({ baseUrl, token: governedReadToken });
    const governedAppendSdk = createInkadeClient({ baseUrl, token: governedAppendToken });
    const writeSdk = createInkadeClient({ baseUrl, token: writeToken });

    await expectInkadeError(
      governedReadSdk.threadBindings.steer(bindingA.id, {
        text: "Read cannot steer",
        mode: "queued",
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const steeredByGovAppend = await governedAppendSdk.threadBindings.steer(bindingA.id, {
      text: "Governed append ok",
      mode: "queued",
    });
    expect(steeredByGovAppend.steeringQueue).toHaveLength(1);

    // Per-actor sliding window rate limit across multiple bindings (limit configured to 3 for test)
    instance.services.threadBinding.setSteerRateLimitForTest({ maxRequests: 3, windowMs: 60_000 });
    await writeSdk.threadBindings.steer(bindingA.id, { text: "Note 1", mode: "queued" });
    await writeSdk.threadBindings.steer(bindingB.id, { text: "Note 2", mode: "queued" });
    await writeSdk.threadBindings.steer(bindingA.id, { text: "Note 3", mode: "queued" });
    await expectInkadeError(
      writeSdk.threadBindings.steer(bindingB.id, { text: "Note 4 over limit", mode: "queued" }),
      { status: 429, code: "RATE_LIMITED" },
    );
  });

  test("P1-6: rollbackBatch enforces hard_delete scope permission when reversing newly imported/created documents", async () => {
    const { baseUrl } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });
    const { rawToken: writeOnlyToken } = await adminSdk.tokens.create({
      name: "p1-6-write-no-hard-delete",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const obsidianZip = zipSync({
      "ImportedBatchNote.md": new TextEncoder().encode("# Imported\nCreated inside import batch.\n"),
    });
    const committed = await adminSdk.importHub.commit({
      format: "obsidian",
      filename: "p1-6-import.zip",
      payloadBase64: Buffer.from(obsidianZip).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(committed.createdDocumentIds).toHaveLength(1);
    const createdDocId = committed.createdDocumentIds[0];
    if (!createdDocId) throw new Error("Expected imported document ID");

    const writeSdk = createInkadeClient({ baseUrl, token: writeOnlyToken });
    await expectInkadeError(
      writeSdk.auditLogs.rollbackBatch(committed.batchId, { purgeCreated: true }),
      {
        status: 403,
        code: "FORBIDDEN",
      },
    );
    const stillPresent = await adminSdk.documents.get(createdDocId);
    expect(stillPresent.id).toBe(createdDocId);
    expect(stillPresent.trashedAt).toBeNull();
  });

  test("single-entry rollback allows tagAllowlist and allowedTrustTiers tokens on in-scope docs and blinds out-of-scope or missing docs", async () => {
    const { baseUrl, instance } = await startPhase18Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const inScopeDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Scoped Rollback Allowed",
      contentMarkdown: "Initial body",
      tags: ["allowed"],
    });
    await adminSdk.documents.update(inScopeDoc.id, {
      contentMarkdown: "Updated body",
      expectedVersion: inScopeDoc.version,
      changeSummary: "Scoped edit allowed",
    });

    const wrongTagDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Scoped Rollback Wrong Tag",
      contentMarkdown: "Secret tag initial",
      tags: ["forbidden"],
    });
    await adminSdk.documents.update(wrongTagDoc.id, {
      contentMarkdown: "Secret tag updated",
      expectedVersion: wrongTagDoc.version,
      changeSummary: "Scoped edit wrong tag",
    });

    const clipDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Scoped Rollback Clip",
      sourceUrl: "https://example.com/clip-rollback",
      contentMarkdown: "Clip initial",
      tags: ["allowed"],
    });
    await adminSdk.documents.update(clipDoc.id, {
      contentMarkdown: "Clip updated",
      expectedVersion: clipDoc.version,
      changeSummary: "Scoped edit clip",
    });

    const logs = await adminSdk.auditLogs.list({ limit: 100 });
    const inScopeLog = logs.find((l) => l.summary === "Scoped edit allowed");
    const wrongTagLog = logs.find((l) => l.summary === "Scoped edit wrong tag");
    const clipLog = logs.find((l) => l.summary === "Scoped edit clip");
    expect(inScopeLog && wrongTagLog && clipLog).toBeTruthy();

    const { rawToken: trustAndTagToken } = await adminSdk.tokens.create({
      name: "rollback-trust-and-tag",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: trustAndTagToken });

    // Out-of-scope by tag or trustTier is blinded as 404 NOT_FOUND.
    await expectInkadeError(scopedSdk.auditLogs.rollback(wrongTagLog!.id), {
      status: 404,
      code: "NOT_FOUND",
    });
    await expectInkadeError(scopedSdk.auditLogs.rollback(clipLog!.id), {
      status: 404,
      code: "NOT_FOUND",
    });

    // In-scope document is NOT blinded and rolls back cleanly.
    const rolled = await scopedSdk.auditLogs.rollback(inScopeLog!.id);
    expect(rolled.restoredRevisionId).toBe(inScopeLog!.beforeRevisionId);
    expect(rolled.document?.contentMarkdown).toBe("Initial body");

    // Deleted (missing) target document fails closed as 404 NOT_FOUND.
    const missingDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Deleted Before Rollback",
      contentMarkdown: "Temp v1",
      tags: ["allowed"],
    });
    await adminSdk.documents.update(missingDoc.id, {
      contentMarkdown: "Temp v2",
      expectedVersion: missingDoc.version,
      changeSummary: "Missing doc edit",
    });
    const missingDocLog = (await adminSdk.auditLogs.list({ documentId: missingDoc.id })).find(
      (l) => l.summary === "Missing doc edit",
    );
    expect(missingDocLog).toBeDefined();
    await instance.kernel.proseTree.hardDeleteDocument(DEFAULT_WORKSPACE_ID, missingDoc.id);
    await expectInkadeError(scopedSdk.auditLogs.rollback(missingDocLog!.id), {
      status: 404,
      code: "NOT_FOUND",
    });
  });
});
