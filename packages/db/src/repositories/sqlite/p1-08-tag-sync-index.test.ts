import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityTagId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { spaces, workspaces } from "../../schema/sqlite.ts";
import { createDocumentSync } from "./document-repo-create.ts";
import { createSqliteRepositories } from "./index.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteSyncRepo } from "./sync.repo.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const WS = asWorkspaceId("ws_p1_08");
const SPACE = asSpaceId("spc_p1_08");
const TS = "2026-12-15T00:00:00.000Z";

type TestBundle = ReturnType<typeof setupBundle>;

interface ReconcileResult {
  readonly added: number;
  readonly removed: number;
}

interface ReconcileSyncRepo {
  reconcileWorkspaceChecksums(workspaceId: typeof WS): Promise<ReconcileResult>;
}

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  const repos = createSqliteRepositories(sqlite, db);
  const sync = createSqliteSyncRepo(ctx);
  db.insert(workspaces).values({
    id: WS,
    slug: "p1-08",
    name: "P1-08",
    ownerUserId: asUserId("usr_owner"),
    createdAt: TS,
    updatedAt: TS,
  }).run();
  db.insert(spaces).values({
    id: SPACE,
    workspaceId: WS,
    slug: "triage",
    name: "Triage",
    createdAt: TS,
    updatedAt: TS,
  }).run();
  return { sqlite, db, tx, ctx, repos, sync };
}

function makeDoc(bundle: TestBundle, id: string, tags: readonly string[], title = id): string {
  const doc = createDocumentSync(
    bundle.ctx,
    WS,
    {
      spaceId: SPACE,
      kind: "article",
      title,
      contentMarkdown: `Body of ${id}`,
      tags: [...tags],
    },
    { id: asDocumentId(id) },
  );
  expect(doc.id).toBe(asDocumentId(id));
  return doc.id;
}

function tagRows(bundle: TestBundle): readonly { id: string; entity_id: string; tag_key: string }[] {
  return bundle.sqlite
    .query<{ id: string; entity_id: string; tag_key: string }, [string]>(
      `SELECT id, entity_id, tag_key FROM entity_tags WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY id`,
    )
    .all(WS);
}

function checksumIds(bundle: TestBundle, entityType = "entity_tag"): string[] {
  return bundle.sqlite
    .query<{ entity_id: string }, [string, string]>(
      `SELECT entity_id FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = ? ORDER BY entity_id`,
    )
    .all(WS, entityType)
    .map((r) => r.entity_id);
}

function changelogIds(bundle: TestBundle, entityType = "entity_tag"): string[] {
  return bundle.sqlite
    .query<{ entity_id: string }, [string, string]>(
      `SELECT entity_id FROM sync_changelog WHERE workspace_id = ? AND entity_type = ? ORDER BY entity_id`,
    )
    .all(WS, entityType)
    .map((r) => r.entity_id);
}

function snapshotTagIds(bundle: TestBundle): Promise<string[]> {
  return bundle.sync
    .getBootstrapSnapshot(
      WS,
      { allowedSpaceIds: "*", principalKey: "user:owner" },
      { mode: "bootstrap_full" },
    )
    .then((snapshot) =>
      snapshot.candidates
        .filter((candidate) => candidate.entityType === "entity_tag")
        .map((candidate) => candidate.entityId)
        .sort(),
    );
}

describe("P1-08 transactional tag sync indexing", () => {
  test("首次回填后创建带标签文档 triage-036：关系表、changelog、checksum 与全量拉取集合严格一致", async () => {
    const bundle = setupBundle();
    try {
      makeDoc(bundle, "doc_alpha", ["alpha"]);
      makeDoc(bundle, "doc_beta", ["beta"]);

      // 模拟生产库已经跑过首次同步回填。
      const firstBackfill = await bundle.sync.backfillChecksumsIfEmpty(WS);
      expect(firstBackfill).toBeGreaterThan(0);
      expect(checksumIds(bundle)).toHaveLength(2);

      const triage = makeDoc(bundle, "triage-036", ["triage"], "Triage 036");
      expect(triage).toBe("triage-036");
      expect(tagRows(bundle)).toHaveLength(3);
      const afterIds = tagRows(bundle).map((row) => row.id).sort();

      expect(checksumIds(bundle)).toEqual(afterIds);
      expect(changelogIds(bundle)).toEqual(afterIds);
      expect(await snapshotTagIds(bundle)).toEqual(afterIds);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("attach 命中已有关系行时核验并补齐缺失/陈旧的 changelog 与 checksum", async () => {
    const bundle = setupBundle();
    try {
      const docId = makeDoc(bundle, "doc_attach", ["seed"]);
      await bundle.sync.backfillChecksumsIfEmpty(WS);
      const row = tagRows(bundle)[0]!;

      // 模拟历史漂移：关系行存在，但同步索引丢失。
      bundle.sqlite.query(`DELETE FROM sync_entity_checksums WHERE entity_type = 'entity_tag' AND entity_id = ?`).run(row.id);
      bundle.sqlite.query(`DELETE FROM sync_changelog WHERE entity_type = 'entity_tag' AND entity_id = ?`).run(row.id);
      expect(checksumIds(bundle)).not.toContain(row.id);

      const attached = await bundle.repos.entityTag.attachTag(
        WS,
        SPACE,
        { entityType: "document", entityId: docId },
        row.tag_key,
      );
      expect(attached.id).toBe(asEntityTagId(row.id));
      expect(checksumIds(bundle)).toContain(row.id);
      expect(changelogIds(bundle)).toContain(row.id);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("重命名与解绑标签后，独立 entity_tag 索引随关系表同步更新", async () => {
    const bundle = setupBundle();
    try {
      makeDoc(bundle, "doc_rename", ["rename-me"]);
      await bundle.sync.backfillChecksumsIfEmpty(WS);
      const original = tagRows(bundle)[0]!;

      await bundle.repos.tag.renameOrMergeTag(WS, "rename-me", "renamed");
      expect(checksumIds(bundle)).toContain(original.id);
      expect(changelogIds(bundle)).toContain(original.id);
      expect(tagRows(bundle).map((row) => row.tag_key)).toEqual(["renamed"]);

      await bundle.repos.entityTag.detachTag(
        WS,
        { entityType: "document", entityId: "doc_rename" },
        "renamed",
      );
      expect(checksumIds(bundle)).not.toContain(original.id);
      expect(
        bundle.sqlite
          .query<{ op: string }, [string, string]>(
            `SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'entity_tag' AND entity_id = ?`,
          )
          .get(WS, original.id)?.op,
      ).toBe("del");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("事务中途抛错回滚后不留半条关系、changelog 或 checksum", () => {
    const bundle = setupBundle();
    try {
      makeDoc(bundle, "doc_rollback", ["before"]);
      expect(() =>
        bundle.tx.runSyncAtomic(() => {
          bundle.sqlite.query(
            `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at)
             VALUES (?, ?, ?, 'document', ?, ?, ?)`,
          ).run("etg_half", WS, SPACE, "doc_rollback", "half-written", TS);
          recordSyncChangeSync(
            bundle.sqlite,
            WS,
            [
              {
                entityType: "entity_tag",
                entityId: "etg_half",
                op: "put",
                scopeRootType: "document",
                scopeRootId: "doc_rollback",
                spaceId: SPACE,
                occurredAt: TS,
              },
            ],
            TS,
          );
          throw new Error("inject tx failure");
        }),
      ).toThrow("inject tx failure");

      expect(tagRows(bundle).map((row) => row.id)).not.toContain("etg_half");
      expect(checksumIds(bundle)).not.toContain("etg_half");
      expect(changelogIds(bundle)).not.toContain("etg_half");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("按工作区差集修复：第一次修齐漂移，第二次差集严格为空", async () => {
    const bundle = setupBundle();
    try {
      makeDoc(bundle, "doc_diff", ["diff-tag"]);
      await bundle.sync.backfillChecksumsIfEmpty(WS);
      const missing = tagRows(bundle)[0]!;

      // 缺失：业务表有、索引没有。
      bundle.sqlite.query(`DELETE FROM sync_entity_checksums WHERE entity_type = 'entity_tag' AND entity_id = ?`).run(missing.id);
      // 幽灵：索引有、业务表没有。
      bundle.sqlite.query(
        `INSERT INTO sync_entity_checksums
           (workspace_id, entity_type, entity_id, scope_root_type, scope_root_id, space_id, bucket, entity_seq, hash_hi, hash_lo)
         VALUES (?, 'entity_tag', 'etg_ghost', 'document', 'doc_diff', ?, 0, 1, 1, 1)`,
      ).run(WS, SPACE);

      const reconciler = bundle.sync as unknown as ReconcileSyncRepo;
      const first = await reconciler.reconcileWorkspaceChecksums(WS);
      expect(first.added).toBe(1);
      expect(first.removed).toBe(1);
      expect(checksumIds(bundle)).toEqual(tagRows(bundle).map((row) => row.id).sort());

      const second = await reconciler.reconcileWorkspaceChecksums(WS);
      expect(second).toEqual({ added: 0, removed: 0 });
    } finally {
      bundle.sqlite.close();
    }
  });
});
