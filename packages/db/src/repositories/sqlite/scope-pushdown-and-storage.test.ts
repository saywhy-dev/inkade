import { describe, expect, test } from "bun:test";
import { and, type SQL } from "drizzle-orm";
import {
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type EntityType,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import {
  documents,
  entityRoots,
  outlineNodes,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteRagIndexRepo } from "./rag-index.repo.ts";
import {
  buildEntityScopeConditions,
  buildSqlEntityScopePushdown,
  escapeSqlLike,
  toSqlLikePattern,
} from "./scope-pushdown.ts";
import { createSqliteSearchFtsRepo } from "./search-fts.repo.ts";
import { createSqliteStorageStatsRepo } from "./storage-stats.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");
const SPC_PRJ = asSpaceId("spc_projects");

function setupKernelDb() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  for (const [id, slug, name] of [
    [SPC_RES, "research", "Research"],
    [SPC_INB, "inbox", "Inbox"],
    [SPC_PRJ, "projects", "Projects"],
  ] as const) {
    db.insert(spaces).values({ id, workspaceId: WS_ID, slug, name, createdAt: TS, updatedAt: TS }).run();
  }
  return {
    sqlite,
    db,
    ctx,
    attachment: createSqliteAttachmentRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    ragIndex: createSqliteRagIndexRepo(ctx),
    searchFts: createSqliteSearchFtsRepo(ctx),
    storageStats: createSqliteStorageStatsRepo(ctx),
  };
}

function seedDoc(
  bundle: ReturnType<typeof setupKernelDb>,
  opts: {
    id: string;
    spaceId?: SpaceId;
    kind?: "article" | "outline" | "clip";
    title?: string;
    contentMarkdown?: string;
    visibility?: "user" | "system_hidden";
    trustTier?: "owner_authored" | "agent_authored" | "external_clip" | "external_ingest" | "collaborator_input";
    trashedAt?: string | null;
  },
) {
  const spaceId = opts.spaceId ?? SPC_RES;
  const kind = opts.kind ?? "article";
  const trashedAt = opts.trashedAt ?? null;
  bundle.db
    .insert(documents)
    .values({
      id: opts.id,
      workspaceId: WS_ID,
      spaceId,
      kind,
      title: opts.title ?? opts.id,
      slug: opts.id,
      visibility: opts.visibility ?? "user",
      trustTier: opts.trustTier ?? "owner_authored",
      contentMarkdown: opts.contentMarkdown ?? "",
      contentText: opts.contentMarkdown ?? "",
      trashedAt,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  registerEntityRootSync(bundle.db, {
    entityType: "document",
    entityId: opts.id,
    workspaceId: WS_ID,
    spaceId,
    trashedAt,
  });
}

describe("sqlite scope pushdown, storage stats & attachment contracts", () => {
  test("escapeSqlLike and toSqlLikePattern escape backslash, percent, and underscore literally", () => {
    expect(escapeSqlLike("100%_done\\path")).toBe("100\\%\\_done\\\\path");
    expect(toSqlLikePattern("a_b%c\\d")).toBe("%a\\_b\\%c\\\\d%");
  });

  test("buildEntityScopeConditions and buildSqlEntityScopePushdown fail closed on every empty/disjoint branch", () => {
    const ws = asWorkspaceId("ws_1");
    expect(buildEntityScopeConditions(ws, [])).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { allowedEntityTypes: ["task"] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { spaceIds: [] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { entitySubtypes: [] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { tags: [] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { tagAllowlist: [] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { allowedTrustTiers: [] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], {}, { allowedVisibilities: [] })).toBeNull();
    expect(
      buildEntityScopeConditions(ws, ["task"], { allowedEntityTypes: ["document"] }, { workspaceCol: tasks.workspaceId, entityIdCol: tasks.id, fixedEntityType: "task" }),
    ).toBeNull();
    expect(
      buildEntityScopeConditions(ws, ["document"], { visibility: "system_hidden" }, { allowedVisibilities: ["user"] }),
    ).toBeNull();

    const cols = { workspaceIdExpr: "d.workspace_id", entityIdExpr: "d.id", spaceIdCol: "d.space_id", entityTypeCol: "'document'", visibilityCol: "d.visibility" };
    expect(buildSqlEntityScopePushdown([], [], [], undefined, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { allowedEntityTypes: ["task"] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { spaceIds: [] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { entitySubtypes: [] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { tags: [] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { tagAllowlist: [] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { allowedTrustTiers: [] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["task"], { allowedEntityTypes: ["document"] }, { ...cols, entityTypeCol: undefined, fixedEntityType: "task" })).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { visibility: "system_hidden" }, cols)).toBe(true); // user default overridden unless allowedVisibilities rejects it

    // [P1-4] Non-empty allowedTrustTiers or entitySubtypes must fail closed when column mappings are omitted
    expect(buildEntityScopeConditions(ws, ["document"], { allowedTrustTiers: ["owner_authored"] })).toBeNull();
    expect(buildEntityScopeConditions(ws, ["document"], { entitySubtypes: ["article"] })).toBeNull();
    expect(buildSqlEntityScopePushdown([], [], ["document"], { allowedTrustTiers: ["owner_authored"] }, cols)).toBe(false);
    expect(buildSqlEntityScopePushdown([], [], ["document"], { entitySubtypes: ["article"] }, cols)).toBe(false);
  });

  test("buildEntityScopeConditions exercises all Drizzle branches against real SQLite rows", async () => {
    const bundle = setupKernelDb();
    try {
      seedDoc(bundle, { id: "doc_live_user", spaceId: SPC_RES, kind: "article", trustTier: "owner_authored" });
      seedDoc(bundle, { id: "doc_agent_clip", spaceId: SPC_INB, kind: "clip", trustTier: "external_clip" });
      seedDoc(bundle, { id: "doc_sys", spaceId: SPC_RES, kind: "article", visibility: "system_hidden" });
      seedDoc(bundle, { id: "doc_trashed", spaceId: SPC_RES, kind: "article", trashedAt: TS });
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_live_user" }, "pub");
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_live_user" }, "temp_deleted");
      await bundle.entityTag.detachTag(WS_ID, { entityType: "document", entityId: "doc_live_user" }, "temp_deleted");

      const queryDocs = (conds: ReturnType<typeof buildEntityScopeConditions>) =>
        conds === null
          ? []
          : bundle.db
              .select({ id: documents.id })
              .from(documents)
              .where(andConditionList(conds))
              .all()
              .map((r) => r.id)
              .sort();

      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["*"]))).toEqual(["doc_agent_clip", "doc_live_user"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { trashedOnly: true }))).toEqual(["doc_trashed"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { includeTrashed: true, includeSystem: true }))).toEqual([
        "doc_agent_clip",
        "doc_live_user",
        "doc_sys",
        "doc_trashed",
      ]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { visibility: "system_hidden" }))).toEqual(["doc_sys"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { spaceId: SPC_INB }))).toEqual(["doc_agent_clip"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { spaceIds: [SPC_RES, SPC_INB], entitySubtypes: ["clip"] }, { entitySubtypeCol: documents.kind }))).toEqual(["doc_agent_clip"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { allowedTrustTiers: ["external_clip"] }, { trustTierCol: documents.trustTier }))).toEqual(["doc_agent_clip"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { tag: "pub" }))).toEqual(["doc_live_user"]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { tag: "temp_deleted" }))).toEqual([]);
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { tags: ["pub"], tagAllowlist: ["pub"] }))).toEqual(["doc_live_user"]);

      // Empty allowedVisibilities fails closed
      expect(buildEntityScopeConditions(WS_ID, ["document"], undefined, { allowedVisibilities: [] })).toBeNull();
      // Custom entityRoot table with custom:* and mixed entityTypeCol patterns
      bundle.db
        .insert(entityRoots)
        .values([
          { entityType: "custom:note" as EntityType, entityId: "c_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null },
          { entityType: "task", entityId: "t_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null },
        ])
        .run();

      const mixedConds = buildEntityScopeConditions(
        WS_ID,
        ["document", "custom:*"],
        undefined,
        {
          workspaceCol: entityRoots.workspaceId,
          spaceIdCol: entityRoots.spaceId,
          entityTypeCol: entityRoots.entityType,
          entityIdCol: entityRoots.entityId,
          includeWorkspacePredicate: false,
          extraConditions: [],
        },
      );
      expect(mixedConds).not.toBeNull();
      const mixedIds = bundle.db
        .select({ id: entityRoots.entityId })
        .from(entityRoots)
        .where(andConditionList(mixedConds!))
        .all()
        .map((r) => r.id)
        .sort();
      expect(mixedIds).toContain("c_1");
      expect(mixedIds).toContain("doc_live_user");
      expect(mixedIds).not.toContain("t_1");

      const exactSingleConds = buildEntityScopeConditions(
        WS_ID,
        ["task"],
        undefined,
        { workspaceCol: entityRoots.workspaceId, spaceIdCol: entityRoots.spaceId, entityTypeCol: entityRoots.entityType, entityIdCol: entityRoots.entityId },
      );
      expect(
        bundle.db.select({ id: entityRoots.entityId }).from(entityRoots).where(andConditionList(exactSingleConds!)).all().map((r) => r.id),
      ).toEqual(["t_1"]);

      const customOnlyConds = buildEntityScopeConditions(
        WS_ID,
        ["custom:*"],
        undefined,
        { workspaceCol: entityRoots.workspaceId, spaceIdCol: entityRoots.spaceId, entityTypeCol: entityRoots.entityType, entityIdCol: entityRoots.entityId },
      );
      expect(
        bundle.db.select({ id: entityRoots.entityId }).from(entityRoots).where(andConditionList(customOnlyConds!)).all().map((r) => r.id),
      ).toEqual(["c_1"]);

      // Non-document workspaceCol without fixedEntityType allows non-document entityTypes
      const nonDocNoFixed = buildEntityScopeConditions(
        WS_ID,
        ["task"],
        undefined,
        { workspaceCol: entityRoots.workspaceId, spaceIdCol: entityRoots.spaceId, entityIdCol: entityRoots.entityId },
      );
      expect(nonDocNoFixed).not.toBeNull();
      // Default document table without entityTypeCol denies non-document entityTypes
      expect(buildEntityScopeConditions(WS_ID, ["task"])).toBeNull();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("buildSqlEntityScopePushdown exercises raw-SQL entityTypeCol, fixedEntityType, tags, visibility & entitySubtypes", async () => {
    const bundle = setupKernelDb();
    try {
      seedDoc(bundle, { id: "d_art", spaceId: SPC_RES, kind: "article", trustTier: "owner_authored" });
      seedDoc(bundle, { id: "d_clip", spaceId: SPC_INB, kind: "clip", trustTier: "external_clip" });
      seedDoc(bundle, { id: "d_sys", spaceId: SPC_RES, kind: "article", visibility: "system_hidden" });
      bundle.db
        .insert(entityRoots)
        .values({ entityType: "custom:kb" as EntityType, entityId: "kb_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null })
        .run();
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "document", entityId: "d_art" }, "alpha");
      await bundle.entityTag.attachTag(WS_ID, SPC_INB, { entityType: "document", entityId: "d_clip" }, "beta");

      // 1) fixedEntityType binds entity_type parameter cleanly before tag params
      const c1: string[] = ["d.workspace_id = ?"];
      const p1: Array<string | number> = [WS_ID];
      const ok1 = buildSqlEntityScopePushdown(
        c1,
        p1,
        ["document"],
        { spaceIds: [SPC_RES], entitySubtypes: ["article"], tag: "alpha", tags: ["alpha"], tagAllowlist: ["alpha", "beta"], allowedTrustTiers: ["owner_authored"] },
        { workspaceIdExpr: "d.workspace_id", entityIdExpr: "d.id", spaceIdCol: "d.space_id", fixedEntityType: "document", entitySubtypeCol: "d.kind", visibilityCol: "d.visibility", trustTierCol: "d.trust_tier" },
      );
      expect(ok1).toBe(true);
      const hits1 = bundle.sqlite.query<{ id: string }, Array<string | number>>(`SELECT d.id FROM documents d WHERE ${c1.join(" AND ")}`).all(...p1);
      expect(hits1.map((h) => h.id)).toEqual(["d_art"]);

      // 2) entityTypeCol with custom:* + exact entity type + spaceId + includeSystem
      const c2: string[] = ["er.workspace_id = ?"];
      const p2: Array<string | number> = [WS_ID];
      const ok2 = buildSqlEntityScopePushdown(
        c2,
        p2,
        ["document", "custom:*"],
        { spaceId: SPC_RES, allowedEntityTypes: ["custom:*", "document"] },
        { workspaceIdExpr: "er.workspace_id", entityIdExpr: "er.entity_id", spaceIdCol: "er.space_id", entityTypeCol: "er.entity_type" },
      );
      expect(ok2).toBe(true);
      const hits2 = bundle.sqlite.query<{ entity_type: string; entity_id: string }, Array<string | number>>(`SELECT er.entity_type, er.entity_id FROM entity_roots er WHERE ${c2.join(" AND ")} ORDER BY er.entity_id`).all(...p2);
      expect(hits2.map((h) => h.entity_id)).toEqual(["d_art", "d_sys", "kb_1"]);

      // 2b) fixedEntityType mismatch & custom-only raw SQL pushdown
      const cMismatch: string[] = [];
      const pMismatch: Array<string | number> = [];
      expect(
        buildSqlEntityScopePushdown(
          cMismatch,
          pMismatch,
          ["document"],
          undefined,
          { workspaceIdExpr: "t.workspace_id", entityIdExpr: "t.id", spaceIdCol: "t.space_id", fixedEntityType: "task" },
        ),
      ).toBe(false);

      const cCustomOnly: string[] = ["er.workspace_id = ?"];
      const pCustomOnly: Array<string | number> = [WS_ID];
      expect(
        buildSqlEntityScopePushdown(
          cCustomOnly,
          pCustomOnly,
          ["custom:*"],
          undefined,
          { workspaceIdExpr: "er.workspace_id", entityIdExpr: "er.entity_id", spaceIdCol: "er.space_id", entityTypeCol: "er.entity_type" },
        ),
      ).toBe(true);
      const customHits = bundle.sqlite.query<{ entity_id: string }, Array<string | number>>(`SELECT er.entity_id FROM entity_roots er WHERE ${cCustomOnly.join(" AND ")}`).all(...pCustomOnly);
      expect(customHits.map((h) => h.entity_id)).toEqual(["kb_1"]);

      // 3) entity_tags via fixedEntityType on searchFts deny-all & allowlist
      await bundle.searchFts.upsertSearchIndexAndFts({
        entityKey: "doc:d_art",
        workspaceId: WS_ID,
        entityType: "document",
        entitySubtype: "article",
        entityId: "d_art",
        scopeRootId: "d_art",
        spaceId: SPC_RES,
        title: "Classified Merger",
        body: "zebracrossingwire classified merger terms",
        updatedAt: TS,
      });
      expect(await bundle.searchFts.searchFts(WS_ID, "zebracrossingwire", { tagAllowlist: [] })).toEqual([]);
      expect((await bundle.searchFts.searchFts(WS_ID, "zebracrossingwire", { tagAllowlist: ["alpha"] })).length).toBe(1);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("storageStats computes exact UTF-8 byte buckets, visibleDocumentIds scoping & countOpenTasksByWorkspace", async () => {
    const bundle = setupKernelDb();
    try {
      const articleMd = "# 中文标题\nHello 🚀 Inkade";
      const clipMd = "Clipped snippet — 中文片段 ✨";
      const nodeMd = "Outline item 中文节点 📌";
      const nodeNote = "Note 备注 🔍";
      const trashedMd = "Trashed body 废纸篓 🗑️";

      seedDoc(bundle, { id: "doc_art", spaceId: SPC_RES, kind: "article", title: "UTF8 Art", contentMarkdown: articleMd });
      seedDoc(bundle, { id: "doc_clip", spaceId: SPC_INB, kind: "clip", title: "UTF8 Clip", contentMarkdown: clipMd });
      seedDoc(bundle, { id: "doc_outline", spaceId: SPC_PRJ, kind: "outline", title: "UTF8 Outline", contentMarkdown: "" });
      seedDoc(bundle, { id: "doc_trash", spaceId: SPC_RES, kind: "article", title: "To Trash", contentMarkdown: trashedMd, trashedAt: TS });

      bundle.db
        .insert(outlineNodes)
        .values({ id: "nod_utf8", documentId: "doc_outline", orderKey: "a0", contentMarkdown: nodeMd, noteMarkdown: nodeNote, createdAt: TS, updatedAt: TS })
        .run();

      const att = await bundle.attachment.createAttachment(WS_ID, {
        filename: "pic.png",
        mimeType: "image/png",
        byteSize: 4096,
        sha256: "sha_pic",
        storageKey: "att_pic",
      });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_RES, entityType: "document", entityId: "doc_art", attachmentId: att.id, role: "inline" });

      const full = await bundle.storageStats.getStorageBuckets(WS_ID);
      expect(full.trashedDocumentCount).toBe(1);
      expect(full.buckets.find((b) => b.key === "clips")?.bytes).toBe(Buffer.byteLength(clipMd, "utf8"));
      expect(full.buckets.find((b) => b.key === "attachments")?.bytes).toBe(4096);
      expect(full.buckets.find((b) => b.key === "articles")?.bytes).toBeGreaterThanOrEqual(Buffer.byteLength(articleMd, "utf8"));
      expect(full.buckets.find((b) => b.key === "outlines")?.bytes).toBeGreaterThanOrEqual(Buffer.byteLength(nodeMd, "utf8") + Buffer.byteLength(nodeNote, "utf8"));

      const scoped = await bundle.storageStats.getStorageBuckets(WS_ID, { visibleDocumentIds: new Set(["doc_art", "doc_outline"]) });
      expect(scoped.clipCount).toBe(0);
      expect(scoped.attachmentCount).toBe(1);

      const empty = await bundle.storageStats.getStorageBuckets(WS_ID, { visibleDocumentIds: new Set() });
      expect(empty.totalDocumentCount).toBe(0);
      expect(empty.totalUsedBytes).toBe(0);

      // countOpenTasksByWorkspace pushes spaceIds & tagAllowlist into SQL
      bundle.db
        .insert(workflowStates)
        .values([
          { id: "wst_open", workspaceId: WS_ID, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS },
          { id: "wst_done", workspaceId: WS_ID, scopeType: "workspace", name: "Done", category: "completed", position: 1, isDefault: false, createdAt: TS, updatedAt: TS },
        ])
        .run();
      bundle.db
        .insert(tasks)
        .values([
          { id: "tsk_open_res", workspaceId: WS_ID, spaceId: SPC_RES, orderKey: "a0", title: "Open Res", statusId: "wst_open", createdAt: TS, updatedAt: TS },
          { id: "tsk_done_res", workspaceId: WS_ID, spaceId: SPC_RES, orderKey: "a1", title: "Done Res", statusId: "wst_done", createdAt: TS, updatedAt: TS },
        ])
        .run();
      registerEntityRootSync(bundle.db, { entityType: "task", entityId: "tsk_open_res", workspaceId: WS_ID, spaceId: SPC_RES });
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "task", entityId: "tsk_open_res" }, "sprint");

      expect(await bundle.storageStats.countOpenTasksByWorkspace(WS_ID, { spaceIds: [SPC_RES], tagAllowlist: ["sprint"] })).toBe(1);
      expect(await bundle.storageStats.countOpenTasksByWorkspace(WS_ID, { tagAllowlist: [] })).toBe(0);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("mapDocumentAssetRow keeps downloadUrl undefined while hydrating file metadata", async () => {
    const bundle = setupKernelDb();
    try {
      seedDoc(bundle, { id: "doc_paper", spaceId: SPC_RES, kind: "article", title: "Paper", contentMarkdown: "notes" });
      const attachment = await bundle.attachment.createAttachment(WS_ID, {
        filename: "paper.pdf",
        mimeType: "application/pdf",
        byteSize: 2048,
        sha256: "sha_paper",
        storageKey: "att_paper",
      });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_RES, entityType: "document", entityId: "doc_paper", attachmentId: attachment.id, role: "source_pdf" });
      const created = await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: attachment.id,
        companionDocumentId: asDocumentId("doc_paper"),
        assetKind: "pdf",
        pageCount: 12,
      });

      expect(created.filename).toBe("paper.pdf");
      expect(created.mimeType).toBe("application/pdf");
      expect(created.byteSize).toBe(2048);
      expect(created.downloadUrl).toBeUndefined();
      expect((await bundle.attachment.getDocumentAssetByDocumentId(WS_ID, asDocumentId("doc_paper")))?.downloadUrl).toBeUndefined();
      expect((await bundle.attachment.listDocumentAssets(WS_ID, { assetKind: "pdf" }))[0]?.downloadUrl).toBeUndefined();
    } finally {
      bundle.sqlite.close();
    }
  });
});

function andConditionList(conds: readonly SQL[]): SQL | undefined {
  return conds.length === 1 ? conds[0] : and(...conds);
}
