import { describe, expect, test } from "bun:test";
import {
  asAuditLogId,
  asDocumentId,
  asOutlineNodeId,
  asWakeEventId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  MCP_TOOLSETS,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  type AuditLogRecord,
  type ThreadBindingId,
  type WakeEnvelope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createExecutionContext,
  type AuditSink,
} from "../application/execution-context.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { createMcpToolHandlers } from "./handlers.ts";
import { stampAuditSinkDocument } from "./handlers/types.ts";
import {
  projectAuditLogForMcp,
  projectWakeEventForMcp,
} from "./projections-docs.ts";

registerAutoCleanup();

const TASK_TITLE_MAX = 1000;
const TASK_DESC_MAX = 200_000;
const TASK_TAGS_MAX = 100;

function uniqueTags(count: number, prefix = "tag"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function inlineTagsLine(count: number, prefix = "inline"): string {
  return uniqueTags(count, prefix).map((tag) => `#${tag}`).join(" ");
}

describe("R6 MCP merged final-state write limits", () => {
  test("append_outline_node and batch_mutate_outline enforce noteMarkdown, merged daily body, and merged daily tags", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-mcp-daily-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const handlers = createMcpToolHandlers({
      services: instance.services,
      kernel: instance.kernel,
      activeToolsets: [...MCP_TOOLSETS.values],
    });
    const daily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-01");

    const exactNote = "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    const okNode = await handlers.append_outline_node(
      owner,
      {
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: "Daily item",
        noteMarkdown: exactNote,
        checked: null,
        collapsed: false,
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(okNode.node).toBeDefined();

    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: "Daily item over",
          noteMarkdown: `${exactNote}n`,
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const tagDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-02");
    await handlers.append_outline_node(
      owner,
      {
        documentId: tagDaily.document.id,
        parentNodeId: null,
        contentMarkdown: inlineTagsLine(199, "dt"),
        checked: null,
        collapsed: false,
      },
      createExecutionContext({ transport: "mcp" }),
    );
    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: tagDaily.document.id,
          parentNodeId: null,
          contentMarkdown: "#dt199 #dt200",
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const sizeDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-03");
    await handlers.batch_mutate_outline(
      owner,
      {
        documentId: sizeDaily.document.id,
        operations: Array.from({ length: 10 }, (_, i) => ({
          op: "create" as const,
          tempId: `tmp_${i}`,
          parentNodeId: null,
          contentMarkdown: "z".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
          checked: null,
          collapsed: false,
        })),
      },
      createExecutionContext({ transport: "mcp" }),
    );
    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: sizeDaily.document.id,
          parentNodeId: null,
          contentMarkdown: "w".repeat(100_000),
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });

  test("manage_task enforces title, descriptionMarkdown, and tags boundaries", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-mcp-tasks-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const handlers = createMcpToolHandlers({
      services: instance.services,
      kernel: instance.kernel,
      activeToolsets: [...MCP_TOOLSETS.values],
    });
    const spaceId = DEFAULT_SPACE_IDS.inbox;

    const okTask = await handlers.manage_task(
      owner,
      {
        action: "create",
        spaceId,
        title: "任".repeat(TASK_TITLE_MAX),
        descriptionMarkdown: "d".repeat(TASK_DESC_MAX),
        tags: uniqueTags(TASK_TAGS_MAX, "tk"),
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(okTask.task).toBeDefined();

    await expectInkadeError(
      handlers.manage_task(
        owner,
        {
          action: "create",
          spaceId,
          title: "Desc over",
          descriptionMarkdown: "d".repeat(TASK_DESC_MAX + 1),
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });

  test("covers outline handler branches, delete freeing budget, multi-doc rejection, get_daily_outline, and audit sink stamping", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-mcp-outline-branches-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const handlers = createMcpToolHandlers({
      services: instance.services,
      kernel: instance.kernel,
      activeToolsets: [...MCP_TOOLSETS.values],
    });

    // Missing daily outline returns null without creating one
    const missingDaily = await handlers.get_daily_outline(
      owner,
      { date: "2029-11-11", responseFormat: "concise" },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(missingDaily).toEqual({ document: null, nodes: [], created: false });

    // Non-NOT_FOUND InkadeError (invalid date -> VALIDATION_ERROR) propagates instead of returning null
    await expectInkadeError(
      handlers.get_daily_outline(
        owner,
        { date: "not-a-date", responseFormat: "concise" },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const daily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-08");
    const otherDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-09");
    const freshDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-10");
    const exactDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-04-11");

    // Small outline batch create & update enforce per-node noteMarkdown cap before hitting merged doc limit
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          documentId: freshDaily.document.id,
          operations: [
            {
              op: "create",
              tempId: "over_create",
              parentNodeId: null,
              contentMarkdown: "ok",
              noteMarkdown: "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH + 1),
              checked: null,
              collapsed: false,
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const smallSeed = await handlers.append_outline_node(
      owner,
      {
        documentId: freshDaily.document.id,
        parentNodeId: null,
        contentMarkdown: "small",
        checked: null,
        collapsed: false,
      },
      createExecutionContext({ transport: "mcp" }),
    );
    const smallSeedId = typeof smallSeed.node.id === "string" ? smallSeed.node.id : "";
    expect(smallSeedId).toBeTruthy();
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          documentId: freshDaily.document.id,
          operations: [
            {
              op: "update",
              nodeId: asOutlineNodeId(smallSeedId),
              noteMarkdown: "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH + 1),
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Empty segments are omitted from merged outline markdown length so exact 2 MiB + empty node fits
    const exactOps = Array.from({ length: 10 }, (_, i) => ({
      op: "create" as const,
      tempId: `ex_${i}`,
      parentNodeId: null,
      contentMarkdown: "e".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
      checked: null,
      collapsed: false,
    }));
    const exactSeed = await handlers.batch_mutate_outline(
      owner,
      {
        documentId: exactDaily.document.id,
        operations: [
          ...exactOps,
          {
            op: "create",
            tempId: "ex_empty",
            parentNodeId: null,
            contentMarkdown: "",
            noteMarkdown: "",
            checked: null,
            collapsed: false,
          },
          {
            op: "create",
            tempId: "ex_tail",
            parentNodeId: null,
            contentMarkdown: "t".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - 2_000_010),
            checked: null,
            collapsed: false,
          },
        ],
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(exactSeed.appliedCount).toBe(12);
    const foundDaily = await handlers.get_daily_outline(
      owner,
      { date: "2026-04-08", responseFormat: "concise" },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(foundDaily.document).not.toBeNull();
    expect(foundDaily.created).toBe(false);

    // Seed 10 nodes of 200_000 chars each, then delete one and create one in the same batch -> fits!
    const seeded = await handlers.batch_mutate_outline(
      owner,
      {
        documentId: daily.document.id,
        operations: Array.from({ length: 10 }, (_, i) => ({
          op: "create" as const,
          tempId: `seed_${i}`,
          parentNodeId: null,
          contentMarkdown: "z".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
          checked: null,
          collapsed: false,
        })),
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(seeded.appliedCount).toBe(10);
    const seedNodeId = seeded.createdIds?.seed_0;
    expect(seedNodeId).toBeTruthy();
    const nodeToDelete = asOutlineNodeId(seedNodeId ?? "");

    const swapBatch = await handlers.batch_mutate_outline(
      owner,
      {
        documentId: daily.document.id,
        operations: [
          { op: "delete", nodeId: nodeToDelete },
          {
            op: "create",
            tempId: "replacement",
            parentNodeId: null,
            contentMarkdown: "r".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
            checked: null,
            collapsed: false,
          },
        ],
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(swapBatch.appliedCount).toBe(2);

    // Update pushing noteMarkdown past 200_000 rejects
    const replacedRawId = swapBatch.createdIds?.replacement;
    expect(replacedRawId).toBeTruthy();
    const replacedId = asOutlineNodeId(replacedRawId ?? "");

    // Update shrinking one 200k node frees budget for a new 200k node in the same batch
    const shrinkBatch = await handlers.batch_mutate_outline(
      owner,
      {
        documentId: daily.document.id,
        operations: [
          { op: "update", nodeId: replacedId, contentMarkdown: "tiny" },
          {
            op: "create",
            tempId: "post_shrink",
            parentNodeId: null,
            contentMarkdown: "s".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
            checked: null,
            collapsed: false,
          },
        ],
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(shrinkBatch.appliedCount).toBe(2);
    const postShrinkId = asOutlineNodeId(shrinkBatch.createdIds?.post_shrink ?? "");

    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          documentId: daily.document.id,
          operations: [
            {
              op: "update",
              nodeId: postShrinkId,
              noteMarkdown: "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH + 1),
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Update pushing merged daily doc past 2 MiB rejects
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          documentId: daily.document.id,
          operations: [
            {
              op: "update",
              nodeId: postShrinkId,
              noteMarkdown: "m".repeat(150_000),
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Per-operation documentId (no top-level documentId, ids.size === 1) still enforces merged 2 MiB limit
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          operations: [
            {
              op: "create",
              documentId: daily.document.id,
              tempId: "per_op_over",
              parentNodeId: null,
              contentMarkdown: "w".repeat(120_000),
              checked: null,
              collapsed: false,
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Omitting BOTH top-level and per-op documentId (nodeId only) still enforces merged 2 MiB limit
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          operations: [
            {
              op: "update",
              nodeId: postShrinkId,
              noteMarkdown: "q".repeat(150_000),
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Nonexistent document fails closed with 404 NOT_FOUND instead of throwing on null.trashedAt
    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: asDocumentId("doc_missing_r6"),
          parentNodeId: null,
          contentMarkdown: "missing",
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 404, code: "NOT_FOUND" },
    );

    // Batch referencing two distinct documents rejects with VALIDATION_ERROR
    await expectInkadeError(
      handlers.batch_mutate_outline(
        owner,
        {
          operations: [
            {
              op: "create",
              documentId: daily.document.id,
              parentNodeId: null,
              contentMarkdown: "one",
              checked: null,
              collapsed: false,
            },
            {
              op: "create",
              documentId: otherDaily.document.id,
              parentNodeId: null,
              contentMarkdown: "two",
              checked: null,
              collapsed: false,
            },
          ],
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Non-outline (article) rejects outline node creation across REST/MCP/Sync with 400 VALIDATION_ERROR;
    // trashed and hidden documents fail closed with 404 NOT_FOUND without leaking merged limits.
    const article = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Not An Outline",
      contentMarkdown: "body",
      tags: uniqueTags(200, "art"),
    });
    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: article.id,
          parentNodeId: null,
          contentMarkdown: "#extra",
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const trashed = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Trashed Outline",
      contentMarkdown: "",
    });
    await instance.services.document.trashDocument(owner, trashed.id);
    await expectInkadeError(
      handlers.append_outline_node(
        owner,
        {
          documentId: trashed.id,
          parentNodeId: null,
          contentMarkdown: "item",
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 404, code: "NOT_FOUND" },
    );
    const hiddenToken = makeScopedPrincipal({
      permission: "append",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      handlers.append_outline_node(
        hiddenToken,
        {
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: "hidden",
          checked: null,
          collapsed: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 404, code: "NOT_FOUND" },
    );

    // Direct append stamps auditSink.documentId and other fields
    const appendSink: AuditSink = {};
    const appended = await handlers.append_outline_node(
      owner,
      {
        documentId: otherDaily.document.id,
        parentNodeId: null,
        contentMarkdown: "audited item",
        checked: null,
        collapsed: false,
      },
      createExecutionContext({ transport: "mcp", auditSink: appendSink }),
    );
    expect(appended.node).toBeDefined();
    expect(appendSink.documentId).toBe(otherDaily.document.id);

    // Direct stampAuditSinkDocument unit assertions (present sink vs absent sink)
    const unitSink: AuditSink = {};
    stampAuditSinkDocument(
      createExecutionContext({ transport: "mcp", auditSink: unitSink }),
      article,
    );
    expect(unitSink.documentId).toBe(article.id);
    expect(unitSink.spaceId).toBe(article.spaceId);
    expect(unitSink.documentKind).toBe(article.kind);
    expect(unitSink.tags).toEqual(article.tags);
    stampAuditSinkDocument(createExecutionContext({ transport: "mcp" }), article);
  });

  test("R8-GAP-06: projectWakeEventForMcp and projectAuditLogForMcp redact secrets, SQL, paths, and stacks while preserving error codes", () => {
    const rawDiag =
      "UPSTREAM_401 Bearer tok_canary_secret ink_emb_1234567890 token=abc99999 SQLITE_CONSTRAINT UNIQUE constraint failed: objects.id SELECT title FROM objects WHERE id='x' at foo (/Users/secret/app/db.sqlite:42:7)";
    const wakeId = asWakeEventId("wke_r8_redact");
    const wakeCreatedAt = "2026-08-01T00:00:00.000Z";
    const wake: WakeEnvelope = {
      id: wakeId,
      workspaceId: "ws_default" as WakeEnvelope["workspaceId"],
      bindingId: "bnd_r8_redact" as ThreadBindingId,
      target: { entityType: "document", entityId: "doc_r8" },
      targetTitle: "Doc",
      commentId: null,
      rootWakeId: null,
      hop: 0,
      senderPrincipalId: null,
      targetTrashedAt: null,
      targetAdeKind: "cursor",
      targetExternalThreadId: "ext_1",
      targetWorkspacePath: "/workspace",
      targetTokenId: null,
      senderKind: "owner",
      senderName: "Owner",
      reason: "steering",
      summary: "summary",
      formattedPromptText: "prompt",
      sourcePayload: {
        kind: "inkade.wake.v2",
        wakeId,
        reason: "steering",
        senderKind: "owner",
        senderName: "Owner",
        senderPrincipalId: null,
        target: { entityType: "document", entityId: "doc_r8" },
        targetTitle: "Doc",
        nodeId: null,
        commentId: null,
        bindingId: null,
        rootWakeId: null,
        hop: 0,
        summary: "summary",
        createdAt: wakeCreatedAt,
      },
      deliveryStatus: "failed",
      attemptCount: 1,
      lastError: rawDiag,
      createdAt: wakeCreatedAt,
      deliveredAt: null,
      ackedAt: null,
    };
    const projectedWake = projectWakeEventForMcp(wake);
    const wakeErr = typeof projectedWake.lastError === "string" ? projectedWake.lastError : "";
    expect(wakeErr).toContain("UPSTREAM_401");
    expect(wakeErr).not.toContain("tok_canary_secret");
    expect(wakeErr).not.toContain("ink_emb_1234567890");
    expect(wakeErr).not.toContain("abc99999");
    expect(wakeErr).not.toContain("SQLITE_CONSTRAINT");
    expect(wakeErr).not.toContain("SELECT title FROM objects");
    expect(wakeErr).not.toContain("/Users/secret/app/db.sqlite");

    const log: AuditLogRecord = {
      id: asAuditLogId("aud_r8_redact"),
      workspaceId: "ws_default" as AuditLogRecord["workspaceId"],
      principalKind: "token",
      tokenId: "tok_1" as AuditLogRecord["tokenId"],
      tokenName: "agent",
      transport: "mcp",
      action: "document.update",
      resource: "document:doc_r8",
      spaceId: DEFAULT_SPACE_IDS.research,
      documentId: asDocumentId("doc_r8"),
      entityType: "document",
      entityId: "doc_r8",
      decision: "denied",
      reason: `scope_denied ${rawDiag}`,
      summary: "denied",
      irreversibleReason: rawDiag,
      diffPreview: {
        oldSnippet: "Authorization: Bearer tok_old_canary",
        newSnippet: "SELECT secret FROM tokens",
      },
      createdAt: "2026-08-01T00:00:00.000Z",
    };
    const projectedLog = projectAuditLogForMcp(log);
    const reasonStr = typeof projectedLog.reason === "string" ? projectedLog.reason : "";
    const irrevStr =
      typeof projectedLog.irreversibleReason === "string" ? projectedLog.irreversibleReason : "";
    expect(reasonStr).toContain("scope_denied");
    expect(reasonStr).not.toContain("tok_canary_secret");
    expect(reasonStr).not.toContain("ink_emb_1234567890");
    expect(reasonStr).not.toContain("SQLITE_CONSTRAINT");
    expect(reasonStr).not.toContain("/Users/secret/app/db.sqlite");
    expect(irrevStr).not.toContain("tok_canary_secret");
    const preview = projectedLog.diffPreview as { oldSnippet: string; newSnippet: string };
    expect(preview.oldSnippet).not.toContain("tok_old_canary");
    expect(preview.newSnippet).not.toContain("SELECT secret FROM tokens");
  });
});
