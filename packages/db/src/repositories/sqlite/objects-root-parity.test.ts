import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asThreadBindingId,
  asUserId,
  compileObjectQueryToSql,
  computeGuidanceContentHash,
  CORE_ENTITY_TYPES,
  type OpenEntityType,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import { adeThreadBindings, documents, objects, projects, spaces, tasks } from "../../schema/sqlite.ts";
import { assertObjectsRootParity } from "../../test-helpers/consistency-harness.ts";
import { seedTestDocument, withTestDb } from "../../test-helpers/sqlite-harness.ts";
import { eq } from "drizzle-orm";
import { recordOutlineOrTouchDocSync } from "./stores/prose-tree/outline-helpers.ts";
import { SqliteTransactionRunner, type TxObservabilityMetrics } from "./transaction.ts";

describe("objects root parity (Slice 1.1a)", () => {
  test("create paths produce zero drift across documents, daily outlines, tasks, and projects", async () => {
    await withTestDb(
      async (ctx) => {
        const article = await ctx.kernel.proseTree.createDocument(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Alpha Article",
          icon: "book",
          contentMarkdown: "# Heading\n\nSummary excerpt text.",
          tags: ["seed-tag"],
        });
        expect(article.excerpt.length).toBeGreaterThan(0);
        assertObjectsRootParity(ctx.sqlite);

        const daily = await ctx.kernel.proseTree.getOrCreateDailyOutline(
          ctx.workspace.id,
          DEFAULT_SPACE_IDS.daily,
          "2026-12-23",
        );
        expect(daily.created).toBe(true);
        assertObjectsRootParity(ctx.sqlite);

        const project = await ctx.kernel.work.createProject(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "parity-proj",
          keyPrefix: "PRJ",
          name: "Parity Project",
          summary: "Project summary text",
          icon: "rocket",
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });
        expect(project.summary).toBe("Project summary text");
        assertObjectsRootParity(ctx.sqlite);

        const task = await ctx.kernel.work.createTask(ctx.workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          projectId: project.id,
          title: "Parity Task",
          descriptionMarkdown: "Task **summary** body",
        });
        expect(task.descriptionText).toContain("Task summary body");
        assertObjectsRootParity(ctx.sqlite);
      },
      { seedMode: "structure_only" },
    );
  });

  test("all 15 update/lifecycle write paths and bonus timestamp passthroughs maintain zero drift", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const spaceA = DEFAULT_SPACE_IDS.research;
        const spaceB = await ctx.kernel.workspaceAuth.createSpace(wsId, { name: "Space B" });

        // Document baseline + path 3 (attestDocumentOwnerSync)
        const doc = await seedTestDocument(ctx, {
          spaceId: spaceA,
          kind: "article",
          title: "Guidance Article",
          contentMarkdown: "Body with #old-tag",
          tags: ["old-tag"],
        });
        assertObjectsRootParity(ctx.sqlite);

        const attested = await ctx.kernel.proseTree.attestDocumentOwner(wsId, doc.id, {
          attestedBy: asUserId("usr_owner"),
          attestedHash: computeGuidanceContentHash(doc.title, doc.contentMarkdown),
          expectedVersion: doc.version,
        });
        expect(attested.ownerAttestedHash).toBeTruthy();
        assertObjectsRootParity(ctx.sqlite);

        // Bind project + space to guidance doc (for path 12 unbindGuidanceRefsForDocumentSync)
        const project = await ctx.kernel.work.createProject(wsId, {
          spaceId: spaceA,
          slug: "guided-proj",
          keyPrefix: "GDP",
          name: "Guided Project",
          summary: "Initial summary",
          icon: "compass",
          guidanceDocId: doc.id,
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });
        await ctx.kernel.workspaceAuth.updateSpace(wsId, spaceA, { guidanceDocId: doc.id });
        assertObjectsRootParity(ctx.sqlite);

        // Path 10 (rewriteTaggedDocumentBodiesSync) + path 12 (unbindGuidanceRefsForDocumentSync) + trigger clearing attestation
        await ctx.kernel.object.renameOrMergeTag(wsId, "old-tag", "new-tag");
        assertObjectsRootParity(ctx.sqlite);
        const projAfterTagUnbind = await ctx.kernel.work.getProjectById(wsId, project.id);
        expect(projAfterTagUnbind?.guidanceDocId).toBeNull();
        expect(projAfterTagUnbind?.version).toBe(project.version + 1);
        const docAfterTag = await ctx.kernel.proseTree.getDocumentById(wsId, doc.id);
        expect(docAfterTag?.ownerAttestedHash).toBeNull();

        // Re-attest and verify path 1 (persistDocumentUpdateSync) with trust-drop trigger
        const reattested = await ctx.kernel.proseTree.attestDocumentOwner(wsId, doc.id, {
          attestedBy: asUserId("usr_owner"),
        });
        await ctx.kernel.work.updateProject(wsId, project.id, { guidanceDocId: doc.id });
        assertObjectsRootParity(ctx.sqlite);

        await ctx.kernel.proseTree.updateDocument(
          wsId,
          doc.id,
          {
            title: "Renamed Guidance",
            contentMarkdown: "Updated body text",
            icon: "star",
            expectedVersion: reattested.version,
          },
          { trustTier: "external_clip" },
        );
        assertObjectsRootParity(ctx.sqlite);
        const projAfterUpdateUnbind = await ctx.kernel.work.getProjectById(wsId, project.id);
        expect(projAfterUpdateUnbind?.guidanceDocId).toBeNull();

        // Restore owner_authored + re-attest for path 2 (setTrashedAtSync with trigger + outline_node)
        await ctx.kernel.proseTree.updateDocument(wsId, doc.id, { title: "Trashable Guidance" }, { trustTier: "owner_authored" });
        const docToTrash = await ctx.kernel.proseTree.attestDocumentOwner(wsId, doc.id, {
          attestedBy: asUserId("usr_owner"),
        });
        await ctx.kernel.work.updateProject(wsId, project.id, { guidanceDocId: doc.id });
        const outline = await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId: spaceA,
          kind: "outline",
          title: "Outline Doc",
          contentMarkdown: "",
        });
        // Path 4 (recordOutlinePostMutationRevisionSync)
        const node = await ctx.kernel.proseTree.createOutlineNode(wsId, {
          documentId: outline.id,
          parentNodeId: null,
          contentMarkdown: "Root bullet",
          checked: null,
        });
        assertObjectsRootParity(ctx.sqlite);

        // Path 5 (recordOutlineOrTouchDocSync non-outline branch)
        const touchTs = "2026-12-23T12:34:56.789Z";
        const articleRow = ctx.db.select().from(documents).where(eq(documents.id, docToTrash.id)).get()!;
        recordOutlineOrTouchDocSync(
          { sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx },
          articleRow,
          "human",
          null,
          "Touch article",
          touchTs,
          false,
        );
        assertObjectsRootParity(ctx.sqlite);

        // Bonus: outline-lifecycle.ts soft-delete passes updatedAt
        const deletedNodes = await ctx.kernel.proseTree.softDeleteOutlineNode(wsId, outline.id, node.id, {
          timestamp: "2026-12-23T12:35:00.123Z",
        });
        expect(deletedNodes.length).toBe(1);
        const nodeObj = ctx.db
          .select({ trashedAt: objects.trashedAt, updatedAt: objects.updatedAt })
          .from(objects)
          .where(eq(objects.id, node.id))
          .get();
        expect(nodeObj).toEqual({
          trashedAt: "2026-12-23T12:35:00.123Z",
          updatedAt: "2026-12-23T12:35:00.123Z",
        });
        assertObjectsRootParity(ctx.sqlite);

        // Path 2 (setTrashedAtSync on attested doc + outline with live node)
        const liveNode = await ctx.kernel.proseTree.createOutlineNode(wsId, {
          documentId: outline.id,
          parentNodeId: null,
          contentMarkdown: "Live bullet",
          checked: null,
        });
        await ctx.kernel.proseTree.trashDocument(wsId, docToTrash.id);
        await ctx.kernel.proseTree.trashDocument(wsId, outline.id);
        const trashedDocRow = ctx.db.select().from(documents).where(eq(documents.id, docToTrash.id)).get()!;
        expect(trashedDocRow.ownerAttestedAt).toBeNull();
        const trashedNodeObj = ctx.db
          .select({ trashedAt: objects.trashedAt, updatedAt: objects.updatedAt })
          .from(objects)
          .where(eq(objects.id, liveNode.id))
          .get();
        const trashedOutlineObj = ctx.db
          .select({ updatedAt: objects.updatedAt })
          .from(objects)
          .where(eq(objects.id, outline.id))
          .get();
        expect(trashedNodeObj?.trashedAt).toBeTruthy();
        expect(trashedNodeObj?.updatedAt).toBe(trashedOutlineObj?.updatedAt);
        assertObjectsRootParity(ctx.sqlite);

        await ctx.kernel.proseTree.restoreDocument(wsId, docToTrash.id);
        await ctx.kernel.proseTree.restoreDocument(wsId, outline.id);
        assertObjectsRootParity(ctx.sqlite);

        // Path 8 (updateProject) including summary, icon, archive, unarchive
        await ctx.kernel.work.updateProject(wsId, project.id, {
          name: "Updated Project",
          summary: "Updated summary",
          icon: "layers",
          archived: true,
        });
        assertObjectsRootParity(ctx.sqlite);
        await ctx.kernel.work.updateProject(wsId, project.id, { archived: false });
        assertObjectsRootParity(ctx.sqlite);

        // Tasks baseline for paths 6, 7, 9, 11, 13, 14, 15
        const customState = await ctx.kernel.work.createWorkflowState(wsId, {
          scopeType: "workspace",
          scopeId: null,
          name: "QA Review",
          category: "started",
          color: "amber",
          isDefault: false,
        });
        const fallbackState = await ctx.kernel.work.getDefaultWorkflowState(wsId, { spaceId: spaceA });
        expect(fallbackState).toBeTruthy();

        const parentTask = await ctx.kernel.work.createTask(wsId, {
          spaceId: spaceA,
          projectId: project.id,
          title: "Parent Task",
          descriptionMarkdown: "Work on #task-old",
          tags: ["task-old"],
        });
        const childTask = await ctx.kernel.work.createTask(wsId, {
          spaceId: spaceA,
          projectId: project.id,
          title: "Child Task",
          descriptionMarkdown: "Nested body",
        });
        const grandChild = await ctx.kernel.work.createTask(wsId, {
          spaceId: spaceA,
          projectId: project.id,
          parentTaskId: childTask.id,
          title: "Grandchild Task",
          descriptionMarkdown: "Leaf body",
        });
        assertObjectsRootParity(ctx.sqlite);

        // Path 6 (applySingleTaskUpdateSync) + Path 13 (syncDescendantDepthsSync)
        await ctx.kernel.work.updateTask(wsId, childTask.id, {
          parentTaskId: parentTask.id,
          title: "Reparented Child",
          descriptionMarkdown: "Updated child description",
          statusId: customState.id,
        });
        const grandChildAfter = await ctx.kernel.work.getTaskById(wsId, grandChild.id);
        expect(grandChildAfter?.treeDepth).toBe(2);
        assertObjectsRootParity(ctx.sqlite);

        // Path 7 (setTaskDelegation)
        const bindingId = asThreadBindingId("tbd_parity_1");
        ctx.db
          .insert(adeThreadBindings)
          .values({
            id: bindingId,
            workspaceId: wsId,
            spaceId: spaceA,
            targetType: "task",
            targetId: parentTask.id,
            adeKind: "test-host",
            externalThreadId: "ext_parity_1",
            title: "Delegated Thread",
            status: "running",
            createdAt: touchTs,
            lastSyncedAt: touchTs,
          })
          .run();
        await ctx.kernel.work.setTaskDelegation(wsId, parentTask.id, { bindingId });
        assertObjectsRootParity(ctx.sqlite);

        // Path 11 (rewriteTaggedTasksAndProjectsSync)
        await ctx.kernel.object.renameOrMergeTag(wsId, "task-old", "task-new");
        assertObjectsRootParity(ctx.sqlite);

        // Path 14 (trashTaskTreeSync / restoreTaskSync)
        await ctx.kernel.work.trashTaskTree(wsId, childTask.id, "2026-12-23T12:40:00.000Z");
        assertObjectsRootParity(ctx.sqlite);
        // Path 9 (deleteWithFallback) updates BOTH live and trashed tasks!
        await ctx.kernel.work.deleteWithFallback(wsId, customState.id, fallbackState!.id);
        assertObjectsRootParity(ctx.sqlite);
        await ctx.kernel.work.restoreTask(wsId, childTask.id);
        assertObjectsRootParity(ctx.sqlite);

        // Path 15 (moveSpaceForProjectTasksSync) via updateProject space move + direct call
        await ctx.kernel.work.updateProject(wsId, project.id, { spaceId: spaceB.id });
        assertObjectsRootParity(ctx.sqlite);

        const movedCount = await ctx.kernel.work.moveSpaceForProjectTasks(wsId, project.id, spaceB.id);
        expect(movedCount).toBe(3);
        assertObjectsRootParity(ctx.sqlite);

        // Bonus: space-ops.ts archiveSpace passes updatedAt
        const archivedSpace = await ctx.kernel.workspaceAuth.archiveSpace(wsId, spaceB.id);
        const spaceObj = ctx.db
          .select({ trashedAt: objects.trashedAt, updatedAt: objects.updatedAt })
          .from(objects)
          .where(eq(objects.id, archivedSpace.id))
          .get();
        expect(spaceObj).toEqual({
          trashedAt: archivedSpace.archivedAt,
          updatedAt: archivedSpace.updatedAt,
        });
      },
      { seedMode: "structure_only" },
    );
  });

  test("multi-type compileObjectQueryToSql matches specialized tables in fields and sort order", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const spaceId = DEFAULT_SPACE_IDS.research;

        const doc = await ctx.kernel.proseTree.createDocument(wsId, {
          spaceId,
          kind: "article",
          title: "Query Doc",
          icon: "file-text",
          contentMarkdown: "Doc excerpt for query parity",
        });
        await Bun.sleep(2);
        const project = await ctx.kernel.work.createProject(wsId, {
          spaceId,
          slug: "query-proj",
          keyPrefix: "QRY",
          name: "Query Project",
          summary: "Project summary for query parity",
          icon: "folder",
          color: "indigo",
          status: "planned",
          sortOrder: 0,
        });
        await Bun.sleep(2);
        const task = await ctx.kernel.work.createTask(wsId, {
          spaceId,
          projectId: project.id,
          title: "Query Task",
          descriptionMarkdown: "Task summary for query parity",
        });
        assertObjectsRootParity(ctx.sqlite);

        const scope = { workspaceId: wsId, spaceIds: [spaceId] };
        const compiled = compileObjectQueryToSql(
          {
            entityTypes: ["document", "task", "project"],
            sort: [
              { field: "updated_at", dir: "desc" },
              { field: "id", dir: "asc" },
            ],
            limit: 20,
          },
          scope,
          "server",
        );
        expect(compiled.targetTable).toBe("objects");
        const objectRows = ctx.sqlite
          .query<
            {
              id: string;
              type_id: OpenEntityType;
              space_id: string;
              title: string;
              summary: string;
              icon: string | null;
              version: number;
              updated_at: string;
              trashed_at: string | null;
            },
            (string | number)[]
          >(compiled.sql)
          .all(...compiled.params);

        const docRow = ctx.db.select().from(documents).where(eq(documents.id, doc.id)).get()!;
        const taskRow = ctx.db.select().from(tasks).where(eq(tasks.id, task.id)).get()!;
        const projRow = ctx.db.select().from(projects).where(eq(projects.id, project.id)).get()!;
        const expected = [
          {
            id: docRow.id,
            type_id: CORE_ENTITY_TYPES.byKey.Document,
            space_id: docRow.spaceId,
            title: docRow.title,
            summary: docRow.excerpt,
            icon: docRow.icon,
            version: docRow.version,
            updated_at: docRow.updatedAt,
            trashed_at: docRow.trashedAt,
          },
          {
            id: projRow.id,
            type_id: CORE_ENTITY_TYPES.byKey.Project,
            space_id: projRow.spaceId,
            title: projRow.name,
            summary: projRow.summary,
            icon: projRow.icon,
            version: projRow.version,
            updated_at: projRow.updatedAt,
            trashed_at: projRow.archivedAt,
          },
          {
            id: taskRow.id,
            type_id: CORE_ENTITY_TYPES.byKey.Task,
            space_id: taskRow.spaceId,
            title: taskRow.title,
            summary: taskRow.descriptionText,
            icon: null,
            version: taskRow.version,
            updated_at: taskRow.updatedAt,
            trashed_at: taskRow.trashedAt,
          },
        ].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));

        const projected = objectRows.map((r) => ({
          id: r.id,
          type_id: r.type_id,
          space_id: r.space_id,
          title: r.title,
          summary: r.summary,
          icon: r.icon,
          version: r.version,
          updated_at: r.updated_at,
          trashed_at: r.trashed_at,
        }));
        expect(projected).toEqual(expected);

        const compiledDocs = compileObjectQueryToSql(
          {
            entityTypes: ["document"],
            sort: [{ field: "updated_at", dir: "desc" }],
            limit: 20,
          },
          scope,
          "server",
        );
        expect(compiledDocs.targetTable).toBe("documents");
        const docQueryRows = ctx.sqlite
          .query<
            { id: string; title: string; excerpt: string; icon: string | null; version: number; updated_at: string },
            (string | number)[]
          >(compiledDocs.sql)
          .all(...compiledDocs.params);
        expect(
          docQueryRows.map((r) => ({
            id: r.id,
            title: r.title,
            excerpt: r.excerpt,
            icon: r.icon,
            version: r.version,
            updated_at: r.updated_at,
          })),
        ).toEqual([
          {
            id: docRow.id,
            title: docRow.title,
            excerpt: docRow.excerpt,
            icon: docRow.icon,
            version: docRow.version,
            updated_at: docRow.updatedAt,
          },
        ]);

        const compiledTasks = compileObjectQueryToSql(
          {
            entityTypes: ["task"],
            sort: [{ field: "updated_at", dir: "desc" }],
            limit: 20,
          },
          scope,
          "server",
        );
        expect(compiledTasks.targetTable).toBe("tasks");
        const taskQueryRows = ctx.sqlite
          .query<
            { id: string; title: string; description_text: string; version: number; updated_at: string },
            (string | number)[]
          >(compiledTasks.sql)
          .all(...compiledTasks.params);
        expect(
          taskQueryRows.map((r) => ({
            id: r.id,
            title: r.title,
            description_text: r.description_text,
            version: r.version,
            updated_at: r.updated_at,
          })),
        ).toEqual([
          {
            id: taskRow.id,
            title: taskRow.title,
            description_text: taskRow.descriptionText,
            version: taskRow.version,
            updated_at: taskRow.updatedAt,
          },
        ]);
      },
      { seedMode: "structure_only" },
    );
  });

  test("custom:* tag rename and delete rewrite objects.data_json and survive reindexAllProperties", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
        await ctx.kernel.object.createObjectType(wsId, {
          typeId: "custom:asset",
          name: "Asset",
          pluralName: "Assets",
          capabilities: ["customProperties", "search"],
        });
        await ctx.kernel.object.upsertPropertySchema(wsId, {
          entityType: "custom:asset",
          scopeType: "workspace",
          scopeId: null,
          fields: [
            {
              key: "category",
              label: "Category",
              type: "select",
              options: [],
              showInTable: true,
              showInCard: true,
              requiredByAgent: false,
            },
            {
              key: "labels",
              label: "Labels",
              type: "multi_select",
              options: [],
              showInTable: true,
              showInCard: true,
              requiredByAgent: false,
            },
          ],
        });

        const asset = await ctx.kernel.object.createObject(wsId, {
          typeId: "custom:asset",
          spaceId,
          title: "Tracked Asset",
          data: {
            category: "legacy-tag",
            labels: ["legacy-tag", "keep-tag"],
            tags: ["legacy-tag", "other-tag"],
          },
        });
        const csvAsset = await ctx.kernel.object.createObject(wsId, {
          typeId: "custom:asset",
          spaceId,
          title: "CSV Labels Asset",
          data: {
            labels: "legacy-tag, keep-tag",
          },
        });
        const initialUpdatedAt = asset.updatedAt;
        await Bun.sleep(2);

        const renameRes = await ctx.kernel.object.renameOrMergeTag(wsId, "legacy-tag", "modern-tag");
        expect(renameRes.affectedEntities).toContainEqual({
          entityType: "custom:asset",
          entityId: asset.id,
        });

        const afterRename = ctx.db.select().from(objects).where(eq(objects.id, asset.id)).get()!;
        expect(afterRename.version).toBe(asset.version + 1);
        expect(afterRename.updatedAt > initialUpdatedAt).toBe(true);
        expect(JSON.parse(afterRename.dataJson)).toEqual({
          category: "modern-tag",
          labels: ["modern-tag", "keep-tag"],
          tags: ["modern-tag", "other-tag"],
        });
        const csvAfterRename = ctx.db.select().from(objects).where(eq(objects.id, csvAsset.id)).get()!;
        expect(csvAfterRename.version).toBe(csvAsset.version + 1);
        expect(JSON.parse(csvAfterRename.dataJson)).toEqual({
          labels: "modern-tag, keep-tag",
        });

        // Rebuilding entity_property_index must NOT resurrect "legacy-tag".
        await ctx.kernel.object.reindexAllProperties(wsId);
        expect(
          await ctx.kernel.object.queryPropertyIndex(wsId, {
            entityType: "custom:asset",
            fieldKey: "category",
            valueText: "legacy-tag",
          }),
        ).toEqual([]);
        expect(
          await ctx.kernel.object.queryPropertyIndex(wsId, {
            entityType: "custom:asset",
            fieldKey: "category",
            valueText: "modern-tag",
          }),
        ).toHaveLength(1);
        expect(
          (
            await ctx.kernel.object.queryPropertyIndex(wsId, {
              entityType: "custom:asset",
              fieldKey: "labels",
            })
          )
            .filter((r) => r.entityId === asset.id)
            .map((r) => r.valueText)
            .sort(),
        ).toEqual(["keep-tag", "modern-tag"]);

        // Delete tag removes it from data_json and does not resurrect after reindex.
        await ctx.kernel.object.deleteTag(wsId, "modern-tag");
        const afterDelete = ctx.db.select().from(objects).where(eq(objects.id, asset.id)).get()!;
        expect(afterDelete.version).toBe(afterRename.version + 1);
        expect(JSON.parse(afterDelete.dataJson)).toEqual({
          labels: ["keep-tag"],
          tags: ["other-tag"],
        });
        await ctx.kernel.object.reindexAllProperties(wsId);
        expect(
          await ctx.kernel.object.queryPropertyIndex(wsId, {
            entityType: "custom:asset",
            fieldKey: "category",
          }),
        ).toEqual([]);
        expect(
          (
            await ctx.kernel.object.queryPropertyIndex(wsId, {
              entityType: "custom:asset",
              fieldKey: "labels",
            })
          )
            .filter((r) => r.entityId === asset.id)
            .map((r) => r.valueText),
        ).toEqual(["keep-tag"]);

        // Also confirm space_id untouched when space table exists
        expect(ctx.db.select().from(spaces).where(eq(spaces.id, spaceId)).get()?.id).toBe(spaceId);
      },
      { seedMode: "structure_only" },
    );
  });

  test("countOutOfScopeTaggedEntities fails closed on custom:* data_json tags and rewrite ignores unrelated fields", async () => {
    await withTestDb(
      async (ctx) => {
        const wsId = ctx.workspace.id;
        const researchSpace = asSpaceId(DEFAULT_SPACE_IDS.research);
        const projectsSpace = asSpaceId(DEFAULT_SPACE_IDS.projects);
        await ctx.kernel.object.createObjectType(wsId, {
          typeId: "custom:book",
          name: "Book",
          pluralName: "Books",
          capabilities: ["customProperties", "search"],
        });

        // Object with tag ONLY in data_json.tags (no entity_tags row) in projectsSpace.
        await ctx.kernel.object.createObject(wsId, {
          typeId: "custom:book",
          spaceId: projectsSpace,
          title: "Restricted Book",
          data: {
            tags: ["secret-tag"],
          },
        });
        // Object whose unrelated note mentions secret-tag while tags does NOT match (P2-1).
        const unrelated = await ctx.kernel.object.createObject(wsId, {
          typeId: "custom:book",
          spaceId: researchSpace,
          title: "Unrelated Book",
          data: {
            notes: "mentions secret-tag in prose",
            tags: ", ",
          },
        });

        // Scoped caller restricted to researchSpace MUST see out-of-scope count >= 1 (fail-closed).
        const outOfScopeBySpace = await ctx.kernel.object.countOutOfScopeTaggedEntities(
          wsId,
          "secret-tag",
          ["*"],
          { spaceIds: [researchSpace] },
        );
        expect(outOfScopeBySpace).toBe(1);

        // Scoped caller excluding custom:book MUST also see out-of-scope count >= 1.
        const outOfScopeByType = await ctx.kernel.object.countOutOfScopeTaggedEntities(
          wsId,
          "secret-tag",
          ["document"],
          {},
        );
        expect(outOfScopeByType).toBe(1);

        // Full-scope owner sees 0 out-of-scope entities.
        const fullScopeCount = await ctx.kernel.object.countOutOfScopeTaggedEntities(
          wsId,
          "secret-tag",
          ["*"],
          {},
        );
        expect(fullScopeCount).toBe(0);

        // Rename does NOT mutate or delete the unrelated object's non-matching `tags` field.
        await ctx.kernel.object.renameOrMergeTag(wsId, "secret-tag", "public-tag");
        const unrelatedAfter = ctx.db.select().from(objects).where(eq(objects.id, unrelated.id)).get()!;
        expect(unrelatedAfter.version).toBe(unrelated.version);
        expect(JSON.parse(unrelatedAfter.dataJson)).toEqual({
          notes: "mentions secret-tag in prose",
          tags: ", ",
        });

        // system_hidden custom:* and document entities stay symmetrically excluded from both scope count and tag rewrites.
        const hiddenCustom = await ctx.kernel.object.createObject(wsId, {
          typeId: "custom:book",
          spaceId: projectsSpace,
          title: "Hidden System Book",
          visibility: "system_hidden",
          data: { tags: ["hidden-only-tag"] },
        });
        await ctx.kernel.object.attachTag(
          wsId,
          projectsSpace,
          { entityType: "custom:book", entityId: hiddenCustom.id },
          "hidden-only-tag",
        );
        const hiddenDoc = await ctx.kernel.proseTree.createDocument(
          wsId,
          {
            spaceId: projectsSpace,
            kind: "article",
            title: "Hidden System Doc",
            contentMarkdown: "Body with #hidden-only-tag",
            tags: ["hidden-only-tag"],
          },
          { visibility: "system_hidden" },
        );
        expect(hiddenCustom.visibility).toBe("system_hidden");
        expect(hiddenDoc.visibility).toBe("system_hidden");
        expect(
          await ctx.kernel.object.countOutOfScopeTaggedEntities(
            wsId,
            "hidden-only-tag",
            ["*"],
            { spaceIds: [researchSpace] },
          ),
        ).toBe(0);
        await ctx.kernel.object.renameOrMergeTag(wsId, "hidden-only-tag", "renamed-hidden-tag");
        const hiddenCustomAfter = ctx.db
          .select()
          .from(objects)
          .where(eq(objects.id, hiddenCustom.id))
          .get()!;
        expect(hiddenCustomAfter.version).toBe(hiddenCustom.version);
        expect(JSON.parse(hiddenCustomAfter.dataJson)).toEqual({ tags: ["hidden-only-tag"] });
        const hiddenTagsAfter = await ctx.kernel.object.listEntityTags(wsId, {
          entityType: "custom:book",
          entityId: hiddenCustom.id,
        });
        expect(hiddenTagsAfter.map((t) => t.tagKey)).toEqual(["hidden-only-tag"]);
        const hiddenDocAfter = ctx.db
          .select()
          .from(documents)
          .where(eq(documents.id, hiddenDoc.id))
          .get()!;
        expect(hiddenDocAfter.contentMarkdown).toBe("Body with #hidden-only-tag");
        expect(hiddenDocAfter.version).toBe(hiddenDoc.version);

        // Built-in object roots marked system_hidden stay symmetrically excluded from listTags, scope counts, and rewrites.
        const hiddenTask = await ctx.kernel.work.createTask(wsId, {
          spaceId: projectsSpace,
          title: "Hidden Task Root",
          descriptionMarkdown: "Task with #hidden-task-tag",
        });
        await ctx.kernel.object.attachTag(
          wsId,
          projectsSpace,
          { entityType: "task", entityId: hiddenTask.id },
          "hidden-task-tag",
        );
        ctx.sqlite
          .query("UPDATE objects SET visibility = 'system_hidden' WHERE type_id = 'task' AND id = ?")
          .run(hiddenTask.id);
        expect(
          (await ctx.kernel.object.listTags(wsId)).map((entry) => entry.tagKey),
        ).not.toContain("hidden-task-tag");
        expect(
          await ctx.kernel.object.countOutOfScopeTaggedEntities(
            wsId,
            "hidden-task-tag",
            ["*"],
            { spaceIds: [researchSpace] },
          ),
        ).toBe(0);
        await ctx.kernel.object.renameOrMergeTag(wsId, "hidden-task-tag", "renamed-hidden-task-tag");
        const hiddenTaskTagsAfter = await ctx.kernel.object.listEntityTags(wsId, {
          entityType: "task",
          entityId: hiddenTask.id,
        });
        expect(hiddenTaskTagsAfter.map((t) => t.tagKey)).toEqual(["hidden-task-tag"]);
      },
      { seedMode: "structure_only" },
    );
  });

  test("runSyncAtomic emits onMetrics and onSlowTx for committed and rolled-back top-level calls", async () => {
    await withTestDb(
      (ctx) => {
        const allMetrics: TxObservabilityMetrics[] = [];
        const slowMetrics: TxObservabilityMetrics[] = [];
        const runner = new SqliteTransactionRunner(ctx.sqlite, {
          slowThresholdMs: -1,
          onMetrics: (m) => allMetrics.push(m),
          onSlowTx: (m) => slowMetrics.push(m),
        });

        const value = runner.withCommandLabel("sync.test.commit", () =>
          runner.runSyncAtomic(() => 42),
        );
        expect(value).toBe(42);

        expect(() =>
          runner.withCommandLabel("sync.test.rollback", () =>
            runner.runSyncAtomic(() => {
              throw new Error("boom");
            }),
          ),
        ).toThrow("boom");

        expect(allMetrics).toHaveLength(2);
        expect(slowMetrics).toHaveLength(2);
        expect(allMetrics[0]).toMatchObject({
          kind: "runAtomic",
          depth: 0,
          queuedMs: 0,
          outcome: "committed",
          commandLabel: "sync.test.commit",
        });
        expect(allMetrics[1]).toMatchObject({
          kind: "runAtomic",
          depth: 0,
          queuedMs: 0,
          outcome: "rolled_back",
          commandLabel: "sync.test.rollback",
        });
        expect(slowMetrics[0]?.commandLabel).toBe("sync.test.commit");
        expect(slowMetrics[1]?.commandLabel).toBe("sync.test.rollback");
        return Promise.resolve();
      },
      { skipSeed: true },
    );
  });
});
