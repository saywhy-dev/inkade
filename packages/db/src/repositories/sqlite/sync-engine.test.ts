import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asUserId,
  asWorkspaceId,
  createClientDeterministicId,
  CVR_ROOT_ENTITY_TYPES,
  ID_PREFIXES,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import {
  documents,
  entityPropertySchemas,
  outlineNodes,
  projects,
  projectMilestones,
  savedViews,
  spaces,
  taskReminders,
  tasks,
  userPreferences,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { createSqliteRepositories } from "./index.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import { createSqliteEntityLinkRepo } from "./entity-link.repo.ts";
import { createSqliteEntityPropertyRepo } from "./entity-property.repo.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteSyncRepo } from "./sync.repo.ts";
import { backfillSyncChecksumsIfEmptySync } from "./sync-hydrate-core.ts";
import {
  deleteScopeRootChildChecksumsSync,
  recordRestoredEntityChildrenSync,
  recordSyncChangeSync,
  updateEntityChildrenSpaceInChecksumsSync,
} from "./sync-tracker.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");

function setupSyncBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  return {
    sqlite,
    db,
    ctx,
    sync: createSqliteSyncRepo(ctx),
    attachment: createSqliteAttachmentRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    entityComment: createSqliteEntityCommentRepo(ctx),
    entityLink: createSqliteEntityLinkRepo(ctx),
    entityProperty: createSqliteEntityPropertyRepo(ctx),
  };
}

function seedSpace(bundle: ReturnType<typeof setupSyncBundle>, id: SpaceId, name: string) {
  bundle.db.insert(spaces).values({ id, workspaceId: WS_ID, slug: id, name, createdAt: TS, updatedAt: TS }).run();
  recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "space", entityId: id, op: "put", scopeRootType: "space", scopeRootId: id, spaceId: id, occurredAt: TS }], TS);
}

function seedDoc(bundle: ReturnType<typeof setupSyncBundle>, id: string, spaceId: SpaceId, kind: "article" | "outline" = "article", title = id) {
  bundle.db.insert(documents).values({ id, workspaceId: WS_ID, spaceId, kind, title, slug: id, createdAt: TS, updatedAt: TS }).run();
  registerEntityRootSync(bundle.db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId });
  recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "document", entityId: id, op: "put", scopeRootType: "document", scopeRootId: id, spaceId, entitySubtype: kind, visibility: "user", occurredAt: TS }], TS);
}

describe("V2 sync engine, multi-entity hydration & scope-root lifecycle", () => {
  test("sync_changelog overwrite-compresses edits, tracks comments & attachments, and strips extractedPages", async () => {
    const bundle = setupSyncBundle();
    try {
      const sp = asSpaceId("spc_lab");
      seedSpace(bundle, sp, "Sync Lab");
      seedDoc(bundle, "doc_1", sp, "article", "Initial");

      for (let i = 1; i <= 10; i += 1) {
        recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "document", entityId: "doc_1", op: "put", scopeRootType: "document", scopeRootId: "doc_1", spaceId: sp, entitySubtype: "article", visibility: "user", occurredAt: TS }], TS);
      }

      const changelogRows = bundle.sqlite
        .query<{ cnt: number; max_seq: number }, [string, string]>(
          `SELECT COUNT(*) AS cnt, MAX(sync_seq) AS max_seq FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ?`,
        )
        .get(WS_ID, "doc_1");
      expect(changelogRows?.cnt).toBe(1);
      expect((changelogRows?.max_seq ?? 0) > 10).toBe(true);

      const cmt = await bundle.entityComment.createComment(WS_ID, {
        spaceId: sp,
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "Initial", prefixContext: "", suffixContext: "" },
        bodyMarkdown: "Looks good",
        authorType: "human",
        authorName: "Owner",
      });
      await bundle.entityComment.deleteComment(WS_ID, cmt.id);
      const delRow = bundle.sqlite
        .query<{ op: string; scope_root_type: string }, [string, string]>(
          `SELECT op, scope_root_type FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'entity_comment' AND entity_id = ?`,
        )
        .get(WS_ID, cmt.id);
      expect(delRow).toEqual({ op: "del", scope_root_type: "document" });

      const attId = createClientDeterministicId(ID_PREFIXES.attachment);
      const att = await bundle.attachment.createAttachment(WS_ID, {
        id: attId,
        mimeType: "application/pdf",
        byteSize: 1024,
        sha256: "a".repeat(64),
        storageKey: "attachments/test.pdf",
        filename: "test.pdf",
      });
      const asset = await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: att.id,
        companionDocumentId: "doc_1" as never,
        assetKind: "pdf",
        pageCount: 2,
        extractedPages: [{ page: 1, text: "Huge extracted text that must not sync" }],
      });

      const hydratedAssets = await bundle.sync.hydrateEntitiesForSync(
        WS_ID,
        { allowedSpaceIds: "*", principalKey: "user:owner" },
        [{ entityType: "document_asset", entityId: asset.id, syncSeq: 999 }],
      );
      expect(hydratedAssets).toHaveLength(1);
      expect((hydratedAssets[0]?.data as { extractedPages?: unknown }).extractedPages).toBeUndefined();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("child checksums clear on trash, restore via ENTITY_REGISTRY, and cascade on space move", async () => {
    const bundle = setupSyncBundle();
    try {
      const spA = asSpaceId("spc_a");
      const spB = asSpaceId("spc_b");
      seedSpace(bundle, spA, "Space A");
      seedSpace(bundle, spB, "Space B");
      seedDoc(bundle, "doc_out", spA, "outline", "Daily");

      bundle.db.insert(outlineNodes).values({ id: "nod_1", documentId: "doc_out", orderKey: "a0", contentMarkdown: "Task item", createdAt: TS, updatedAt: TS }).run();
      recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "outline_node", entityId: "nod_1", op: "put", scopeRootType: "document", scopeRootId: "doc_out", spaceId: spA, entitySubtype: "outline", visibility: "user", occurredAt: TS }], TS);

      await bundle.entityComment.createComment(WS_ID, {
        spaceId: spA,
        targetType: "document",
        targetId: "doc_out",
        bodyMarkdown: "Child comment",
        authorType: "human",
        authorName: "Owner",
      });

      const countChecksumsForDoc = () =>
        bundle.sqlite
          .query<{ cnt: number }, [string, string]>(
            `SELECT COUNT(*) AS cnt FROM sync_entity_checksums WHERE workspace_id = ? AND scope_root_type = 'document' AND scope_root_id = ?`,
          )
          .get(WS_ID, "doc_out")?.cnt ?? 0;

      expect(countChecksumsForDoc()).toBe(3);

      updateEntityChildrenSpaceInChecksumsSync(bundle.sqlite, WS_ID, "document", "doc_out", spB);
      const movedSpaces = bundle.sqlite
        .query<{ space_id: string }, [string]>(`SELECT DISTINCT space_id FROM sync_entity_checksums WHERE scope_root_id = ?`)
        .all("doc_out")
        .map((r) => r.space_id);
      expect(movedSpaces).toEqual([spB]);

      deleteScopeRootChildChecksumsSync(bundle.sqlite, WS_ID, "document", "doc_out");
      recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "document", entityId: "doc_out", op: "del", scopeRootType: "document", scopeRootId: "doc_out", spaceId: spB, occurredAt: TS }], TS);
      expect(countChecksumsForDoc()).toBe(0);

      recordRestoredEntityChildrenSync(bundle.sqlite, WS_ID, {
        entityType: "document",
        entityId: "doc_out",
        spaceId: spB,
        entitySubtype: "outline",
        visibility: "user",
      });
      recordSyncChangeSync(bundle.sqlite, WS_ID, [{ entityType: "document", entityId: "doc_out", op: "put", scopeRootType: "document", scopeRootId: "doc_out", spaceId: spB, entitySubtype: "outline", visibility: "user", occurredAt: TS }], TS);
      expect(countChecksumsForDoc()).toBe(3);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("listVisibleRootIds honors CVR_ROOT_ENTITY_TYPES, enforces Scope Pushdown, and hydrates V2 work/kernel entities", async () => {
    const bundle = setupSyncBundle();
    try {
      const spAllowed = asSpaceId("spc_allowed");
      const spDenied = asSpaceId("spc_denied");
      seedSpace(bundle, spAllowed, "Allowed");
      seedSpace(bundle, spDenied, "Denied");

      seedDoc(bundle, "doc_ok", spAllowed, "article", "Visible");
      seedDoc(bundle, "doc_bad_sp", spDenied, "article", "Hidden Space");
      seedDoc(bundle, "doc_bad_tag", spAllowed, "article", "Hidden Tag");
      await bundle.entityTag.attachTag(WS_ID, spAllowed, { entityType: "document", entityId: "doc_ok" }, "public");
      await bundle.entityTag.attachTag(WS_ID, spDenied, { entityType: "document", entityId: "doc_bad_sp" }, "public");
      await bundle.entityTag.attachTag(WS_ID, spAllowed, { entityType: "document", entityId: "doc_bad_tag" }, "secret");

      bundle.db.insert(workflowStates).values({ id: "wst_1", workspaceId: WS_ID, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS }).run();
      bundle.db.insert(projects).values({ id: "prj_ok", workspaceId: WS_ID, spaceId: spAllowed, slug: "proj-ok", keyPrefix: "POK", name: "Project OK", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(bundle.db, { entityType: "project", entityId: "prj_ok", workspaceId: WS_ID, spaceId: spAllowed });
      await bundle.entityTag.attachTag(WS_ID, spAllowed, { entityType: "project", entityId: "prj_ok" }, "public");

      bundle.db.insert(projectMilestones).values({ id: "pms_ok", workspaceId: WS_ID, projectId: "prj_ok", name: "M1", createdAt: TS, updatedAt: TS }).run();
      bundle.db.insert(tasks).values({ id: "tsk_ok", workspaceId: WS_ID, spaceId: spAllowed, projectId: "prj_ok", orderKey: "a0", title: "Task OK", statusId: "wst_1", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(bundle.db, { entityType: "task", entityId: "tsk_ok", workspaceId: WS_ID, spaceId: spAllowed });
      await bundle.entityTag.attachTag(WS_ID, spAllowed, { entityType: "task", entityId: "tsk_ok" }, "public");
      bundle.db.insert(taskReminders).values({ id: "trm_ok", workspaceId: WS_ID, taskId: "tsk_ok", fireAt: TS, createdAt: TS, updatedAt: TS }).run();

      const schema = await bundle.entityProperty.upsertPropertySchema(WS_ID, {
        entityType: "task",
        scopeType: "project",
        scopeId: "prj_ok",
        fields: [{ key: "env", label: "Env", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      });

      recordSyncChangeSync(bundle.sqlite, WS_ID, [
        { entityType: "project", entityId: "prj_ok", op: "put", scopeRootType: "project", scopeRootId: "prj_ok", spaceId: spAllowed, occurredAt: TS },
        { entityType: "project_milestone", entityId: "pms_ok", op: "put", scopeRootType: "project", scopeRootId: "prj_ok", spaceId: spAllowed, occurredAt: TS },
        { entityType: "task", entityId: "tsk_ok", op: "put", scopeRootType: "task", scopeRootId: "tsk_ok", spaceId: spAllowed, occurredAt: TS },
        { entityType: "task_reminder", entityId: "trm_ok", op: "put", scopeRootType: "task", scopeRootId: "tsk_ok", spaceId: spAllowed, occurredAt: TS },
      ], TS);

      bundle.db.insert(userPreferences).values([
        { workspaceId: WS_ID, principalKey: "user:alice", prefsJson: JSON.stringify({ appearance: { accentPreset: "sage" } }), updatedAt: TS },
        { workspaceId: WS_ID, principalKey: "user:bob", prefsJson: JSON.stringify({ appearance: { accentPreset: "terracotta" } }), updatedAt: TS },
      ]).run();
      recordSyncChangeSync(bundle.sqlite, WS_ID, [
        { entityType: "user_preferences", entityId: "user:alice", op: "put", scopeRootType: "user_preferences", scopeRootId: "user:alice", occurredAt: TS },
        { entityType: "user_preferences", entityId: "user:bob", op: "put", scopeRootType: "user_preferences", scopeRootId: "user:bob", occurredAt: TS },
      ], TS);

      const restrictedScope = {
        allowedSpaceIds: [spAllowed],
        allowedEntityTypes: ["document" as const, "project" as const, "task" as const, "project_milestone" as const, "task_reminder" as const, "entity_property_schema" as const, "user_preferences" as const],
        tagAllowlist: ["public"],
        principalKey: "user:alice",
      };

      const roots = await bundle.sync.listVisibleRootIds(WS_ID, restrictedScope);
      expect(roots.spaceIds).toEqual([]); // space entityType excluded by allowedEntityTypes
      expect(roots.roots.map((r) => r.entityType)).toEqual([...CVR_ROOT_ENTITY_TYPES]);
      const sliceIds = (t: string) => roots.roots.find((r) => r.entityType === t)?.entityIds ?? [];
      expect(sliceIds("document")).toEqual(["doc_ok"]);
      expect(sliceIds("project")).toEqual(["prj_ok"]);
      expect(sliceIds("task")).toEqual(["tsk_ok"]);

      const prefBuckets = await bundle.sync.computeScopedChecksumBuckets(WS_ID, restrictedScope, ["user_preferences"]);
      expect(prefBuckets.reduce((sum, b) => sum + b.count, 0)).toBe(1);

      const hydrated = await bundle.sync.hydrateEntitiesForSync(WS_ID, restrictedScope, [
        { entityType: "user_preferences", entityId: "user:alice", syncSeq: 1 },
        { entityType: "user_preferences", entityId: "user:bob", syncSeq: 2 },
        { entityType: "project_milestone", entityId: "pms_ok", syncSeq: 3 },
        { entityType: "task_reminder", entityId: "trm_ok", syncSeq: 4 },
        { entityType: "entity_property_schema", entityId: schema.id, syncSeq: 5 },
      ]);
      expect(hydrated.map((h) => `${h.entityType}:${h.entityId}`).sort()).toEqual([
        `entity_property_schema:${schema.id}`,
        "project_milestone:pms_ok",
        "task_reminder:trm_ok",
        "user_preferences:user:alice",
      ]);

      await bundle.sync.upsertClientAlias(WS_ID, { clientId: "cli_1", entityType: "document", clientEntityId: "doc_offline_tmp", canonicalEntityId: "doc_ok" });
      expect(await bundle.sync.resolveClientAlias(WS_ID, "cli_1", "document", "doc_offline_tmp")).toBe("doc_ok");

      await bundle.sync.saveAppliedMutation(WS_ID, { clientId: "cli_1", mutationId: "mut_1", clientSeq: 1, status: "applied", resultJson: JSON.stringify({ ok: true }) });
      expect((await bundle.sync.getAppliedMutation(WS_ID, "cli_1", "mut_1"))?.status).toBe("applied");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("[P1-1] aligns BACKFILL_SOURCES, upsertPropertySchema & buildSyncScopeWhereSql for workflow_state, entity_property_schema, saved_view & attachment_meta", async () => {
    const bundle = setupSyncBundle();
    try {
      const spA = asSpaceId("spc_a");
      const spB = asSpaceId("spc_b");
      seedSpace(bundle, spA, "Space A");
      seedSpace(bundle, spB, "Space B");
      seedDoc(bundle, "doc_a", spA);
      seedDoc(bundle, "doc_b", spB);

      bundle.db.insert(projects).values({ id: "prj_b", workspaceId: WS_ID, spaceId: spB, slug: "proj-b", keyPrefix: "PB", name: "Project B", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(bundle.db, { entityType: "project", entityId: "prj_b", workspaceId: WS_ID, spaceId: spB });

      // upsertPropertySchema auto-resolves spaceId from parent project
      const projSchema = await bundle.entityProperty.upsertPropertySchema(WS_ID, {
        entityType: "task",
        scopeType: "project",
        scopeId: "prj_b",
        fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      });
      expect(projSchema.spaceId).toBe(spB);

      // Seed legacy null-space project schema, global/space/project workflow_states, saved_views, and attachments, then run cold backfill
      bundle.db.insert(workflowStates).values([
        { id: "wst_global", workspaceId: WS_ID, scopeType: "workspace", name: "Global", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS },
        { id: "wst_spa", workspaceId: WS_ID, scopeType: "space", scopeId: spA, name: "SpaceA", category: "started", position: 1, isDefault: false, createdAt: TS, updatedAt: TS },
        { id: "wst_prjb", workspaceId: WS_ID, scopeType: "project", scopeId: "prj_b", name: "ProjB", category: "completed", position: 2, isDefault: false, createdAt: TS, updatedAt: TS },
      ]).run();
      bundle.db.insert(entityPropertySchemas).values({
        id: "eps_global", workspaceId: WS_ID, spaceId: null, entityType: "document", scopeType: "workspace", scopeId: null, fieldsJson: "[]", updatedAt: TS,
      }).run();
      bundle.db.insert(entityPropertySchemas).values({
        id: "eps_prjb_legacy", workspaceId: WS_ID, spaceId: null, entityType: "document", scopeType: "project", scopeId: "prj_b", fieldsJson: "[]", updatedAt: TS,
      }).run();
      bundle.db.insert(savedViews).values([
        { id: "svw_global", workspaceId: WS_ID, targetEntityType: "document", name: "All", filterJson: "{}", createdAt: TS, updatedAt: TS },
        { id: "svw_spb", workspaceId: WS_ID, targetEntityType: "document", name: "Only B", filterJson: JSON.stringify({ spaceId: spB }), createdAt: TS, updatedAt: TS },
      ]).run();
      const attA = await bundle.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 4, sha256: "sa", storageKey: "ka", filename: "a.txt" });
      const attB = await bundle.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 4, sha256: "sb", storageKey: "kb", filename: "b.txt" });
      const attUnbound = await bundle.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 4, sha256: "su", storageKey: "ku", filename: "u.txt" });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: spA, entityType: "document", entityId: "doc_a", attachmentId: attA.id, role: "inline" });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: spB, entityType: "document", entityId: "doc_b", attachmentId: attB.id, role: "inline" });

      bundle.sqlite.exec("DELETE FROM sync_entity_checksums; DELETE FROM sync_changelog;");
      backfillSyncChecksumsIfEmptySync(bundle.sqlite, WS_ID);

      // Space-A restricted client: bucket counts & bootstrap match exact visibility (no Space-B project states/schemas/saved_views/attachments, includes attA)
      const scopeA = { allowedSpaceIds: [spA], principalKey: "user:a" };
      const snapA = await bundle.sync.getBootstrapSnapshot(WS_ID, scopeA, { mode: "bootstrap_full" });
      const idsA = (et: string) => snapA.candidates.filter((c) => c.entityType === et).map((c) => c.entityId).sort();
      expect(idsA("workflow_state")).toEqual(["wst_global", "wst_spa"]);
      expect(idsA("entity_property_schema")).toEqual(["eps_global"]);
      expect(idsA("saved_view")).toEqual(["svw_global"]);
      expect(idsA("attachment_meta")).toEqual([attA.id]);
      const bucketsA = await bundle.sync.computeScopedChecksumBuckets(WS_ID, scopeA);
      expect(bucketsA.reduce((s, b) => s + b.count, 0)).toBe(snapA.candidates.length);
      expect(idsA("attachment_meta")).not.toContain(attUnbound.id);

      // Empty space allowlist sees only workspace-global workflow_state / schema / saved_view and 0 project/space/attachment items
      const scopeNone = { allowedSpaceIds: [] as SpaceId[], principalKey: "user:none" };
      const snapNone = await bundle.sync.getBootstrapSnapshot(WS_ID, scopeNone, { mode: "bootstrap_full" });
      expect(snapNone.candidates.map((c) => c.entityId).sort()).toEqual(["eps_global", "svw_global", "ws_default", "wst_global"]);
      const bucketsNone = await bundle.sync.computeScopedChecksumBuckets(WS_ID, scopeNone);
      expect(bucketsNone.reduce((s, b) => s + b.count, 0)).toBe(snapNone.candidates.length);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("[P1-1r2] cross-space move emits prevSpaceId sync_changelog puts for root-owned document and task child entities", async () => {
    const bundle = setupSyncBundle();
    try {
      const spRes = asSpaceId("spc_res_r2");
      const spPrj = asSpaceId("spc_prj_r2");
      seedSpace(bundle, spRes, "Res R2");
      seedSpace(bundle, spPrj, "Prj R2");
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      await repos.workflowState.ensureWorkspaceDefaultStates(WS_ID);
      const doc = await repos.document.createDocument(WS_ID, { spaceId: spRes, kind: "outline", title: "Move Outline", contentMarkdown: "" });
      const node = await repos.outline.createOutlineNode(WS_ID, { documentId: doc.id, parentNodeId: null, contentMarkdown: "Child bullet" });
      const docBinding = await repos.threadBinding.upsertThreadBinding(WS_ID, {
        target: { entityType: "document", entityId: doc.id },
        spaceId: spRes,
        adeKind: "codex",
        externalThreadId: "thr_doc_move_r2",
        title: "Doc Binding",
      });
      const art = await repos.attachment.createDocumentArtifact(WS_ID, {
        documentId: doc.id,
        title: "Art",
        htmlSource: "<p>ok</p>",
        fallbackMarkdown: "ok",
        capabilities: {},
        sources: [],
        heightPx: 200,
        sha256: "a".repeat(64),
      });

      const task = await repos.task.createTask(WS_ID, { spaceId: spRes, title: "Move Task" });
      const rem = await repos.taskReminder.createReminder(WS_ID, task.id, { fireAt: "2026-12-20T00:00:00.000Z", channel: "in_app" });
      const foc = await repos.focusSession.startFocusSession(WS_ID, asUserId("usr_owner"), { taskId: task.id, mode: "pomodoro", plannedMinutes: 25 });
      const taskBinding = await repos.threadBinding.upsertThreadBinding(WS_ID, {
        target: { entityType: "task", entityId: task.id },
        spaceId: spRes,
        adeKind: "claude",
        externalThreadId: "thr_task_move_r2",
        title: "Task Binding",
      });

      // Nested taskFilter.spaceId saved view is scoped to spPrj
      const nestedView = await repos.savedView.createSavedView(WS_ID, {
        targetEntityType: "task",
        name: "Prj Task View",
        filter: { taskFilter: { spaceId: spPrj } },
      });
      const snapRes = await bundle.sync.getBootstrapSnapshot(WS_ID, { allowedSpaceIds: [spRes], principalKey: "user:a" }, { mode: "bootstrap_full" });
      expect(snapRes.candidates.some((c) => c.entityId === nestedView.id)).toBe(false);

      const stateBefore = await bundle.sync.getWorkspaceState(WS_ID);
      await repos.document.updateDocument(WS_ID, doc.id, { spaceId: spPrj });
      await repos.task.updateTask(WS_ID, task.id, { spaceId: spPrj });

      const changes = await bundle.sync.listChangelogSince(WS_ID, stateBefore!.currentSeq, { limit: 200 });
      const byKey = new Map(changes.map((c) => [`${c.entityType}:${c.entityId}`, c]));
      for (const expectedKey of [
        `document:${doc.id}`,
        `outline_node:${node.id}`,
        `thread_binding:${docBinding.id}`,
        `document_artifact:${art.id}`,
        `task:${task.id}`,
        `task_reminder:${rem.id}`,
        `focus_session:${foc.id}`,
        `thread_binding:${taskBinding.id}`,
      ]) {
        const entry = byKey.get(expectedKey);
        expect(entry, `missing changelog entry for ${expectedKey}`).toBeDefined();
        expect(entry?.spaceId).toBe(spPrj);
        expect(entry?.prevSpaceIds).toContain(spRes);
      }
    } finally {
      bundle.sqlite.close();
    }
  });
});
