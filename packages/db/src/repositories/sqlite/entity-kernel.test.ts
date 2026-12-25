import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  asApiTokenId,
  asAttachmentId,
  asDocumentId,
  asLinkId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  extractEntityPropertyIndexRows,
  ID_PREFIXES,
  InkadeError,
  isClientDeterministicId,
  sha256Hex,
  type EntityRef,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { seedTestDocument, seedTestOutlineNode, withTestDb } from "../../test-helpers/sqlite-harness.ts";
import { createInkadeDbKernel, type InkadeDbKernel } from "./index.ts";
import {
  agentBriefingJobs,
  apiTokens,
  contextPacks,
  documents,
  entityTags,
  ingestWebhooks,
  outlineNodes,
  projects,
  savedViews,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { syncOutgoingEntityLinksSync } from "./helpers/index.ts";
import type { TxObservabilityMetrics } from "./transaction.ts";

const TS = "2026-12-10T10:00:00.000Z";
const WS_ID = asWorkspaceId("ws_kernel");
const SPC_A = asSpaceId("spc_alpha");
const SPC_B = asSpaceId("spc_beta");

function setupKernel(workspaceId = WS_ID) {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const tx = kernel.tx;
  db.insert(workspaces).values({ id: workspaceId, slug: "kernel", name: "Kernel", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_A, workspaceId, parentId: null, slug: "alpha", name: "Alpha", createdAt: TS, updatedAt: TS },
    { id: SPC_B, workspaceId, parentId: SPC_A, slug: "beta", name: "Beta", createdAt: TS, updatedAt: TS },
  ]).run();
  db.insert(workflowStates).values({ id: "wst_todo", workspaceId, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS }).run();
  return {
    sqlite,
    db,
    tx,
    workspaceId,
    entityRoot: kernel.object,
    entityTag: kernel.object,
    entityLink: kernel.object,
    entityAttachment: kernel.blob,
    entityComment: kernel.object,
    entityProperty: kernel.object,
    searchFts: kernel.searchRag,
    ragIndex: kernel.searchRag,
    tag: kernel.object,
    attachment: kernel.blob,
    wake: kernel.object,
    tokenRule: kernel.workspaceAuth,
    idempotency: kernel.syncAudit,
    proseTree: kernel.proseTree,
  };
}

function seedDoc(k: ReturnType<typeof setupKernel>, id: string, spaceId: SpaceId, title: string, slug: string, contentMarkdown = "", props: Record<string, unknown> | null = null, workspaceId = WS_ID) {
  upsertObjectRootSync(k.db, { entityType: "document", entityId: id, workspaceId, spaceId });
  k.db.insert(documents).values({
    id,
    workspaceId,
    spaceId,
    kind: "article",
    title,
    slug,
    contentMarkdown,
    contentText: contentMarkdown,
    propertiesJson: props ? JSON.stringify(props) : null,
    createdAt: TS,
    updatedAt: TS,
  }).run();
}

type Kernel = ReturnType<typeof setupKernel>;
type OutgoingLinkRow = {
  readonly id: string;
  readonly dstUnresolvedKey: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

function outgoingLinkRows(k: Kernel): readonly OutgoingLinkRow[] {
  return k.sqlite
    .query<OutgoingLinkRow, [string, string]>(
      `SELECT id, dst_unresolved_key AS dstUnresolvedKey, version, created_at AS createdAt, updated_at AS updatedAt
         FROM entity_links
        WHERE workspace_id = ? AND src_type = 'document' AND src_id = ? AND relation_kind = 'wikilink'
        ORDER BY id`,
    )
    .all(k.workspaceId, "doc_src_a");
}

function syncSeq(k: Kernel): number {
  const row = k.sqlite
    .query<{ current_seq: number }, [string]>("SELECT current_seq FROM sync_workspace_state WHERE workspace_id = ?")
    .get(k.workspaceId);
  return Number(row?.current_seq ?? 0);
}

function linkChangelogRow(k: Kernel, linkId: string): { readonly op: string; readonly seq: number } | null {
  const row = k.sqlite
    .query<{ op: string; seq: number }, [string, string]>(
      "SELECT op, sync_seq AS seq FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'entity_link' AND entity_id = ?",
    )
    .get(k.workspaceId, linkId);
  return row ? { op: row.op, seq: Number(row.seq) } : null;
}

describe("Entity Kernel V2 repositories", () => {
  test("EntityTagRepo & EntityAttachmentRepo manage cross-entity bindings with fail-closed objects checks", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_t1", SPC_A, "Doc T1", "doc-t1");
      await k.entityRoot.register({ entityType: "task", entityId: "tsk_t1", workspaceId: WS_ID, spaceId: SPC_B });
      k.db.insert(tasks).values({ id: "tsk_t1", workspaceId: WS_ID, spaceId: SPC_B, orderKey: "a0", title: "Task T1", statusId: "wst_todo", createdAt: TS, updatedAt: TS }).run();

      const t1 = await k.entityTag.attachTag(WS_ID, SPC_A, { entityType: "document", entityId: "doc_t1" }, "#Kernel");
      expect(t1.tagKey).toBe("Kernel");
      expect(await k.entityTag.attachTag(WS_ID, SPC_A, { entityType: "document", entityId: "doc_t1" }, "kernel")).toMatchObject({ id: t1.id });
      await k.entityTag.replaceTagsForEntity(WS_ID, SPC_B, { entityType: "task", entityId: "tsk_t1" }, ["urgent", "q4"]);
      expect(await k.entityTag.listTagsForEntity(WS_ID, "task", "tsk_t1")).toEqual(["urgent", "q4"]);
      expect((await k.entityTag.detachTag(WS_ID, { entityType: "task", entityId: "tsk_t1" }, "urgent"))?.deletedAt).not.toBeNull();
      expect(await k.entityTag.listEntityTags(WS_ID, { entityType: "task", includeDeleted: true })).toHaveLength(2);

      const att = await k.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 42, sha256: "sha42", storageKey: "k42", filename: "spec.txt" });
      const ea = await k.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_B, entityType: "task", entityId: "tsk_t1", attachmentId: att.id, role: "inline" });
      expect(ea.spaceId).toBe(SPC_B);
      expect(await k.entityAttachment.listBindingsForAttachment(WS_ID, att.id)).toHaveLength(1);
      expect(await k.entityAttachment.listAttachmentsByEntity(WS_ID, { entityType: "task", entityId: "tsk_t1" })).toHaveLength(1);
      await k.entityAttachment.unbindEntityAttachment(WS_ID, att.id, { entityType: "task", entityId: "tsk_t1" }, "inline");
      expect(await k.entityAttachment.listBindingsForEntity(WS_ID, { entityType: "task", entityId: "tsk_t1" })).toEqual([]);

      await k.entityRoot.markTrashed(WS_ID, "task", "tsk_t1", TS);
      expect(
        await catchError(k.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_B, entityType: "task", entityId: "tsk_t1", attachmentId: att.id, role: "cover" })),
      ).toBeInstanceOf(InkadeError);
    } finally {
      k.sqlite.close();
    }
  });

  test("EntityLinkRepo tracks dual-end spaces, same-space pending resolution & optimistic version conflicts", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_src_a", SPC_A, "Source A", "source-a");
      seedDoc(k, "doc_secret_b", SPC_B, "Secret Plan", "secret-plan");
      await k.entityRoot.register({ entityType: "task", entityId: "tsk_b", workspaceId: WS_ID, spaceId: SPC_B });
      k.db.insert(tasks).values({ id: "tsk_b", workspaceId: WS_ID, spaceId: SPC_B, orderKey: "a0", title: "Task B", statusId: "wst_todo", createdAt: TS, updatedAt: TS }).run();

      const explicit = await k.entityLink.createLink(WS_ID, {
        id: asLinkId("lnk_manual_1"),
        srcType: "document",
        srcId: "doc_src_a",
        srcSpaceId: SPC_A,
        dstType: "task",
        dstId: "tsk_b",
        relationKind: "relates_to",
        anchor: { quote: "Task B" },
      });
      expect(explicit.dstSpaceId).toBe(SPC_B);
      expect(explicit.version).toBe(1);

      const updated = await k.entityLink.updateLink(WS_ID, explicit.id, { reanchorStatus: "reanchored", expectedVersion: 1 });
      expect(updated.version).toBe(2);
      expect(String(await catchError(k.entityLink.updateLink(WS_ID, explicit.id, { reanchorStatus: "orphaned", expectedVersion: 1 })))).toMatch(/version mismatch/);

      // Sync outgoing wikilinks with allowCrossSpace=false: [[Secret Plan]] in Space B MUST stay unresolved from Space A
      await k.entityLink.syncOutgoingEntityLinks(WS_ID, { entityType: "document", entityId: "doc_src_a" }, SPC_A, "See [[Secret Plan]] and [[Alpha Spec]]", { allowCrossSpace: false });
      const outgoing = await k.entityLink.listOutgoingLinks(WS_ID, "document", "doc_src_a");
      expect(outgoing.filter((l) => l.relationKind === "wikilink").every((l) => l.dstId === null)).toBe(true);

      // Creating doc_alpha_target in Space A resolves [[Alpha Spec]] ONLY for Space A links, leaving [[Secret Plan]] null
      seedDoc(k, "doc_alpha_target", SPC_A, "Alpha Spec", "alpha-spec");
      const resolved = await k.entityLink.resolveSameSpacePendingLinks(WS_ID, { id: "doc_alpha_target", spaceId: SPC_A, slug: "alpha-spec", title: "Alpha Spec" });
      expect(resolved).toHaveLength(1);
      expect(resolved[0]?.dstId).toBe("doc_alpha_target");
      expect(resolved[0]?.dstSpaceId).toBe(SPC_A);
      expect(resolved[0]?.version).toBe(2);

      // Workspace edges with spaceIds=[SPC_A] must exclude the Space A -> Space B cross-space link!
      const edgesAOnly = await k.entityLink.listWorkspaceEdges(WS_ID, { spaceIds: [SPC_A] });
      expect(edgesAOnly.some((e) => e.dstId === "tsk_b")).toBe(false);
      expect(edgesAOnly.some((e) => e.dstId === "doc_alpha_target")).toBe(true);
      expect(await k.entityLink.listBacklinks(WS_ID, "task", "tsk_b")).toHaveLength(1);
    } finally {
      k.sqlite.close();
    }
  });

  test("[Item #9] outgoing wikilinks use cross-workspace deterministic IDs, duplicate slots and in-place no-op saves", async () => {
    const k = setupKernel();
    const remote = setupKernel(asWorkspaceId("ws_kernel_remote"));
    try {
      seedDoc(k, "doc_src_a", SPC_A, "Source A", "source-a");
      seedDoc(remote, "doc_src_a", SPC_A, "Source A", "source-a", "", null, remote.workspaceId);
      const markdown = "alpha [[Same Target]] tail\n\nalpha [[Same Target]] tail\n\nsee [[Other Target]] now";

      await k.entityLink.syncOutgoingEntityLinks(k.workspaceId, { entityType: "document", entityId: "doc_src_a" }, SPC_A, markdown);
      await remote.entityLink.syncOutgoingEntityLinks(remote.workspaceId, { entityType: "document", entityId: "doc_src_a" }, SPC_A, markdown);

      const firstRows = outgoingLinkRows(k);
      const firstIds = firstRows.map((row) => row.id).sort();
      expect(firstRows).toHaveLength(3);
      expect(new Set(firstIds).size).toBe(3);
      for (const id of firstIds) {
        expect(id).toMatch(/^lnk_w_[0-9a-f]{20}$/);
        expect(isClientDeterministicId(ID_PREFIXES.link, id)).toBe(true);
      }
      const duplicateIds = firstRows.filter((row) => row.dstUnresolvedKey === "Same Target").map((row) => row.id);
      expect(duplicateIds).toHaveLength(2);
      expect(new Set(duplicateIds).size).toBe(2);
      const duplicateAnchorJson = JSON.stringify({ anchorText: null, contextSnippet: "alpha [[Same Target]] tail" });
      const expectedDuplicateIds = [0, 1].map(
        (occurrence) =>
          `lnk_w_${sha256Hex(`document\0doc_src_a\0wikilink\0same target\0${duplicateAnchorJson}\0${occurrence}`).slice(0, 20)}`,
      );
      expect(duplicateIds.slice().sort()).toEqual(expectedDuplicateIds.slice().sort());
      expect(outgoingLinkRows(remote).map((row) => row.id).sort()).toEqual(firstIds);

      const before = firstRows.map((row) => ({ id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt }));
      const seqBefore = syncSeq(k);
      await k.entityLink.syncOutgoingEntityLinks(k.workspaceId, { entityType: "document", entityId: "doc_src_a" }, SPC_A, markdown);
      const after = outgoingLinkRows(k).map((row) => ({ id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt }));
      expect(after).toEqual(before);
      expect(syncSeq(k)).toBe(seqBefore);
    } finally {
      k.sqlite.close();
      remote.sqlite.close();
    }
  });

  test("[Item #9] anchor-only edits preserve link IDs and removals emit del only for vanished rows", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_src_a", SPC_A, "Source A", "source-a");
      const src = { entityType: "document" as const, entityId: "doc_src_a" };
      const base = "alpha [[Same Target]] tail\n\nalpha [[Same Target]] tail\n\nsee [[Other Target]] now";
      await k.entityLink.syncOutgoingEntityLinks(k.workspaceId, src, SPC_A, base);
      const initialRows = outgoingLinkRows(k);
      const initialIds = initialRows.map((row) => row.id).sort();

      const seqBeforeEdit = syncSeq(k);
      await k.entityLink.syncOutgoingEntityLinks(k.workspaceId, src, SPC_A, "alpha [[Same Target]] edited\n\nalpha [[Same Target]] tail\n\nsee [[Other Target]] now");
      const editedRows = outgoingLinkRows(k);
      expect(editedRows.map((row) => row.id).sort()).toEqual(initialIds);
      const bumped = editedRows.filter((row) => row.version === 2);
      expect(bumped).toHaveLength(1);
      expect(bumped[0]?.dstUnresolvedKey).toBe("Same Target");
      expect(editedRows.filter((row) => row.version === 1)).toHaveLength(2);
      expect(syncSeq(k)).toBe(seqBeforeEdit + 1);

      const otherId = editedRows.find((row) => row.dstUnresolvedKey === "Other Target")?.id;
      if (!otherId) throw new Error("Expected the Other Target link to remain");
      const otherChangelogBefore = linkChangelogRow(k, otherId);
      const removedIds = editedRows.filter((row) => row.dstUnresolvedKey === "Same Target").map((row) => row.id);
      const seqBeforeRemoval = syncSeq(k);
      await k.entityLink.syncOutgoingEntityLinks(k.workspaceId, src, SPC_A, "see [[Other Target]] now");
      expect(outgoingLinkRows(k).map((row) => row.id)).toEqual([otherId]);
      expect(syncSeq(k)).toBe(seqBeforeRemoval + 2);
      for (const id of removedIds) {
        expect(linkChangelogRow(k, id)?.op).toBe("del");
      }
      expect(linkChangelogRow(k, otherId)).toEqual(otherChangelogBefore);
    } finally {
      k.sqlite.close();
    }
  });

  test("[Item #9] an authoritative wikilink no longer consumes the derived wikilink row", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_src_a", SPC_A, "Source A", "source-a");
      syncOutgoingEntityLinksSync(k.sqlite, k.db, {
        workspaceId: k.workspaceId,
        srcType: "document",
        srcId: "doc_src_a",
        srcSpaceId: SPC_A,
        markdown: "[[Manual Target]]",
      });
      const derived = outgoingLinkRows(k);
      expect(derived).toHaveLength(1);

      const explicit = await k.entityLink.createLink(k.workspaceId, {
        id: asLinkId("lnk_authoritative_1"),
        srcType: "document",
        srcId: "doc_src_a",
        srcSpaceId: SPC_A,
        dstType: "document",
        dstUnresolvedKey: "Manual Target",
        relationKind: "wikilink",
        anchor: { anchorText: null, contextSnippet: "[[Manual Target]]" },
      });
      expect(outgoingLinkRows(k).map((row) => row.id).sort()).toEqual([derived[0]!.id, explicit.id].sort());
      expect(await k.entityLink.getLinkById(k.workspaceId, asLinkId(derived[0]!.id))).not.toBeNull();
    } finally {
      k.sqlite.close();
    }
  });

  test("EntityCommentRepo enforces space/trustTier/version, threads, agent wake marking & inbox replies", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_cmt", SPC_A, "Commented Doc", "commented-doc");
      const rootCmt = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_cmt",
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "critical claim", prefixContext: "", suffixContext: "" },
        bodyMarkdown: "Verify citation",
        authorType: "human",
        authorName: "Owner",
      });
      expect(rootCmt.trustTier).toBe("owner_authored");

      const agentReply = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_cmt",
        parentId: rootCmt.id,
        bodyMarkdown: "Verified via primary source",
        authorType: "agent",
        authorName: "ResearchBot",
      });
      expect(agentReply.trustTier).toBe("agent_authored");

      const threads = await k.entityComment.listCommentThreads(WS_ID, { entityType: "document", entityId: "doc_cmt" });
      expect(threads).toHaveLength(1);
      expect(threads[0]?.replies.map((r) => r.id)).toEqual([agentReply.id]);

      expect(await k.entityComment.listComments(WS_ID, { allowedTrustTiers: ["owner_authored"] })).toMatchObject({ total: 1 });
      const inbox = await k.entityComment.listInboxCommentReplies(WS_ID, { spaceIds: [SPC_A] });
      expect(inbox.some((i) => i.commentId === agentReply.id && i.quote === "")).toBe(true);

      await k.entityComment.updateComment(WS_ID, rootCmt.id, { status: "resolved", expectedVersion: 1 });
      expect(String(await catchError(k.entityComment.updateComment(WS_ID, rootCmt.id, { status: "open", expectedVersion: 1 })))).toMatch(/version mismatch/);

      await k.entityComment.deleteComment(WS_ID, rootCmt.id);
      expect(await k.entityComment.listCommentsByTarget(WS_ID, { entityType: "document", entityId: "doc_cmt" })).toEqual([]);
    } finally {
      k.sqlite.close();
    }
  });

  test("[K04] EntityCommentRepo viewerUserId excludes self-authored comments from inbox list & count while keeping replies and originals", async () => {
    const k = setupKernel();
    try {
      seedDoc(k, "doc_k04", SPC_A, "K04 Doc", "k04-doc");
      const ownDocComment = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        anchorKind: "entity",
        bodyMarkdown: "Personal margin note",
        authorType: "human",
        authorId: "usr_owner",
        authorName: "Owner",
      });
      const ownReply = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        parentId: ownDocComment.id,
        bodyMarkdown: "Follow-up to myself",
        authorType: "human",
        authorId: "usr_owner",
        authorName: "Owner",
      });
      const agentReply = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        parentId: ownDocComment.id,
        bodyMarkdown: "Verified via primary source",
        authorType: "agent",
        authorName: "ResearchBot",
      });
      const collabReply = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        parentId: ownDocComment.id,
        bodyMarkdown: "Collaborator feedback",
        authorType: "collaborator",
        authorId: "usr_collab",
        authorName: "Alice",
      });
      const otherHumanReply = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        parentId: ownDocComment.id,
        bodyMarkdown: "Other human note",
        authorType: "human",
        authorId: "usr_other",
        authorName: "Bob",
      });

      const legacyUnknownAuthorComment = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: "doc_k04",
        bodyMarkdown: "Legacy note without authorId",
        authorType: "human",
        authorId: null,
        authorName: "Legacy",
      });

      const viewerList = await k.entityComment.listInboxCommentReplies(WS_ID, {
        spaceIds: [SPC_A],
        viewerUserId: "usr_owner",
        includeRead: false,
      });
      const viewerCount = await k.entityComment.countInboxCommentReplies(WS_ID, {
        spaceIds: [SPC_A],
        viewerUserId: "usr_owner",
        includeRead: false,
      });
      expect(viewerList.some((i) => i.commentId === ownDocComment.id)).toBe(false);
      expect(viewerList.some((i) => i.commentId === ownReply.id)).toBe(false);
      expect(viewerList.some((i) => i.commentId === agentReply.id)).toBe(true);
      expect(viewerList.some((i) => i.commentId === collabReply.id)).toBe(true);
      expect(viewerList.some((i) => i.commentId === otherHumanReply.id)).toBe(true);
      expect(viewerList.some((i) => i.commentId === legacyUnknownAuthorComment.id)).toBe(true);
      expect(viewerCount.total).toBe(viewerList.length);
      expect(viewerCount.unread).toBe(viewerList.length);

      // Non-owner collaborator's own note is excluded when viewed by that collaborator.
      const collabViewerList = await k.entityComment.listInboxCommentReplies(WS_ID, {
        spaceIds: [SPC_A],
        viewerUserId: "usr_collab",
        includeRead: false,
      });
      expect(collabViewerList.some((i) => i.commentId === collabReply.id)).toBe(false);
      expect(collabViewerList.some((i) => i.commentId === ownDocComment.id)).toBe(true);

      const docComments = await k.entityComment.listCommentsByTarget(WS_ID, {
        entityType: "document",
        entityId: "doc_k04",
      });
      expect(docComments.some((c) => c.id === ownDocComment.id)).toBe(true);
      expect(docComments.some((c) => c.id === ownReply.id)).toBe(true);
    } finally {
      k.sqlite.close();
    }
  });

  test("EntityPropertyRepo handles schema inheritance, multi-value indexing, range queries & workspace reindex", async () => {
    const k = setupKernel();
    try {
      await k.entityProperty.upsertPropertySchema(WS_ID, {
        entityType: "task",
        scopeType: "workspace",
        fields: [
          { key: "priority_score", label: "Priority Score", type: "number", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
          { key: "labels", label: "Labels", type: "multi_select", options: [{ label: "security", value: "security" }, { label: "perf", value: "perf" }], showInTable: true, showInCard: true, requiredByAgent: false },
        ],
      });
      await k.entityProperty.upsertPropertySchema(WS_ID, {
        entityType: "task",
        scopeType: "space",
        scopeId: SPC_B,
        fields: [{ key: "due_flag", label: "Due", type: "checkbox", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      });
      await k.entityProperty.upsertPropertySchema(WS_ID, {
        entityType: "project",
        scopeType: "workspace",
        fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      });

      upsertObjectRootSync(k.db, { entityType: "project", entityId: "prj_alpha", workspaceId: WS_ID, spaceId: SPC_B });
      k.db.insert(projects).values({
        id: "prj_alpha",
        workspaceId: WS_ID,
        spaceId: SPC_B,
        slug: "alpha",
        keyPrefix: "ALP",
        name: "Alpha Project",
        propertiesJson: JSON.stringify({ stage: "beta" }),
        createdAt: TS,
        updatedAt: TS,
      }).run();

      upsertObjectRootSync(k.db, { entityType: "task", entityId: "tsk_prop", workspaceId: WS_ID, spaceId: SPC_B });
      k.db.insert(tasks).values({
        id: "tsk_prop",
        workspaceId: WS_ID,
        spaceId: SPC_B,
        projectId: "prj_alpha",
        orderKey: "a0",
        title: "Indexed Task",
        statusId: "wst_todo",
        propertiesJson: JSON.stringify({ priority_score: 85, labels: ["security", "perf"], due_flag: true }),
        createdAt: TS,
        updatedAt: TS,
      }).run();

      const directRows = extractEntityPropertyIndexRows({
        workspaceId: WS_ID,
        spaceId: SPC_B,
        entityType: "task",
        entityId: "tsk_prop",
        schemaVersion: 1,
        updatedAt: TS,
        properties: { labels: ["security", "perf"] },
        fields: [{ key: "labels", label: "Labels", type: "multi_select", options: [{ label: "security", value: "security" }, { label: "perf", value: "perf" }], showInTable: true, showInCard: true, requiredByAgent: false }],
      });
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_B, { entityType: "task", entityId: "tsk_prop" }, directRows);
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "task", fieldKey: "labels", valueText: "perf" })).toHaveLength(1);

      const count = await k.entityProperty.reindexAllProperties(WS_ID);
      expect(count).toBe(5); // 1 priority_score + 2 labels + 1 due_flag + 1 project stage
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "task", fieldKey: "priority_score", valueNumIntMin: 800_000, valueNumIntMax: 900_000, scope: { spaceIds: [SPC_B] } })).toHaveLength(1);
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "task", fieldKey: "due_flag", valueBool: true, scope: { spaceIds: [SPC_A] } })).toEqual([]);
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "project", fieldKey: "stage", valueText: "beta" })).toHaveLength(1);
    } finally {
      k.sqlite.close();
    }
  });

  test("SearchFtsRepo keyset pagination & bm25 ranking, RagIndexRepo 6th scope pushdown & TagRepo.renameOrMergeTag all sites", async () => {
    const k = setupKernel();
    try {
      upsertObjectRootSync(k.db, { entityType: "project", entityId: "prj_s", workspaceId: WS_ID, spaceId: SPC_A });
      k.db.insert(projects).values({ id: "prj_s", workspaceId: WS_ID, spaceId: SPC_A, slug: "proj-s", keyPrefix: "PRS", name: "Search Project", createdAt: TS, updatedAt: TS }).run();

      seedDoc(k, "doc_s1", SPC_A, "Quantum Title Hit", "q-1", "Body #old-tag `skip #old-tag`", { tagField: "old-tag" });
      seedDoc(k, "doc_s2", SPC_A, "Secondary Note", "s-2", "quantum keyword in body");
      seedDoc(k, "doc_s3", SPC_B, "Secret Quantum Note", "s-3", "quantum in space beta");
      await k.entityTag.replaceTagsForEntity(WS_ID, SPC_A, { entityType: "document", entityId: "doc_s1" }, ["old-tag"]);
      await k.entityTag.replaceTagsForEntity(WS_ID, SPC_A, { entityType: "document", entityId: "doc_s2" }, ["old-tag"]);
      await k.entityTag.replaceTagsForEntity(WS_ID, SPC_B, { entityType: "document", entityId: "doc_s3" }, ["secret"]);

      for (const [key, id, sp, title, body, proj] of [
        ["doc:doc_s1", "doc_s1", SPC_A, "Quantum Title Hit", "Body quantum", "prj_s"],
        ["doc:doc_s2", "doc_s2", SPC_A, "Secondary Note", "quantum keyword in body", "prj_s"],
        ["doc:doc_s3", "doc_s3", SPC_B, "Secret Quantum Note", "quantum in space beta", null],
      ] as const) {
        await k.searchFts.upsertSearchIndexAndFts({ entityKey: key, workspaceId: WS_ID, entityType: "document", entitySubtype: "article", entityId: id, scopeRootId: id, projectId: proj ? asProjectId(proj) : null, spaceId: sp, title, body, updatedAt: TS });
      }

      const p1 = await k.searchFts.searchFtsPaginated(WS_ID, "quantum", { spaceIds: [SPC_A], limit: 1 });
      expect(p1.hits.map((h) => h.entityId)).toEqual(["doc_s1"]);
      expect(p1.nextCursor).not.toBeNull();
      const p2 = await k.searchFts.searchFtsPaginated(WS_ID, "quantum", { spaceIds: [SPC_A], limit: 1, cursor: p1.nextCursor! });
      expect(p2.hits.map((h) => h.entityId)).toEqual(["doc_s2"]);
      expect(p2.nextCursor).toBeNull();

      // RagIndexRepo 6th SQL scope pushdown
      const chunks1 = await k.ragIndex.replaceEntityChunks(WS_ID, SPC_A, { entityType: "document", entityId: "doc_s1" }, [
        { entityType: "document", entityId: "doc_s1", nodeId: null, chunkIndex: 0, scopeRootType: "project", scopeRootId: "prj_s", headingPath: null, tokenCount: 5, snippet: "q1", contentText: "q1", contentHash: "hq1", trustTier: "owner_authored" },
      ]);
      const chunks3 = await k.ragIndex.replaceEntityChunks(WS_ID, SPC_B, { entityType: "document", entityId: "doc_s3" }, [
        { entityType: "document", entityId: "doc_s3", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_s3", headingPath: null, tokenCount: 5, snippet: "q3", contentText: "q3", contentHash: "hq3", trustTier: "external_clip" },
      ]);
      await k.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: chunks1[0]!.id, modelKey: "emb", dimensions: 2, vector: [1, 0] },
        { chunkId: chunks3[0]!.id, modelKey: "emb", dimensions: 2, vector: [0, 1] },
      ]);
      const vecs = await k.ragIndex.listEntityChunkVectors(WS_ID, { modelKey: "emb", projectId: asProjectId("prj_s"), spaceIds: [SPC_A], tagAllowlist: ["old-tag"], allowedTrustTiers: ["owner_authored"] });
      expect(vecs.map((v) => v.entityId)).toEqual(["doc_s1"]);
      const typedVecs = await k.ragIndex.listEntityChunkVectorsTyped(WS_ID, { modelKey: "emb", projectId: asProjectId("prj_s"), spaceIds: [SPC_A], kind: "article", tagAllowlist: ["old-tag"], allowedTrustTiers: ["owner_authored"] });
      expect(typedVecs.map((v) => v.entityId)).toEqual(["doc_s1"]);
      expect(typedVecs[0]?.vector).toBeInstanceOf(Float32Array);
      const authKeys = await k.ragIndex.listAuthorizedVectorEntityKeys(WS_ID, { modelKey: "emb", projectId: asProjectId("prj_s"), spaceIds: [SPC_A], kind: "article", tagAllowlist: ["old-tag"], allowedTrustTiers: ["owner_authored"] });
      expect(authKeys.entityKeys).toEqual(["document:doc_s1"]);
      expect(authKeys.dimensions).toBe(2);

      // TagRepo.renameOrMergeTag across ALL_TAG_REFERENCE_SITES
      k.db.insert(outlineNodes).values({ id: "nod_tag", documentId: "doc_s1", orderKey: "a0", contentMarkdown: "Node #old-tag", noteMarkdown: "Note #old-tag", createdAt: TS, updatedAt: TS }).run();
      upsertObjectRootSync(k.db, { entityType: "task", entityId: "tsk_tag", workspaceId: WS_ID, spaceId: SPC_A });
      k.db.insert(tasks).values({ id: "tsk_tag", workspaceId: WS_ID, spaceId: SPC_A, orderKey: "a0", title: "Tagged Task", descriptionMarkdown: "Task #old-tag", statusId: "wst_todo", createdAt: TS, updatedAt: TS }).run();
      await k.entityTag.replaceTagsForEntity(WS_ID, SPC_A, { entityType: "task", entityId: "tsk_tag" }, ["old-tag"]);
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_A, { entityType: "document", entityId: "doc_s1" }, [
        { workspaceId: WS_ID, spaceId: SPC_A, entityType: "document", entityId: "doc_s1", fieldKey: "tagField", valueIndex: 0, valueText: "old-tag", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS },
      ]);
      k.db.insert(apiTokens).values({ id: "tok_tag", workspaceId: WS_ID, name: "T", tokenHash: "ht", tokenPrefix: "t_", scopeJson: JSON.stringify({ tagAllowlist: ["old-tag", "keep"] }), createdAt: TS, updatedAt: TS }).run();
      k.db.insert(agentBriefingJobs).values({ id: "brj_tag", workspaceId: WS_ID, name: "J", cronExpr: "0 * * * *", promptTemplate: "p", targetJson: JSON.stringify({ tags: ["old-tag"] }), createdAt: TS, updatedAt: TS }).run();
      k.db.insert(ingestWebhooks).values({ id: "whk_tag", workspaceId: WS_ID, name: "W", tokenHash: "hw", tokenPrefix: "w_", targetSpaceId: SPC_A, tagsJson: JSON.stringify(["old-tag"]), createdAt: TS }).run();
      k.db.insert(contextPacks).values({ id: "cpk_tag", workspaceId: WS_ID, slug: "p", name: "P", rulesJson: JSON.stringify({ tags: ["old-tag"] }), createdAt: TS, updatedAt: TS }).run();
      k.db.insert(savedViews).values({ id: "svw_tag", workspaceId: WS_ID, targetEntityType: "document", name: "V", filterJson: JSON.stringify({ tag: "old-tag", rules: [{ dimId: "tag", operator: "in", values: ["old-tag"] }] }), createdAt: TS, updatedAt: TS }).run();

      const merged = await k.tag.renameOrMergeTag(WS_ID, "old-tag", "new-tag");
      expect(merged.tag.tagKey).toBe("new-tag");
      expect(merged.updatedSavedViewIds).toEqual([asSavedViewId("svw_tag")]);
      expect(k.db.query.documents.findFirst({ where: (d, { eq }) => eq(d.id, "doc_s1") }).sync()?.contentMarkdown).toBe("Body #new-tag `skip #old-tag`");
      expect(k.db.query.tasks.findFirst({ where: (t, { eq }) => eq(t.id, "tsk_tag") }).sync()?.descriptionMarkdown).toBe("Task #new-tag");
      expect(k.db.query.apiTokens.findFirst({ where: (t, { eq }) => eq(t.id, "tok_tag") }).sync()?.scopeJson).toContain("new-tag");
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "document", fieldKey: "tagField", valueText: "new-tag" })).toHaveLength(1);

      // TokenRuleRepo & IdempotencyRepo & WakeRepo loop guard
      const claimRes = await k.idempotency.claim({
        workspaceId: WS_ID,
        principalId: "usr_1",
        scope: "test.op",
        key: "key_1",
        requestHash: "hash_1",
        id: "idk_1",
        createdAt: TS,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        pendingExpiresAt: new Date(Date.now() + 30_000).toISOString(),
        claimToken: "ct_1",
        staleBeforeIso: TS,
      });
      expect(claimRes.claimed).toBe(true);
      const tok = await k.tokenRule.createApiToken(WS_ID, {
        name: "RuleTok",
        tokenHash: "hash_rt",
        tokenPrefix: "ink_rt",
        scope: { spaceIds: [SPC_A], permission: "read", denyHardDelete: true, allowGovernanceMutation: false, includeDescendants: true, allowedEntityTypes: ["*"] },
      });
      expect(tok.scope.spaceIds).toEqual([SPC_A]);

      const wakeRes = await k.wake.enqueueOrCoalesceWakeEvent(WS_ID, {
        bindingId: null,
        targetType: "task",
        targetId: "tsk_tag",
        targetTitle: "Tagged Task",
        rootWakeId: asWakeEventId("wke_root_1"),
        hop: 1,
        senderPrincipalId: "agent:a",
        targetAdeKind: "bb",
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Owner",
        reason: "task_delegated",
        summary: "Run task",
        formattedPromptText: "Run task",
        sourcePayload: { kind: "inkade.wake.v2", wakeId: asWakeEventId("wke_placeholder"), reason: "task_delegated", senderKind: "owner", senderName: "Owner", senderPrincipalId: "agent:a", target: { entityType: "task", entityId: "tsk_tag" }, targetTitle: "Tagged Task", nodeId: null, commentId: null, bindingId: null, rootWakeId: asWakeEventId("wke_root_1"), hop: 1, summary: "Run task", createdAt: TS },
        dedupeKey: null,
      });
      expect(await k.wake.countRecentWakeEvents(WS_ID, { rootWakeId: asWakeEventId("wke_root_1"), senderPrincipalId: "agent:a", sinceIso: "2026-01-01T00:00:00.000Z" })).toBe(1);
      expect(wakeRes.wake.target).toEqual({ entityType: "task", entityId: "tsk_tag" });
      expect(String(asAttachmentId("att_x"))).toBe("att_x");
      expect(String(asDocumentId("doc_x"))).toBe("doc_x");
      expect(String(asTaskId("tsk_x"))).toBe("tsk_x");
      expect(String(asThreadBindingId("bnd_x"))).toBe("bnd_x");
      expect(String(asApiTokenId("tok_x"))).toBe("tok_x");
    } finally {
      k.sqlite.close();
    }
  });

  test("[P0-2, P1-4, P2-2] blocks system_hidden comments/outline FTS leaks and enforces trustTier/visibility pushdown on queryPropertyIndex", async () => {
    const k = setupKernel();
    try {
      const docRepo = k.proseTree;
      const outlineRepo = k.proseTree;

      // [P2-2] Repo creation & outline node indexing skip search_index / search_fts for system_hidden
      const sysDoc = await docRepo.createDocument(
        WS_ID,
        { spaceId: SPC_A, kind: "outline", title: "Internal Secret Config", contentMarkdown: "" },
        { visibility: "system_hidden" },
      );
      const sysNode = await outlineRepo.createOutlineNode(WS_ID, {
        documentId: sysDoc.id,
        parentNodeId: null,
        contentMarkdown: "Internal hidden bullet keyword_xyz",
      });
      expect(
        k.sqlite.query<{ cnt: number }, [string]>("SELECT count(*) AS cnt FROM search_index WHERE scope_root_id = ?").get(sysDoc.id)?.cnt,
      ).toBe(0);
      expect(
        k.sqlite.query<{ cnt: number }, [string]>("SELECT count(*) AS cnt FROM search_fts WHERE scope_root_id = ?").get(sysDoc.id)?.cnt,
      ).toBe(0);

      // [P0-2] Even if FTS row is manually injected for system_hidden outline_node, searchFts rejects unless includeSystem: true
      await k.searchFts.upsertSearchIndexAndFts({
        entityKey: `nod:${sysNode.id}`,
        workspaceId: WS_ID,
        entityType: "outline_node",
        entitySubtype: "outline",
        entityId: sysNode.id,
        scopeRootId: sysDoc.id,
        spaceId: SPC_A,
        trustTier: "owner_authored",
        updatedAt: TS,
        title: sysDoc.title,
        body: "Internal hidden bullet keyword_xyz",
      });
      expect(await k.searchFts.searchFts(WS_ID, "keyword_xyz")).toEqual([]);
      expect((await k.searchFts.searchFts(WS_ID, "keyword_xyz", { includeSystem: true })).map((h) => h.entityId)).toEqual([sysNode.id]);

      // [P0-2] EntityCommentRepo filters system_hidden document & outline_node targets unless includeSystem: true
      const pubDoc = await docRepo.createDocument(WS_ID, { spaceId: SPC_A, kind: "article", title: "Public Doc" });
      await k.entityComment.createComment(WS_ID, { spaceId: SPC_A, targetType: "document", targetId: sysDoc.id, bodyMarkdown: "Hidden doc comment", authorType: "human", authorName: "Owner" });
      await k.entityComment.createComment(WS_ID, { spaceId: SPC_A, targetType: "outline_node", targetId: sysNode.id, bodyMarkdown: "Hidden node comment", authorType: "human", authorName: "Owner" });
      await k.entityComment.createComment(WS_ID, { spaceId: SPC_A, targetType: "document", targetId: pubDoc.id, bodyMarkdown: "Visible comment", authorType: "human", authorName: "Owner" });

      expect((await k.entityComment.listComments(WS_ID)).comments.map((c) => c.bodyMarkdown)).toEqual(["Visible comment"]);
      expect((await k.entityComment.listComments(WS_ID, { includeSystem: true })).comments).toHaveLength(3);
      expect((await k.entityComment.listInboxCommentReplies(WS_ID)).map((c) => c.bodyMarkdown)).toEqual(["Visible comment"]);
      expect(await k.entityComment.listInboxCommentReplies(WS_ID, { includeSystem: true })).toHaveLength(3);

      // [P1-4] queryPropertyIndex enforces trustTier, entitySubtypes, visibility & fail-closed on non-trust tables
      const untrustedDoc = await docRepo.createDocument(
        WS_ID,
        { spaceId: SPC_A, kind: "clip", title: "Clip" },
        { trustTier: "external_clip" },
      );
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_A, { entityType: "document", entityId: pubDoc.id }, [
        { workspaceId: WS_ID, spaceId: SPC_A, entityType: "document", entityId: pubDoc.id, fieldKey: "tier", valueIndex: 0, valueText: "a", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS },
      ]);
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_A, { entityType: "document", entityId: untrustedDoc.id }, [
        { workspaceId: WS_ID, spaceId: SPC_A, entityType: "document", entityId: untrustedDoc.id, fieldKey: "tier", valueIndex: 0, valueText: "a", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS },
      ]);
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_A, { entityType: "document", entityId: sysDoc.id }, [
        { workspaceId: WS_ID, spaceId: SPC_A, entityType: "document", entityId: sysDoc.id, fieldKey: "tier", valueIndex: 0, valueText: "a", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS },
      ]);
      upsertObjectRootSync(k.db, { entityType: "project", entityId: "prj_prop", workspaceId: WS_ID, spaceId: SPC_A });
      k.db.insert(projects).values({ id: "prj_prop", workspaceId: WS_ID, spaceId: SPC_A, slug: "pp", keyPrefix: "PP", name: "PP", createdAt: TS, updatedAt: TS }).run();
      await k.entityProperty.replaceEntityProperties(WS_ID, SPC_A, { entityType: "project", entityId: "prj_prop" }, [
        { workspaceId: WS_ID, spaceId: SPC_A, entityType: "project", entityId: "prj_prop", fieldKey: "tier", valueIndex: 0, valueText: "a", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS },
      ]);

      expect((await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "document", fieldKey: "tier", scope: { allowedTrustTiers: ["owner_authored"] } })).map((r) => r.entityId)).toEqual([pubDoc.id]);
      expect((await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "document", fieldKey: "tier", scope: { entitySubtypes: ["clip"] } })).map((r) => r.entityId)).toEqual([untrustedDoc.id]);
      expect((await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "document", fieldKey: "tier", scope: { includeSystem: true } })).map((r) => r.entityId).sort()).toEqual([pubDoc.id, sysDoc.id, untrustedDoc.id].sort());
      expect(await k.entityProperty.queryPropertyIndex(WS_ID, { entityType: "project", fieldKey: "tier", scope: { allowedTrustTiers: ["owner_authored"] } })).toEqual([]);
    } finally {
      k.sqlite.close();
    }
  });

  test("[P1-7] entityCommentRepo uses fixedEntityType='entity_comment' while preserving tagAllowlist", async () => {
    const k = setupKernel();
    try {
      const docRepo = k.proseTree;
      const taggedDoc = await docRepo.createDocument(WS_ID, {
        spaceId: SPC_A,
        kind: "article",
        title: "Approved Target Doc",
        tags: ["approved"],
      });
      const untaggedDoc = await docRepo.createDocument(WS_ID, {
        spaceId: SPC_A,
        kind: "article",
        title: "Untagged Target Doc",
      });
      const approvedComment = await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: taggedDoc.id,
        bodyMarkdown: "Approved target reply",
        authorType: "human",
        authorName: "Owner",
      });
      await k.entityComment.createComment(WS_ID, {
        spaceId: SPC_A,
        targetType: "document",
        targetId: untaggedDoc.id,
        bodyMarkdown: "Untagged target reply",
        authorType: "human",
        authorName: "Owner",
      });

      const docTypeOnly = await k.entityComment.listComments(WS_ID, {
        spaceIds: [SPC_A],
        allowedEntityTypes: ["document"],
      });
      expect(docTypeOnly.comments).toEqual([]);
      expect(
        await k.entityComment.listInboxCommentReplies(WS_ID, {
          spaceIds: [SPC_A],
          allowedEntityTypes: ["document"],
        }),
      ).toEqual([]);

      const commentTypeAllowed = await k.entityComment.listComments(WS_ID, {
        spaceIds: [SPC_A],
        allowedEntityTypes: ["entity_comment"],
        tagAllowlist: ["approved"],
      });
      expect(commentTypeAllowed.comments.map((c) => c.id)).toEqual([approvedComment.id]);

      const countApproved = await k.entityComment.countInboxCommentReplies(WS_ID, {
        spaceIds: [SPC_A],
        allowedEntityTypes: ["entity_comment"],
        tagAllowlist: ["approved"],
      });
      expect(countApproved.total).toBe(1);
    } finally {
      k.sqlite.close();
    }
  });

  test("[P1-8] documentRepo inbox keyset pagination covers 500+ docs with exact SQL counts", async () => {
    const k = setupKernel();
    try {
      const docRepo = k.proseTree;
      const seededIds: string[] = [];
      await k.tx.runInTx(async () => {
        for (let i = 0; i < 510; i += 1) {
          const doc = await docRepo.createDocument(WS_ID, {
            spaceId: SPC_B,
            kind: "article",
            title: `Keyset Inbox Doc ${i}`,
          });
          seededIds.push(doc.id);
        }
      });
      const counts = await docRepo.countInboxCandidateDocuments(WS_ID, {
        inboxSpaceId: SPC_B,
        spaceIds: [SPC_B],
      });
      expect(counts.triage).toBe(510);

      const paginatedIds = new Set<string>();
      let before: { readonly updatedAt: string; readonly id: string } | undefined;
      for (let page = 0; page < 6; page += 1) {
        const rows = await docRepo.listInboxCandidateDocuments(WS_ID, {
          inboxSpaceId: SPC_B,
          spaceIds: [SPC_B],
          stream: "triage",
          before,
          limit: 120,
        });
        for (const row of rows) {
          expect(paginatedIds.has(row.id)).toBe(false);
          paginatedIds.add(row.id);
        }
        const tail = rows.at(-1);
        if (!tail || rows.length < 120) break;
        before = { updatedAt: tail.updatedAt, id: tail.id };
      }
      expect(paginatedIds.size).toBe(510);
      expect(seededIds.every((id) => paginatedIds.has(id))).toBe(true);
    } finally {
      k.sqlite.close();
    }
  });
});

describe("outline_node tag trust-tier resolution", () => {
  test("outline node tags inherit their document trust tier in listTags and listEntityTags", async () => {
    const k = setupKernel();
    try {
      for (const [docId, trustTier] of [
        ["doc_owner_outline", "owner_authored"],
        ["doc_agent_outline", "agent_authored"],
      ] as const) {
        upsertObjectRootSync(k.db, {
          entityType: "document",
          entityId: docId,
          workspaceId: k.workspaceId,
          spaceId: SPC_A,
          trustTier,
        });
        k.db
          .insert(documents)
          .values({
            id: docId,
            workspaceId: k.workspaceId,
            spaceId: SPC_A,
            kind: "outline",
            title: docId,
            slug: docId,
            contentMarkdown: "",
            contentText: "",
            trustTier,
            createdAt: TS,
            updatedAt: TS,
          })
          .run();
      }

      for (const [nodeId, docId] of [
        ["nod_owner_outline", "doc_owner_outline"],
        ["nod_agent_outline", "doc_agent_outline"],
      ] as const) {
        k.db
          .insert(outlineNodes)
          .values({
            id: nodeId,
            documentId: docId,
            orderKey: "a0",
            contentMarkdown: "node",
            contentText: "node",
            noteMarkdown: "",
            noteText: "",
            collapsed: false,
            createdAt: TS,
            updatedAt: TS,
          })
          .run();
        upsertObjectRootSync(k.db, {
          entityType: "outline_node",
          entityId: nodeId,
          workspaceId: k.workspaceId,
          spaceId: SPC_A,
        });
      }

      await k.entityTag.attachTag(
        k.workspaceId,
        SPC_A,
        { entityType: "outline_node", entityId: "nod_owner_outline" },
        "shared",
      );
      await k.entityTag.attachTag(
        k.workspaceId,
        SPC_A,
        { entityType: "outline_node", entityId: "nod_agent_outline" },
        "shared",
      );
      await k.entityTag.attachTag(
        k.workspaceId,
        SPC_A,
        { entityType: "outline_node", entityId: "nod_agent_outline" },
        "agent-only",
      );

      const unrestricted = await k.tag.listTags(k.workspaceId, ["outline_node"]);
      expect(unrestricted.map((entry) => [entry.tagKey, entry.count])).toEqual([
        ["shared", 2],
        ["agent-only", 1],
      ]);

      const ownerVisible = await k.tag.listTags(k.workspaceId, ["outline_node"], {
        allowedTrustTiers: ["owner_authored"],
      });
      expect(ownerVisible.map((entry) => [entry.tagKey, entry.count])).toEqual([["shared", 1]]);

      const agentVisible = await k.tag.listTags(k.workspaceId, ["outline_node"], {
        allowedTrustTiers: ["agent_authored"],
      });
      expect(agentVisible.map((entry) => [entry.tagKey, entry.count])).toEqual([
        ["agent-only", 1],
        ["shared", 1],
      ]);

      const ownerTags = await k.entityTag.listEntityTags(k.workspaceId, {
        entityType: "outline_node",
        allowedTrustTiers: ["owner_authored"],
      });
      expect(ownerTags.map((row) => row.entityId)).toEqual(["nod_owner_outline"]);

      const agentTags = await k.entityTag.listEntityTags(k.workspaceId, {
        entityType: "outline_node",
        allowedTrustTiers: ["agent_authored"],
      });
      expect(agentTags.map((row) => row.entityId).sort()).toEqual([
        "nod_agent_outline",
        "nod_agent_outline",
      ]);

      k.db
        .update(documents)
        .set({ trustTier: "external_clip" })
        .where(eq(documents.id, "doc_owner_outline"))
        .run();
      const afterTierChange = await k.tag.listTags(k.workspaceId, ["outline_node"], {
        allowedTrustTiers: ["owner_authored"],
      });
      expect(afterTierChange).toEqual([]);
    } finally {
      k.sqlite.close();
    }
  });

  test("SqliteTagRepo excludes system_hidden outline_node tags symmetrically with system_hidden documents", async () => {
    const k = setupKernel();
    try {
      const seedOutlineNode = (docId: string, nodeId: string, spaceId: typeof SPC_A, visibility: "user" | "system_hidden") => {
        upsertObjectRootSync(k.db, { entityType: "document", entityId: docId, workspaceId: k.workspaceId, spaceId });
        k.db.insert(documents).values({ id: docId, workspaceId: k.workspaceId, spaceId, kind: "outline", title: docId, slug: docId, contentMarkdown: "", contentText: "", visibility, createdAt: TS, updatedAt: TS }).run();
        upsertObjectRootSync(k.db, { entityType: "outline_node", entityId: nodeId, workspaceId: k.workspaceId, spaceId });
        k.db.insert(outlineNodes).values({ id: nodeId, documentId: docId, orderKey: "a0", contentMarkdown: nodeId, contentText: nodeId, noteMarkdown: "", noteText: "", collapsed: false, createdAt: TS, updatedAt: TS }).run();
      };
      seedOutlineNode("doc_vis_user_outline", "nod_vis_user", SPC_A, "user");
      seedOutlineNode("doc_vis_sys_outline", "nod_vis_sys", SPC_B, "system_hidden");

      await k.entityTag.attachTag(k.workspaceId, SPC_A, { entityType: "outline_node", entityId: "nod_vis_user" }, "shared-vis");
      await k.entityTag.attachTag(k.workspaceId, SPC_B, { entityType: "outline_node", entityId: "nod_vis_sys" }, "shared-vis");
      await k.entityTag.attachTag(k.workspaceId, SPC_B, { entityType: "outline_node", entityId: "nod_vis_sys" }, "sys-outline-only");

      // 1) listTags excludes system_hidden outline_node by default and includes it with includeSystem: true
      expect((await k.tag.listTags(k.workspaceId, ["outline_node"])).map((e) => [e.tagKey, e.count])).toEqual([["shared-vis", 1]]);
      expect((await k.tag.listTags(k.workspaceId, ["outline_node"], { includeSystem: true })).map((e) => [e.tagKey, e.count])).toEqual([
        ["shared-vis", 2],
        ["sys-outline-only", 1],
      ]);

      // 2) countOutOfScopeTaggedEntities ignores system_hidden outline_node outside SPC_A
      expect(await k.tag.countOutOfScopeTaggedEntities(k.workspaceId, "shared-vis", ["*"], { spaceIds: [SPC_A] })).toBe(0);

      // 3) renameOrMergeTag returned count excludes system_hidden outline_node
      const renamed = await k.tag.renameOrMergeTag(k.workspaceId, "shared-vis", "shared-vis-v2");
      expect(renamed.tag.count).toBe(1);
    } finally {
      k.sqlite.close();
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

interface KernelPragmas {
  readonly journalMode: string;
  readonly foreignKeys: number;
  readonly tempStore: number;
  readonly cacheSize: number;
}

function readSqlitePragmas(sqlite: Database): KernelPragmas {
  const read = <T>(pragma: string): T | null => sqlite.query<T, []>(`PRAGMA ${pragma};`).get();
  return {
    journalMode: String(read<{ journal_mode: string }>("journal_mode")?.journal_mode ?? "").toLowerCase(),
    foreignKeys: Number(read<{ foreign_keys: number }>("foreign_keys")?.foreign_keys ?? -1),
    tempStore: Number(read<{ temp_store: number }>("temp_store")?.temp_store ?? -1),
    cacheSize: Number(read<{ cache_size: number }>("cache_size")?.cache_size ?? 0),
  };
}

interface SpaceSeed {
  readonly id: SpaceId;
  readonly slug: string;
  readonly sortOrder: number;
}

function insertKernelWorkspace(kernel: InkadeDbKernel, spacesToSeed: readonly SpaceSeed[] = []): void {
  kernel.db
    .insert(workspaces)
    .values({ id: WS_ID, slug: "kernel", name: "Kernel", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS })
    .run();
  if (spacesToSeed.length > 0) {
    kernel.db
      .insert(spaces)
      .values(
        spacesToSeed.map((space) => ({
          id: space.id,
          workspaceId: WS_ID,
          parentId: null,
          slug: space.slug,
          name: space.slug,
          sortOrder: space.sortOrder,
          createdAt: TS,
          updatedAt: TS,
        })),
      )
      .run();
  }
  kernel.db
    .insert(workflowStates)
    .values({ id: "wst_todo", workspaceId: WS_ID, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS })
    .run();
}

interface CountingKernel {
  readonly kernel: InkadeDbKernel;
  readonly statements: () => number;
  readonly resetStatements: () => void;
  close(): void;
}

/** Wraps `sqlite.query` and `db.select` so a test can bound the SQL statement count. */
function createCountingKernel(): CountingKernel {
  const bundle = createSqliteDatabase(":memory:");
  
  let statements = 0;
  const sqlite = new Proxy(bundle.sqlite, {
    get(target, prop) {
      if (prop === "query") {
        return (...args: Parameters<Database["query"]>) => {
          statements += 1;
          return target.query(...args);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...fnArgs: unknown[]) => unknown).bind(target) : value;
    },
  });
  const db = new Proxy(bundle.db, {
    get(target, prop) {
      if (prop === "select") {
        return (...args: Parameters<typeof target.select>) => {
          statements += 1;
          return target.select(...args);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...fnArgs: unknown[]) => unknown).bind(target) : value;
    },
  });
  return {
    kernel: createInkadeDbKernel(sqlite, db),
    statements: () => statements,
    resetStatements: () => { statements = 0; },
    close: () => bundle.sqlite.close(),
  };
}

function seedBatchDocument(kernel: InkadeDbKernel, id: string, tags: readonly string[]): void {
  upsertObjectRootSync(kernel.db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
  kernel.db
    .insert(documents)
    .values({
      id,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "article",
      title: `Batch ${id}`,
      slug: id,
      contentMarkdown: "",
      contentText: "",
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  for (const tag of tags) {
    kernel.db
      .insert(entityTags)
      .values({
        id: `etg_${id}_${tag}`,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        entityType: "document",
        entityId: id,
        tagKey: tag,
        createdAt: TS,
      })
      .run();
  }
}

function seedBatchOutlineNode(kernel: InkadeDbKernel, id: string, documentId: string): void {
  upsertObjectRootSync(kernel.db, { entityType: "outline_node", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
  kernel.db
    .insert(outlineNodes)
    .values({ id, documentId, orderKey: "a0", contentMarkdown: `Node ${id}`, contentText: `Node ${id}`, createdAt: TS, updatedAt: TS })
    .run();
}

function seedBatchTask(kernel: InkadeDbKernel, id: string): void {
  upsertObjectRootSync(kernel.db, { entityType: "task", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
  kernel.db
    .insert(tasks)
    .values({ id, workspaceId: WS_ID, spaceId: SPC_A, orderKey: "a0", title: `Task ${id}`, statusId: "wst_todo", createdAt: TS, updatedAt: TS })
    .run();
}

function seedBatchProject(kernel: InkadeDbKernel, id: string, tag: string): void {
  upsertObjectRootSync(kernel.db, { entityType: "project", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
  kernel.db
    .insert(projects)
    .values({ id, workspaceId: WS_ID, spaceId: SPC_A, slug: id, keyPrefix: id.toUpperCase(), name: `Project ${id}`, createdAt: TS, updatedAt: TS })
    .run();
  kernel.db
    .insert(entityTags)
    .values({
      id: `etg_${id}_${tag}`,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      entityType: "project",
      entityId: id,
      tagKey: tag,
      createdAt: TS,
    })
    .run();
}

describe("InkadeDbKernel Wave 1 contracts", () => {
  test("createSqliteDatabase applies WAL, foreign keys, memory temp store and bounded page cache", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-kernel-pragma-"));
    try {
      const fileBundle = createSqliteDatabase(join(dir, "pragma.db"));
      
      try {
        expect(readSqlitePragmas(fileBundle.sqlite)).toEqual({
          journalMode: "wal",
          foreignKeys: 1,
          tempStore: 2,
          cacheSize: -16000,
        });
      } finally {
        fileBundle.sqlite.close();
      }

      const memoryBundle = createSqliteDatabase(":memory:");

      
      try {
        const memoryPragmas = readSqlitePragmas(memoryBundle.sqlite);
        expect(memoryPragmas.tempStore).toBe(2);
        expect(memoryPragmas.cacheSize).toBe(-8000);
      } finally {
        memoryBundle.sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("two kernels in one process keep space caches and transaction metrics isolated", async () => {
    const firstBundle = createSqliteDatabase(":memory:");
    
    const secondBundle = createSqliteDatabase(":memory:");
    
    const firstMetrics: TxObservabilityMetrics[] = [];
    const secondMetrics: TxObservabilityMetrics[] = [];
    const firstKernel = createInkadeDbKernel(firstBundle.sqlite, firstBundle.db, {
      slowThresholdMs: 60_000,
      onMetrics: (metrics) => firstMetrics.push(metrics),
    });
    const secondKernel = createInkadeDbKernel(secondBundle.sqlite, secondBundle.db, {
      slowThresholdMs: 60_000,
      onMetrics: (metrics) => secondMetrics.push(metrics),
    });
    try {
      insertKernelWorkspace(firstKernel, [
        { id: SPC_A, slug: "alpha", sortOrder: 0 },
        { id: SPC_B, slug: "beta", sortOrder: 1 },
      ]);
      insertKernelWorkspace(secondKernel, [{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);

      const firstSpaces = await firstKernel.getCachedWorkspaceSpaces(WS_ID);
      const secondSpaces = await secondKernel.getCachedWorkspaceSpaces(WS_ID);
      expect(firstSpaces.map((space) => space.id)).toEqual([SPC_A, SPC_B]);
      expect(secondSpaces.map((space) => space.id)).toEqual([SPC_A]);
      expect(await firstKernel.getCachedWorkspaceSpaces(WS_ID)).toBe(firstSpaces);

      await secondKernel.workspaceAuth.createSpace(WS_ID, { name: "Gamma", slug: "gamma" });
      expect(await firstKernel.getCachedWorkspaceSpaces(WS_ID)).toBe(firstSpaces);
      expect((await secondKernel.getCachedWorkspaceSpaces(WS_ID)).map((space) => space.slug)).toEqual([
        "alpha",
        "gamma",
      ]);

      firstMetrics.length = 0;
      secondMetrics.length = 0;
      await firstKernel.withCommandLabel("kernel.first", () => firstKernel.runAtomic(() => 1));
      await secondKernel.withCommandLabel("kernel.second", () => secondKernel.runAtomic(() => 2));
      expect(firstMetrics.map((metrics) => metrics.commandLabel)).toEqual(["kernel.first"]);
      expect(secondMetrics.map((metrics) => metrics.commandLabel)).toEqual(["kernel.second"]);
    } finally {
      firstBundle.sqlite.close();
      secondBundle.sqlite.close();
    }
  });

  test("getCachedWorkspaceSpaces caches per workspace and invalidates on every space mutation", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const kernel = createInkadeDbKernel(sqlite, db);
    try {
      insertKernelWorkspace(kernel);
      const empty = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(empty).toEqual([]);
      expect(await kernel.getCachedWorkspaceSpaces(WS_ID)).toBe(empty);

      const created = await kernel.workspaceAuth.createSpace(WS_ID, { name: "Alpha", slug: "alpha" });
      const afterCreate = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(afterCreate).not.toBe(empty);
      expect(afterCreate.map((space) => space.id)).toEqual([created.id]);

      await kernel.workspaceAuth.updateSpace(WS_ID, created.id, { name: "Alpha Renamed" });
      const afterUpdate = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(afterUpdate).not.toBe(afterCreate);
      expect(afterUpdate[0]?.name).toBe("Alpha Renamed");

      await kernel.workspaceAuth.archiveSpace(WS_ID, created.id);
      const afterArchive = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(afterArchive).not.toBe(afterUpdate);
      expect(afterArchive[0]?.archivedAt).not.toBeNull();
      expect(afterUpdate[0]?.archivedAt).toBeNull();

      expect(await kernel.workspaceAuth.deleteSpaceIfEmpty(WS_ID, created.id)).toBe(true);
      expect(await kernel.getCachedWorkspaceSpaces(WS_ID)).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  test("slow write transactions report queuedMs, txDurationMs, outcome and the active command label", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const metrics: TxObservabilityMetrics[] = [];
    const slowMetrics: TxObservabilityMetrics[] = [];
    const kernel = createInkadeDbKernel(sqlite, db, {
      slowThresholdMs: 0,
      onMetrics: (emitted) => metrics.push(emitted),
      onSlowTx: (emitted) => slowMetrics.push(emitted),
    });
    try {
      const value = await kernel.withCommandLabel("test.cmd", () => kernel.withTx(() => Promise.resolve(42)));
      expect(value).toBe(42);
      expect(metrics).toHaveLength(1);
      const emitted = metrics[0];
      expect(emitted?.outcome).toBe("committed");
      expect(emitted?.commandLabel).toBe("test.cmd");
      expect(emitted?.depth).toBe(0);
      expect(emitted?.queuedMs).toBeGreaterThanOrEqual(0);
      expect(emitted?.txDurationMs).toBeGreaterThanOrEqual(0);
      expect(slowMetrics.map((entry) => entry.commandLabel)).toEqual(["test.cmd"]);

      const rollbackMetric = await kernel.withCommandLabel("test.rollback", () =>
        kernel
          .withTx(() => Promise.reject(new Error("rollback for metrics")))
          .catch((error: unknown) => error),
      );
      expect(rollbackMetric).toBeInstanceOf(Error);
      expect(metrics.map((entry) => entry.outcome)).toEqual(["committed", "rolled_back"]);
      expect(metrics[1]?.commandLabel).toBe("test.rollback");
    } finally {
      sqlite.close();
    }
  });

  test("nested savepoint failures roll back only the inner scope when caught, and everything when uncaught", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const kernel = createInkadeDbKernel(sqlite, db);
    try {
      insertKernelWorkspace(kernel, [{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);
      const titlesOf = async (): Promise<string[]> =>
        (await kernel.proseTree.listDocumentSummaries(WS_ID, { limit: null }))
          .map((document) => document.title)
          .sort();

      await kernel.withTx(async () => {
        await kernel.proseTree.createDocument(WS_ID, { spaceId: SPC_A, kind: "article", title: "Outer before" });
        const innerError = await kernel
          .withTx(async () => {
            await kernel.proseTree.createDocument(WS_ID, { spaceId: SPC_A, kind: "article", title: "Inner rolled back" });
            throw new Error("inner savepoint failure");
          })
          .catch((error: unknown) => error);
        expect(innerError).toBeInstanceOf(Error);
        await kernel.proseTree.createDocument(WS_ID, { spaceId: SPC_A, kind: "article", title: "Outer after" });
      });
      expect(await titlesOf()).toEqual(["Outer after", "Outer before"]);

      const outerError = await kernel
        .withTx(async () => {
          await kernel.proseTree.createDocument(WS_ID, { spaceId: SPC_A, kind: "article", title: "Doomed outer" });
          throw new Error("outer failure");
        })
        .catch((error: unknown) => error);
      expect(outerError).toBeInstanceOf(Error);
      expect(await titlesOf()).toEqual(["Outer after", "Outer before"]);
    } finally {
      sqlite.close();
    }
  });

  test("kernel.object.batchLoadEntityTargets stays bounded, chunks over 500 ids, inherits parent trash and batches project tags", async () => {
    const mixed = createCountingKernel();
    try {
      insertKernelWorkspace(mixed.kernel, [{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);
      const refs: EntityRef[] = [];
      mixed.kernel.runSyncAtomic(() => {
        for (let index = 0; index < 125; index += 1) {
          seedBatchDocument(mixed.kernel, `doc_batch_${index}`, index % 2 === 0 ? ["alpha"] : ["beta"]);
          refs.push({ entityType: "document", entityId: `doc_batch_${index}` });
          seedBatchOutlineNode(mixed.kernel, `nod_batch_${index}`, `doc_batch_${index}`);
          refs.push({ entityType: "outline_node", entityId: `nod_batch_${index}` });
          seedBatchTask(mixed.kernel, `tsk_batch_${index}`);
          refs.push({ entityType: "task", entityId: `tsk_batch_${index}` });
          seedBatchProject(mixed.kernel, `prj_batch_${index}`, "project-tag");
          refs.push({ entityType: "project", entityId: `prj_batch_${index}` });
        }
      });
      expect(refs).toHaveLength(500);
      mixed.resetStatements();

      const loaded = await mixed.kernel.object.batchLoadEntityTargets(WS_ID, [
        ...refs,
        ...refs.slice(0, 50),
        { entityType: "document", entityId: "doc_missing" },
      ]);
      expect(loaded.size).toBe(500);
      expect(mixed.statements()).toBeLessThanOrEqual(6);

      const documentTarget = loaded.get("document:doc_batch_0");
      expect(documentTarget?.scopeEntityType).toBe("document");
      expect(documentTarget?.tags).toEqual(["alpha"]);
      const projectTarget = loaded.get("project:prj_batch_0");
      expect(projectTarget?.tags).toEqual(["project-tag"]);
      expect(projectTarget?.trashed).toBe(false);

      await mixed.kernel.proseTree.trashDocument(WS_ID, asDocumentId("doc_batch_1"));
      const trashed = await mixed.kernel.object.batchLoadEntityTargets(WS_ID, [
        { entityType: "document", entityId: "doc_batch_1" },
        { entityType: "outline_node", entityId: "nod_batch_1" },
      ]);
      expect(trashed.get("document:doc_batch_1")?.trashed).toBe(true);
      expect(trashed.get("outline_node:nod_batch_1")?.trashed).toBe(true);
      expect(trashed.get("outline_node:nod_batch_1")?.spaceId).toBe(SPC_A);
    } finally {
      mixed.close();
    }

    const chunked = createCountingKernel();
    try {
      insertKernelWorkspace(chunked.kernel, [{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);
      const chunkRefs: EntityRef[] = [];
      chunked.kernel.runSyncAtomic(() => {
        for (let index = 0; index < 501; index += 1) {
          seedBatchDocument(chunked.kernel, `doc_chunk_${index}`, ["chunked"]);
          chunkRefs.push({ entityType: "document", entityId: `doc_chunk_${index}` });
        }
      });
      chunked.resetStatements();
      const chunkedLoaded = await chunked.kernel.object.batchLoadEntityTargets(WS_ID, chunkRefs);
      expect(chunkedLoaded.size).toBe(501);
      expect(chunked.statements()).toBeGreaterThan(1);
      expect(chunked.statements()).toBeLessThanOrEqual(6);
      expect(chunkedLoaded.get("document:doc_chunk_500")?.tags).toEqual(["chunked"]);
    } finally {
      chunked.close();
    }
  });
});

describe("SqliteTransactionRunner post-commit hooks", () => {
  function openHookKernel(spacesToSeed: readonly SpaceSeed[] = []): {
    readonly kernel: InkadeDbKernel;
    readonly sqlite: Database;
  } {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const kernel = createInkadeDbKernel(sqlite, db);
    insertKernelWorkspace(kernel, spacesToSeed);
    return { kernel, sqlite };
  }

  /**
   * `withTx` / `runInTx` take a promise-returning callback. Hook bodies are synchronous, so this
   * adapter keeps them out of `async` without an `await` while still surfacing sync throws as a
   * rejected transaction.
   */
  function txRun<T>(fn: () => T): () => Promise<T> {
    return () => Promise.resolve(fn());
  }

  test("isInTransaction reports top-level transactions, savepoints and idle contexts", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      expect(kernel.tx.isInTransaction()).toBe(false);
      await kernel.withTx(async () => {
        expect(kernel.tx.isInTransaction()).toBe(true);
        await kernel.withTx(txRun(() => {
          expect(kernel.tx.isInTransaction()).toBe(true);
        }));
        expect(kernel.tx.isInTransaction()).toBe(true);
      });
      expect(kernel.tx.isInTransaction()).toBe(false);

      expect(kernel.runSyncAtomic(() => kernel.tx.isInTransaction())).toBe(true);
      expect(kernel.tx.isInTransaction()).toBe(false);
      expect(await kernel.runAtomic(() => kernel.tx.isInTransaction())).toBe(true);
      expect(kernel.tx.isInTransaction()).toBe(false);

      await kernel
        .withTx(txRun(() => {
          expect(kernel.tx.isInTransaction()).toBe(true);
          throw new Error("isInTransaction rollback");
        }))
        .catch((error: unknown) => {
          expect(error).toBeInstanceOf(Error);
        });
      expect(kernel.tx.isInTransaction()).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  test("onAfterCommit fires on commit and immediately outside a transaction, onAfterRollback only on rollback", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      const events: string[] = [];
      expect(() =>
        kernel.tx.onAfterCommit(() => {
          throw new Error("immediate hook boom");
        }),
      ).not.toThrow();
      kernel.tx.onAfterCommit(() => events.push("immediate"));
      kernel.tx.onAfterRollback(() => events.push("outside-rollback"));
      expect(events).toEqual(["immediate"]);

      await kernel.withTx(txRun(() => {
        kernel.tx.onAfterCommit(() => events.push("commit"));
        kernel.tx.onAfterRollback(() => events.push("rollback"));
        events.push("body");
      }));
      expect(events).toEqual(["immediate", "body", "commit"]);

      const rollbackError = await kernel
        .withTx(txRun(() => {
          kernel.tx.onAfterCommit(() => events.push("discarded"));
          kernel.tx.onAfterRollback(() => events.push("rolled-back"));
          throw new Error("hook rollback");
        }))
        .catch((error: unknown) => error);
      expect(rollbackError).toBeInstanceOf(Error);
      expect(events).toEqual(["immediate", "body", "commit", "rolled-back"]);
    } finally {
      sqlite.close();
    }
  });

  test("throwing hooks never mask the transaction value or the original rollback error", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      const events: string[] = [];
      const committed = await kernel.withTx(txRun(() => {
        kernel.tx.onAfterCommit(() => {
          throw new Error("commit hook boom");
        });
        kernel.tx.onAfterCommit(() => events.push("after-throwing-commit-hook"));
        return 7;
      }));
      expect(committed).toBe(7);
      expect(events).toEqual(["after-throwing-commit-hook"]);

      const originalError = new Error("body failure");
      const rolledBack = await kernel
        .withTx(txRun(() => {
          kernel.tx.onAfterRollback(() => {
            throw new Error("rollback hook boom");
          });
          kernel.tx.onAfterRollback(() => events.push("after-throwing-rollback-hook"));
          throw originalError;
        }))
        .catch((error: unknown) => error);
      expect(rolledBack).toBe(originalError);
      expect(events).toEqual(["after-throwing-commit-hook", "after-throwing-rollback-hook"]);
    } finally {
      sqlite.close();
    }
  });

  test("nested savepoint hooks merge on release and settle with the outermost transaction", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      const events: string[] = [];
      await kernel.withTx(async () => {
        kernel.tx.onAfterCommit(() => events.push("outer-commit"));
        kernel.tx.onAfterRollback(() => events.push("outer-rollback"));
        await kernel.withTx(txRun(() => {
          kernel.tx.onAfterCommit(() => events.push("inner-commit"));
          kernel.tx.onAfterRollback(() => events.push("inner-rollback"));
        }));
        expect(events).toEqual([]);
      });
      expect(events).toEqual(["outer-commit", "inner-commit"]);

      events.length = 0;
      await kernel.withTx(async () => {
        kernel.tx.onAfterCommit(() => events.push("outer-commit"));
        await kernel
          .withTx(txRun(() => {
            kernel.tx.onAfterCommit(() => events.push("discarded-inner-commit"));
            kernel.tx.onAfterRollback(() => events.push("inner-rollback"));
            throw new Error("inner savepoint boom");
          }))
          .catch((error: unknown) => {
            expect(error).toBeInstanceOf(Error);
          });
        expect(events).toEqual(["inner-rollback"]);
      });
      expect(events).toEqual(["inner-rollback", "outer-commit"]);

      events.length = 0;
      const outerError = await kernel
        .withTx(async () => {
          await kernel.withTx(txRun(() => {
            kernel.tx.onAfterCommit(() => events.push("inner-commit"));
            kernel.tx.onAfterRollback(() => events.push("inner-rollback"));
          }));
          kernel.tx.onAfterRollback(() => events.push("outer-rollback"));
          throw new Error("outer boom");
        })
        .catch((error: unknown) => error);
      expect(outerError).toBeInstanceOf(Error);
      expect(events).toEqual(["inner-rollback", "outer-rollback"]);

      events.length = 0;
      await kernel
        .withTx(async () => {
          await kernel.runAtomic(() => {
            kernel.tx.onAfterCommit(() => events.push("sync-savepoint-commit"));
          });
          kernel.runSyncAtomic(() => {
            kernel.tx.onAfterRollback(() => events.push("sync-savepoint-rollback"));
          });
          expect(events).toEqual([]);
          throw new Error("outer boom after sync savepoints");
        })
        .catch((error: unknown) => {
          expect(error).toBeInstanceOf(Error);
        });
      expect(events).toEqual(["sync-savepoint-rollback"]);
    } finally {
      sqlite.close();
    }
  });

  test("runInTx, runAtomic and runSyncAtomic entrypoints all settle their hooks", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      const events: string[] = [];
      await kernel.tx.runInTx(txRun(() => {
        kernel.tx.onAfterCommit(() => events.push("runInTx"));
      }));
      await kernel.runAtomic(() => {
        kernel.tx.onAfterCommit(() => events.push("runAtomic"));
      });
      kernel.runSyncAtomic(() => {
        kernel.tx.onAfterCommit(() => events.push("runSyncAtomic"));
        kernel.tx.onAfterRollback(() => events.push("never"));
      });
      expect(events).toEqual(["runInTx", "runAtomic", "runSyncAtomic"]);

      events.length = 0;
      const syncError = (() => {
        try {
          kernel.runSyncAtomic(() => {
            kernel.tx.onAfterCommit(() => events.push("discarded"));
            kernel.tx.onAfterRollback(() => events.push("runSyncAtomic-rollback"));
            throw new Error("sync boom");
          });
          return null;
        } catch (error) {
          return error;
        }
      })();
      expect(syncError).toBeInstanceOf(Error);
      expect(events).toEqual(["runSyncAtomic-rollback"]);

      events.length = 0;
      const atomicError = await kernel
        .runAtomic(() => {
          kernel.tx.onAfterRollback(() => events.push("runAtomic-rollback"));
          throw new Error("atomic boom");
        })
        .catch((error: unknown) => error);
      expect(atomicError).toBeInstanceOf(Error);
      expect(events).toEqual(["runAtomic-rollback"]);
    } finally {
      sqlite.close();
    }
  });

  test("space mutations never cache uncommitted trees and stay visible after commit", async () => {
    const { kernel, sqlite } = openHookKernel();
    try {
      const warm = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(warm).toEqual([]);
      expect(await kernel.getCachedWorkspaceSpaces(WS_ID)).toBe(warm);

      const rollbackError = await kernel
        .withTx(async () => {
          await kernel.workspaceAuth.createSpace(WS_ID, { name: "Dirty", slug: "dirty" });
          const insideFirst = await kernel.getCachedWorkspaceSpaces(WS_ID);
          const insideSecond = await kernel.getCachedWorkspaceSpaces(WS_ID);
          expect(insideFirst.map((space) => space.slug)).toEqual(["dirty"]);
          expect(insideSecond).not.toBe(insideFirst);
          throw new Error("space rollback");
        })
        .catch((error: unknown) => error);
      expect(rollbackError).toBeInstanceOf(Error);
      expect(await kernel.getCachedWorkspaceSpaces(WS_ID)).toEqual([]);

      await kernel.withTx(async () => {
        await kernel.workspaceAuth.createSpace(WS_ID, { name: "Gamma", slug: "gamma" });
      });
      const afterCommit = await kernel.getCachedWorkspaceSpaces(WS_ID);
      expect(afterCommit.map((space) => space.slug)).toEqual(["gamma"]);
      expect(await kernel.getCachedWorkspaceSpaces(WS_ID)).toBe(afterCommit);
    } finally {
      sqlite.close();
    }
  });

  test("proseTree.restoreDocumentCreatedAt rewrites created_at transactionally and rejects unknown documents", async () => {
    const { kernel, sqlite } = openHookKernel([{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);
    try {
      const created = await kernel.proseTree.createDocument(WS_ID, {
        spaceId: SPC_A,
        kind: "article",
        title: "Imported doc",
      });
      const importedAt = "2024-03-04T05:06:07.000Z";
      await kernel.proseTree.restoreDocumentCreatedAt(WS_ID, created.id, importedAt);
      expect((await kernel.proseTree.getDocumentById(WS_ID, created.id))?.createdAt).toBe(importedAt);
      const raw = kernel.sqlite
        .query<{ createdAt: string }, [string]>("SELECT created_at AS createdAt FROM documents WHERE id = ?")
        .get(created.id);
      expect(raw?.createdAt).toBe(importedAt);

      const rollbackError = await kernel
        .withTx(async () => {
          await kernel.proseTree.restoreDocumentCreatedAt(
            WS_ID,
            created.id,
            "2020-01-01T00:00:00.000Z",
          );
          throw new Error("restore rollback");
        })
        .catch((error: unknown) => error);
      expect(rollbackError).toBeInstanceOf(Error);
      expect((await kernel.proseTree.getDocumentById(WS_ID, created.id))?.createdAt).toBe(importedAt);

      const missing = await kernel.proseTree
        .restoreDocumentCreatedAt(WS_ID, asDocumentId("doc_imported_missing"), importedAt)
        .catch((error: unknown) => error);
      expect(missing).toBeInstanceOf(InkadeError);
      if (!(missing instanceof InkadeError)) throw new Error("expected InkadeError");
      expect(missing.code).toBe("NOT_FOUND");
      expect(missing.message).toBe('Imported document "doc_imported_missing" was not found');
    } finally {
      sqlite.close();
    }
  });

  test("proseTree.restoreDocumentUpdatedAt validates ISO timestamps and mirrors documents/objects rows", async () => {
    const { kernel, sqlite } = openHookKernel([{ id: SPC_A, slug: "alpha", sortOrder: 0 }]);
    try {
      const created = await kernel.proseTree.createDocument(WS_ID, {
        spaceId: SPC_A,
        kind: "article",
        title: "Imported updated doc",
      });
      const importedAt = "2024-03-04T05:06:07.000Z";
      await kernel.proseTree.restoreDocumentUpdatedAt(WS_ID, created.id, importedAt);
      expect((await kernel.proseTree.getDocumentById(WS_ID, created.id))?.updatedAt).toBe(importedAt);
      const docRow = kernel.sqlite
        .query<{ updatedAt: string }, [string]>("SELECT updated_at AS updatedAt FROM documents WHERE id = ?")
        .get(created.id);
      const objectRow = kernel.sqlite
        .query<{ updatedAt: string }, [string]>("SELECT updated_at AS updatedAt FROM objects WHERE id = ?")
        .get(created.id);
      expect(docRow?.updatedAt).toBe(importedAt);
      expect(objectRow?.updatedAt).toBe(importedAt);

      const invalid = await Promise.resolve()
        .then(() => kernel.proseTree.restoreDocumentUpdatedAt(WS_ID, created.id, "yesterday"))
        .catch((error: unknown) => error);
      expect(invalid).toBeInstanceOf(InkadeError);
      if (!(invalid instanceof InkadeError)) throw new Error("expected InkadeError");
      expect(invalid.code).toBe("VALIDATION_ERROR");

      const missing = await kernel.proseTree
        .restoreDocumentUpdatedAt(WS_ID, asDocumentId("doc_imported_missing"), importedAt)
        .catch((error: unknown) => error);
      expect(missing).toBeInstanceOf(InkadeError);
      if (!(missing instanceof InkadeError)) throw new Error("expected InkadeError");
      expect(missing.code).toBe("NOT_FOUND");
    } finally {
      sqlite.close();
    }
  });

  test("no test triggers: full production chain seeds object roots and keeps foreign_key_check clean", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const space = await ctx.kernel.workspaceAuth.createSpace(workspaceId, {
        name: "Trigger-free", slug: "trigger-free",
      });
      const document = await seedTestDocument(ctx, { spaceId: asSpaceId(space.id) });
      await seedTestOutlineNode(ctx, document.id);
      const task = await ctx.kernel.work.createTask(workspaceId, {
        spaceId: asSpaceId(space.id), title: "Trigger-free task",
      });
      const project = await ctx.kernel.work.createProject(workspaceId, {
        spaceId: asSpaceId(space.id), slug: "trigger-free-project", keyPrefix: "TFP",
        name: "Trigger-free project", summary: "", color: "indigo", status: "in_progress", sortOrder: 0,
      });
      const roots = ctx.sqlite
        .query<{ type_id: string }, [string]>("SELECT type_id FROM objects WHERE workspace_id = ?")
        .all(workspaceId)
        .map((row) => row.type_id);
      for (const typeId of ["space", "document", "outline_node", "task", "project"]) {
        expect(roots).toContain(typeId);
      }
      for (const id of [document.id, task.id, project.id]) {
        const row = ctx.sqlite.query<{ type_id: string }, [string]>("SELECT type_id FROM objects WHERE id = ?").get(id);
        expect(row).toBeDefined();
      }
      expect(ctx.sqlite.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
      const builtInTypes = ctx.sqlite
        .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM object_types WHERE workspace_id = ?")
        .get(workspaceId);
      expect(builtInTypes?.count).toBe(CORE_ENTITY_TYPES.values.length);
    });
  });

});
