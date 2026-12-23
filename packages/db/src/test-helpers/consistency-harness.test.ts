import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../index.ts";
import { seedTestDocument, withTestDb } from "./sqlite-harness.ts";
import {
  assertIdempotentReplay,
  assertObjectsRootParity,
  assertQueryPlan,
  diffObjectsRootParity,
  explainQueryPlan,
  FaultInjectionError,
  reopenSqliteRecoveryHandle,
  runWithFaultInjection,
  withFileBackedRecoveryDb,
} from "./consistency-harness.ts";

/**
 * Aligns `objects.updated_at` to the specialized row's `updated_at` when setting up a clean
 * baseline fixture, because current create paths call `upsertObjectRootSync` twice without
 * threading a single `occurredAt` timestamp (a known 1ms drift tracked for Slice 1.1a).
 */
function alignObjectUpdatedAt(
  sqlite: Database,
  tableName: "documents" | "tasks" | "projects",
  entityId: string,
): void {
  sqlite
    .query(
      `UPDATE objects SET updated_at = (SELECT updated_at FROM ${tableName} WHERE id = ?) WHERE id = ?`,
    )
    .run(entityId, entityId);
}

async function expectRejectsError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (err) {
    if (err instanceof Error) return err;
    throw new Error(`Expected Error rejection, received: ${String(err)}`);
  }
  throw new Error("Expected promise to reject, but it resolved");
}

describe("consistency-harness: objects root parity", () => {
  test("passes with zero diffs for clean document, task, and project records", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Clean Doc",
          contentMarkdown: "",
        });
        const task = await ctx.kernel.work.createTask(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Clean Task",
          descriptionMarkdown: "",
        });
        const project = await ctx.kernel.work.createProject(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "clean-proj",
          keyPrefix: "CLN",
          name: "Clean Project",
          summary: "",
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });
        alignObjectUpdatedAt(ctx.sqlite, "documents", doc.id);
        alignObjectUpdatedAt(ctx.sqlite, "tasks", task.id);
        alignObjectUpdatedAt(ctx.sqlite, "projects", project.id);

        expect(diffObjectsRootParity(ctx.sqlite)).toEqual([]);
        expect(() => assertObjectsRootParity(ctx.sqlite)).not.toThrow();
      },
      { seedMode: "structure_only" },
    );
  });

  test("detects asymmetric field drift across documents, tasks, and projects", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Doc A",
          contentMarkdown: "",
        });
        const task = await ctx.kernel.work.createTask(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Task A",
          descriptionMarkdown: "",
        });
        const project = await ctx.kernel.work.createProject(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "proj-a",
          keyPrefix: "PA",
          name: "Project A",
          summary: "",
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });

        alignObjectUpdatedAt(ctx.sqlite, "documents", doc.id);
        alignObjectUpdatedAt(ctx.sqlite, "tasks", task.id);
        alignObjectUpdatedAt(ctx.sqlite, "projects", project.id);

        ctx.sqlite.query("UPDATE documents SET title = ? WHERE id = ?").run("Tampered Doc", doc.id);
        ctx.sqlite.query("UPDATE documents SET excerpt = ? WHERE id = ?").run("Drifted excerpt", doc.id);
        ctx.sqlite.query("UPDATE tasks SET version = ? WHERE id = ?").run(99, task.id);
        ctx.sqlite
          .query("UPDATE tasks SET description_text = ? WHERE id = ?")
          .run("Drifted task summary", task.id);
        ctx.sqlite.query("UPDATE projects SET name = ? WHERE id = ?").run("Renamed Proj", project.id);
        ctx.sqlite
          .query("UPDATE projects SET archived_at = ? WHERE id = ?")
          .run("2026-12-01T00:00:00.000Z", project.id);

        const diffs = diffObjectsRootParity(ctx.sqlite);
        const expectedDiffs = [
          {
            kind: "field_mismatch" as const,
            entityType: "document" as const,
            entityId: doc.id,
            workspaceId: ctx.workspace.id,
            field: "summary",
            specializedColumn: "excerpt",
            specializedValue: "Drifted excerpt",
            objectValue: "",
          },
          {
            kind: "field_mismatch" as const,
            entityType: "document" as const,
            entityId: doc.id,
            workspaceId: ctx.workspace.id,
            field: "title",
            specializedColumn: "title",
            specializedValue: "Tampered Doc",
            objectValue: "Doc A",
          },
          {
            kind: "field_mismatch" as const,
            entityType: "project" as const,
            entityId: project.id,
            workspaceId: ctx.workspace.id,
            field: "title",
            specializedColumn: "name",
            specializedValue: "Renamed Proj",
            objectValue: "Project A",
          },
          {
            kind: "field_mismatch" as const,
            entityType: "project" as const,
            entityId: project.id,
            workspaceId: ctx.workspace.id,
            field: "trashed_at",
            specializedColumn: "archived_at",
            specializedValue: "2026-12-01T00:00:00.000Z",
            objectValue: null,
          },
          {
            kind: "field_mismatch" as const,
            entityType: "task" as const,
            entityId: task.id,
            workspaceId: ctx.workspace.id,
            field: "summary",
            specializedColumn: "description_text",
            specializedValue: "Drifted task summary",
            objectValue: "",
          },
          {
            kind: "field_mismatch" as const,
            entityType: "task" as const,
            entityId: task.id,
            workspaceId: ctx.workspace.id,
            field: "version",
            specializedColumn: "version",
            specializedValue: 99,
            objectValue: 1,
          },
        ];
        expect(diffs).toEqual(expectedDiffs);

        expect(() => assertObjectsRootParity(ctx.sqlite)).toThrow(/field_mismatch=6/);
        expect(() => assertObjectsRootParity(ctx.sqlite, { entityTypes: ["task"] })).toThrow(
          /"entityType": "task"/,
        );
        expect(diffObjectsRootParity(ctx.sqlite, { entityTypes: [] })).toEqual([]);
      },
      { seedMode: "structure_only" },
    );
  });

  test("detects document attestation, visibility, trust, space, and updated_at mismatches", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Attested",
          contentMarkdown: "",
        });
        alignObjectUpdatedAt(ctx.sqlite, "documents", doc.id);

        // Update `trust_tier`, `trashed_at`, and `space_id` on `objects` instead of `documents`
        // because setting those columns on `documents` fires
        // `trg_documents_invalidate_guidance_on_trust_drop`, which clears `owner_attested_*`.
        ctx.sqlite
          .query(
            `UPDATE documents
             SET icon = ?, visibility = ?, owner_attested_at = ?, owner_attested_by = ?,
                 owner_attested_hash = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            "star",
            "system_hidden",
            "2026-12-02T00:00:00.000Z",
            "usr_owner",
            "sha256:abc",
            "2026-12-02T00:00:00.000Z",
            doc.id,
          );
        ctx.sqlite
          .query("UPDATE objects SET trust_tier = ?, space_id = ?, trashed_at = ? WHERE id = ?")
          .run("external_clip", null, "2026-12-02T01:00:00.000Z", doc.id);

        const mismatchedFields = diffObjectsRootParity(ctx.sqlite)
          .filter((diff) => diff.kind === "field_mismatch")
          .map((diff) => diff.field);
        expect(mismatchedFields).toEqual([
          "icon",
          "owner_attested_at",
          "owner_attested_by",
          "owner_attested_hash",
          "space_id",
          "trashed_at",
          "trust_tier",
          "updated_at",
          "visibility",
        ]);
      },
      { seedMode: "structure_only" },
    );
  });

  test("detects missing_object_row, missing_specialized_row, and workspace_id drift", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Orphan Doc",
          contentMarkdown: "",
        });
        const movedDoc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Workspace Drift Doc",
          contentMarkdown: "",
        });
        alignObjectUpdatedAt(ctx.sqlite, "documents", movedDoc.id);

        ctx.sqlite.exec("PRAGMA foreign_keys = OFF;");
        ctx.sqlite.query("DELETE FROM objects WHERE id = ?").run(doc.id);
        ctx.sqlite
          .query(
            `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, created_at, updated_at)
             VALUES (?, 'task', ?, ?, 'Dangling Task', '', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
          )
          .run("tsk_orphan_root", ctx.workspace.id, asSpaceId(DEFAULT_SPACE_IDS.research));
        ctx.sqlite
          .query("UPDATE objects SET workspace_id = ? WHERE id = ?")
          .run(asWorkspaceId("ws_other"), movedDoc.id);
        ctx.sqlite.exec("PRAGMA foreign_keys = ON;");

        const diffs = diffObjectsRootParity(ctx.sqlite, { workspaceId: ctx.workspace.id });
        const expected = [
          {
            kind: "field_mismatch" as const,
            entityType: "document" as const,
            entityId: movedDoc.id,
            workspaceId: ctx.workspace.id,
            field: "workspace_id",
            specializedColumn: "workspace_id",
            specializedValue: ctx.workspace.id,
            objectValue: "ws_other",
          },
          {
            kind: "missing_object_row" as const,
            entityType: "document" as const,
            entityId: doc.id,
            workspaceId: ctx.workspace.id,
          },
          {
            kind: "missing_specialized_row" as const,
            entityType: "task" as const,
            entityId: "tsk_orphan_root",
            workspaceId: ctx.workspace.id,
          },
        ].sort((left, right) =>
          `${left.entityType}\0${left.entityId}\0${left.kind}`.localeCompare(
            `${right.entityType}\0${right.entityId}\0${right.kind}`,
          ),
        );
        expect(diffs).toEqual(expected);

        expect(diffObjectsRootParity(ctx.sqlite, { workspaceId: "ws_empty" })).toEqual([]);
        expect(() => assertObjectsRootParity(ctx.sqlite, { workspaceId: ctx.workspace.id })).toThrow(
          /missing_object_row=1, missing_specialized_row=1, field_mismatch=1/,
        );
      },
      { seedMode: "structure_only" },
    );
  });
});

describe("consistency-harness: fault injection and crash recovery", () => {
  test("rolls back mid-transaction fault and cleans up temp dir on exit", async () => {
    let capturedTempDir = "";
    await withFileBackedRecoveryDb(
      async (ctx) => {
        capturedTempDir = ctx.tempDir;
        ctx.sqlite.exec("CREATE TABLE recovery_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)");

        const outcome = await runWithFaultInjection(
          (fault) =>
            ctx.kernel.tx.runAtomic(() => {
              ctx.sqlite
                .query("INSERT INTO recovery_probe (id, value) VALUES (?, ?)")
                .run("row_1", "partial");
              fault.checkpoint("before_commit");
            }),
          { failAtPhase: "before_commit" },
        );

        expect(outcome.triggered).toBe(true);
        if (outcome.triggered) {
          expect(outcome.error).toBeInstanceOf(FaultInjectionError);
          expect(outcome.error.phase).toBe("before_commit");
        }

        ctx.closeActive();
        const reopened = reopenSqliteRecoveryHandle(ctx.dbPath);
        try {
          expect(reopened.quickCheck).toBe("ok");
          const rows = reopened.sqlite.query("SELECT id, value FROM recovery_probe").all();
          expect(rows).toEqual([]);
        } finally {
          reopened.close();
        }
      },
      { seedMode: "structure_only" },
    );

    expect(existsSync(capturedTempDir)).toBe(false);
  });

  test("preserves committed WAL state when faulting after commit before side effect", async () => {
    await withFileBackedRecoveryDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Initial",
          contentMarkdown: "",
        });
        alignObjectUpdatedAt(ctx.sqlite, "documents", doc.id);
        let externalSideEffects = 0;

        const outcome = await runWithFaultInjection(
          async (fault) => {
            await ctx.kernel.tx.runAtomic(() => {
              ctx.sqlite
                .query("UPDATE documents SET title = ? WHERE id = ?")
                .run("Committed Title", doc.id);
              ctx.sqlite
                .query("UPDATE objects SET title = ? WHERE id = ?")
                .run("Committed Title", doc.id);
            });
            fault.checkpoint("after_commit_before_side_effect");
            externalSideEffects += 1;
          },
          { failAtPhase: "after_commit_before_side_effect" },
        );

        expect(outcome.triggered).toBe(true);
        expect(externalSideEffects).toBe(0);

        ctx.closeActive({ persistWal: true });
        expect(existsSync(`${ctx.dbPath}-wal`)).toBe(true);
        const reopened = ctx.reopen();
        expect(reopened.quickCheck).toBe("ok");
        expect(
          reopened.sqlite.query("SELECT title FROM documents WHERE id = ?").get(doc.id),
        ).toEqual({ title: "Committed Title" });
        assertObjectsRootParity(reopened.sqlite);
      },
      { seedMode: "structure_only" },
    );
  });

  test("rethrows unexpected errors and rejects corrupted databases on reopen", async () => {
    let capturedTempDir = "";
    const bugError = await expectRejectsError(() =>
      withFileBackedRecoveryDb(
        async (ctx) => {
          capturedTempDir = ctx.tempDir;
          await runWithFaultInjection(
            () => {
              throw new Error("real bug");
            },
            { failAtPhase: "never" },
          );
        },
        { skipSeed: true },
      ),
    );
    expect(bugError.message).toContain("real bug");
    expect(existsSync(capturedTempDir)).toBe(false);

    await withFileBackedRecoveryDb(
      (ctx) => {
        ctx.closeActive();
        // Remove WAL/SHM sidecars so SQLite cannot resurrect page 1 from the uncheckpointed WAL.
        rmSync(`${ctx.dbPath}-wal`, { force: true });
        rmSync(`${ctx.dbPath}-shm`, { force: true });
        writeFileSync(ctx.dbPath, "not a sqlite database");
        expect(() => reopenSqliteRecoveryHandle(ctx.dbPath)).toThrow(/not a database/i);
      },
      { skipSeed: true },
    );
  });
});

describe("consistency-harness: idempotent replay", () => {
  test("passes when replay performs zero DB changes and preserves snapshot", async () => {
    await withTestDb(
      async (ctx) => {
        ctx.sqlite.exec("CREATE TABLE replay_items (id TEXT PRIMARY KEY, status TEXT NOT NULL)");
        ctx.sqlite
          .query("INSERT INTO replay_items (id, status) VALUES (?, ?)")
          .run("item_1", "pending");

        const report = await assertIdempotentReplay(
          ctx.sqlite,
          () => {
            ctx.sqlite
              .query("UPDATE replay_items SET status = ? WHERE id = ? AND status IS NOT ?")
              .run("repaired", "item_1", "repaired");
          },
          {
            runs: 3,
            snapshot: () =>
              ctx.sqlite.query("SELECT id, status FROM replay_items ORDER BY id").all(),
          },
        );

        expect(report.runs.map((run) => run.dbChanges)).toEqual([1, 0, 0]);
        expect(report.replayDbChanges).toEqual([0, 0]);
        expect(report.baselineSnapshot).toEqual([{ id: "item_1", status: "repaired" }]);
      },
      { skipSeed: true },
    );
  });

  test("fails when operation mutates state or writes rows on replay", async () => {
    await withTestDb(
      async (ctx) => {
        ctx.sqlite.exec("CREATE TABLE counters (id TEXT PRIMARY KEY, count INTEGER NOT NULL)");
        ctx.sqlite.query("INSERT INTO counters (id, count) VALUES (?, ?)").run("c1", 0);

        const bothFailed = await expectRejectsError(() =>
          assertIdempotentReplay(
            ctx.sqlite,
            () => {
              ctx.sqlite
                .query("UPDATE counters SET count = count + 1 WHERE id = ?")
                .run("c1");
            },
            {
              runs: 2,
              snapshot: () => ctx.sqlite.query("SELECT count FROM counters WHERE id = 'c1'").get(),
            },
          ),
        );
        expect(bothFailed.message).toMatch(/modified 1 SQLite row\(s\).*snapshot diverged/s);

        const changesOnlyFailed = await expectRejectsError(() =>
          assertIdempotentReplay(
            ctx.sqlite,
            () => {
              ctx.sqlite
                .query("UPDATE counters SET count = count WHERE id = ?")
                .run("c1");
            },
            {
              runs: 2,
              snapshot: () => ctx.sqlite.query("SELECT count FROM counters WHERE id = 'c1'").get(),
            },
          ),
        );
        expect(changesOnlyFailed.message).toMatch(/modified 1 SQLite row\(s\)/);

        const relaxed = await assertIdempotentReplay(
          ctx.sqlite,
          () => {
            ctx.sqlite
              .query("UPDATE counters SET count = count WHERE id = ?")
              .run("c1");
          },
          {
            runs: 2,
            expectZeroDbChangesOnReplay: false,
            snapshot: () => ctx.sqlite.query("SELECT count FROM counters WHERE id = 'c1'").get(),
          },
        );
        expect(relaxed.replayDbChanges).toEqual([1]);

        let snapshotCounter = 0;
        const snapshotFailed = await expectRejectsError(() =>
          assertIdempotentReplay(
            ctx.sqlite,
            () => undefined,
            {
              runs: 2,
              snapshot: () => {
                snapshotCounter += 1;
                return { step: snapshotCounter };
              },
            },
          ),
        );
        expect(snapshotFailed.message).toMatch(/snapshot diverged from run #1/);

        const invalidRuns = await expectRejectsError(() =>
          assertIdempotentReplay(ctx.sqlite, () => undefined, { runs: 1 }),
        );
        expect(invalidRuns).toBeInstanceOf(RangeError);
      },
      { skipSeed: true },
    );
  });
});

describe("consistency-harness: EXPLAIN QUERY PLAN assertions", () => {
  test("passes indexed, covering index, and FTS5 virtual table queries", async () => {
    await withFileBackedRecoveryDb(
      (ctx) => {
        const indexedSql =
          "SELECT id, title FROM documents WHERE workspace_id = ? AND slug = ?";
        const indexedPlan = assertQueryPlan(ctx.sqlite, indexedSql, ["ws_default", "hello"], {
          mustUseIndex: ["idx_documents_workspace_slug"],
          mustNotFullScanTables: ["documents"],
          mustMatch: [/SEARCH documents/gi, "idx_documents_workspace_slug"],
          mustNotMatch: ["USE TEMP B-TREE"],
        });
        expect(indexedPlan.length).toBeGreaterThan(0);

        const coveringSql =
          "SELECT id FROM documents WHERE workspace_id = ? AND slug = ?";
        assertQueryPlan(ctx.sqlite, coveringSql, ["ws_default", "hello"], {
          mustUseIndex: ["idx_documents_workspace_slug"],
          mustNotFullScanTables: ["documents"],
        });

        const ftsSql = "SELECT entity_id FROM search_fts WHERE search_fts MATCH ?";
        const ftsPlan = explainQueryPlan(ctx.sqlite, ftsSql, ["inkade"]);
        expect(ftsPlan.some((row) => row.detail.includes("VIRTUAL TABLE INDEX"))).toBe(true);
        assertQueryPlan(ctx.sqlite, ftsSql, ["inkade"], {
          mustMatch: ["VIRTUAL TABLE INDEX"],
          mustNotFullScanTables: ["search_fts"],
        });
      },
      { seedMode: "structure_only" },
    );
  });

  test("fails with full SQL and formatted plan when full table scan occurs", async () => {
    await withFileBackedRecoveryDb(
      (ctx) => {
        const scanSql = "SELECT id FROM documents WHERE title || '' = ?";
        expect(() =>
          assertQueryPlan(ctx.sqlite, scanSql, ["hello"], {
            mustNotFullScanTables: ["documents"],
            mustUseIndex: ["idx_documents_workspace_slug"],
          }),
        ).toThrow(/full scan on "documents"[\s\S]*SQL:\nSELECT id FROM documents[\s\S]*Plan:\n\s+\[id=/);
      },
      { seedMode: "structure_only" },
    );
  });
});
