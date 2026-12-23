import { describe, expect, test } from "bun:test";
import { asUserId, computeGuidanceContentHash, type ProjectId } from "@inkade/core";
import {
  DEFAULT_OBJECTS_ROOT_BACKFILL_CHUNK_SIZE,
  DEFAULT_SPACE_IDS,
  readObjectsRootBackfillProgress,
  runObjectsRootBackfill,
  type ObjectsRootBackfillMetrics,
} from "../../index.ts";
import {
  assertIdempotentReplay,
  assertObjectsRootParity,
  diffObjectsRootParity,
  runWithFaultInjection,
  withFileBackedRecoveryDb,
} from "../../test-helpers/consistency-harness.ts";
import { seedTestDocument, withTestDb } from "../../test-helpers/sqlite-harness.ts";

describe("objects_root_backfill resumable idempotent repair (Slice 1.2b)", () => {
  test("repairs all asymmetric column drifts in chunks while preserving guidance links and foreign keys", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const primarySpaceId = DEFAULT_SPACE_IDS.research;
        const secondarySpace = await ctx.kernel.workspaceAuth.createSpace(wsId, {
          name: "Backfill Secondary Space",
        });

        const guidanceDoc = await seedTestDocument(ctx, {
          spaceId: primarySpaceId,
          kind: "article",
          title: "Attested Guidance Doc",
          contentMarkdown: "Canonical guidance body for parity repair.",
        });
        const attested = await ctx.kernel.proseTree.attestDocumentOwner(wsId, guidanceDoc.id, {
          attestedBy: asUserId("usr_owner"),
          attestedHash: computeGuidanceContentHash(guidanceDoc.title, guidanceDoc.contentMarkdown),
          expectedVersion: guidanceDoc.version,
        });

        const driftedDoc = await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId: primarySpaceId,
          kind: "article",
          title: "Canonical Article Title",
          icon: "book-open",
          contentMarkdown: "Article body producing canonical excerpt.",
        });
        const trashedDoc = await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId: primarySpaceId,
          kind: "article",
          title: "Trashed Article",
          contentMarkdown: "To be trashed.",
        });
        await ctx.kernel.proseTree.trashDocument(wsId, trashedDoc.id);
        await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId: primarySpaceId,
          kind: "article",
          title: "Already Aligned Article",
          contentMarkdown: "Must not be rewritten by IS NOT filter.",
        });

        const guidedProject = await ctx.kernel.work.createProject(wsId, {
          spaceId: primarySpaceId,
          slug: "bf-guided-proj",
          keyPrefix: "BFG",
          name: "Guided Project Canonical",
          summary: "Canonical project summary",
          icon: "compass",
          guidanceDocId: attested.id,
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });
        await ctx.kernel.workspaceAuth.updateSpace(wsId, primarySpaceId, {
          guidanceDocId: attested.id,
        });
        const archivedProject = await ctx.kernel.work.createProject(wsId, {
          spaceId: primarySpaceId,
          slug: "bf-archived-proj",
          keyPrefix: "BFA",
          name: "Archived Project Canonical",
          summary: "Archived summary",
          icon: "archive",
          color: "slate",
          status: "completed",
          sortOrder: 1,
        });
        await ctx.kernel.work.updateProject(wsId, archivedProject.id, { archived: true });
        await ctx.kernel.work.createProject(wsId, {
          spaceId: primarySpaceId,
          slug: "bf-aligned-proj",
          keyPrefix: "BFL",
          name: "Aligned Project",
          summary: "Aligned summary",
          icon: "check",
          color: "indigo",
          status: "planned",
          sortOrder: 2,
        });

        const driftedTask = await ctx.kernel.work.createTask(wsId, {
          spaceId: primarySpaceId,
          projectId: guidedProject.id,
          title: "Canonical Task Title",
          descriptionMarkdown: "Task description text for summary column.",
        });
        const trashedTask = await ctx.kernel.work.createTask(wsId, {
          spaceId: primarySpaceId,
          projectId: guidedProject.id,
          title: "Trashed Task Canonical",
          descriptionMarkdown: "Task to trash.",
        });
        await ctx.kernel.work.trashTaskTree(wsId, trashedTask.id, "2026-12-23T10:00:00.000Z");
        await ctx.kernel.work.createTask(wsId, {
          spaceId: primarySpaceId,
          projectId: guidedProject.id,
          title: "Aligned Task",
          descriptionMarkdown: "Aligned task body.",
        });

        assertObjectsRootParity(ctx.sqlite);

        // Inject drift across every asymmetric column on documents, tasks, and projects.
        ctx.sqlite
          .query(
            `UPDATE objects
             SET space_id = ?,
                 title = 'stale-doc-title',
                 summary = 'stale-excerpt',
                 icon = 'stale-icon',
                 trust_tier = 'external_clip',
                 visibility = 'system_hidden',
                 owner_attested_at = NULL,
                 owner_attested_by = NULL,
                 owner_attested_hash = NULL,
                 trashed_at = '2020-01-01T00:00:00.000Z',
                 version = 999,
                 updated_at = '2020-01-01T00:00:00.000Z'
             WHERE type_id = 'document' AND id = ?`,
          )
          .run(secondarySpace.id, guidanceDoc.id);
        ctx.sqlite
          .query(
            `UPDATE objects
             SET title = 'stale-article',
                 summary = 'stale-summary',
                 icon = 'x',
                 version = 888,
                 updated_at = '2020-01-02T00:00:00.000Z'
             WHERE type_id = 'document' AND id = ?`,
          )
          .run(driftedDoc.id);
        ctx.sqlite
          .query(`UPDATE objects SET trashed_at = NULL, updated_at = '2020-01-03T00:00:00.000Z' WHERE type_id = 'document' AND id = ?`)
          .run(trashedDoc.id);

        ctx.sqlite
          .query(
            `UPDATE objects
             SET space_id = ?,
                 title = 'stale-task-title',
                 summary = 'stale-description-text',
                 trust_tier = 'external_ingest',
                 trashed_at = '2020-01-04T00:00:00.000Z',
                 version = 777,
                 updated_at = '2020-01-04T00:00:00.000Z'
             WHERE type_id = 'task' AND id = ?`,
          )
          .run(secondarySpace.id, driftedTask.id);
        ctx.sqlite
          .query(`UPDATE objects SET trashed_at = NULL, version = 778 WHERE type_id = 'task' AND id = ?`)
          .run(trashedTask.id);

        ctx.sqlite
          .query(
            `UPDATE objects
             SET space_id = ?,
                 title = 'stale-project-name',
                 summary = 'stale-project-summary',
                 icon = 'stale-proj-icon',
                 trashed_at = '2020-01-05T00:00:00.000Z',
                 version = 666,
                 updated_at = '2020-01-05T00:00:00.000Z'
             WHERE type_id = 'project' AND id = ?`,
          )
          .run(secondarySpace.id, guidedProject.id);
        ctx.sqlite
          .query(`UPDATE objects SET trashed_at = NULL, updated_at = '2020-01-06T00:00:00.000Z' WHERE type_id = 'project' AND id = ?`)
          .run(archivedProject.id);

        expect(diffObjectsRootParity(ctx.sqlite).length).toBeGreaterThan(0);

        const emitted: ObjectsRootBackfillMetrics[] = [];
        const result = await runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 2,
          onMetrics: (metrics) => emitted.push(metrics),
        });

        expect(DEFAULT_OBJECTS_ROOT_BACKFILL_CHUNK_SIZE).toBe(500);
        expect(emitted).toEqual([result]);
        expect(result.status).toBe("completed");
        expect(result.chunksProcessed).toBe(6);
        expect(result.rowsScanned).toBe(10);
        expect(result.rowsUpdated).toBe(7);
        expect(result.updatedByType).toEqual({
          document: 3,
          task: 2,
          project: 2,
        });
        expect(result.durationMs).toBeGreaterThanOrEqual(0);
        expect(result.error).toBeUndefined();

        assertObjectsRootParity(ctx.sqlite);

        const spaceRow = ctx.sqlite
          .query<{ guidance_doc_id: string | null }, [string]>(
            "SELECT guidance_doc_id FROM spaces WHERE id = ?",
          )
          .get(primarySpaceId);
        const projectRow = ctx.sqlite
          .query<{ guidance_doc_id: string | null }, [string]>(
            "SELECT guidance_doc_id FROM projects WHERE id = ?",
          )
          .get(guidedProject.id);
        expect(spaceRow?.guidance_doc_id).toBe(attested.id);
        expect(projectRow?.guidance_doc_id).toBe(attested.id);
        expect(ctx.sqlite.query("PRAGMA foreign_key_check;").all()).toEqual([]);

        const progress = readObjectsRootBackfillProgress(ctx.sqlite);
        expect(progress).toMatchObject({
          completed: true,
          currentEntityType: null,
          chunksProcessed: 6,
          rowsScanned: 10,
          rowsUpdated: 7,
          updatedByType: { document: 3, task: 2, project: 2 },
          lastError: null,
        });
        expect(progress?.completedAt).toBeTruthy();
      },
      { seedMode: "structure_only" },
    );
  });

  test("persists cursor across injected crash and resumes only remaining chunks on reopen", async () => {
    await withFileBackedRecoveryDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const spaceId = DEFAULT_SPACE_IDS.research;

        for (let i = 1; i <= 6; i += 1) {
          await ctx.kernel.proseTree.createDocument(wsId, {
            spaceId,
            kind: "article",
            title: `Resume Doc ${i}`,
            contentMarkdown: `Content for resume doc ${i}.`,
          });
        }
        const projectIds: ProjectId[] = [];
        for (let i = 1; i <= 3; i += 1) {
          const project = await ctx.kernel.work.createProject(wsId, {
            spaceId,
            slug: `resume-proj-${i}`,
            keyPrefix: `RP${i}`,
            name: `Resume Project ${i}`,
            summary: `Summary ${i}`,
            icon: "folder",
            color: "indigo",
            status: "planned",
            sortOrder: i,
          });
          projectIds.push(project.id);
        }
        const firstProjectId = projectIds[0];
        if (!firstProjectId) {
          throw new Error("Expected at least one seeded project for backfill resume test");
        }
        for (let i = 1; i <= 3; i += 1) {
          await ctx.kernel.work.createTask(wsId, {
            spaceId,
            projectId: firstProjectId,
            title: `Resume Task ${i}`,
            descriptionMarkdown: `Task desc ${i}`,
          });
        }

        const orderedDocIds = ctx.sqlite
          .query<{ id: string }, []>("SELECT id FROM documents ORDER BY id ASC")
          .all()
          .map((row) => row.id);
        expect(orderedDocIds).toHaveLength(6);

        ctx.sqlite
          .query(
            `UPDATE objects
             SET title = 'drifted-' || id,
                 summary = 'stale-' || id,
                 version = 999
             WHERE type_id IN ('document', 'task', 'project')`,
          )
          .run();
        expect(diffObjectsRootParity(ctx.sqlite).length).toBeGreaterThan(0);

        const crashMetrics: ObjectsRootBackfillMetrics[] = [];
        const outcome = await runWithFaultInjection(
          (fault) =>
            runObjectsRootBackfill(ctx.kernel, {
              chunkSize: 2,
              onChunkCompleted: (chunk) => {
                if (chunk.chunkIndex === 2) {
                  fault.checkpoint("after_chunk_2");
                }
              },
              onMetrics: (metrics) => crashMetrics.push(metrics),
            }),
          { failAtPhase: "after_chunk_2", message: "simulated crash after chunk 2" },
        );

        expect(outcome.triggered).toBe(true);
        if (!outcome.triggered) {
          throw new Error("Expected fault injection to trigger after chunk 2");
        }
        expect(outcome.error.phase).toBe("after_chunk_2");
        expect(crashMetrics).toHaveLength(1);
        expect(crashMetrics[0]).toMatchObject({
          status: "failed",
          chunksProcessed: 2,
          rowsScanned: 4,
          rowsUpdated: 4,
          updatedByType: { document: 4, task: 0, project: 0 },
        });
        expect(crashMetrics[0]?.error).toContain("simulated crash after chunk 2");

        const reopened = ctx.reopen({ closePrevious: { persistWal: true } });
        expect(reopened.quickCheck).toBe("ok");

        const midProgress = readObjectsRootBackfillProgress(reopened.sqlite);
        expect(midProgress).toMatchObject({
          completed: false,
          currentEntityType: "document",
          lastId: orderedDocIds[3],
          chunksProcessed: 2,
          rowsScanned: 4,
          rowsUpdated: 4,
          updatedByType: { document: 4, task: 0, project: 0 },
        });
        expect(midProgress?.lastError).toContain("simulated crash after chunk 2");

        const midDiffs = diffObjectsRootParity(reopened.sqlite);
        const completedDocIds = new Set(orderedDocIds.slice(0, 4));
        const remainingDocIds = new Set(orderedDocIds.slice(4));
        expect(midDiffs.some((diff) => completedDocIds.has(diff.entityId))).toBe(false);
        expect(
          midDiffs.some((diff) => diff.entityType === "document" && remainingDocIds.has(diff.entityId)),
        ).toBe(true);
        expect(midDiffs.some((diff) => diff.entityType === "task")).toBe(true);
        expect(midDiffs.some((diff) => diff.entityType === "project")).toBe(true);

        const resumed = await runObjectsRootBackfill(reopened.kernel, { chunkSize: 2 });
        expect(resumed).toMatchObject({
          status: "completed",
          chunksProcessed: 5,
          rowsScanned: 8,
          rowsUpdated: 8,
          updatedByType: { document: 2, task: 3, project: 3 },
        });
        expect(resumed.error).toBeUndefined();

        assertObjectsRootParity(reopened.sqlite);
        expect(readObjectsRootBackfillProgress(reopened.sqlite)).toMatchObject({
          completed: true,
          currentEntityType: null,
          chunksProcessed: 7,
          rowsScanned: 12,
          rowsUpdated: 12,
          updatedByType: { document: 6, task: 3, project: 3 },
          lastError: null,
        });
      },
      { seedMode: "structure_only" },
    );
  });

  test("replays with zero SQLite changes after completion and survives idempotency GC", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Replay Doc",
          contentMarkdown: "Replay body.",
        });
        ctx.sqlite
          .query("UPDATE objects SET title = 'drifted-replay' WHERE type_id = 'document'")
          .run();

        const first = await runObjectsRootBackfill(ctx.kernel, { chunkSize: 2 });
        expect(first.status).toBe("completed");
        expect(first.rowsUpdated).toBe(1);

        // Opportunistic idempotency_keys expiration sweep must never drop the repair cursor.
        const purged = await ctx.kernel.syncAudit.purgeExpired("2030-01-01T00:00:00.000Z");
        expect(purged).toBe(0);

        const replay = await assertIdempotentReplay(
          ctx.sqlite,
          () => runObjectsRootBackfill(ctx.kernel, { chunkSize: 2 }),
          {
            runs: 3,
            expectZeroDbChangesOnReplay: true,
            snapshot: () => readObjectsRootBackfillProgress(ctx.sqlite),
          },
        );
        expect(replay.replayDbChanges).toEqual([0, 0]);
        expect(replay.runs[0]?.dbChanges).toBe(0);
        for (const run of replay.runs) {
          expect(run.result.status).toBe("already_completed");
          expect(run.result.chunksProcessed).toBe(0);
          expect(run.result.rowsScanned).toBe(0);
          expect(run.result.rowsUpdated).toBe(0);
        }

        // Force-rescan on an aligned database scans rows but executes zero UPDATE writes.
        const rescan = await runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 2,
          forceRescan: true,
        });
        expect(rescan.status).toBe("completed");
        expect(rescan.rowsScanned).toBe(1);
        expect(rescan.rowsUpdated).toBe(0);
        assertObjectsRootParity(ctx.sqlite);
      },
      { seedMode: "structure_only" },
    );
  });

  test("reports DB errors and AbortSignal cancellations without throwing or losing resumability", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        for (let i = 1; i <= 4; i += 1) {
          await ctx.kernel.proseTree.createDocument(wsId, {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: `Guard Doc ${i}`,
            contentMarkdown: `Body ${i}`,
          });
        }
        ctx.sqlite
          .query("UPDATE objects SET title = 'drifted-guard' WHERE type_id = 'document'")
          .run();

        // Pre-aborted signal performs zero writes.
        const preAborted = new AbortController();
        preAborted.abort();
        const beforeAbort = ctx.sqlite
          .query<{ total: number }, []>("SELECT total_changes() AS total")
          .get();
        const preAbortMetrics = await runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 2,
          signal: preAborted.signal,
        });
        const afterAbort = ctx.sqlite
          .query<{ total: number }, []>("SELECT total_changes() AS total")
          .get();
        expect(preAbortMetrics.status).toBe("aborted");
        expect(preAbortMetrics.chunksProcessed).toBe(0);
        expect((afterAbort?.total ?? 0) - (beforeAbort?.total ?? 0)).toBe(0);

        // Database error during chunk update returns failed metrics and persists lastError.
        ctx.sqlite.exec(`
          CREATE TRIGGER trg_test_fail_objects_backfill
          BEFORE UPDATE ON objects
          BEGIN
            SELECT RAISE(ABORT, 'simulated_db_failure');
          END;
        `);
        const failedEmitted: ObjectsRootBackfillMetrics[] = [];
        const failed = await runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 2,
          onMetrics: (metrics) => failedEmitted.push(metrics),
        });
        expect(failed.status).toBe("failed");
        expect(failed.error).toContain("simulated_db_failure");
        expect(failedEmitted).toEqual([failed]);
        expect(readObjectsRootBackfillProgress(ctx.sqlite)?.completed).toBe(false);
        expect(readObjectsRootBackfillProgress(ctx.sqlite)?.lastError).toContain(
          "simulated_db_failure",
        );

        // After clearing the fault, mid-run abort stops cleanly after chunk 1 and stays resumable.
        ctx.sqlite.exec("DROP TRIGGER trg_test_fail_objects_backfill;");
        const midAbort = new AbortController();
        const aborted = await runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 2,
          signal: midAbort.signal,
          onChunkCompleted: (chunk) => {
            if (chunk.chunkIndex === 1) midAbort.abort();
          },
        });
        expect(aborted.status).toBe("aborted");
        expect(aborted.chunksProcessed).toBe(1);
        expect(aborted.rowsScanned).toBe(2);
        expect(readObjectsRootBackfillProgress(ctx.sqlite)?.completed).toBe(false);

        const finished = await runObjectsRootBackfill(ctx.kernel, { chunkSize: 2 });
        expect(finished.status).toBe("completed");
        expect(finished.rowsScanned).toBe(2);
        expect(finished.rowsUpdated).toBe(2);
        assertObjectsRootParity(ctx.sqlite);

        // Invalid chunk size fails fast with RangeError.
        let invalidChunkErr: unknown;
        try {
          await runObjectsRootBackfill(ctx.kernel, { chunkSize: 0 });
        } catch (err) {
          invalidChunkErr = err;
        }
        expect(invalidChunkErr).toBeInstanceOf(RangeError);
      },
      { seedMode: "structure_only" },
    );
  });

  test("handles an empty database cleanly and reports failed metrics on a closed SQLite handle", async () => {
    await withTestDb(
      async (ctx) => {
        const first = await runObjectsRootBackfill(ctx.kernel);
        expect(first).toMatchObject({
          status: "completed",
          chunksProcessed: 0,
          rowsScanned: 0,
          rowsUpdated: 0,
          updatedByType: { document: 0, task: 0, project: 0 },
        });

        const replay = await assertIdempotentReplay(
          ctx.sqlite,
          () => runObjectsRootBackfill(ctx.kernel),
          { runs: 2, expectZeroDbChangesOnReplay: true },
        );
        expect(replay.runs[0]?.dbChanges).toBe(0);
        expect(replay.replayDbChanges).toEqual([0]);
        expect(replay.runs[1]?.result.status).toBe("already_completed");
      },
      { skipSeed: true },
    );

    await withFileBackedRecoveryDb(
      async (ctx) => {
        ctx.closeActive();
        const failed = await runObjectsRootBackfill(ctx.kernel, { chunkSize: 2 });
        expect(failed.status).toBe("failed");
        expect(typeof failed.error).toBe("string");
        expect((failed.error ?? "").length).toBeGreaterThan(0);
      },
      { skipSeed: true },
    );
  });

  test("yields to the macrotask queue between chunks so external timers and AbortSignal interleave cleanly", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        for (let i = 0; i < 6; i += 1) {
          await ctx.kernel.proseTree.createDocument(wsId, {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: `Yield Doc ${i}`,
            contentMarkdown: `Body ${i}`,
          });
        }
        const abortController = new AbortController();
        let timerRanBetweenChunks = false;
        const backfillPromise = runObjectsRootBackfill(ctx.kernel, {
          chunkSize: 1,
          signal: abortController.signal,
        });
        setTimeout(() => {
          timerRanBetweenChunks = true;
          abortController.abort();
        }, 0);
        const result = await backfillPromise;
        expect(timerRanBetweenChunks).toBe(true);
        expect(result.status).toBe("aborted");
        expect(result.chunksProcessed).toBeGreaterThanOrEqual(1);
        expect(result.chunksProcessed).toBeLessThan(6);
        expect(readObjectsRootBackfillProgress(ctx.sqlite)?.completed).toBe(false);

        const resumed = await runObjectsRootBackfill(ctx.kernel, { chunkSize: 2 });
        expect(resumed.status).toBe("completed");
        assertObjectsRootParity(ctx.sqlite);
      },
      { seedMode: "structure_only" },
    );
  });
});
