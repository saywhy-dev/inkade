import { Database } from "bun:sqlite";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { CORE_ENTITY_TYPES, stripMarkdownToPlainText } from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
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

afterEach(() => {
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
});
