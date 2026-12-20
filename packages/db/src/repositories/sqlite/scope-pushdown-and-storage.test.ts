import { describe, expect, test } from "bun:test";
import { and, type SQL } from "drizzle-orm";
import {
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import {
  documents,
  objects,
  objectTypes,
  outlineNodes,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { createObjectStore } from "./stores/object.store.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import {
  buildEntityScopeConditions,
  buildSqlEntityScopePushdown,
  escapeSqlLike,
  toSqlLikePattern,
} from "./scope-pushdown.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");
const SPC_PRJ = asSpaceId("spc_projects");

function setupKernelDb() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const tx = kernel.tx;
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
    attachment: kernel.blob,
    entityAttachment: kernel.blob,
    entityTag: kernel.object,
    ragIndex: kernel.searchRag,
    searchFts: kernel.searchRag,
    storageStats: kernel.syncAudit,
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
  upsertObjectRootSync(bundle.db, {
    entityType: "document",
    entityId: opts.id,
    workspaceId: WS_ID,
    spaceId,
    trashedAt,
  });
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
      expect(queryDocs(buildEntityScopeConditions(WS_ID, ["document"], { tagAllowlist: ["#", "   "] }))).toEqual([]);
      const emptyNormClauses: string[] = [];
      expect(
        buildSqlEntityScopePushdown(emptyNormClauses, [], ["document"], { tagAllowlist: ["#"] }, {
          workspaceIdExpr: "d.workspace_id",
          entityIdExpr: "d.id",
          spaceIdCol: "d.space_id",
          fixedEntityType: "document",
        }),
      ).toBe(true);
      expect(emptyNormClauses).toContain("0 = 1");

      // Empty allowedVisibilities fails closed
      expect(buildEntityScopeConditions(WS_ID, ["document"], undefined, { allowedVisibilities: [] })).toBeNull();
      // Custom entityRoot table with custom:* and mixed entityTypeCol patterns
      bundle.db.insert(objectTypes).values([
        { workspaceId: WS_ID, typeId: "custom:note", name: "Note", pluralName: "Notes", icon: "box", description: "", capabilitiesJson: "[]", defaultLayout: "table", builtIn: false, allowAgentWrite: false, version: 1, createdAt: TS, updatedAt: TS, deletedAt: null },
        { workspaceId: WS_ID, typeId: "custom:kb", name: "KB", pluralName: "KBs", icon: "box", description: "", capabilitiesJson: "[]", defaultLayout: "table", builtIn: false, allowAgentWrite: false, version: 1, createdAt: TS, updatedAt: TS, deletedAt: null },
      ]).onConflictDoNothing().run();
      bundle.db
        .insert(objects)
        .values([
          { typeId: "custom:note", id: "c_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null, title: "", summary: "", createdAt: TS, updatedAt: TS },
          { typeId: "task", id: "t_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null , title: "", summary: "", createdAt: TS, updatedAt: TS},
        ])
        .run();

      const mixedConds = buildEntityScopeConditions(
        WS_ID,
        ["document", "custom:*"],
        undefined,
        {
          workspaceCol: objects.workspaceId,
          spaceIdCol: objects.spaceId,
          entityTypeCol: objects.typeId,
          entityIdCol: objects.id,
          includeWorkspacePredicate: false,
          extraConditions: [],
        },
      );
      expect(mixedConds).not.toBeNull();
      const mixedIds = bundle.db
        .select({ id: objects.id })
        .from(objects)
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
        { workspaceCol: objects.workspaceId, spaceIdCol: objects.spaceId, entityTypeCol: objects.typeId, entityIdCol: objects.id },
      );
      expect(
        bundle.db.select({ id: objects.id }).from(objects).where(andConditionList(exactSingleConds!)).all().map((r) => r.id),
      ).toEqual(["t_1"]);

      const customOnlyConds = buildEntityScopeConditions(
        WS_ID,
        ["custom:*"],
        undefined,
        { workspaceCol: objects.workspaceId, spaceIdCol: objects.spaceId, entityTypeCol: objects.typeId, entityIdCol: objects.id },
      );
      expect(
        bundle.db.select({ id: objects.id }).from(objects).where(andConditionList(customOnlyConds!)).all().map((r) => r.id),
      ).toEqual(["c_1"]);

      // Non-document workspaceCol without fixedEntityType allows non-document entityTypes
      const nonDocNoFixed = buildEntityScopeConditions(
        WS_ID,
        ["task"],
        undefined,
        { workspaceCol: objects.workspaceId, spaceIdCol: objects.spaceId, entityIdCol: objects.id },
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
      bundle.db.insert(objectTypes).values({ workspaceId: WS_ID, typeId: "custom:kb", name: "KB", pluralName: "KBs", icon: "box", description: "", capabilitiesJson: "[]", defaultLayout: "table", builtIn: false, allowAgentWrite: false, version: 1, createdAt: TS, updatedAt: TS, deletedAt: null }).onConflictDoNothing().run();
      bundle.db
        .insert(objects)
        .values({ typeId: "custom:kb", id: "kb_1", workspaceId: WS_ID, spaceId: SPC_RES, trashedAt: null, title: "", summary: "", createdAt: TS, updatedAt: TS })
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
        { workspaceIdExpr: "er.workspace_id", entityIdExpr: "er.id", spaceIdCol: "er.space_id", entityTypeCol: "er.type_id" },
      );
      expect(ok2).toBe(true);
      const hits2 = bundle.sqlite.query<{ entity_type: string; entity_id: string }, Array<string | number>>(`SELECT er.type_id AS entity_type, er.id AS entity_id FROM objects er WHERE ${c2.join(" AND ")} ORDER BY er.id`).all(...p2);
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
          { workspaceIdExpr: "er.workspace_id", entityIdExpr: "er.id", spaceIdCol: "er.space_id", entityTypeCol: "er.type_id" },
        ),
      ).toBe(true);
      const customHits = bundle.sqlite.query<{ entity_id: string }, Array<string | number>>(`SELECT er.id AS entity_id FROM objects er WHERE ${cCustomOnly.join(" AND ")}`).all(...pCustomOnly);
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

      // 4) Optional workspaceId, trashedAtCol, and allowedVisibilities on raw-SQL helper
      seedDoc(bundle, { id: "d_trashed", spaceId: SPC_RES, kind: "article", trashedAt: TS });
      const cOpt: string[] = [];
      const pOpt: Array<string | number> = [];
      const okOpt = buildSqlEntityScopePushdown(
        cOpt,
        pOpt,
        ["document"],
        { trashedOnly: true },
        {
          workspaceIdExpr: "d.workspace_id",
          workspaceId: WS_ID,
          entityIdExpr: "d.id",
          spaceIdCol: "d.space_id",
          fixedEntityType: "document",
          trashedAtCol: "d.trashed_at",
          visibilityCol: "d.visibility",
          allowedVisibilities: ["user"],
        },
      );
      expect(okOpt).toBe(true);
      const trashedHits = bundle.sqlite
        .query<{ id: string }, Array<string | number>>(
          `SELECT d.id FROM documents d WHERE ${cOpt.join(" AND ")}`,
        )
        .all(...pOpt);
      expect(trashedHits.map((h) => h.id)).toEqual(["d_trashed"]);

      expect(
        buildSqlEntityScopePushdown(
          [],
          [],
          ["document"],
          { visibility: "system_hidden" },
          {
            workspaceIdExpr: "d.workspace_id",
            entityIdExpr: "d.id",
            spaceIdCol: "d.space_id",
            visibilityCol: "d.visibility",
            allowedVisibilities: ["user"],
          },
        ),
      ).toBe(false);
      expect(
        buildSqlEntityScopePushdown(
          [],
          [],
          ["document"],
          {},
          {
            workspaceIdExpr: "d.workspace_id",
            entityIdExpr: "d.id",
            spaceIdCol: "d.space_id",
            allowedVisibilities: [],
          },
        ),
      ).toBe(false);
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
      upsertObjectRootSync(bundle.db, { entityType: "task", entityId: "tsk_open_res", workspaceId: WS_ID, spaceId: SPC_RES });
      upsertObjectRootSync(bundle.db, { entityType: "task", entityId: "tsk_done_res", workspaceId: WS_ID, spaceId: SPC_RES });
      bundle.db
        .insert(tasks)
        .values([
          { id: "tsk_open_res", workspaceId: WS_ID, spaceId: SPC_RES, orderKey: "a0", title: "Open Res", statusId: "wst_open", createdAt: TS, updatedAt: TS },
          { id: "tsk_done_res", workspaceId: WS_ID, spaceId: SPC_RES, orderKey: "a1", title: "Done Res", statusId: "wst_done", createdAt: TS, updatedAt: TS },
        ])
        .run();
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

  test("custom:* trust tiers fail closed across tags, links (src+dst), comments, properties, FTS and RAG", async () => {
    const bundle = setupKernelDb();
    const { sqlite, db, ctx } = bundle;
    try {
      const store = createObjectStore({ sqlite, db, tx: ctx.tx });
      await store.createObjectType(WS_ID, {
        typeId: "custom:scope_asset",
        name: "Scope Asset",
        pluralName: "Scope Assets",
        capabilities: ["tags", "search", "customProperties", "trustTier"],
      });
      const trusted = await store.createObject(WS_ID, {
        typeId: "custom:scope_asset", spaceId: SPC_RES, title: "Trusted Asset",
        trustTier: "owner_authored", data: { tier: "trusted" },
      });
      const untrusted = await store.createObject(WS_ID, {
        typeId: "custom:scope_asset", spaceId: SPC_RES, title: "Untrusted Asset",
        trustTier: "external_ingest", data: { tier: "untrusted" },
      });

      for (const target of [trusted, untrusted]) {
        await store.attachTag(WS_ID, SPC_RES, { entityType: target.typeId, entityId: target.id }, "scope-tag");
      }
      const tagRows = await store.listEntityTags(WS_ID, {
        tagKey: "scope-tag",
        allowedTrustTiers: ["owner_authored"],
      });
      expect(tagRows.map((row) => row.entityId)).toEqual([trusted.id]);

      seedDoc(bundle, { id: "doc_link_target", spaceId: SPC_RES, title: "Link target" });
      for (const source of [trusted, untrusted]) {
        await store.createLink(WS_ID, {
          srcType: source.typeId,
          srcId: source.id,
          srcSpaceId: SPC_RES,
          dstType: "document",
          dstId: "doc_link_target",
          dstSpaceId: SPC_RES,
        });
        await store.createLink(WS_ID, {
          srcType: "document",
          srcId: "doc_link_target",
          srcSpaceId: SPC_RES,
          dstType: source.typeId,
          dstId: source.id,
          dstSpaceId: SPC_RES,
        });
      }
      const visibleLinks = await store.listLinks(WS_ID, { scope: { allowedTrustTiers: ["owner_authored"] } });
      expect(visibleLinks.some((link) => link.srcId === untrusted.id || link.dstId === untrusted.id)).toBe(false);
      expect(visibleLinks.some((link) => link.srcId === trusted.id || link.dstId === trusted.id)).toBe(true);

      for (const target of [trusted, untrusted]) {
        await store.createComment(WS_ID, {
          spaceId: SPC_RES,
          targetType: target.typeId,
          targetId: target.id,
          bodyMarkdown: "Scoped comment",
          authorType: "human",
          authorName: "Owner",
        });
      }
      const comments = await store.listComments(WS_ID, { allowedTrustTiers: ["owner_authored"] });
      expect(comments.comments.some((comment) => comment.targetId === untrusted.id)).toBe(false);
      expect(comments.comments.some((comment) => comment.targetId === trusted.id)).toBe(true);

      for (const target of [trusted, untrusted]) {
        await store.replaceEntityProperties(WS_ID, SPC_RES, { entityType: target.typeId, entityId: target.id }, [
          {
            workspaceId: WS_ID, spaceId: SPC_RES, entityType: target.typeId, entityId: target.id,
            fieldKey: "tier", valueIndex: 0, valueText: target.data.tier as string, valueNum: null,
            valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: TS,
          },
        ]);
      }
      const properties = await store.queryPropertyIndex(WS_ID, {
        entityType: untrusted.typeId,
        fieldKey: "tier",
        scope: { allowedTrustTiers: ["owner_authored"] },
      });
      expect(properties.length).toBeGreaterThan(0);
      expect(properties.every((row) => row.valueText === "trusted")).toBe(true);

      const ftsHits = await bundle.searchFts.searchFts(WS_ID, "Untrusted", {
        allowedTrustTiers: ["owner_authored"],
      });
      expect(ftsHits.some((hit) => hit.entityId === untrusted.id)).toBe(false);

      for (const target of [trusted, untrusted]) {
        await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: target.typeId, entityId: target.id }, [
          {
            entityType: target.typeId, entityId: target.id, nodeId: null, chunkIndex: 0,
            scopeRootType: "document", scopeRootId: target.id, headingPath: null, tokenCount: 3,
            snippet: target.title, contentText: target.title, contentHash: `hash_${target.id}`,
            trustTier: target.trustTier,
          },
        ]);
      }
      const chunks = await bundle.ragIndex.listEntityChunks(WS_ID, {
        allowedTrustTiers: ["owner_authored"],
      });
      expect(chunks.some((chunk) => chunk.entityId === untrusted.id)).toBe(false);
      expect(chunks.some((chunk) => chunk.entityId === trusted.id)).toBe(true);
    } finally {
      sqlite.close();
    }
  });

});

function andConditionList(conds: readonly SQL[]): SQL | undefined {
  return conds.length === 1 ? conds[0] : and(...conds);
}
