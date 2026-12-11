import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  InkadeError,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { documents, outlineNodes, spaces, workspaces } from "../../schema/sqlite.ts";
import { createSqliteAuditRepo } from "./audit.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteRevisionRepo } from "./revision-link.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { createSqliteWakeRepo } from "./wake.repo.ts";

const TS = "2026-12-06T08:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS },
    { id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS },
  ]).run();
  return {
    sqlite,
    db,
    comment: createSqliteEntityCommentRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    revision: createSqliteRevisionRepo(ctx),
    audit: createSqliteAuditRepo(ctx),
    wake: createSqliteWakeRepo(ctx),
  };
}

function seedDoc(b: ReturnType<typeof setupBundle>, id: string, spaceId: SpaceId, kind: "article" | "outline" | "clip", title: string, tags: readonly string[] = []) {
  b.db.insert(documents).values({ id, workspaceId: WS_ID, spaceId, kind, title, slug: id, createdAt: TS, updatedAt: TS }).run();
  registerEntityRootSync(b.db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId });
  if (tags.length > 0) {
    return b.entityTag.replaceTagsForEntity(WS_ID, spaceId, { entityType: "document", entityId: id }, tags);
  }
  return Promise.resolve([]);
}

describe("SqliteEntityCommentRepo, SqliteRevisionRepo & SqliteAuditRepo V2 integration contracts", () => {
  test("listComments enforces SQL scope pushdown, LIKE escaping, pagination & agent wake tracking", async () => {
    const b = setupBundle();
    try {
      await seedDoc(b, "doc_res", SPC_RES, "article", "Research Spec", ["core", "security"]);
      await seedDoc(b, "doc_inb", SPC_INB, "clip", "Clip Guide", ["reading"]);
      await seedDoc(b, "doc_trash", SPC_RES, "article", "Soon Trashed", ["core"]);

      const c1 = await b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_res", anchorKind: "text_quote", color: "amber", anchor: { quote: "Coverage reached 100% target", prefixContext: "", suffixContext: "" }, bodyMarkdown: "Verify SQL pushdown", authorType: "human", authorName: "Alice" });
      await b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_res", anchorKind: "text_quote", color: "emerald", anchor: { quote: "Coverage reached 1000 target with snakeXcase", prefixContext: "", suffixContext: "" }, bodyMarkdown: "Normal prose", authorType: "human", authorName: "Alice" });
      const c3 = await b.comment.createComment(WS_ID, { spaceId: SPC_INB, targetType: "document", targetId: "doc_inb", anchorKind: "text_quote", color: "amber", anchor: { quote: "Clip snake_case_token literal", prefixContext: "", suffixContext: "" }, bodyMarkdown: "Clip note", authorType: "human", authorName: "Alice" });
      await b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_trash", bodyMarkdown: "Must hide", authorType: "human", authorName: "Alice" });
      registerEntityRootSync(b.db, { entityType: "document", entityId: "doc_trash", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: TS });

      expect(await catchError(b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_trash", bodyMarkdown: "Blocked", authorType: "human", authorName: "A" }))).toBeInstanceOf(InkadeError);
      expect(await catchError(b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_res", bodyMarkdown: "Bad binding", bindingId: asThreadBindingId("bnd_missing"), authorType: "human", authorName: "A" }))).toBeInstanceOf(InkadeError);

      expect(await b.comment.listComments(WS_ID, { spaceIds: [] })).toEqual({ comments: [], total: 0, hasMore: false });
      const scoped = await b.comment.listComments(WS_ID, { spaceIds: [SPC_RES], tagAllowlist: ["security"] });
      expect(scoped.total).toBe(2);

      const percentQuery = await b.comment.listComments(WS_ID, { query: "100%" });
      expect(percentQuery.total).toBe(1);
      expect(percentQuery.comments[0]?.id).toBe(c1.id);

      const underscoreQuery = await b.comment.listComments(WS_ID, { query: "snake_case" });
      expect(underscoreQuery.total).toBe(1);
      expect(underscoreQuery.comments[0]?.id).toBe(c3.id);

      const page1 = await b.comment.listComments(WS_ID, { limit: 2, offset: 0 });
      expect(page1.total).toBe(3);
      expect(page1.hasMore).toBe(true);
      const page2 = await b.comment.listComments(WS_ID, { limit: 2, offset: 2 });
      expect(page2.comments).toHaveLength(1);
      expect(page2.hasMore).toBe(false);

      const r1 = await b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_res", parentId: c1.id, authorType: "human", authorId: asUserId("usr_alice"), authorName: "Alice", bodyMarkdown: "Tighten clause" });
      const r2 = await b.comment.createComment(WS_ID, { spaceId: SPC_RES, targetType: "document", targetId: "doc_res", parentId: c1.id, authorType: "human", authorId: asUserId("usr_alice"), authorName: "Alice", bodyMarkdown: "Add proof" });
      const wakeResult = await b.wake.enqueueOrCoalesceWakeEvent(WS_ID, {
        bindingId: null,
        targetType: "document",
        targetId: "doc_res",
        targetTitle: "Research Spec",
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Sent 2 comments",
        formattedPromptText: "Review comments",
        sourcePayload: { kind: "inkade.wake.v2", wakeId: asWakeEventId("wke_sent_1"), reason: "comment_sent", senderKind: "owner", senderName: "Alice", target: { entityType: "document", entityId: "doc_res" }, targetTitle: "Research Spec", hop: 0, summary: "Sent 2 comments", createdAt: TS },
        dedupeKey: null,
      });

      const sentAt = "2026-12-06T09:00:00.000Z";
      const sent = await b.comment.markCommentsSentToAgent(WS_ID, [r1.id, r2.id], wakeResult.wake.id, sentAt);
      expect(sent.every((c) => c.sentToAgentAt === sentAt && c.wakeEventId === wakeResult.wake.id)).toBe(true);

      const resolved = await b.comment.updateCommentStatus(WS_ID, c1.id, { status: "resolved", resolvedAt: "2026-12-06T09:05:00.000Z", resolvedByType: "agent" });
      expect(resolved.status).toBe("resolved");
      const openOnly = await b.comment.listComments(WS_ID, { status: "open" });
      expect(openOnly.comments.some((c) => c.id === c1.id)).toBe(false);
    } finally {
      b.sqlite.close();
    }
  });

  test("ensureOutlineBaselineRevision idempotency, markRevisionsReversed & AuditRepo batches", async () => {
    const b = setupBundle();
    try {
      await seedDoc(b, "doc_out_rev", SPC_RES, "outline", "Outline Rev Doc");
      const outlineDocId = asDocumentId("doc_out_rev");
      b.db.insert(outlineNodes).values({ id: "nod_b1", documentId: outlineDocId, orderKey: "a0", contentMarkdown: "Baseline item", createdAt: TS, updatedAt: TS }).run();

      await b.revision.ensureOutlineBaselineRevision({ id: outlineDocId, version: 1, createdAt: TS }, TS);
      await b.revision.ensureOutlineBaselineRevision({ id: outlineDocId, version: 1, createdAt: TS }, "2026-12-06T08:01:00.000Z");
      expect(await b.revision.listRevisions(outlineDocId)).toHaveLength(1);

      const revExtra = await b.revision.recordOutlinePostMutationRevision({
        documentId: outlineDocId,
        currentVersion: 2,
        actorType: "agent",
        actorId: asApiTokenId("tok_rev_1"),
        changeSummary: "Agent update",
        batchId: asAuditBatchId("bat_rev_1"),
      });
      const loadedRev = await b.revision.getRevisionById(revExtra.id);
      expect(loadedRev?.outlineSnapshot?.length).toBeGreaterThanOrEqual(1);

      const rollbackAuditId = asAuditLogId("aud_rollback_99");
      await b.revision.markRevisionsReversed([revExtra.id], rollbackAuditId);
      expect((await b.revision.getRevisionById(revExtra.id))?.reversedByAuditId).toBe(rollbackAuditId);

      const batchId = asAuditBatchId("bat_agent_wave_1");
      const tokenId = asApiTokenId("tok_audit_1");
      const log1 = await b.audit.createAuditLog(WS_ID, { principalKind: "token", tokenId, tokenName: "Builder", transport: "mcp", action: "document.update", resource: `document:${outlineDocId}`, spaceId: SPC_RES, documentId: outlineDocId, entityType: "document", entityId: outlineDocId, entityVersionBefore: 1, entityVersionAfter: 2, decision: "allowed", summary: "Step 1", reversible: true, batchId });
      const log2 = await b.audit.createAuditLog(WS_ID, { principalKind: "token", tokenId, tokenName: "Builder", transport: "mcp", action: "outline.update", resource: `document:${outlineDocId}`, spaceId: SPC_RES, documentId: outlineDocId, decision: "allowed", summary: "Step 2", reversible: true, batchId });
      const logDenied = await b.audit.createAuditLog(WS_ID, { principalKind: "token", tokenId, tokenName: "Builder", transport: "rest", action: "document.hard_delete", resource: `document:${outlineDocId}`, decision: "denied", reason: "denyHardDelete" });

      const batch = await b.audit.getMutationBatchById(WS_ID, batchId);
      expect(batch?.status).toBe("active");
      expect(batch?.summary).toBe("Step 2");

      const rollbackBatchId = asAuditBatchId("bat_should_not_create");
      const rollbackLog = await b.audit.createAuditLog(WS_ID, { principalKind: "user", transport: "rest", action: "audit.batch_rollback", resource: `batch:${batchId}`, decision: "allowed", batchId: rollbackBatchId });
      expect(await b.audit.getMutationBatchById(WS_ID, rollbackBatchId)).toBeNull();

      expect((await b.audit.listAuditLogsByBatch(WS_ID, batchId)).map((l) => l.id)).toEqual([log1.id, log2.id]);
      expect((await b.audit.listAuditLogs(WS_ID, { decision: "denied", transport: "rest" })).map((l) => l.id)).toEqual([logDenied.id]);

      const pageA = await b.audit.listAuditLogs(WS_ID, { limit: 2, offset: 0 });
      const pageB = await b.audit.listAuditLogs(WS_ID, { limit: 2, offset: 2 });
      expect(new Set([...pageA, ...pageB].map((l) => l.id)).size).toBe(4);

      await b.audit.markAuditLogsReversed(WS_ID, [log1.id, log2.id], rollbackLog.id);
      await b.audit.markMutationBatchReversed(WS_ID, batchId, rollbackLog.id, "rolled_back");
      const reversedBatch = await b.audit.getMutationBatchById(WS_ID, batchId);
      expect(reversedBatch?.status).toBe("rolled_back");
      expect(reversedBatch?.reversedByAuditId).toBe(rollbackLog.id);
      expect((await b.audit.getAuditLogById(WS_ID, log1.id))?.reversedByAuditId).toBe(rollbackLog.id);
    } finally {
      b.sqlite.close();
    }
  });
});

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err ?? new Error("Rejected with nullish value");
  }
  throw new Error("Expected promise to reject, but it resolved");
}
