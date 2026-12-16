import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { initializeSqliteSyncSchema } from "./schema.ts";
import {
  deletePropertyAndTagIndexesForKeysInTx,
  extractReplicaEntityProperties,
  extractSchemaTargetEntityType,
  loadReplicaSchemaCatalogInTx,
  rebuildEntityPropertyIndexInTx,
  reconcileSchemaAndSpaceDriftInTx,
  syncReplicaEntityTagsInTx,
} from "./property-index.ts";
import type { ReplicaQueryEntity, SqliteExecutor } from "../types/index.ts";

function createExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
    },
  };
}

function makeQueryEntity(
  entityType: ReplicaQueryEntity["entityType"],
  entityId: string,
  spaceId: string | null,
  data: unknown,
): ReplicaQueryEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: spaceId ? asSpaceId(spaceId) : null,
    scopeRootType: entityType,
    scopeRootId: entityId,
    syncSeq: 1,
    version: 1,
    updatedAt: "2026-12-15T00:00:00.000Z",
    data,
  };
}

describe("sqlite/property-index unit coverage", () => {
  test("extractReplicaEntityProperties and extractSchemaTargetEntityType handle built-in, custom:*, and fallback shapes", () => {
    expect(extractReplicaEntityProperties({ entityType: "document", data: "invalid" })).toBeNull();
    expect(
      extractReplicaEntityProperties({
        entityType: "document",
        data: { properties: { score: 10 } },
      }),
    ).toEqual({ score: 10 });
    expect(
      extractReplicaEntityProperties({
        entityType: "custom:invoice",
        data: { data: { amount: 42 } },
      }),
    ).toEqual({ amount: 42 });
    expect(extractReplicaEntityProperties({ entityType: "document", data: {} })).toBeNull();

    expect(
      extractSchemaTargetEntityType(
        makeQueryEntity("entity_property_schema", "eps_1", null, { entityType: "document" }),
      ),
    ).toBe("document");
    expect(
      extractSchemaTargetEntityType(
        makeQueryEntity("entity_property_schema", "eps_2", null, { entityType: "custom:invoice" }),
      ),
    ).toBe("custom:invoice");
    expect(
      extractSchemaTargetEntityType(
        makeQueryEntity("entity_property_schema", "eps_3", null, { entityType: "INVALID_TYPE" }),
      ),
    ).toBe("*");
    expect(
      extractSchemaTargetEntityType(makeQueryEntity("entity_property_schema", "eps_4", null, null)),
    ).toBe("*");
  });

  test("loadReplicaSchemaCatalogInTx, rebuildEntityPropertyIndexInTx, and syncReplicaEntityTagsInTx cover inheritance, cycles, booleans, and deletions", async () => {
    const db = new Database(":memory:");
    const exec = createExecutor(db);
    try {
      await initializeSqliteSyncSchema(exec);

      // Seed spaces with a cycle between spc_a and spc_b + valid spc_child -> spc_a
      const insertEntity = (e: ReplicaQueryEntity) =>
        exec.run(
          `INSERT INTO local_replica_entities (
            entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
            sync_seq, version, updated_at, data_json, oversize
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          [
            e.key,
            e.entityType,
            e.entityId,
            e.spaceId,
            e.scopeRootType,
            e.scopeRootId,
            e.syncSeq,
            e.version,
            e.updatedAt,
            JSON.stringify(e.data),
          ],
        );

      // Non-custom entity does not read nested `data` field; custom without `data` returns null
      expect(
        extractReplicaEntityProperties({ entityType: "document", data: { data: { nested: 1 } } }),
      ).toBeNull();
      expect(
        extractReplicaEntityProperties({ entityType: "custom:invoice", data: { title: "No data" } }),
      ).toBeNull();

      // Root space with parentId = null + template schema + mixed field array filtering
      await insertEntity(makeQueryEntity("space", "spc_root", null, { id: "spc_root", parentId: null }));
      await insertEntity(makeQueryEntity("space", "spc_a", null, { id: "spc_a", parentId: "spc_b" }));
      await insertEntity(makeQueryEntity("space", "spc_b", null, { id: "spc_b", parentId: "spc_a" }));
      await insertEntity(makeQueryEntity("space", "spc_child", null, { id: "spc_child", parentId: "spc_a" }));

      // Valid workspace + space + project schemas + deleted/invalid schemas
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_ws", null, {
          entityType: "task",
          scopeType: "workspace",
          scopeId: null,
          schemaVersion: "bad_ver",
          fields: [
            { key: "flag", label: "Flag", type: "checkbox", options: [] },
            { bad: "missing_key" },
            { key: "bad_type", type: 999 },
          ],
        }),
      );
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_tpl", null, {
          entityType: "document",
          scopeType: "template",
          scopeId: "tpl_1",
          schemaVersion: 4,
          fields: [{ key: "tpl_field", label: "Tpl", type: "text", options: [] }],
        }),
      );
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_spc", "spc_a", {
          entityType: "task",
          scopeType: "space",
          scopeId: "spc_a",
          schemaVersion: 2,
          fields: [{ key: "estimate", label: "Estimate", type: "number", options: [] }],
        }),
      );
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_prj", "spc_child", {
          entityType: "task",
          scopeType: "project",
          scopeId: "prj_1",
          schemaVersion: 5,
          fields: [{ key: "stage", label: "Stage", type: "text", options: [] }],
        }),
      );
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_del", "spc_child", {
          entityType: "task",
          scopeType: "space",
          scopeId: "spc_child",
          deletedAt: "2026-12-15T00:00:00.000Z",
          fields: [{ key: "ignored", label: "Ignored", type: "text", options: [] }],
        }),
      );
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_bad", null, {
          entityType: "task",
          scopeType: "unknown_scope",
          fields: "not-an-array",
        }),
      );

      const catalog = await loadReplicaSchemaCatalogInTx(exec);
      expect(catalog.schemas).toHaveLength(4);
      expect(catalog.schemas.find((s) => s.scopeType === "workspace")?.schemaVersion).toBe(1);
      expect(catalog.schemas.find((s) => s.scopeType === "template")?.schemaVersion).toBe(4);
      expect(catalog.schemas.find((s) => s.scopeType === "workspace")?.fields).toHaveLength(1);
      expect(catalog.spaceParentById.get("spc_child")).toBe("spc_a");

      const taskEntry = makeQueryEntity("task", "tsk_prop_1", "spc_child", {
        id: "tsk_prop_1",
        projectId: "prj_1",
        properties: { flag: true, estimate: 7, stage: "active" },
        tags: [" #ops/run ", "", 123],
      });
      await insertEntity(taskEntry);
      await rebuildEntityPropertyIndexInTx(exec, taskEntry, catalog);
      await syncReplicaEntityTagsInTx(exec, taskEntry);

      const propRows = await exec.all<{
        readonly field_key: string;
        readonly value_bool: number | null;
        readonly value_num_int: number | null;
        readonly value_text: string | null;
      }>("SELECT field_key, value_bool, value_num_int, value_text FROM local_replica_property_index ORDER BY field_key");
      expect(propRows).toEqual([
        { field_key: "estimate", value_bool: null, value_num_int: 70000, value_text: null },
        { field_key: "flag", value_bool: 1, value_num_int: null, value_text: null },
        { field_key: "stage", value_bool: null, value_num_int: null, value_text: "active" },
      ]);

      const taskNoProj = makeQueryEntity("task", "tsk_prop_no_proj", "spc_root", {
        id: "tsk_prop_no_proj",
        properties: { flag: false },
      });
      await insertEntity(taskNoProj);
      await rebuildEntityPropertyIndexInTx(exec, taskNoProj, catalog);
      const noProjRow = await exec.get<{ readonly value_bool: number | null }>(
        "SELECT value_bool FROM local_replica_property_index WHERE entity_id = 'tsk_prop_no_proj'",
      );
      expect(noProjRow?.value_bool).toBe(0);

      await syncReplicaEntityTagsInTx(
        exec,
        makeQueryEntity("entity_tag", "et_missing_type", "spc_child", {
          entityId: "tsk_prop_1",
          tagKey: "bad",
          deletedAt: null,
        }),
      );
      await syncReplicaEntityTagsInTx(
        exec,
        makeQueryEntity("entity_tag", "et_missing_id", "spc_child", {
          entityType: "task",
          tagKey: "bad",
          deletedAt: null,
        }),
      );
      await rebuildEntityPropertyIndexInTx(
        exec,
        makeQueryEntity("document", asDocumentId("doc_no_props"), "spc_child", { title: "No props" }),
        catalog,
      );

      // Deleted or blank entity_tag clears prior tag row and ignores invalid tag inputs
      const activeTag = makeQueryEntity("entity_tag", "et_1", "spc_child", {
        entityType: "task",
        entityId: "tsk_prop_1",
        tagKey: "#extra",
        deletedAt: null,
      });
      await syncReplicaEntityTagsInTx(exec, activeTag);
      await syncReplicaEntityTagsInTx(
        exec,
        makeQueryEntity("entity_tag", "et_blank", "spc_child", {
          entityType: "task",
          entityId: "tsk_prop_1",
          tagKey: "#   ",
          deletedAt: null,
        }),
      );
      await syncReplicaEntityTagsInTx(
        exec,
        makeQueryEntity("entity_tag", "et_1", "spc_child", {
          entityType: "task",
          entityId: "tsk_prop_1",
          tagKey: "#extra",
          deletedAt: "2026-12-15T01:00:00.000Z",
        }),
      );
      const tags = await exec.all<{ readonly tag_key: string }>(
        "SELECT tag_key FROM local_replica_tags ORDER BY tag_key",
      );
      expect(tags.map((t) => t.tag_key)).toEqual(["ops/run"]);

      // Reconcile wildcard schema drift while respecting alreadyReindexedKeys, then space drift
      const docWithProps = makeQueryEntity("document", asDocumentId("doc_reconcile"), "spc_child", {
        id: "doc_reconcile",
        properties: { priority: 9 },
      });
      await insertEntity(docWithProps);
      await insertEntity(
        makeQueryEntity("entity_property_schema", "eps_doc_ws", null, {
          entityType: "document",
          scopeType: "workspace",
          scopeId: null,
          schemaVersion: 1,
          fields: [{ key: "priority", label: "Priority", type: "number", options: [] }],
        }),
      );
      await reconcileSchemaAndSpaceDriftInTx(exec, new Set(), new Set(), new Set());
      await reconcileSchemaAndSpaceDriftInTx(
        exec,
        new Set(["*"]),
        new Set(),
        new Set([taskEntry.key]),
      );
      const docProps = await exec.all<{ readonly field_key: string }>(
        "SELECT field_key FROM local_replica_property_index WHERE entity_id = 'doc_reconcile'",
      );
      expect(docProps.map((p) => p.field_key)).toEqual(["priority"]);

      // Space-only drift (empty touchedSchemaTargetTypes) cascades from spc_a -> spc_child -> doc_reconcile
      await exec.run("DELETE FROM local_replica_property_index WHERE entity_id = 'doc_reconcile'");
      await reconcileSchemaAndSpaceDriftInTx(exec, new Set(), new Set(["spc_a"]), new Set());
      const spaceDriftDocProps = await exec.all<{ readonly field_key: string }>(
        "SELECT field_key FROM local_replica_property_index WHERE entity_id = 'doc_reconcile'",
      );
      expect(spaceDriftDocProps.map((p) => p.field_key)).toEqual(["priority"]);

      // Delete >400 keys in chunks + verify custom:invoice:id cleanup via lastIndexOf(":")
      await exec.run(
        "INSERT INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key) VALUES ('custom:invoice', 'inv_1', 'billing', 'custom:invoice:inv_1')",
      );
      await exec.run(
        "INSERT INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key) VALUES ('entity_tag', 'et_1', 'keep_tag', 'other:source')",
      );
      await exec.run(
        "INSERT INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key) VALUES ('', 'leading', 'keep_leading', 'other:source2')",
      );
      const keysToDelete = [
        "custom:invoice:inv_1",
        "entity_tag:et_1",
        ":leading",
        "malformed_no_colon",
        ...Array.from({ length: 405 }, (_, i) => `document:doc_bulk_${i}`),
      ];
      await deletePropertyAndTagIndexesForKeysInTx(exec, keysToDelete);
      const remainingTags = await exec.all<{ readonly tag_key: string }>(
        "SELECT tag_key FROM local_replica_tags WHERE entity_type IN ('custom:invoice', 'entity_tag', '') ORDER BY tag_key",
      );
      expect(remainingTags.map((t) => t.tag_key)).toEqual(["keep_leading", "keep_tag"]);
    } finally {
      db.close();
    }
  });
});
