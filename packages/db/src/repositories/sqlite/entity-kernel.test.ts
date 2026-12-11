import { describe, expect, test } from "bun:test";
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
  extractEntityPropertyIndexRows,
  InkadeError,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import {
  agentBriefingJobs,
  apiTokens,
  contextPacks,
  documents,
  ingestWebhooks,
  outlineNodes,
  projects,
  savedViews,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import { createSqliteEntityLinkRepo } from "./entity-link.repo.ts";
import { createSqliteEntityPropertyRepo } from "./entity-property.repo.ts";
import { createSqliteEntityRootRepo, registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteIdempotencyRepo } from "./idempotency.repo.ts";
import { createSqliteOutlineRepo } from "./outline.repo.ts";
import { createSqliteRagIndexRepo } from "./rag-index.repo.ts";
import { createSqliteSearchFtsRepo } from "./search-fts.repo.ts";
import { createSqliteTagRepo } from "./tag.repo.ts";
import { createSqliteTokenRuleRepo } from "./token-rule.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { createSqliteWakeRepo } from "./wake.repo.ts";

const TS = "2026-12-10T10:00:00.000Z";
const WS_ID = asWorkspaceId("ws_kernel");
const SPC_A = asSpaceId("spc_alpha");
const SPC_B = asSpaceId("spc_beta");

function setupKernel() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  db.insert(workspaces).values({ id: WS_ID, slug: "kernel", name: "Kernel", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_A, workspaceId: WS_ID, parentId: null, slug: "alpha", name: "Alpha", createdAt: TS, updatedAt: TS },
    { id: SPC_B, workspaceId: WS_ID, parentId: SPC_A, slug: "beta", name: "Beta", createdAt: TS, updatedAt: TS },
  ]).run();
  db.insert(workflowStates).values({ id: "wst_todo", workspaceId: WS_ID, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS }).run();
  return {
    sqlite,
    db,
    tx,
    entityRoot: createSqliteEntityRootRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    entityLink: createSqliteEntityLinkRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
    entityComment: createSqliteEntityCommentRepo(ctx),
    entityProperty: createSqliteEntityPropertyRepo(ctx),
    searchFts: createSqliteSearchFtsRepo(ctx),
    ragIndex: createSqliteRagIndexRepo(ctx),
    tag: createSqliteTagRepo(ctx),
    attachment: createSqliteAttachmentRepo(ctx),
    wake: createSqliteWakeRepo(ctx),
    tokenRule: createSqliteTokenRuleRepo(ctx),
    idempotency: createSqliteIdempotencyRepo(ctx),
  };
}

function seedDoc(k: ReturnType<typeof setupKernel>, id: string, spaceId: SpaceId, title: string, slug: string, contentMarkdown = "", props: Record<string, unknown> | null = null) {
  k.db.insert(documents).values({
    id,
    workspaceId: WS_ID,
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
  registerEntityRootSync(k.db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId });
}

describe("Entity Kernel V2 repositories", () => {
  test("EntityTagRepo & EntityAttachmentRepo manage cross-entity bindings with fail-closed entity_roots checks", async () => {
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
      registerEntityRootSync(k.db, { entityType: "project", entityId: "prj_alpha", workspaceId: WS_ID, spaceId: SPC_B });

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
      registerEntityRootSync(k.db, { entityType: "task", entityId: "tsk_prop", workspaceId: WS_ID, spaceId: SPC_B });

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
      k.db.insert(projects).values({ id: "prj_s", workspaceId: WS_ID, spaceId: SPC_A, slug: "proj-s", keyPrefix: "PRS", name: "Search Project", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(k.db, { entityType: "project", entityId: "prj_s", workspaceId: WS_ID, spaceId: SPC_A });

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

      // TagRepo.renameOrMergeTag across ALL_TAG_REFERENCE_SITES
      k.db.insert(outlineNodes).values({ id: "nod_tag", documentId: "doc_s1", orderKey: "a0", contentMarkdown: "Node #old-tag", noteMarkdown: "Note #old-tag", createdAt: TS, updatedAt: TS }).run();
      k.db.insert(tasks).values({ id: "tsk_tag", workspaceId: WS_ID, spaceId: SPC_A, orderKey: "a0", title: "Tagged Task", descriptionMarkdown: "Task #old-tag", statusId: "wst_todo", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(k.db, { entityType: "task", entityId: "tsk_tag", workspaceId: WS_ID, spaceId: SPC_A });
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
        sourcePayload: { kind: "inkade.wake.v2", wakeId: asWakeEventId("wke_placeholder"), reason: "task_delegated", senderKind: "owner", senderName: "Owner", target: { entityType: "task", entityId: "tsk_tag" }, targetTitle: "Tagged Task", hop: 1, summary: "Run task", createdAt: TS },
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
      const ctx: SqliteRepoContext = { sqlite: k.sqlite, db: k.db, tx: new SqliteTransactionRunner(k.sqlite) };
      const docRepo = createSqliteDocumentRepo(ctx);
      const outlineRepo = createSqliteOutlineRepo(ctx);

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
      k.db.insert(projects).values({ id: "prj_prop", workspaceId: WS_ID, spaceId: SPC_A, slug: "pp", keyPrefix: "PP", name: "PP", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(k.db, { entityType: "project", entityId: "prj_prop", workspaceId: WS_ID, spaceId: SPC_A });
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
      const ctx: SqliteRepoContext = { sqlite: k.sqlite, db: k.db, tx: new SqliteTransactionRunner(k.sqlite) };
      const docRepo = createSqliteDocumentRepo(ctx);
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
      const ctx: SqliteRepoContext = { sqlite: k.sqlite, db: k.db, tx: new SqliteTransactionRunner(k.sqlite) };
      const docRepo = createSqliteDocumentRepo(ctx);
      const seededIds: string[] = [];
      await ctx.tx.runInTx(async () => {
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

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err ?? new Error("Rejected with nullish value");
  }
  throw new Error("Expected promise to reject, but it resolved");
}
