import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import {
  expectInkadeError,
  seedTestDocument,
  seedTestOutlineNode,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

describe("SqliteRevisionLinkRepo & SqliteAuditRepo integration contracts", () => {
  test("listWorkspaceHighlights enforces SQL scope pushdown, LIKE escaping, pagination, and comment delivery tracking", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;

      const docResearch = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Research Spec",
        tags: ["core", "security"],
      });
      const docInboxClip = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Clip Guide",
        tags: ["reading"],
      });
      const docTrashed = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Soon Trashed",
        tags: ["core"],
      });

      const hl1 = await repos.revisionLink.createDocumentHighlight(workspace.id, docResearch.id, {
        quote: "Coverage reached 100% target",
        color: "amber",
        noteMarkdown: "Verify SQL pushdown",
      });
      const hl2 = await repos.revisionLink.createDocumentHighlight(workspace.id, docResearch.id, {
        quote: "Coverage reached 1000 target with snakeXcase",
        color: "emerald",
        noteMarkdown: "Normal prose without percent or underscore",
      });
      const hl3 = await repos.revisionLink.createDocumentHighlight(workspace.id, docInboxClip.id, {
        quote: "Clip snake_case_token literal",
        color: "amber",
        noteMarkdown: "Clip note",
      });
      await repos.revisionLink.createDocumentHighlight(workspace.id, docTrashed.id, {
        quote: "Must disappear once trashed",
        color: "amber",
      });
      await repos.document.trashDocument(workspace.id, docTrashed.id);

      // Creating highlight on trashed doc or missing binding fails with NOT_FOUND
      await expectInkadeError(
        repos.revisionLink.createDocumentHighlight(workspace.id, docTrashed.id, {
          quote: "Blocked",
        }),
        "NOT_FOUND",
      );
      await expectInkadeError(
        repos.revisionLink.createDocumentHighlight(workspace.id, docResearch.id, {
          quote: "Bad binding",
          bindingId: asThreadBindingId("bnd_missing"),
        }),
        "NOT_FOUND",
      );

      // Fail-closed empty spaceIds / allowedKinds
      expect(
        await repos.revisionLink.listWorkspaceHighlights(workspace.id, { spaceIds: [] }),
      ).toEqual({ highlights: [], total: 0, hasMore: false });
      expect(
        await repos.revisionLink.listWorkspaceHighlights(workspace.id, { allowedKinds: [] }),
      ).toEqual({ highlights: [], total: 0, hasMore: false });

      // Combined spaceIds + allowedKinds + tagAllowlist pushdown (excludes trashed doc)
      const scoped = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedKinds: ["article"],
        tagAllowlist: ["security"],
      });
      expect(scoped.total).toBe(2);
      expect(scoped.hasMore).toBe(false);
      expect(scoped.highlights.map((h) => h.id).sort()).toEqual([hl1.id, hl2.id].sort());

      // LIKE escaping: `%` and `_` must match literally, not act as SQL wildcards
      const percentQuery = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        query: "100%",
      });
      expect(percentQuery.total).toBe(1);
      expect(percentQuery.highlights[0]?.id).toBe(hl1.id);

      const underscoreQuery = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        query: "snake_case",
      });
      expect(underscoreQuery.total).toBe(1);
      expect(underscoreQuery.highlights[0]?.id).toBe(hl3.id);

      // Pagination & hasMore
      const page1 = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        limit: 2,
        offset: 0,
      });
      expect(page1.total).toBe(3);
      expect(page1.highlights).toHaveLength(2);
      expect(page1.hasMore).toBe(true);

      const page2 = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        limit: 2,
        offset: 2,
      });
      expect(page2.highlights).toHaveLength(1);
      expect(page2.hasMore).toBe(false);

      // Highlight comments + markHighlightCommentsSentToAgent + resolve status
      const c1 = await repos.revisionLink.createHighlightComment(workspace.id, {
        highlightId: hl1.id,
        documentId: docResearch.id,
        authorType: "human",
        authorId: asUserId("usr_alice"),
        authorName: "Alice",
        bodyMarkdown: "Please tighten this clause",
      });
      const c2 = await repos.revisionLink.createHighlightComment(workspace.id, {
        highlightId: hl1.id,
        documentId: docResearch.id,
        authorType: "human",
        authorId: asUserId("usr_alice"),
        authorName: "Alice",
        bodyMarkdown: "Add benchmark proof",
      });

      const wakeResult = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: null,
        documentId: docResearch.id,
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Sent 2 comments",
        formattedPromptText: "Review highlight comments",
        sourcePayload: {
          kind: "inkade.wake.v1",
          wakeId: asWakeEventId("wke_sent_1"),
          reason: "comment_sent",
          senderKind: "owner",
          senderName: "Alice",
          documentId: docResearch.id,
          documentTitle: docResearch.title,
          bindingId: null,
          summary: "Sent 2 comments",
          createdAt: "2026-12-06T09:00:00.000Z",
        },
        dedupeKey: null,
      });
      const wakeId = wakeResult.wake.id;
      const sentAt = "2026-12-06T09:00:00.000Z";
      const sent = await repos.revisionLink.markHighlightCommentsSentToAgent(
        workspace.id,
        [c1.id, c2.id],
        wakeId,
        sentAt,
      );
      expect(sent).toHaveLength(2);
      for (const c of sent) {
        expect(c.sentToAgentAt).toBe(sentAt);
        expect(c.wakeEventId).toBe(wakeId);
      }

      const resolvedHl = await repos.revisionLink.updateHighlightStatus(workspace.id, hl1.id, {
        status: "resolved",
        resolvedAt: "2026-12-06T09:05:00.000Z",
        resolvedByType: "agent",
      });
      expect(resolvedHl.status).toBe("resolved");
      expect(resolvedHl.commentCount).toBe(2);

      const openOnly = await repos.revisionLink.listWorkspaceHighlights(workspace.id, {
        status: "open",
      });
      expect(openOnly.highlights.some((h) => h.id === hl1.id)).toBe(false);
    });
  });

  test("ensureOutlineBaselineRevision writes once, markRevisionsReversed marks batches, and SqliteAuditRepo tracks batches & pagination", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace, sqlite } = ctx;
      const outlineDoc = await seedTestDocument(ctx, {
        kind: "outline",
        title: "Outline Rev Doc",
      });
      // Remove auto-created initial revision so we can verify ensureOutlineBaselineRevision idempotency directly
      sqlite.query("DELETE FROM document_revisions WHERE document_id = ?").run(outlineDoc.id);
      await seedTestOutlineNode(ctx, outlineDoc.id, { contentMarkdown: "Baseline item" });

      const afterFirstNode = await repos.revisionLink.listRevisions(outlineDoc.id);
      const baselineCount = afterFirstNode.length;
      expect(baselineCount).toBeGreaterThanOrEqual(1);

      // Calling ensureOutlineBaselineRevision repeatedly must not insert duplicate baseline rows
      await repos.revisionLink.ensureOutlineBaselineRevision(outlineDoc, "2026-12-06T08:00:00.000Z");
      await repos.revisionLink.ensureOutlineBaselineRevision(outlineDoc, "2026-12-06T08:01:00.000Z");
      expect((await repos.revisionLink.listRevisions(outlineDoc.id)).length).toBe(baselineCount);

      const revExtra = await repos.revisionLink.recordOutlinePostMutationRevision({
        documentId: outlineDoc.id,
        currentVersion: outlineDoc.version + 1,
        actorType: "agent",
        actorId: asApiTokenId("tok_rev_1"),
        changeSummary: "Agent update",
        batchId: asAuditBatchId("bat_rev_1"),
      });
      const loadedRev = await repos.revisionLink.getRevisionById(revExtra.id);
      expect(loadedRev?.outlineSnapshot).not.toBeNull();
      expect(loadedRev?.outlineSnapshot?.length).toBeGreaterThanOrEqual(1);

      const rollbackAuditId = asAuditLogId("aud_rollback_99");
      await repos.revisionLink.markRevisionsReversed([revExtra.id], rollbackAuditId);
      const reversedRev = await repos.revisionLink.getRevisionById(revExtra.id);
      expect(reversedRev?.reversedByAuditId).toBe(rollbackAuditId);

      // SqliteAuditRepo: automatic batch creation, filtered pagination, and batch reversal
      const batchId = asAuditBatchId("bat_agent_wave_1");
      const tokenId = asApiTokenId("tok_audit_1");

      const log1 = await repos.audit.createAuditLog(workspace.id, {
        principalKind: "token",
        tokenId,
        tokenName: "Builder",
        transport: "mcp",
        action: "document.update",
        resource: `document:${outlineDoc.id}`,
        spaceId: DEFAULT_SPACE_IDS.research,
        documentId: outlineDoc.id,
        decision: "allowed",
        summary: "Step 1",
        reversible: true,
        batchId,
      });
      const log2 = await repos.audit.createAuditLog(workspace.id, {
        principalKind: "token",
        tokenId,
        tokenName: "Builder",
        transport: "mcp",
        action: "outline.update",
        resource: `document:${outlineDoc.id}`,
        spaceId: DEFAULT_SPACE_IDS.research,
        documentId: outlineDoc.id,
        decision: "allowed",
        summary: "Step 2",
        reversible: true,
        batchId,
      });
      const logDenied = await repos.audit.createAuditLog(workspace.id, {
        principalKind: "token",
        tokenId,
        tokenName: "Builder",
        transport: "rest",
        action: "document.hard_delete",
        resource: `document:${outlineDoc.id}`,
        decision: "denied",
        reason: "denyHardDelete",
      });

      const batch = await repos.audit.getMutationBatchById(workspace.id, batchId);
      expect(batch).not.toBeNull();
      expect(batch?.status).toBe("active");
      expect(batch?.summary).toBe("Step 2");

      // Rollback audit log must NOT auto-create a new mutation batch
      const rollbackBatchId = asAuditBatchId("bat_should_not_create");
      const rollbackLog = await repos.audit.createAuditLog(workspace.id, {
        principalKind: "user",
        transport: "rest",
        action: "audit.batch_rollback",
        resource: `batch:${batchId}`,
        decision: "allowed",
        batchId: rollbackBatchId,
      });
      expect(await repos.audit.getMutationBatchById(workspace.id, rollbackBatchId)).toBeNull();

      // Filtered listing & pagination
      const byBatch = await repos.audit.listAuditLogsByBatch(workspace.id, batchId);
      expect(byBatch.map((l) => l.id)).toEqual([log1.id, log2.id]);

      const deniedOnly = await repos.audit.listAuditLogs(workspace.id, {
        decision: "denied",
        transport: "rest",
      });
      expect(deniedOnly.map((l) => l.id)).toEqual([logDenied.id]);

      const pageA = await repos.audit.listAuditLogs(workspace.id, { limit: 2, offset: 0 });
      const pageB = await repos.audit.listAuditLogs(workspace.id, { limit: 2, offset: 2 });
      expect(pageA).toHaveLength(2);
      expect(pageB).toHaveLength(2);
      expect(new Set([...pageA, ...pageB].map((l) => l.id)).size).toBe(4);

      // Mark audit logs & mutation batch reversed
      await repos.audit.markAuditLogsReversed(workspace.id, [log1.id, log2.id], rollbackLog.id);
      await repos.audit.markMutationBatchReversed(workspace.id, batchId, rollbackLog.id, "rolled_back");

      const reversedBatch = await repos.audit.getMutationBatchById(workspace.id, batchId);
      expect(reversedBatch?.status).toBe("rolled_back");
      expect(reversedBatch?.reversedByAuditId).toBe(rollbackLog.id);
      expect((await repos.audit.getAuditLogById(workspace.id, log1.id))?.reversedByAuditId).toBe(
        rollbackLog.id,
      );
    });
  });
});
