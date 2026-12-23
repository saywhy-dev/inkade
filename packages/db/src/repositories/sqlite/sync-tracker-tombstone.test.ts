import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "../../index.ts";
import { documents, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { ensureSyncWorkspaceStateSync, recordSyncChangeSync } from "./sync-tracker.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");

function parseSortedJsonArray(raw: string | null | undefined): string[] {
  return (JSON.parse(raw ?? "[]") as string[]).sort();
}

describe("sync changelog previous-space, subtype, and cumulative tag tracking", () => {
  test("records prev_space_id across moves while avoiding phantom leakage for entities already created there", () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const allowed = asSpaceId("spc_allowed");
      const outsider = asSpaceId("spc_outsider");
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values([
        { id: allowed, workspaceId: WS_ID, slug: "allowed", name: "Allowed", createdAt: TS, updatedAt: TS },
        { id: outsider, workspaceId: WS_ID, slug: "outsider", name: "Outsider", createdAt: TS, updatedAt: TS },
      ]).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_mig", workspaceId: WS_ID, spaceId: allowed, createdAt: TS, updatedAt: TS });
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_out", workspaceId: WS_ID, spaceId: outsider, createdAt: TS, updatedAt: TS });
      db.insert(documents).values([
        { id: "doc_mig", workspaceId: WS_ID, spaceId: allowed, kind: "article", title: "migrated", slug: "mig", createdAt: TS, updatedAt: TS },
        { id: "doc_out", workspaceId: WS_ID, spaceId: outsider, kind: "article", title: "outsider", slug: "out", createdAt: TS, updatedAt: TS },
      ]).run();

      recordSyncChangeSync(sqlite, WS_ID, [
        { entityType: "document", entityId: "doc_mig", op: "put", scopeRootType: "document", scopeRootId: "doc_mig", spaceId: allowed, entitySubtype: "article", visibility: "user", occurredAt: TS },
        { entityType: "document", entityId: "doc_out", op: "put", scopeRootType: "document", scopeRootId: "doc_out", spaceId: outsider, entitySubtype: "article", visibility: "user", occurredAt: TS },
      ], TS);

      const readRow = (documentId: string) =>
        sqlite.query<{ space_id: string | null; prev_space_id: string | null }, [string]>(`SELECT space_id, prev_space_id FROM sync_changelog WHERE entity_type = 'document' AND entity_id = ?`).get(documentId);

      expect(readRow("doc_mig")?.prev_space_id).toBeNull();
      expect(readRow("doc_out")?.prev_space_id).toBeNull();

      recordSyncChangeSync(sqlite, WS_ID, [
        { entityType: "document", entityId: "doc_mig", op: "put", scopeRootType: "document", scopeRootId: "doc_mig", spaceId: outsider, entitySubtype: "article", visibility: "user", occurredAt: TS },
        { entityType: "document", entityId: "doc_out", op: "put", scopeRootType: "document", scopeRootId: "doc_out", spaceId: outsider, entitySubtype: "article", visibility: "user", occurredAt: TS },
      ], TS);

      expect(readRow("doc_mig")).toEqual({ space_id: outsider, prev_space_id: allowed });
      expect(readRow("doc_out")?.prev_space_id).toBe(outsider);
    } finally {
      sqlite.close();
    }
  });

  test("accumulates every historical space through chained A -> B -> C moves", () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const spaceA = asSpaceId("spc_a");
      const spaceB = asSpaceId("spc_b");
      const spaceC = asSpaceId("spc_c");
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values([
        { id: spaceA, workspaceId: WS_ID, slug: "a", name: "A", createdAt: TS, updatedAt: TS },
        { id: spaceB, workspaceId: WS_ID, slug: "b", name: "B", createdAt: TS, updatedAt: TS },
        { id: spaceC, workspaceId: WS_ID, slug: "c", name: "C", createdAt: TS, updatedAt: TS },
      ]).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_chain", workspaceId: WS_ID, spaceId: spaceA, createdAt: TS, updatedAt: TS });
      db.insert(documents).values({ id: "doc_chain", workspaceId: WS_ID, spaceId: spaceA, kind: "article", title: "chained", slug: "chained", createdAt: TS, updatedAt: TS }).run();

      for (const sp of [spaceA, spaceB, spaceC]) {
        db.update(documents).set({ spaceId: sp }).where(eq(documents.id, "doc_chain")).run();
        recordSyncChangeSync(sqlite, WS_ID, [
          { entityType: "document", entityId: "doc_chain", op: "put", scopeRootType: "document", scopeRootId: "doc_chain", spaceId: sp, entitySubtype: "article", visibility: "user", occurredAt: TS },
        ], TS);
      }

      const row = sqlite
        .query<{ space_id: string | null; prev_space_id: string | null; prev_space_ids_json: string | null }, [string]>(
          `SELECT space_id, prev_space_id, prev_space_ids_json FROM sync_changelog WHERE entity_type = 'document' AND entity_id = ?`,
        )
        .get("doc_chain");

      expect(row?.space_id).toBe(spaceC);
      expect(row?.prev_space_id).toBe(spaceB);
      expect(parseSortedJsonArray(row?.prev_space_ids_json)).toEqual([spaceA, spaceB].sort());
    } finally {
      sqlite.close();
    }
  });

  test("snapshots entitySubtype in prev_subtypes_json and cumulative entity_tags in prev_tags_json across tag removal & trash", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const entityTagRepo = kernel.object;
      const spRes = asSpaceId("spc_research");
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: spRes, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS }).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_tags", workspaceId: WS_ID, spaceId: spRes });
      db.insert(documents).values({ id: "doc_tags", workspaceId: WS_ID, spaceId: spRes, kind: "article", title: "tags", slug: "tags", createdAt: TS, updatedAt: TS }).run();

      await entityTagRepo.replaceTagsForEntity(WS_ID, spRes, { entityType: "document", entityId: "doc_tags" }, ["keep", "research"]);
      recordSyncChangeSync(sqlite, WS_ID, [
        { entityType: "document", entityId: "doc_tags", op: "put", scopeRootType: "document", scopeRootId: "doc_tags", spaceId: spRes, entitySubtype: "article", visibility: "user", occurredAt: TS },
      ], TS);

      const readSnapshot = () =>
        sqlite
          .query<{ prev_subtypes_json: string | null; prev_tags_json: string | null }, [string]>(
            `SELECT prev_subtypes_json, prev_tags_json FROM sync_changelog WHERE entity_type = 'document' AND entity_id = ?`,
          )
          .get("doc_tags");

      expect(parseSortedJsonArray(readSnapshot()?.prev_subtypes_json)).toEqual(["article"]);
      expect(parseSortedJsonArray(readSnapshot()?.prev_tags_json)).toEqual(["keep", "research"]);

      await entityTagRepo.replaceTagsForEntity(WS_ID, spRes, { entityType: "document", entityId: "doc_tags" }, ["research"]);
      recordSyncChangeSync(sqlite, WS_ID, [
        { entityType: "document", entityId: "doc_tags", op: "del", scopeRootType: "document", scopeRootId: "doc_tags", spaceId: spRes, entitySubtype: "article", visibility: "user", occurredAt: TS },
      ], TS);

      expect(parseSortedJsonArray(readSnapshot()?.prev_tags_json)).toEqual(["keep", "research"]);
      expect(parseSortedJsonArray(readSnapshot()?.prev_subtypes_json)).toEqual(["article"]);
    } finally {
      sqlite.close();
    }
  });

  test("accumulates trust tiers for trust-scoped roots and stays silent for never-trusted entities", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const spRes = asSpaceId("spc_research");
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: spRes, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS }).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_trust_downgrade", workspaceId: WS_ID, spaceId: spRes, createdAt: TS, updatedAt: TS });
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_trust_external", workspaceId: WS_ID, spaceId: spRes, trustTier: "external_clip", createdAt: TS, updatedAt: TS });
      db.insert(documents).values([
        { id: "doc_trust_downgrade", workspaceId: WS_ID, spaceId: spRes, kind: "article", title: "downgrade", slug: "downgrade", createdAt: TS, updatedAt: TS },
        { id: "doc_trust_external", workspaceId: WS_ID, spaceId: spRes, kind: "clip", title: "external", slug: "external", createdAt: TS, updatedAt: TS, trustTier: "external_clip" },
      ]).run();

      for (const docId of ["doc_trust_downgrade", "doc_trust_external"]) {
        recordSyncChangeSync(sqlite, WS_ID, [
          { entityType: "document", entityId: docId, op: "put", scopeRootType: "document", scopeRootId: docId, spaceId: spRes, entitySubtype: "article", visibility: "user", occurredAt: TS },
        ], TS);
      }

      db.update(documents).set({ trustTier: "external_clip" }).where(eq(documents.id, "doc_trust_downgrade")).run();
      db.update(documents).set({ title: "external updated" }).where(eq(documents.id, "doc_trust_external")).run();
      for (const docId of ["doc_trust_downgrade", "doc_trust_external"]) {
        recordSyncChangeSync(sqlite, WS_ID, [
          { entityType: "document", entityId: docId, op: "put", scopeRootType: "document", scopeRootId: docId, spaceId: spRes, entitySubtype: "article", visibility: "user", occurredAt: TS },
        ], TS);
      }

      const readTrustSnapshot = (docId: string) =>
        sqlite
          .query<{ prev_trust_tiers_json: string | null }, [string]>(
            `SELECT prev_trust_tiers_json FROM sync_changelog WHERE entity_type = 'document' AND entity_id = ?`,
          )
          .get(docId)?.prev_trust_tiers_json;

      expect(parseSortedJsonArray(readTrustSnapshot("doc_trust_downgrade"))).toEqual([
        "external_clip",
        "owner_authored",
      ]);
      expect(parseSortedJsonArray(readTrustSnapshot("doc_trust_external"))).toEqual(["external_clip"]);

      const task = await kernel.work.createTask(
        WS_ID,
        { spaceId: spRes, title: "trust downgrade task" },
        { trustTier: "owner_authored" },
      );
      await kernel.work.updateTask(WS_ID, task.id, {}, { trustTier: "external_ingest" });
      const taskSnapshot = sqlite
        .query<{ prev_trust_tiers_json: string | null }, [string]>(
          `SELECT prev_trust_tiers_json FROM sync_changelog WHERE entity_type = 'task' AND entity_id = ?`,
        )
        .get(task.id)?.prev_trust_tiers_json;
      expect(parseSortedJsonArray(taskSnapshot)).toEqual(["external_ingest", "owner_authored"]);
    } finally {
      sqlite.close();
    }
  });

  test("[P1-2] hardDeleteDocument writes sync_changelog tombstone before FK cascade deletes dynamic entity_tags", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const docRepo = kernel.proseTree;
      const entityTagRepo = kernel.object;
      const spRes = asSpaceId("spc_research");
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: spRes, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS }).run();

      const doc = await docRepo.createDocument(WS_ID, { spaceId: spRes, kind: "article", title: "Delete Me", contentMarkdown: "Body without inline tags" });
      await entityTagRepo.attachTag(WS_ID, spRes, { entityType: "document", entityId: doc.id }, "dyn-tag");
      await docRepo.hardDeleteDocument(WS_ID, doc.id);

      const tombstone = sqlite
        .query<{ op: string; prev_tags_json: string | null }, [string]>(
          `SELECT op, prev_tags_json FROM sync_changelog WHERE entity_type = 'document' AND entity_id = ?`,
        )
        .get(doc.id);
      expect(tombstone?.op).toBe("del");
      expect(parseSortedJsonArray(tombstone?.prev_tags_json)).toEqual(["dyn-tag"]);
      expect(
        sqlite.query<{ cnt: number }, [string, string]>("SELECT count(*) AS cnt FROM sync_entity_checksums WHERE scope_root_id = ? OR entity_id = ?").get(doc.id, doc.id)?.cnt,
      ).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  test("ensureSyncWorkspaceStateSync throws when workspace state row is still missing after insert", () => {
    const { sqlite } = createSqliteDatabase(":memory:");
    try {
      sqlite.exec(`
        CREATE TRIGGER block_sync_workspace_state_insert
        BEFORE INSERT ON sync_workspace_state
        BEGIN
          SELECT RAISE(IGNORE);
        END;
      `);
      expect(() => ensureSyncWorkspaceStateSync(sqlite, "ws_missing", TS)).toThrow(
        'sync_workspace_state row for workspace "ws_missing" not found after creation',
      );
    } finally {
      sqlite.close();
    }
  });
});
