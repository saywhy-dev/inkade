import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asUserId,
  CORE_ENTITY_TYPES,
  stripMarkdownToPlainText,
} from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  normalizeLocalVaultLink,
  normalizeLocalVaultProject,
  normalizeLocalVaultTask,
} from "../shell/local-vault-queries.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { removeKvKey, writeKvString } from "./kv.ts";
import { createLocalVaultAdapter } from "./local-vault-adapter.ts";
import { createLocalVaultId } from "./local-vault-id.ts";
import { LocalVaultCorruptEntityError } from "./local-vault-sqlite-ops.ts";
import { LocalVaultWriter, openLocalVaultStore } from "./local-vault-store.ts";

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const exec: SqliteExecutor = {
    exec(sql: string) {
      db.exec(sql);
      return Promise.resolve();
    },
    run(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const info = stmt.run(...((params ?? []) as Parameters<typeof stmt.run>));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const row = stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null | undefined;
      return Promise.resolve(row ?? null);
    },
    all<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      return Promise.resolve(stmt.all(...((params ?? []) as Parameters<typeof stmt.all>)) as T[]);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return exec;
}

const openDbs: Database[] = [];

async function openTestVault(): Promise<{ readonly executor: SqliteExecutor; readonly writer: LocalVaultWriter }> {
  const db = new Database(":memory:");
  openDbs.push(db);
  const executor = createBunSqliteExecutor(db);
  const vaultId = createLocalVaultId();
  const handle = await openLocalVaultStore(vaultId, { executor });
  return { executor, writer: new LocalVaultWriter({ handle }) };
}

async function captureCorruptEntityError(action: () => Promise<void>): Promise<LocalVaultCorruptEntityError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof LocalVaultCorruptEntityError) return error;
    throw error;
  }
  throw new Error("Expected LocalVaultCorruptEntityError");
}

beforeAll(async () => {
  await ensureRnModuleMocks();
});

beforeEach(() => {
  removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
});

afterEach(() => {
  removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
  for (const db of openDbs.splice(0)) db.close();
});

describe("local vault writer storage contracts", () => {
  test("fails closed on corrupt JSON and legal non-object JSON without overwriting document or task rows", async () => {
    const { executor, writer } = await openTestVault();
    await writer.upsertDocument({
      id: "doc_corrupt_1",
      spaceId: "spc_1",
      kind: "article",
      title: "Original document",
      contentMarkdown: "# Original",
    });
    const beforeDoc = await executor.get<{ readonly version: number; readonly data_json: string }>(
      "SELECT version, data_json FROM local_replica_entities WHERE entity_key = ?",
      ["document:doc_corrupt_1"],
    );
    expect(beforeDoc).not.toBeNull();

    for (const [raw, reason] of [
      ["{not-json", "json_parse_failed"],
      ["[]", "non_object_json"],
      ["42", "non_object_json"],
      ["null", "non_object_json"],
      ['"abc"', "non_object_json"],
    ] as const) {
      await executor.run(
        "UPDATE local_replica_entities SET data_json = ? WHERE entity_key = ?",
        [raw, "document:doc_corrupt_1"],
      );
      const error = await captureCorruptEntityError(() =>
        writer.upsertDocument({
          id: "doc_corrupt_1",
          spaceId: "spc_1",
          kind: "article",
          title: "Overwritten",
          contentMarkdown: "Overwritten body",
        }),
      );
      expect(error.entityType).toBe(CORE_ENTITY_TYPES.byKey.Document);
      expect(error.entityId).toBe("doc_corrupt_1");
      expect(error.reason).toBe(reason);
      const row = await executor.get<{ readonly version: number; readonly data_json: string }>(
        "SELECT version, data_json FROM local_replica_entities WHERE entity_key = ?",
        ["document:doc_corrupt_1"],
      );
      expect(row?.data_json).toBe(raw);
      expect(row?.version).toBe(beforeDoc?.version);
    }

    await writer.upsertTask({
      id: "tsk_corrupt_1",
      spaceId: "spc_1",
      title: "Original task",
    });
    const beforeTask = await executor.get<{ readonly version: number; readonly data_json: string }>(
      "SELECT version, data_json FROM local_replica_entities WHERE entity_key = ?",
      ["task:tsk_corrupt_1"],
    );
    expect(beforeTask).not.toBeNull();

    for (const [raw, reason] of [
      ["{not-json", "json_parse_failed"],
      ["[]", "non_object_json"],
      ["42", "non_object_json"],
    ] as const) {
      await executor.run(
        "UPDATE local_replica_entities SET data_json = ? WHERE entity_key = ?",
        [raw, "task:tsk_corrupt_1"],
      );
      const error = await captureCorruptEntityError(() =>
        writer.upsertTask({
          id: "tsk_corrupt_1",
          spaceId: "spc_1",
          title: "Overwritten task",
        }),
      );
      expect(error.entityType).toBe(CORE_ENTITY_TYPES.byKey.Task);
      expect(error.entityId).toBe("tsk_corrupt_1");
      expect(error.reason).toBe(reason);
      const row = await executor.get<{ readonly version: number; readonly data_json: string }>(
        "SELECT version, data_json FROM local_replica_entities WHERE entity_key = ?",
        ["task:tsk_corrupt_1"],
      );
      expect(row?.data_json).toBe(raw);
      expect(row?.version).toBe(beforeTask?.version);
    }
  });

  test("upsertDocument writes plain-text contentText and preserves sourceMeta, triage, readingMinutes, and aliases", async () => {
    const { executor, writer } = await openTestVault();
    const markdown = "# Heading\n\n**Bold** and [link](https://example.com).";
    const sourceMeta = { url: "https://example.com/article", capturedAt: "2026-12-23T00:00:00.000Z" };
    const triage = {
      archived: true,
      snoozedUntil: null,
      markedUnread: true,
      noteMarkdown: "Follow up",
    };
    await writer.upsertDocument({
      id: "doc_preserve_1",
      spaceId: "spc_1",
      kind: "article",
      title: "Preserve fields",
      contentMarkdown: markdown,
      sourceMeta,
      triage,
      readingMinutes: 3,
      aliases: ["Alias One", "Alias Two"],
    });
    const row = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = ?",
      ["document:doc_preserve_1"],
    );
    const data = JSON.parse(row?.data_json ?? "{}") as Record<string, unknown>;
    expect(data["contentText"]).toBe(stripMarkdownToPlainText(markdown));
    expect(data["sourceMeta"]).toEqual(sourceMeta);
    expect(data["triage"]).toEqual(triage);
    expect(data["readingMinutes"]).toBe(3);
    expect(data["aliases"]).toEqual(["Alias One", "Alias Two"]);

    await writer.upsertDocument({
      id: "doc_preserve_1",
      spaceId: "spc_1",
      kind: "article",
      title: "Preserve fields updated",
      contentMarkdown: "## Updated\n\nPlain *body*.",
    });
    const updatedRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = ?",
      ["document:doc_preserve_1"],
    );
    const updated = JSON.parse(updatedRow?.data_json ?? "{}") as Record<string, unknown>;
    expect(updated["contentText"]).toBe(stripMarkdownToPlainText("## Updated\n\nPlain *body*."));
    expect(updated["sourceMeta"]).toEqual(sourceMeta);
    expect(updated["triage"]).toEqual(triage);
    expect(updated["readingMinutes"]).toBe(3);
    expect(updated["aliases"]).toEqual(["Alias One", "Alias Two"]);
  });

  test("patchOutlineNodes partial updates preserve existing noteMarkdown, collapsed, authorship, binding, and embedded entity", async () => {
    const { executor, writer } = await openTestVault();
    await writer.upsertDocument({
      id: "doc_outline_1",
      spaceId: "spc_1",
      kind: "outline",
      title: "Outline doc",
    });
    const embeddedEntity = {
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: "tsk_embedded_1",
    };
    await writer.patchOutlineNodes("doc_outline_1", [
      {
        op: "upsert",
        node: {
          id: "nod_preserve_1",
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Initial node",
          noteMarkdown: "Keep this note",
          checked: true,
          collapsed: true,
          authorType: "agent",
          authorId: "usr_agent_1",
          sourceBindingId: "bnd_source_1",
          embeddedEntity,
        },
      },
    ]);
    await writer.patchOutlineNodes("doc_outline_1", [
      {
        op: "upsert",
        node: { id: "nod_preserve_1", contentMarkdown: "Updated node" },
      },
    ]);
    const row = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = ?",
      ["outline_node:nod_preserve_1"],
    );
    const data = JSON.parse(row?.data_json ?? "{}") as Record<string, unknown>;
    expect(data["contentMarkdown"]).toBe("Updated node");
    expect(data["contentText"]).toBe("Updated node");
    expect(data["noteMarkdown"]).toBe("Keep this note");
    expect(data["checked"]).toBe(true);
    expect(data["collapsed"]).toBe(true);
    expect(data["authorType"]).toBe("agent");
    expect(data["authorId"]).toBe("usr_agent_1");
    expect(data["sourceBindingId"]).toBe("bnd_source_1");
    expect(data["embeddedEntity"]).toEqual(embeddedEntity);
    expect(data["orderKey"]).toBe("a0");
    expect(data["parentNodeId"]).toBeNull();

    await writer.patchOutlineNodes("doc_outline_1", [{ op: "delete", nodeId: "nod_preserve_1" }]);
    const deletedRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = ?",
      ["outline_node:nod_preserve_1"],
    );
    const deleted = JSON.parse(deletedRow?.data_json ?? "{}") as Record<string, unknown>;
    expect(typeof deleted["deletedAt"]).toBe("string");
  });

  test("H5: freezes vault handle fail-closed when local vault registry is corrupt", async () => {
    writeKvString(MOBILE_KV_KEYS.localVaultRegistry, "{corrupt-registry");
    const db = new Database(":memory:");
    openDbs.push(db);
    const handle = await openLocalVaultStore(createLocalVaultId(), {
      executor: createBunSqliteExecutor(db),
    });
    expect(handle.isFrozen()).toBe(true);
  });

  test("H7: expands task/project/space/customObject writes, cascades document deletes, preserves normalizer fields without fabricating completedAt", async () => {
    const { executor, writer } = await openTestVault();
    await writer.upsertSpace({
      id: "spc_hub",
      slug: "hub",
      name: "Hub",
      guidanceDocId: "doc_guide",
      archivedAt: null,
    });
    await writer.upsertSpace({
      id: "spc_hub",
      slug: "hub",
      name: "Hub Renamed",
    });
    const spaceRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = 'space:spc_hub'",
    );
    expect(JSON.parse(spaceRow?.data_json ?? "{}")).toMatchObject({
      name: "Hub Renamed",
      guidanceDocId: "doc_guide",
    });

    await writer.upsertTask({
      id: "tsk_full",
      spaceId: "spc_hub",
      title: "Full Task",
      statusId: "done",
      parentTaskId: "tsk_parent",
      milestoneId: "mls_1",
      scheduledEndDate: "2026-12-30",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 60,
      dueTimeMin: 600,
      timezone: "Asia/Shanghai",
      recurrenceRule: "weekly",
      recurrenceMode: "schedule",
      estimate: 3,
      assigneeId: "usr_1",
      sourceKind: "markdown_mirror",
      descriptionMarkdown: "**Bold** description",
      properties: { energy: "high" },
      completedAt: null,
    });
    // Omitting optional fields preserves prev; explicit null overwrites.
    await writer.upsertTask({
      id: "tsk_full",
      spaceId: "spc_hub",
      title: "Full Task v2",
      milestoneId: null,
    });
    const taskRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = 'task:tsk_full'",
    );
    const taskData = JSON.parse(taskRow?.data_json ?? "{}") as Record<string, unknown>;
    expect(taskData["descriptionText"]).toBe("Bold description");
    expect(taskData["milestoneId"]).toBeNull();
    const normTask = normalizeLocalVaultTask(taskData);
    expect(normTask?.completedAt).toBeNull();
    expect(normTask?.parentTaskId).toBe(asTaskId("tsk_parent"));
    expect(normTask?.scheduledSlot).toBe("morning");
    expect(normTask?.scheduledEndDate).toBe("2026-12-30");
    expect(normTask?.timezone).toBe("Asia/Shanghai");
    expect(normTask?.recurrenceRule).toBe("weekly");
    expect(normTask?.recurrenceMode).toBe("schedule");
    expect(normTask?.estimate).toBe(3);
    expect(normTask?.assigneeId).toBe(asUserId("usr_1"));
    expect(normTask?.sourceKind).toBe("markdown_mirror");
    expect(normTask?.properties).toEqual({ energy: "high" });

    await writer.upsertProject({
      id: "prj_canon",
      spaceId: "spc_hub",
      title: "Legacy Title Project",
      status: "active",
      leadId: "usr_lead",
      descriptionDocId: "doc_desc",
      guidanceDocId: "doc_guid",
    });
    const projRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = 'project:prj_canon'",
    );
    const projData = JSON.parse(projRow?.data_json ?? "{}") as Record<string, unknown>;
    expect(projData["name"]).toBe("Legacy Title Project");
    expect(projData["status"]).toBe("in_progress");
    const normProj = normalizeLocalVaultProject(projData);
    expect(normProj?.leadId).toBe(asUserId("usr_lead"));
    expect(normProj?.descriptionDocId).toBe(asDocumentId("doc_desc"));
    expect(normProj?.guidanceDocId).toBe(asDocumentId("doc_guid"));
    expect(normalizeLocalVaultProject({ id: "p2", spaceId: "s", name: "B", status: "backlog" })?.status).toBe("backlog");

    await writer.upsertCustomObject({
      entityType: "custom:item",
      id: "obj_cover",
      spaceId: "spc_hub",
      title: "Item",
      data: {},
      coverBlobId: "att_cover",
      visibility: "system_hidden",
    });
    await writer.upsertCustomObject({
      entityType: "custom:item",
      id: "obj_cover",
      spaceId: "spc_hub",
      title: "Item Cleared",
      data: {},
      coverBlobId: null,
    });
    const objRow = await executor.get<{ readonly data_json: string }>(
      "SELECT data_json FROM local_replica_entities WHERE entity_key = 'custom:item:obj_cover'",
    );
    expect(JSON.parse(objRow?.data_json ?? "{}")).toMatchObject({
      coverBlobId: null,
      visibility: "system_hidden",
    });

    const normLink = normalizeLocalVaultLink({
      id: "lnk_valid",
      srcType: "task",
      srcId: "tsk_full",
      srcSpaceId: "spc_hub",
      dstType: "document",
      dstId: "doc_del",
      relationKind: "derived_from",
      anchor: { anchorText: "Quote" },
      reanchorStatus: "reanchored",
    });
    expect(normLink?.anchor?.anchorText).toBe("Quote");
    expect(normLink?.reanchorStatus).toBe("reanchored");
    expect(
      normalizeLocalVaultLink({ id: "bad", srcType: "INVALID!", srcId: "x", dstType: "document" }),
    ).toBeNull();

    await executor.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, visibility, data_json, oversize
      ) VALUES ('saved_view:vw_1', 'saved_view', 'vw_1', NULL, 'saved_view', 'vw_1', 50, 1, '2026-12-23T00:00:00.000Z', 'user', ?, 0)`,
      [
        JSON.stringify({
          id: "vw_1",
          name: "My View",
          filter: { pinnedOnly: true },
          visibleColumns: ["title", "tags"],
          columnWidths: { title: 240 },
          sortRules: [{ field: "updatedAt", dir: "asc" }],
        }),
      ],
    );
    const handle2 = await openLocalVaultStore(createLocalVaultId(), { executor });
    const adapter2 = createLocalVaultAdapter({ handle: handle2 });
    const views = await adapter2.savedViews.list();
    expect(views[0]?.filter).toEqual({ pinnedOnly: true });
    expect(views[0]?.visibleColumns).toEqual(["title", "tags"]);
    expect(views[0]?.columnWidths).toEqual({ title: 240 });
    expect(views[0]?.sortRules).toEqual([{ field: "updatedAt", dir: "asc" }]);

    // deleteDocument cascades outline nodes, outgoing links, tags, and property index.
    await writer.upsertDocument({
      id: "doc_del",
      spaceId: "spc_hub",
      kind: "outline",
      title: "Delete Me",
      tags: ["cleanup"],
      properties: { k: "v" },
    });
    await writer.patchOutlineNodes("doc_del", [
      { op: "upsert", node: { id: "nod_del", orderKey: "a0", contentMarkdown: "Child" } },
    ]);
    await writer.upsertEntityLink({
      id: "lnk_doc_del",
      srcType: "document",
      srcId: "doc_del",
      srcSpaceId: "spc_hub",
      dstType: "task",
      dstId: "tsk_full",
      relationKind: "relates_to",
    });
    await writer.deleteDocument("doc_del");
    expect(
      await executor.get("SELECT 1 FROM local_replica_entities WHERE entity_key = 'outline_node:nod_del'"),
    ).toBeNull();
    expect(
      await executor.get("SELECT 1 FROM local_replica_entities WHERE entity_key = 'entity_link:lnk_doc_del'"),
    ).toBeNull();
    expect(
      await executor.get("SELECT 1 FROM local_replica_tags WHERE source_entity_key = 'document:doc_del'"),
    ).toBeNull();

    const [hubSpace, hubTasks, hubProjects] = await Promise.all([
      adapter2.spaces.get(asSpaceId("spc_hub")),
      adapter2.tasks.list({ spaceId: asSpaceId("spc_hub"), includeCompleted: true }),
      adapter2.projects.list({ spaceId: asSpaceId("spc_hub") }),
    ]);
    expect(hubSpace?.id).toBe(asSpaceId("spc_hub"));
    expect(hubTasks.some((t) => t.id === "tsk_full")).toBe(true);
    expect(hubProjects.some((p) => p.id === "prj_canon")).toBe(true);
  });
});
