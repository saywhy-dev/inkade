import { describe, expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import {
  asCalendarEventId,
  asCalendarSubId,
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  encodeFilterRulesToParam,
  OBJECT_QUERY_MAX_FILTERS,
  OBJECT_QUERY_MAX_LIMIT,
  type CalendarEventInstance,
  type CalendarScheduleOverview,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectQueryAST,
  type ProjectRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  settlePushResult,
  type OutboxMutationRecord,
  type SqliteExecutor,
  type StoredSyncEntity,
} from "@inkade/sync-engine";
import { SqliteReplicaStore } from "@inkade/sync-engine/sqlite-adapter";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "@inkade/sdk";
import { FIXED_TEST_ISO, makeTestTask } from "../test-helpers/index.ts";
import { resolveTaskScopeRoot } from "../sync/local-first-task-helpers.ts";
import { syncTaskCachesFromReplica } from "./replica-cache-sync.ts";
import { applyOptimisticPatchToTaskCaches } from "./task-cache-optimism.ts";
import { queryAllReplicaEntitiesByAst, queryReplicaSinglePageByAst } from "./replica-ast-query.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocuments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaProjects,
  readReplicaPropertySchemas,
  readReplicaWorkflowStates,
} from "./replica-readers.ts";
import {
  readReplicaTask,
  readReplicaTaskPage,
  readReplicaTasks,
  readReplicaTaskSubtasks,
  sliceReplicaKeysetTaskPage,
} from "./replica-tasks.ts";

describe("V2 replica entity readers", () => {
  const wsId = asWorkspaceId("ws_rep");
  const spcA = asSpaceId("spc_rep_a");
  const spcB = asSpaceId("spc_rep_b");

  test("readReplicaTasks, readReplicaTask, and readReplicaTaskSubtasks read exclusively from entity partition 'task'", async () => {
    const store = new MemoryReplicaStore("rep_tasks_v2");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 6,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    const openState: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_open"),
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_done"),
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Done",
      category: "completed",
      color: "emerald",
      position: 1,
      isDefault: false,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const prjA = asProjectId("prj_a");
    const tParent: TaskRecord = {
      id: asTaskId("tsk_parent"),
      workspaceId: wsId,
      spaceId: spcA,
      projectId: prjA,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "PRJ-1",
      orderKey: "a0",
      title: "Root deliverable",
      descriptionMarkdown: "Kernel spec",
      descriptionText: "Kernel spec",
      statusId: openState.id,
      cancelRevertStatusId: null,
      priority: "p1",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: "2026-12-10",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 60,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: ["kernel"],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const tSubDone: TaskRecord = {
      ...tParent,
      id: asTaskId("tsk_child"),
      parentTaskId: tParent.id,
      treeDepth: 1,
      sequenceNumber: 2,
      taskKey: "PRJ-2",
      orderKey: "a1",
      title: "Finished subtask",
      statusId: doneState.id,
      tags: [],
      completedAt: FIXED_TEST_ISO,
    };
    const tagRec: EntityTagRecord = {
      id: asEntityTagId("etg_1"),
      workspaceId: wsId,
      spaceId: spcA,
      entityType: "task",
      entityId: tParent.id,
      tagKey: "extra",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };

    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("workflow_state", openState.id, openState, {
        scopeRootType: "workspace",
        scopeRootId: wsId,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("workflow_state", doneState.id, doneState, {
        scopeRootType: "workspace",
        scopeRootId: wsId,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", tParent.id, tParent, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: tParent.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", tSubDone.id, tSubDone, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: tSubDone.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("entity_tag", tagRec.id, tagRec, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: tParent.id,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    const openOnly = await readReplicaTasks(store, { spaceId: spcA, projectId: prjA, tag: "extra" });
    expect(openOnly?.map((t) => t.id)).toEqual([tParent.id]);

    const withDone = await readReplicaTasks(store, { includeCompleted: true });
    expect(withDone?.map((t) => t.id)).toEqual([tParent.id, tSubDone.id]);

    expect((await readReplicaTask(store, tParent.id))?.title).toBe("Root deliverable");
    const subtasks = await readReplicaTaskSubtasks(store, tParent.id);
    expect(subtasks.map((s) => s.id)).toEqual([tSubDone.id]);
  });

  test("P1-10: local replica filters/counts before pagination and flags partial bootstrap scans", async () => {
    const store = new MemoryReplicaStore("rep_p1_10_tasks");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_p110",
      lastSeq: 207,
      scopeHash: "sc_p110",
      bootstrapComplete: false,
      bootstrapPhase: "idle",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_p110",
    });
    const openState: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_p110_open"),
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const entries = [];
    for (let i = 1; i <= 207; i += 1) {
      const isP1 = i === 207;
      const task: TaskRecord = {
        id: asTaskId(`tsk_p110_${i}`),
        workspaceId: wsId,
        spaceId: spcA,
        projectId: null,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: i,
        taskKey: `RD-${i}`,
        orderKey: `a${String(i).padStart(4, "0")}`,
        title: isP1 ? "RD-207 unique P1" : `RD-${i} routine`,
        descriptionMarkdown: isP1 ? "late markdown needle P110LAST" : "",
        descriptionText: "",
        statusId: openState.id,
        cancelRevertStatusId: null,
        priority: isP1 ? "p1" : "p3",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      };
      entries.push(
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
      );
    }
    entries.push(
      buildReplicaEntityRecord("workflow_state", openState.id, openState, {
        scopeRootType: "workspace",
        scopeRootId: wsId,
        updatedAt: FIXED_TEST_ISO,
      }),
    );
    await store.applyEntriesMonotonic(entries);

    const rules = encodeFilterRulesToParam([
      { dimId: "priority", operator: "is", values: ["p1"] },
      { dimId: "status", operator: "is", values: ["open"] },
    ]);
    const page = await readReplicaTaskPage(store, { filterRules: rules, limit: 50 });
    expect(page?.total).toBe(1);
    expect(page?.tasks.map((task) => task.taskKey)).toEqual(["RD-207"]);
    expect(page?.hasMore).toBe(false);
    expect(page?.complete).toBe(false);

    const byMarkdown = await readReplicaTasks(store, { q: "P110LAST" });
    expect(byMarkdown?.map((task) => task.taskKey)).toEqual(["RD-207"]);
  });

  test("P1-10: replica pagination orders strictly by (orderKey ASC, id ASC), never by date or priority", async () => {
    const store = new MemoryReplicaStore("rep_p1_10_sort_order");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_sort",
      lastSeq: 1,
      scopeHash: "sc_sort",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_sort",
    });
    const openState: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_sort_open"),
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const makeTask = (
      id: string,
      orderKey: string,
      scheduledDate: string | null,
      priority: "p1" | "p3",
    ): TaskRecord => ({
      id: asTaskId(id),
      workspaceId: wsId,
      spaceId: spcA,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: null,
      taskKey: null,
      orderKey,
      title: id,
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: openState.id,
      cancelRevertStatusId: null,
      priority,
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    });
    const sorted = [
      makeTask("tsk_sort_a", "a002", "2026-12-30", "p3"),
      makeTask("tsk_sort_m", "a005", null, "p1"),
      makeTask("tsk_sort_z", "a010", "2026-12-01", "p1"),
    ];
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("workflow_state", openState.id, openState, {
        scopeRootType: "workspace",
        scopeRootId: wsId,
        updatedAt: FIXED_TEST_ISO,
      }),
      ...sorted.map((task) =>
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
      ),
    ]);

    expect((await readReplicaTasks(store, { includeCompleted: true }))?.map((t) => t.id)).toEqual(
      ["tsk_sort_a", "tsk_sort_m", "tsk_sort_z"].map(asTaskId),
    );
    const page1 = await readReplicaTaskPage(store, { includeCompleted: true, limit: 1 });
    expect(page1?.tasks.map((t) => t.id)).toEqual([asTaskId("tsk_sort_a")]);
    expect(page1?.nextCursor).toBeTruthy();
    const page = await readReplicaTaskPage(store, {
      includeCompleted: true,
      cursor: page1?.nextCursor ?? undefined,
      limit: 1,
    });
    expect(page?.tasks.map((t) => t.id)).toEqual([asTaskId("tsk_sort_m")]);
    expect(page?.total).toBe(3);
    expect(page?.hasMore).toBe(true);
  });

  test("readReplicaProjects, workflow states, comments, links, and property schemas filter cleanly", async () => {
    const store = new MemoryReplicaStore("rep_v2_entities");
    const prjA: ProjectRecord = {
      id: asProjectId("prj_active"),
      workspaceId: wsId,
      spaceId: spcA,
      slug: "alpha",
      keyPrefix: "ALP",
      name: "Alpha",
      summary: "",
      icon: null,
      color: "indigo",
      status: "in_progress",
      leadId: null,
      descriptionDocId: null,
      guidanceDocId: null,
      startDate: null,
      targetDate: null,
      properties: null,
      sortOrder: 0,
      version: 1,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const prjArchived: ProjectRecord = {
      ...prjA,
      id: asProjectId("prj_arch"),
      spaceId: spcB,
      slug: "arch",
      keyPrefix: "ARC",
      name: "Archived",
      archivedAt: FIXED_TEST_ISO,
    };
    const state: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_prj"),
      workspaceId: wsId,
      scopeType: "project",
      scopeId: prjA.id,
      name: "In Review",
      category: "started",
      color: "amber",
      position: 2,
      isDefault: false,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const cmt: EntityCommentRecord = {
      id: asEntityCommentId("cmt_rep"),
      workspaceId: wsId,
      spaceId: spcA,
      targetType: "project",
      targetId: prjA.id,
      parentId: null,
      anchorKind: "entity",
      color: "sky",
      anchor: null,
      bodyMarkdown: "Looks crisp",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Euan",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const link: EntityLinkRecord = {
      id: asLinkId("lnk_rep"),
      workspaceId: wsId,
      srcType: "project",
      srcId: prjA.id,
      srcSpaceId: spcA,
      dstType: "space",
      dstId: spcB,
      dstSpaceId: spcB,
      dstUnresolvedKey: null,
      relationKind: "relates_to",
      anchor: null,
      reanchorStatus: "anchored",
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_rep"),
      workspaceId: wsId,
      spaceId: spcA,
      entityType: "task",
      scopeType: "space",
      scopeId: spcA,
      fields: [],
      schemaVersion: 1,
      updatedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", prjA.id, prjA, {
        spaceId: spcA,
        scopeRootType: "space",
        scopeRootId: spcA,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("project", prjArchived.id, prjArchived, {
        spaceId: spcB,
        scopeRootType: "space",
        scopeRootId: spcB,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("workflow_state", state.id, state, {
        scopeRootType: "project",
        scopeRootId: prjA.id,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("entity_comment", cmt.id, cmt, {
        spaceId: spcA,
        scopeRootType: "project",
        scopeRootId: prjA.id,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("entity_link", link.id, link, {
        spaceId: spcA,
        scopeRootType: "project",
        scopeRootId: prjA.id,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("entity_property_schema", schema.id, schema, {
        spaceId: spcA,
        scopeRootType: "space",
        scopeRootId: spcA,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    expect((await readReplicaProjects(store)).map((p) => p.id)).toEqual([prjA.id]);
    expect((await readReplicaProjects(store, { includeArchived: true })).map((p) => p.id)).toEqual([
      prjA.id,
      prjArchived.id,
    ]);
    expect((await readReplicaWorkflowStates(store, { scopeType: "project", scopeId: prjA.id })).map((s) => s.id)).toEqual([state.id]);
    expect((await readReplicaEntityComments(store, { targetType: "project", targetId: prjA.id })).map((c) => c.id)).toEqual([cmt.id]);
    expect((await readReplicaEntityLinks(store, { dstType: "space", dstId: spcB })).map((l) => l.id)).toEqual([link.id]);
    expect((await readReplicaPropertySchemas(store, { entityType: "task", scopeType: "space", scopeId: spcA })).map((s) => s.id)).toEqual([schema.id]);
  });

  test("P1-6: resolveTaskScopeRoot and applySettledEntityToReplica agree on scopeRootType='task' so project filter & project delete stay consistent", async () => {
    const store = new MemoryReplicaStore("rep_p1_6_task_scope");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    const prjId = asProjectId("prj_p1_6");
    const taskId = asTaskId("tsk_p1_6");
    const prjRec: ProjectRecord = {
      id: prjId,
      workspaceId: wsId,
      spaceId: spcA,
      slug: "p16",
      keyPrefix: "P16",
      name: "Project 16",
      summary: "",
      icon: null,
      color: "indigo",
      status: "in_progress",
      leadId: null,
      descriptionDocId: null,
      guidanceDocId: null,
      startDate: null,
      targetDate: null,
      properties: null,
      sortOrder: 0,
      version: 1,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const optimisticTask: TaskRecord = {
      id: taskId,
      workspaceId: wsId,
      spaceId: spcA,
      projectId: prjId,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: null,
      taskKey: null,
      orderKey: "a0",
      title: "Offline task",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wst_open"),
      cancelRevertStatusId: null,
      priority: "p2",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    const scopeRoot = resolveTaskScopeRoot(optimisticTask);
    expect(scopeRoot).toEqual({ scopeRootType: "task", scopeRootId: taskId });

    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", prjId, prjRec, {
        spaceId: spcA,
        scopeRootType: "space",
        scopeRootId: spcA,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", taskId, optimisticTask, {
        spaceId: spcA,
        ...scopeRoot,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    expect((await readReplicaTasks(store, { projectId: prjId, includeCompleted: true }))?.map((t) => t.id)).toEqual([
      taskId,
    ]);

    // Push settlement writes scopeRootType: "task", scopeRootId: taskId via SyncEngine rebase-replica
    const outbox = new MemoryOutboxStore("rep_tasks_v2_outbox");
    const taskMutation: OutboxMutationRecord = {
      mutationId: "mut_tsk_p1_6",
      clientId: "cli_tasks_p1_6",
      clientSeq: 1,
      partitionKey: `task:${taskId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: { spaceId: spcA, projectId: prjId, title: "Offline task" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(taskMutation);
    await settlePushResult({
      replicaStore: store,
      outboxStore: outbox,
      mutation: taskMutation,
      result: {
        mutationId: "mut_tsk_p1_6",
        status: "applied",
        entityType: "task",
        canonicalEntityId: taskId,
        newVersion: 2,
        syncSeq: 5,
        entity: { ...optimisticTask, version: 2, taskKey: "P16-1", sequenceNumber: 1 },
      },
      nowIso: FIXED_TEST_ISO,
    });

    const storedAfterPush = await store.getEntity("task", taskId);
    expect(storedAfterPush?.scopeRootType).toBe("task");
    expect(storedAfterPush?.scopeRootId).toBe(taskId);
    expect((await readReplicaTasks(store, { projectId: prjId, includeCompleted: true }))?.map((t) => t.id)).toEqual([
      taskId,
    ]);

    // Deleting project locally (like useLocalFirstProjectMutations().remove) MUST NOT wipe the task!
    await store.deleteByRoot("project", prjId);
    await store.deleteEntity("project", prjId);
    expect((await readReplicaTasks(store, { projectId: prjId, includeCompleted: true }))?.map((t) => t.id)).toEqual([
      taskId,
    ]);
  });

  test("Wave 2A: readReplicaTasks, readReplicaTaskPage, and readReplicaDocuments execute via queryEntitiesByAst on real SqliteReplicaStore", async () => {
    const db = new Database(":memory:");
    const executor: SqliteExecutor = {
      exec: (sql) => {
        db.exec(sql);
      },
      run: (sql, params = []) => {
        const res = db.query(sql).run(...(params as never[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params = []) =>
        (db.query(sql).get(...(params as never[])) as T | null) ?? null,
      all: <T = Record<string, unknown>>(sql: string, params = []) =>
        db.query(sql).all(...(params as never[])) as T[],
      transaction: async <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(executor);
          db.exec("COMMIT");
          return result;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    };

    try {
      const store = new SqliteReplicaStore(executor, "rep_sqlite_ast_tasks");
      await store.putMeta({
        key: "primary",
        syncEpoch: "ep_sqlite",
        lastSeq: 20,
        scopeHash: "sc_sqlite",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: 1_700_000_000_000,
        lastPushAt: null,
        serverInstanceId: "srv_sqlite",
      });

      const openState: WorkflowStateRecord = {
        id: asWorkflowStateId("wst_sql_open"),
        workspaceId: wsId,
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "slate",
        position: 0,
        isDefault: true,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      };
      const doneState: WorkflowStateRecord = {
        ...openState,
        id: asWorkflowStateId("wst_sql_done"),
        name: "Done",
        category: "completed",
        position: 2,
        isDefault: false,
      };
      const project: ProjectRecord = {
        id: asProjectId("prj_sql_alpha"),
        workspaceId: wsId,
        spaceId: spcA,
        slug: "apollo-launch",
        keyPrefix: "APL",
        name: "Apollo Launch",
        summary: "",
        icon: null,
        color: "indigo",
        status: "in_progress",
        leadId: null,
        descriptionDocId: null,
        guidanceDocId: null,
        startDate: null,
        targetDate: null,
        properties: null,
        sortOrder: 0,
        version: 1,
        archivedAt: null,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      };

      const makeSqlTask = (
        id: string,
        orderKey: string,
        opts: {
          readonly priority?: "p1" | "p2" | "p3";
          readonly statusId?: WorkflowStateRecord["id"];
          readonly completedAt?: string | null;
          readonly descriptionMarkdown?: string;
          readonly projectId?: ProjectRecord["id"] | null;
          readonly tags?: readonly string[];
        } = {},
      ): TaskRecord => ({
        id: asTaskId(id),
        workspaceId: wsId,
        spaceId: spcA,
        projectId: opts.projectId ?? null,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: id.toUpperCase(),
        orderKey,
        title: `Task ${id}`,
        descriptionMarkdown: opts.descriptionMarkdown ?? "",
        descriptionText: opts.descriptionMarkdown ?? "",
        statusId: opts.statusId ?? openState.id,
        cancelRevertStatusId: null,
        priority: opts.priority ?? "p2",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [...(opts.tags ?? [])],
        version: 1,
        completedAt: opts.completedAt ?? null,
        canceledAt: null,
        trashedAt: null,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      });

      const task1 = makeSqlTask("tsk_sql_b", "a02", { priority: "p1", tags: ["work"] });
      const task2 = makeSqlTask("tsk_sql_a", "a01", {
        priority: "p1",
        projectId: project.id,
        descriptionMarkdown: "NeedleInMarkdown",
        tags: ["work/q1"],
      });
      const taskDone = makeSqlTask("tsk_sql_done", "a03", {
        priority: "p1",
        statusId: doneState.id,
        completedAt: FIXED_TEST_ISO,
        tags: ["work"],
      });
      const taskOther = makeSqlTask("tsk_sql_other", "a04", { priority: "p3", tags: ["personal"] });

      const doc1: DocumentRecord = {
        id: asDocumentId("doc_sql_1"),
        workspaceId: wsId,
        spaceId: spcA,
        kind: "article",
        title: "SQLite Spec",
        slug: "sqlite-spec",
        dailyDate: null,
        contentMarkdown: "# Spec",
        contentText: "Spec",
        excerpt: "Spec",
        version: 1,
        trashedAt: null,
        properties: null,
        tags: ["work/arch"],
        pinned: true,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        updatedAt: "2026-12-10T10:00:00.000Z",
        createdAt: FIXED_TEST_ISO,
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      };
      const doc2: DocumentRecord = {
        ...doc1,
        id: asDocumentId("doc_sql_2"),
        title: "Daily Notes",
        slug: "daily-notes",
        tags: ["work"],
        pinned: false,
        updatedAt: "2026-12-09T10:00:00.000Z",
      };

      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("workflow_state", openState.id, openState, {
          scopeRootType: "workspace",
          scopeRootId: wsId,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("workflow_state", doneState.id, doneState, {
          scopeRootType: "workspace",
          scopeRootId: wsId,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("project", project.id, project, {
          spaceId: spcA,
          scopeRootType: "space",
          scopeRootId: spcA,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", task1.id, task1, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: task1.id,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", task2.id, task2, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: task2.id,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", taskDone.id, taskDone, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: taskDone.id,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", taskOther.id, taskOther, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: taskOther.id,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("document", doc1.id, doc1, {
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: doc1.id,
          updatedAt: doc1.updatedAt,
        }),
        buildReplicaEntityRecord("document", doc2.id, doc2, {
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: doc2.id,
          updatedAt: doc2.updatedAt,
        }),
      ]);

      let listEntitiesTaskCalls = 0;
      const origListEntities = store.listEntities.bind(store);
      store.listEntities = async (entityType, filter) => {
        if (entityType === "task" || entityType === "document") {
          listEntitiesTaskCalls += 1;
        }
        return origListEntities(entityType, filter);
      };

      const p1Page = await readReplicaTaskPage(store, {
        spaceId: spcA,
        priority: "p1",
        tag: "work",
        limit: 1,
      });
      expect(p1Page?.total).toBe(2);
      expect(p1Page?.hasMore).toBe(true);
      expect(p1Page?.complete).toBe(true);
      expect(p1Page?.tasks.map((t) => t.id)).toEqual([task2.id]);

      const page2 = await readReplicaTaskPage(store, {
        spaceId: spcA,
        priority: "p1",
        tag: "work",
        cursor: p1Page?.nextCursor ?? undefined,
        limit: 1,
      });
      expect(page2?.tasks.map((t) => t.id)).toEqual([task1.id]);
      expect(page2?.hasMore).toBe(false);

      const withCompleted = await readReplicaTasks(store, {
        spaceId: spcA,
        tag: "work",
        includeCompleted: true,
      });
      expect(withCompleted?.map((t) => t.id)).toEqual([task2.id, task1.id, taskDone.id]);

      const byMarkdownAndProject = await readReplicaTasks(store, { q: "Apollo" });
      expect(byMarkdownAndProject?.map((t) => t.id)).toEqual([task2.id]);

      const docs = await readReplicaDocuments(store, { spaceId: spcA, limit: 1 });
      expect(docs.map((d) => d.id)).toEqual([doc1.id]);

      const exactWorkDocs = await readReplicaDocuments(store, { spaceId: spcA, tag: "work" });
      expect(exactWorkDocs.map((d) => d.id)).toEqual([doc2.id]);

      expect(listEntitiesTaskCalls).toBe(0);
    } finally {
      db.close();
    }
  });

  test("Wave 2B: replica-ast-query fallback & pagination boundaries and replica-tasks AST filter rule matrix", async () => {
    // 1. replica-ast-query fallback paths when queryEntitiesByAst is absent + cursor pagination termination
    const stubTask: TaskRecord = {
      id: asTaskId("tsk_stub_1"),
      workspaceId: wsId,
      spaceId: spcA,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "STB-1",
      orderKey: "a0",
      title: "Stub Task",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wst_open"),
      cancelRevertStatusId: null,
      priority: "p2",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const stubEntity = buildReplicaEntityRecord("task", stubTask.id, stubTask, {
      spaceId: spcA,
      scopeRootType: "task",
      scopeRootId: stubTask.id,
      updatedAt: FIXED_TEST_ISO,
    });
    const noAstStore = new MemoryReplicaStore("rep_no_ast");
    await noAstStore.applyEntriesMonotonic([stubEntity]);
    (noAstStore as { queryEntitiesByAst?: unknown }).queryEntitiesByAst = undefined;
    let listEntitiesCalls = 0;
    const origList = noAstStore.listEntities.bind(noAstStore);
    noAstStore.listEntities = (entityType, filter) => {
      listEntitiesCalls += 1;
      return origList(entityType, filter);
    };

    expect(await queryReplicaSinglePageByAst(noAstStore, { entityTypes: ["task"], limit: 50 })).toBeNull();
    expect(await queryAllReplicaEntitiesByAst(noAstStore, { entityTypes: ["*"] })).toEqual([]);
    expect(await queryAllReplicaEntitiesByAst(noAstStore, { entityTypes: ["custom:*"] })).toEqual([]);
    expect(listEntitiesCalls).toBe(0);
    expect(await queryAllReplicaEntitiesByAst(noAstStore, { entityTypes: ["task"] })).toHaveLength(1);
    expect(listEntitiesCalls).toBe(1);
    expect(
      await queryAllReplicaEntitiesByAst(noAstStore, { entityTypes: ["task"] }, () => Promise.resolve([])),
    ).toEqual([]);

    // Cursor cycle guard + multi-page stop conditions (null cursor, empty items)
    const receivedAsts: Array<Record<string, unknown>> = [];
    const pagedStore = new MemoryReplicaStore("rep_paged_ast");
    (pagedStore as { queryEntitiesByAst: unknown }).queryEntitiesByAst = (ast: Record<string, unknown>) => {
      receivedAsts.push(ast);
      return Promise.resolve({
        items: [stubEntity],
        totalCount: 3,
        hasMore: true,
        nextCursor: "cur_loop",
      });
    };
    const cycled = await queryAllReplicaEntitiesByAst(pagedStore, { entityTypes: ["task"], limit: 1 });
    expect(cycled).toHaveLength(2);
    expect(receivedAsts).toHaveLength(2);
    expect("cursor" in (receivedAsts[0] ?? {})).toBe(false);
    expect(receivedAsts[1]?.cursor).toBe("cur_loop");

    let nullCursorCalls = 0;
    (pagedStore as { queryEntitiesByAst: unknown }).queryEntitiesByAst = () => {
      nullCursorCalls += 1;
      return Promise.resolve({ items: [stubEntity], totalCount: 2, hasMore: true, nextCursor: null });
    };
    expect(await queryAllReplicaEntitiesByAst(pagedStore, { entityTypes: ["task"] })).toHaveLength(1);
    expect(nullCursorCalls).toBe(1);

    let emptyItemsCalls = 0;
    (pagedStore as { queryEntitiesByAst: unknown }).queryEntitiesByAst = () => {
      emptyItemsCalls += 1;
      return Promise.resolve({ items: [], totalCount: 2, hasMore: true, nextCursor: "cur_next" });
    };
    expect(await queryAllReplicaEntitiesByAst(pagedStore, { entityTypes: ["task"] })).toEqual([]);
    expect(emptyItemsCalls).toBe(1);

    // 2. replica-tasks AST rule branches on real SqliteReplicaStore
    const db = new Database(":memory:");
    const sqlExec: SqliteExecutor = {
      exec: (sql) => {
        db.exec(sql);
      },
      run: (sql, params) => {
        const stmt = db.query(sql);
        const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
        const stmt = db.query<T, never[]>(sql);
        return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
      },
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
        const stmt = db.query<T, never[]>(sql);
        return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
      },
    };
    try {
      const store = new SqliteReplicaStore(sqlExec, "rep_tasks_matrix");
      const openState: WorkflowStateRecord = {
        id: asWorkflowStateId("wst_mx_open"),
        workspaceId: wsId,
        scopeType: "workspace",
        scopeId: null,
        name: "Open",
        category: "unstarted",
        color: "slate",
        position: 0,
        isDefault: true,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      };
      const doneState: WorkflowStateRecord = {
        ...openState,
        id: asWorkflowStateId("wst_mx_done"),
        name: "Done",
        category: "completed",
        isDefault: false,
      };
      const unbootstrapped = await readReplicaTaskPage(store, { spaceId: spcA });
      expect(unbootstrapped).toBeNull();

      await store.putMeta({
        key: "primary",
        syncEpoch: "ep_mx",
        lastSeq: 5,
        scopeHash: null,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_mx",
      });

      const t1: TaskRecord = {
        ...stubTask,
        id: asTaskId("tsk_mx_1"),
        orderKey: "a1",
        statusId: openState.id,
        scheduledDate: "2026-12-15",
        dueDate: "2026-12-20",
        tags: ["alpha"],
      };
      const t2: TaskRecord = {
        ...stubTask,
        id: asTaskId("tsk_mx_2"),
        spaceId: spcB,
        orderKey: "a2",
        statusId: doneState.id,
        completedAt: FIXED_TEST_ISO,
        priority: "p1",
        tags: ["beta"],
      };
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("workflow_state", openState.id, openState, {
          scopeRootType: "workspace",
          scopeRootId: wsId,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("workflow_state", doneState.id, doneState, {
          scopeRootType: "workspace",
          scopeRootId: wsId,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", t1.id, t1, {
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: t1.id,
          updatedAt: FIXED_TEST_ISO,
        }),
        buildReplicaEntityRecord("task", t2.id, t2, {
          spaceId: spcB,
          scopeRootType: "task",
          scopeRootId: t2.id,
          updatedAt: FIXED_TEST_ISO,
        }),
      ]);

      expect((await readReplicaTasks(store, { statusCategory: "completed" }))?.map((t) => t.id)).toEqual([
        t2.id,
      ]);
      expect(
        (await readReplicaTasks(store, { statusCategory: "canceled" }))?.length,
      ).toBe(0);
      expect(
        (await readReplicaTasks(store, { scheduledDate: "2026-12-15", dueDate: "2026-12-20" }))?.map(
          (t) => t.id,
        ),
      ).toEqual([t1.id]);

      const multiRules = encodeFilterRulesToParam([
        { dimId: "space", operator: "is_any_of", values: [spcA, spcB] },
        { dimId: "space", operator: "is_not", values: [spcB] },
        { dimId: "priority", operator: "is_not", values: ["p1"] },
        { dimId: "tag", operator: "is", values: ["#alpha"] },
      ]);
      expect((await readReplicaTasks(store, { filterRules: multiRules }))?.map((t) => t.id)).toEqual([
        t1.id,
      ]);

      const disjointSpaceRules = encodeFilterRulesToParam([
        { dimId: "space", operator: "is", values: [spcA] },
        { dimId: "space", operator: "is", values: [spcB] },
      ]);
      expect(await readReplicaTasks(store, { filterRules: disjointSpaceRules })).toEqual([]);

      const emptyCleanedTagRule = encodeFilterRulesToParam([
        { dimId: "tag", operator: "is", values: ["#"] },
      ]);
      expect((await readReplicaTasks(store, { filterRules: emptyCleanedTagRule }))?.map((t) => t.id)).toEqual([
        t1.id,
      ]);

      const notTagRule = encodeFilterRulesToParam([
        { dimId: "tag", operator: "is_not", values: ["beta"] },
      ]);
      expect((await readReplicaTasks(store, { filterRules: notTagRule }))?.map((t) => t.id)).toEqual([
        t1.id,
      ]);

      // Empty unbootstrapped store returns null even when AST filter collapses to empty; non-empty unbootstrapped returns []
      const unbootStore = new MemoryReplicaStore("rep_unboot_tasks");
      (unbootStore as { queryEntitiesByAst?: unknown }).queryEntitiesByAst = undefined;
      expect(await readReplicaTasks(unbootStore, { statusCategory: "canceled" })).toBeNull();
      await unbootStore.applyEntriesMonotonic([
        buildReplicaEntityRecord("workflow_state", openState.id, openState, {
          scopeRootType: "workspace",
          scopeRootId: wsId,
          updatedAt: FIXED_TEST_ISO,
        }),
        stubEntity,
      ]);
      expect(await readReplicaTasks(unbootStore, { statusCategory: "canceled" })).toEqual([]);

      // Memory-fallback task sorting tie-breaks equal orderKey by id ASC, supports >100 IN values, >50 filters, multi-tag, and 17+ completed workflow states
      const tieTaskA: TaskRecord = { ...stubTask, id: asTaskId("tsk_tie_a"), orderKey: "z1", title: "Tie A", tags: ["alpha", "gamma"] };
      const tieTaskB: TaskRecord = { ...stubTask, id: asTaskId("tsk_tie_b"), orderKey: "z1", title: "Tie B", tags: ["alpha"] };
      const manyDoneStates = Array.from({ length: 17 }, (_, idx) =>
        buildReplicaEntityRecord(
          "workflow_state",
          `wst_many_done_${idx}`,
          { ...doneState, id: asWorkflowStateId(`wst_many_done_${idx}`), name: `Done ${idx}` },
          { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO },
        ),
      );
      await store.applyEntriesMonotonic([
        ...manyDoneStates,
        buildReplicaEntityRecord("task", tieTaskB.id, tieTaskB, { spaceId: spcA, scopeRootType: "task", scopeRootId: tieTaskB.id, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", tieTaskA.id, tieTaskA, { spaceId: spcA, scopeRootType: "task", scopeRootId: tieTaskA.id, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord(
          "project",
          "prj_search_1",
          {
            id: "prj_search_1",
            workspaceId: wsId,
            spaceId: spcA,
            name: "Searchable Alpha Project",
            icon: null,
            color: null,
            description: null,
            defaultStatusId: null,
            createdAt: FIXED_TEST_ISO,
            updatedAt: FIXED_TEST_ISO,
          },
          { spaceId: spcA, scopeRootType: "project", scopeRootId: "prj_search_1", updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord(
          "entity_tag",
          "et_tsk_tie_a",
          { id: "et_tsk_tie_a", workspaceId: wsId, entityType: "task", entityId: tieTaskA.id, tagKey: "gamma", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO, deletedAt: null },
          { scopeRootType: "task", scopeRootId: tieTaskA.id, updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord(
          "entity_tag",
          "et_deleted",
          { id: "et_deleted", workspaceId: wsId, entityType: "task", entityId: tieTaskB.id, tagKey: "gamma", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO, deletedAt: FIXED_TEST_ISO },
          { scopeRootType: "task", scopeRootId: tieTaskB.id, updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord(
          "entity_tag",
          "et_doc_ignored",
          { id: "et_doc_ignored", workspaceId: wsId, entityType: "document", entityId: tieTaskB.id, tagKey: "gamma", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO, deletedAt: null },
          { scopeRootType: "document", scopeRootId: tieTaskB.id, updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord(
          "thread_binding",
          "bnd_task_1",
          { id: "bnd_task_1", target: { entityType: "task", entityId: tieTaskA.id } },
          { scopeRootType: "task", scopeRootId: tieTaskA.id, updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord(
          "thread_binding",
          "bnd_bad",
          { id: "bnd_bad", target: { entityType: 123, entityId: null } },
          { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO },
        ),
      ]);

      // Memory-filtered search with query + tag + ade + tie-break sort + cursor/limit boundary (limit=0, limit=201)
      const qTie = await readReplicaTasks(store, { q: "Tie", includeCompleted: true });
      expect(qTie?.map((t) => t.id)).toEqual([tieTaskA.id, tieTaskB.id]);

      const multiTag = encodeFilterRulesToParam([
        { dimId: "tag", operator: "is", values: ["gamma"] },
        { dimId: "tag", operator: "is_any_of", values: ["gamma"] },
      ]);
      expect((await readReplicaTasks(store, { filterRules: multiTag }))?.map((t) => t.id)).toEqual([
        tieTaskA.id,
      ]);

      const largeProjectList = Array.from({ length: 101 }, (_, i) => `prj_extra_${i}`);
      const overMaxIn = encodeFilterRulesToParam([
        { dimId: "project", operator: "is_any_of", values: largeProjectList },
      ]);
      expect(await readReplicaTasks(store, { filterRules: overMaxIn })).toEqual([]);

      const manyNeqAssignees = Array.from({ length: 52 }, (_, i) => ({
        dimId: "assignee" as const,
        operator: "is_not" as const,
        values: [`usr_absent_${i}`],
      }));
      const overMaxFilters = encodeFilterRulesToParam(manyNeqAssignees);
      expect((await readReplicaTasks(store, { filterRules: overMaxFilters }))?.length).toBeGreaterThanOrEqual(2);

      const pageZero = await readReplicaTaskPage(store, { limit: 0 });
      expect(pageZero?.tasks).toEqual([]);
      expect(pageZero?.total).toBeGreaterThanOrEqual(3);
      const pageFirst = await readReplicaTaskPage(store, { limit: 1 });
      expect(pageFirst?.tasks).toHaveLength(1);
      expect(pageFirst?.hasMore).toBe(true);
      expect(pageFirst?.nextCursor).toBeTruthy();
      const pageCursor = await readReplicaTaskPage(store, { cursor: pageFirst?.nextCursor ?? undefined, limit: 1 });
      expect(pageCursor?.tasks).toHaveLength(1);
      expect(pageCursor?.hasMore).toBe(true);
      const pageOverMax = await readReplicaTaskPage(store, { limit: 201 });
      expect(pageOverMax?.tasks.length).toBeGreaterThanOrEqual(3);

      const statusIdRule = encodeFilterRulesToParam([{ dimId: "statusId", operator: "is", values: [openState.id] }]);
      expect((await readReplicaTasks(store, { filterRules: statusIdRule }))?.some((t) => t.id === t1.id)).toBe(true);
      const statusCatRule = encodeFilterRulesToParam([{ dimId: "status", operator: "is", values: ["open"] }]);
      expect((await readReplicaTasks(store, { filterRules: statusCatRule }))?.some((t) => t.id === t1.id)).toBe(true);

      // 3. Surgical boundary tests using AST spy + no-AST fallback tie-breaking + exact thresholds (100/101, 50/51, 16/17, 200/201, ade bindings)
      const noAstTieStore = new MemoryReplicaStore("rep_no_ast_tie");
      await noAstTieStore.putMeta({
        key: "primary",
        syncEpoch: "ep_t",
        lastSeq: 1,
        scopeHash: null,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: null,
      });
      await noAstTieStore.applyEntriesMonotonic([
        buildReplicaEntityRecord("task", "tsk_z", { ...stubTask, id: asTaskId("tsk_z"), orderKey: "k1" }, { spaceId: spcA, scopeRootType: "task", scopeRootId: "tsk_z", updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", "tsk_a", { ...stubTask, id: asTaskId("tsk_a"), orderKey: "k1" }, { spaceId: spcA, scopeRootType: "task", scopeRootId: "tsk_a", updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", "tsk_b_other", { ...stubTask, id: asTaskId("tsk_b_other"), spaceId: spcB, orderKey: "k0" }, { spaceId: spcB, scopeRootType: "task", scopeRootId: "tsk_b_other", updatedAt: FIXED_TEST_ISO }),
      ]);
      (noAstTieStore as { queryEntitiesByAst?: unknown }).queryEntitiesByAst = undefined;
      expect((await readReplicaTasks(noAstTieStore, { spaceId: spcA, includeCompleted: true }))?.map((t) => t.id)).toEqual([
        asTaskId("tsk_a"),
        asTaskId("tsk_z"),
      ]);

      // Exact AST spy thresholds on clean SQLite store
      const thrDb = new Database(":memory:");
      const thrExec: SqliteExecutor = {
        exec: (s) => {
          thrDb.exec(s);
        },
        run: (s, p) => {
          const st = thrDb.query(s);
          const r = p && p.length > 0 ? st.run(...(p as never[])) : st.run();
          return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
        },
        get: <T = Record<string, unknown>>(s: string, p?: readonly unknown[]) => {
          const st = thrDb.query<T, never[]>(s);
          return (p && p.length > 0 ? st.get(...(p as never[])) : st.get()) ?? null;
        },
        all: <T = Record<string, unknown>>(s: string, p?: readonly unknown[]) => {
          const st = thrDb.query<T, never[]>(s);
          return p && p.length > 0 ? st.all(...(p as never[])) : st.all();
        },
      };
      try {
        const thrStore = new SqliteReplicaStore(thrExec, "rep_thr");
        await thrStore.putMeta({
          key: "primary",
          syncEpoch: "ep_thr",
          lastSeq: 1,
          scopeHash: null,
          bootstrapComplete: true,
          bootstrapPhase: "ready",
          bootstrapStartSeq: 0,
          bootstrapCursor: null,
          lastChecksumAt: null,
          lastPullAt: null,
          lastPushAt: null,
          serverInstanceId: null,
        });
        const done16 = Array.from({ length: 16 }, (_, i) =>
          buildReplicaEntityRecord("workflow_state", `wst_d_${i}`, { ...doneState, id: asWorkflowStateId(`wst_d_${i}`) }, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        );
        await thrStore.applyEntriesMonotonic([
          ...done16,
          buildReplicaEntityRecord("task", tieTaskA.id, { ...tieTaskA, priority: "p1", assigneeId: "usr_a1" as never }, { spaceId: spcA, scopeRootType: "task", scopeRootId: tieTaskA.id, updatedAt: FIXED_TEST_ISO }),
          buildReplicaEntityRecord("task", tieTaskB.id, { ...tieTaskB, priority: "p3", assigneeId: null }, { spaceId: spcA, scopeRootType: "task", scopeRootId: tieTaskB.id, updatedAt: FIXED_TEST_ISO }),
          buildReplicaEntityRecord("thread_binding", "bnd_valid_t", { id: "bnd_valid_t", target: { entityType: "task", entityId: tieTaskA.id } }, { scopeRootType: "task", scopeRootId: tieTaskA.id, updatedAt: FIXED_TEST_ISO }),
          buildReplicaEntityRecord("thread_binding", "bnd_doc_t", { id: "bnd_doc_t", target: { entityType: "document", entityId: tieTaskB.id } }, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
          buildReplicaEntityRecord("thread_binding", "bnd_str_t", { id: "bnd_str_t", target: "invalid_str" }, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        ]);

        const seenAsts: ObjectQueryAST[] = [];
        const origQuery = thrStore.queryEntitiesByAst.bind(thrStore);
        thrStore.queryEntitiesByAst = (ast, scope) => {
          seenAsts.push(ast);
          return origQuery(ast, scope);
        };

        // Exact 16 done states uses single-page direct AST fast path (limit: 1); adding 17th falls back to limit: 200
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { limit: 1 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 1)).toBe(true);

        // includeCompleted:true skips workflow_state queries & omits ast.filters; date rule includes workflow_state
        seenAsts.length = 0;
        await readReplicaTasks(thrStore, { includeCompleted: true });
        expect(seenAsts.some((a) => a.entityTypes.includes("workflow_state"))).toBe(false);
        expect("filters" in (seenAsts[0] ?? {})).toBe(false);

        const dateRule = encodeFilterRulesToParam([{ dimId: "date", operator: "is", values: ["no_date"] }]);
        seenAsts.length = 0;
        await readReplicaTasks(thrStore, { includeCompleted: true, filterRules: dateRule });
        expect(seenAsts.some((a) => a.entityTypes.includes("workflow_state"))).toBe(true);

        // Exactly 100 project values takes fast path (limit=1), while 101 bypasses fast path (limit=200)
        const exact100Prj = encodeFilterRulesToParam([{ dimId: "project", operator: "is_any_of", values: Array.from({ length: 100 }, (_, i) => `p_${i}`) }]);
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { filterRules: exact100Prj, limit: 1 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 1)).toBe(true);

        // Exactly 48 (OBJECT_QUERY_MAX_FILTERS) assignee filters stays fast path, 51 (48 rules + 3 direct fields) slices filters to 48 & bypasses fast path
        const exact48Assignees = encodeFilterRulesToParam(Array.from({ length: 48 }, (_, i) => ({ dimId: "assignee" as const, operator: "is_not" as const, values: [`u_${i}`] })));
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { includeCompleted: true, filterRules: exact48Assignees, limit: 1 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 1)).toBe(true);
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, {
          includeCompleted: true,
          filterRules: exact48Assignees,
          scheduledDate: "2026-12-15",
          dueDate: "2026-12-20",
          milestoneId: "mls_1" as never,
          limit: 1,
        });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && (a.filters?.length ?? 0) === 48)).toBe(true);

        // Single tag=alpha uses direct fast path & tagPrefixes; limit=500 (OBJECT_QUERY_MAX_LIMIT) fast path vs 501 bypasses
        const singleTag = encodeFilterRulesToParam([{ dimId: "tag", operator: "is", values: ["alpha"] }]);
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { filterRules: singleTag, limit: 500 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 500 && a.tagPrefixes?.[0] === "alpha")).toBe(true);
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { filterRules: singleTag, limit: 501 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 500)).toBe(true);

        // ade=true filters strictly via valid task thread_binding; priority & assignee filter via SQL
        const adeTrue = encodeFilterRulesToParam([{ dimId: "ade", operator: "is", values: ["true"] }]);
        expect((await readReplicaTasks(thrStore, { filterRules: adeTrue }))?.map((t) => t.id)).toEqual([tieTaskA.id]);
        const priAssignee = encodeFilterRulesToParam([
          { dimId: "priority", operator: "is", values: ["p1"] },
          { dimId: "assignee", operator: "is", values: ["usr_a1"] },
        ]);
        expect((await readReplicaTasks(thrStore, { filterRules: priAssignee }))?.map((t) => t.id)).toEqual([tieTaskA.id]);

        // Adding 17th completed workflow_state drops direct fast path (calls full scan with limit=OBJECT_QUERY_MAX_LIMIT=500 instead of 1)
        await thrStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("workflow_state", "wst_d_16", { ...doneState, id: asWorkflowStateId("wst_d_16") }, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        ]);
        seenAsts.length = 0;
        await readReplicaTaskPage(thrStore, { limit: 1 });
        expect(seenAsts.some((a) => a.entityTypes.includes("task") && a.limit === 500)).toBe(true);
      } finally {
        thrDb.close();
      }
    } finally {
      db.close();
    }
  });

  test("[P1-3 & P2-3] readReplicaDocuments unifies trashed/trashedOnly, sorts pinned DESC first, and trims spaceId", async () => {
    const db = new Database(":memory:");
    const sqlExec: SqliteExecutor = {
      exec: (sql) => {
        db.exec(sql);
      },
      run: (sql, params) => {
        const stmt = db.query(sql);
        const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
        const stmt = db.query<T, never[]>(sql);
        return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
      },
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
        const stmt = db.query<T, never[]>(sql);
        return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
      },
    };
    try {
      const store = new SqliteReplicaStore(sqlExec, "rep_p13_docs");
      await store.putMeta({
        key: "primary",
        syncEpoch: "ep_p13",
        lastSeq: 10,
        scopeHash: "sc_p13",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: 1_700_000_000_000,
        lastPushAt: null,
        serverInstanceId: "srv_p13",
      });
      const wsId = asWorkspaceId("ws_p13");
      const spcId = asSpaceId("spc_p13");
      const makeDocEntry = (
        id: string,
        opts: { readonly pinned: boolean; readonly updatedAt: string; readonly trashedAt: string | null },
      ): StoredSyncEntity => ({
        key: `document:${id}`,
        entityType: "document",
        entityId: id,
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: id,
        updatedAt: opts.updatedAt,
        version: 1,
        syncSeq: 1,
        data: {
          id: asDocumentId(id),
          workspaceId: wsId,
          spaceId: spcId,
          kind: "article",
          title: id,
          slug: id,
          dailyDate: null,
          contentMarkdown: `# ${id}`,
          contentText: id,
          excerpt: id,
          version: 1,
          pinned: opts.pinned,
          archivedAt: null,
          trashedAt: opts.trashedAt,
          properties: null,
          tags: [],
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          contentUpdatedAt: opts.updatedAt,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: opts.updatedAt,
          deletedAt: null,
          syncVersion: 1,
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          icon: null,
          docStatus: null,
          sourceUrl: null,
          sourceMeta: null,
          trashGeneration: null,
        },
      });

      const docPinnedOld = makeDocEntry("doc_p13_pinned_old", {
        pinned: true,
        updatedAt: "2026-01-05T00:00:00.000Z",
        trashedAt: null,
      });
      const docUnpinnedNew = makeDocEntry("doc_p13_unpinned_new", {
        pinned: false,
        updatedAt: "2026-03-01T00:00:00.000Z",
        trashedAt: null,
      });
      const docUnpinnedMid = makeDocEntry("doc_p13_unpinned_mid", {
        pinned: false,
        updatedAt: "2026-02-01T00:00:00.000Z",
        trashedAt: null,
      });
      const docTrashedPinned = makeDocEntry("doc_p13_trashed_pinned", {
        pinned: true,
        updatedAt: "2026-04-01T00:00:00.000Z",
        trashedAt: "2026-04-02T00:00:00.000Z",
      });
      const docTrashedLatest = makeDocEntry("doc_p13_trashed_latest", {
        pinned: false,
        updatedAt: "2026-04-05T00:00:00.000Z",
        trashedAt: "2026-04-06T00:00:00.000Z",
      });
      await store.applyEntriesMonotonic([
        docUnpinnedNew,
        docPinnedOld,
        docUnpinnedMid,
        docTrashedPinned,
        docTrashedLatest,
      ]);

      // Pinned doc must rank first under limit=1 (not truncated behind newer unpinned docs)
      const limitedActive = await readReplicaDocuments(store, { spaceId: spcId, limit: 1 });
      expect(limitedActive.map((d) => d.id)).toEqual([asDocumentId("doc_p13_pinned_old")]);

      // Trashed alias behaves identically to trashedOnly and keeps limit + trashedAt DESC order
      const viaTrashed = await readReplicaDocuments(store, { spaceId: spcId, trashed: true, limit: 1 });
      const viaTrashedOnly = await readReplicaDocuments(store, { spaceId: spcId, trashedOnly: true, limit: 1 });
      expect(viaTrashed.map((d) => d.id)).toEqual([asDocumentId("doc_p13_trashed_latest")]);
      expect(viaTrashedOnly.map((d) => d.id)).toEqual([asDocumentId("doc_p13_trashed_latest")]);

      // P2-3: spaceId with leading/trailing whitespace trims consistently on AST path & fallback listEntities path
      const trimmedAst = await readReplicaDocuments(store, { spaceId: asSpaceId(`  ${spcId} \n`) });
      expect(trimmedAst.map((d) => d.id)).toEqual([
        asDocumentId("doc_p13_pinned_old"),
        asDocumentId("doc_p13_unpinned_new"),
        asDocumentId("doc_p13_unpinned_mid"),
      ]);

      const fallbackStore = new MemoryReplicaStore("rep_p13_fb");
      await fallbackStore.applyEntriesMonotonic([
        docUnpinnedNew,
        docPinnedOld,
        docUnpinnedMid,
        docTrashedPinned,
        docTrashedLatest,
      ]);
      const fallbackLimited = await readReplicaDocuments(fallbackStore, {
        spaceId: asSpaceId(` ${spcId} `),
        limit: 1,
      });
      expect(fallbackLimited.map((d) => d.id)).toEqual([asDocumentId("doc_p13_pinned_old")]);
      const fallbackTrashed = await readReplicaDocuments(fallbackStore, { spaceId: spcId, trashed: true, limit: 1 });
      expect(fallbackTrashed.map((d) => d.id)).toEqual([asDocumentId("doc_p13_trashed_latest")]);
    } finally {
      db.close();
    }
  });

  test("late online task hydration keeps only newer matching rows without reviving deleted or foreign tasks", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const store = new MemoryReplicaStore("late_task_delta");
    const id = asTaskId("tsk_reopen");
    const parentTaskId = asTaskId("tsk_parent");
    const local = makeTestTask({ id, workspaceId: wsId, spaceId: spcA, parentTaskId, version: 2, title: "replica" });
    await store.applyEntriesMonotonic([{
      ...buildReplicaEntityRecord("task", id, local, {
        spaceId: spcA, ...resolveTaskScopeRoot(local), version: local.version, updatedAt: local.updatedAt,
      }),
      syncSeq: 2,
    }]);
    const list = inkadeQueryKeys.tasks({ includeCompleted: true });
    const infinite = inkadeQueryKeys.infiniteTasks({ includeCompleted: true });
    const malformed = [...inkadeQueryKeys.tasksPrefix(), undefined];
    qc.setQueryData(malformed, []);
    const children = inkadeQueryKeys.taskSubtasks(parentTaskId);
    const detail = inkadeQueryKeys.task(id);
    const newer = { ...local, version: 3, title: "remote" };
    const missing = { ...newer, id: asTaskId("tsk_absent") };
    function seed(task: TaskRecord) {
      qc.setQueryData(list, [missing, task]);
      qc.setQueryData(children, [missing, task]);
      qc.setQueryData(detail, task);
      qc.setQueryData(infinite, { pages: [{ tasks: [missing, task], total: 2, hasMore: false, nextCursor: null }], pageParams: [null] });
    }
    function expectOnly(task: TaskRecord) {
      expect(qc.getQueryData(list)).toEqual([task]);
      expect(qc.getQueryData(children)).toEqual([task]);
      expect(qc.getQueryData(detail)).toEqual(task);
      expect(qc.getQueryData(infinite)).toEqual({ pages: [{ tasks: [task], total: 1, hasMore: false, nextCursor: null }], pageParams: [null] });
    }
    const online = { skipUnsettled: true };
    seed(newer);
    await syncTaskCachesFromReplica(qc, store, online);
    expectOnly(newer);
    expect(qc.getQueryData(malformed)).toEqual([]);
    for (const other of [
      { ...newer, version: local.version }, { ...newer, version: 1 }, { ...newer, spaceId: spcB },
      { ...newer, workspaceId: asWorkspaceId("ws_different") }, missing,
    ]) {
      seed(other);
      await syncTaskCachesFromReplica(qc, store, online);
      expectOnly(local);
    }
    for (const options of [{}, { ...online, removeMissingTasks: true }, { ...online, deletedTaskIds: new Set([id]) }]) {
      seed(newer);
      await syncTaskCachesFromReplica(qc, store, options);
      expectOnly(local);
    }
    qc.clear();
  });

  test("a late task read cannot recreate cleared queries or overwrite a replacement with the same key", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const store = new MemoryReplicaStore("old_session");
    const parentTaskId = asTaskId("tsk_parent");
    const id = asTaskId("tsk_shared");
    const old = makeTestTask({ id, parentTaskId, workspaceId: wsId, spaceId: spcA, title: "old session" });
    const fresh = { ...old, workspaceId: asWorkspaceId("ws_new"), title: "new session" };
    await store.applyEntriesMonotonic([{
      ...buildReplicaEntityRecord("task", id, old, {
        spaceId: spcA, ...resolveTaskScopeRoot(old), version: old.version, updatedAt: old.updatedAt,
      }),
      syncSeq: 1,
    }]);
    const list = inkadeQueryKeys.tasks({ includeCompleted: true });
    const children = inkadeQueryKeys.taskSubtasks(parentTaskId);
    const detail = inkadeQueryKeys.task(id);
    const absent = inkadeQueryKeys.task(asTaskId("tsk_new_only"));
    qc.setQueryData(list, [old]);
    qc.setQueryData(children, [old]);
    qc.setQueryData(detail, old);
    const pending = syncTaskCachesFromReplica(qc, store, { skipUnsettled: true, removeMissingTasks: true });
    qc.clear();
    qc.setQueryData(children, [fresh]);
    qc.setQueryData(detail, fresh);
    qc.setQueryData(absent, { ...fresh, id: asTaskId("tsk_new_only") });
    await pending;
    expect(qc.getQueryData(list)).toBeUndefined();
    expect(qc.getQueryData(children)).toEqual([fresh]);
    expect(qc.getQueryData(detail)).toEqual(fresh);
    expect(qc.getQueryData(absent)).toBeDefined();
    qc.clear();
  });

  test("a partial task delta cannot evict an untouched HTTP sibling before bootstrap", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const store = new MemoryReplicaStore("partial_children");
    const parentTaskId = asTaskId("tsk_parent");
    const key = inkadeQueryKeys.taskSubtasks(parentTaskId);
    const sibling = makeTestTask({ id: asTaskId("tsk_sibling"), workspaceId: wsId, spaceId: spcA, parentTaskId });
    const created = { ...sibling, id: asTaskId("tsk_created"), title: "new" };
    const moved = { ...sibling, id: asTaskId("tsk_moved") };
    await store.applyEntriesMonotonic([{
      ...buildReplicaEntityRecord("task", created.id, created, {
        spaceId: spcA, ...resolveTaskScopeRoot(created), version: created.version, updatedAt: created.updatedAt,
      }),
      syncSeq: 1,
    }]);
    const delta = { skipUnsettled: true, targetTaskIds: new Set([created.id, moved.id]) };
    qc.setQueryData(key, [sibling, moved]);
    await syncTaskCachesFromReplica(qc, store, delta);
    expect(qc.getQueryData(key)).toEqual([sibling, created]);
    await syncTaskCachesFromReplica(qc, store, delta);
    expect(qc.getQueryData(key)).toEqual([sibling, created]);
    for (const options of [
      { ...delta, deletedTaskIds: new Set([sibling.id]) },
      { ...delta, removeMissingTasks: true },
      { ...delta, skipUnsettled: false },
      { skipUnsettled: true },
    ]) {
      qc.setQueryData(key, [sibling, created]);
      await syncTaskCachesFromReplica(qc, store, options);
      expect(qc.getQueryData(key)).toEqual([created]);
    }
    await store.applyEntriesMonotonic([], [], { bootstrapComplete: true });
    qc.setQueryData(key, [sibling, created]);
    await syncTaskCachesFromReplica(qc, store, delta);
    expect(qc.getQueryData(key)).toEqual([created]);
    qc.clear();
  });

  test("syncTaskCachesFromReplica cascades task updates to mounted calendarEvents overviews and invalidates unsettled entries", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const store = new MemoryReplicaStore("rep_sync_cal_cascade");
    const extEvent: CalendarEventInstance = {
      id: "ext_1",
      eventId: asCalendarEventId("cev_1"),
      subscriptionId: asCalendarSubId("csub_1"),
      subscriptionName: "Work",
      color: "#3b82f6",
      uid: "uid_1",
      title: "Team Sync",
      description: null,
      location: null,
      startAt: "2026-12-10T10:00:00.000Z",
      endAt: "2026-12-10T11:00:00.000Z",
      allDay: false,
      timezone: "UTC",
      recurring: false,
      readOnly: true,
    };
    const openCalKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    const unsettledCalKey = inkadeQueryKeys.calendarEvents({ start: "2026-11-01", end: "2026-11-30" });
    const extArrayKey = inkadeQueryKeys.calendarEvents({
      start: "2026-12-01",
      end: "2026-12-31",
      subscriptionId: asCalendarSubId("csub_1"),
    });

    const staleServerTask = {
      taskId: asTaskId("tsk_server_only"),
      taskKey: null,
      spaceId: spcA,
      projectId: null,
      statusId: asWorkflowStateId("wst_open"),
      priority: "none" as const,
      title: "Server Only Task",
      scheduledDate: "2026-12-15",
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      recurrenceRule: null,
      completedAt: null,
      canceledAt: null,
    };
    qc.setQueryData<CalendarScheduleOverview>(openCalKey, {
      events: [extEvent],
      tasks: [staleServerTask],
    });
    qc.getQueryCache().build(qc, { queryKey: unsettledCalKey });
    qc.setQueryData(extArrayKey, [extEvent]);

    const invalidatedKeys: string[] = [];
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = (filters, opts) => {
      invalidatedKeys.push(JSON.stringify(filters?.queryKey));
      return origInvalidate(filters, opts);
    };

    // Unbootstrapped & empty replica: invalidates calendarEvents without wiping cached tasks
    await syncTaskCachesFromReplica(qc, store);
    expect(qc.getQueryData<CalendarScheduleOverview>(openCalKey)?.tasks).toEqual([staleServerTask]);
    expect(invalidatedKeys).toContain(JSON.stringify(openCalKey));
    expect(invalidatedKeys).toContain(JSON.stringify(unsettledCalKey));

    // Unbootstrapped replica with one local task merges with unknown server tasks
    const inRangeTask = makeTestTask({
      id: asTaskId("tsk_cal_in_range"),
      spaceId: spcA,
      title: "In Range Task",
      scheduledDate: "2026-12-12",
      scheduledStartMin: 540,
      durationMin: 60,
    });
    const spanOverlapTask = makeTestTask({
      id: asTaskId("tsk_cal_span"),
      spaceId: spcA,
      title: "Multi-day Overlap",
      scheduledDate: "2026-12-28",
      scheduledEndDate: "2027-01-03",
    });
    const outOfRangeTask = makeTestTask({
      id: asTaskId("tsk_cal_out"),
      spaceId: spcA,
      title: "Out of Range",
      scheduledDate: "2027-02-01",
    });
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", inRangeTask.id, inRangeTask, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: inRangeTask.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", spanOverlapTask.id, spanOverlapTask, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: spanOverlapTask.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", outOfRangeTask.id, outOfRangeTask, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: outOfRangeTask.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    invalidatedKeys.length = 0;
    await syncTaskCachesFromReplica(qc, store);
    const mergedOverview = qc.getQueryData<CalendarScheduleOverview>(openCalKey);
    expect(mergedOverview?.events).toEqual([extEvent]);
    expect(mergedOverview?.tasks.map((t) => t.taskId)).toEqual([
      inRangeTask.id,
      staleServerTask.taskId,
      spanOverlapTask.id,
    ]);
    expect(invalidatedKeys).toContain(JSON.stringify(unsettledCalKey));
    expect(qc.getQueryData(extArrayKey)).toEqual([extEvent]);

    // Bootstrapped replica is authoritative: default includeCompleted !== false retains completed tasks,
    // while explicit includeCompleted: false filters completed tasks out and drops unknown server-only tasks.
    const closedCalKey = inkadeQueryKeys.calendarEvents({
      start: "2026-12-01",
      end: "2026-12-31",
      includeCompleted: false,
    } as never);
    qc.setQueryData<CalendarScheduleOverview>(closedCalKey, {
      events: [extEvent],
      tasks: [staleServerTask],
    });
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_cal",
      lastSeq: 5,
      scopeHash: "sc_cal",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_cal",
    });
    const completedInRange = makeTestTask({
      ...inRangeTask,
      completedAt: FIXED_TEST_ISO,
    });
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", completedInRange.id, completedInRange, {
        spaceId: spcA,
        scopeRootType: "task",
        scopeRootId: completedInRange.id,
        version: 2,
        updatedAt: "2026-12-12T10:00:00.000Z",
      }),
    ]);
    await syncTaskCachesFromReplica(qc, store);
    const bootstrappedOverview = qc.getQueryData<CalendarScheduleOverview>(openCalKey);
    expect(bootstrappedOverview?.tasks.map((t) => t.taskId)).toEqual([
      inRangeTask.id,
      spanOverlapTask.id,
    ]);
    const closedOverview = qc.getQueryData<CalendarScheduleOverview>(closedCalKey);
    expect(closedOverview?.tasks.map((t) => t.taskId)).toEqual([spanOverlapTask.id]);

    // skipUnsettled skips error-state queries
    qc.setQueryData<CalendarScheduleOverview>(openCalKey, { events: [extEvent], tasks: [staleServerTask] });
    const qEntry = qc.getQueryCache().find({ queryKey: openCalKey, exact: true });
    qEntry?.setState({ status: "error", error: new Error("boom") } as never);
    await syncTaskCachesFromReplica(qc, store, { skipUnsettled: true });
    expect(qc.getQueryData<CalendarScheduleOverview>(openCalKey)?.tasks).toEqual([staleServerTask]);
  });

  test("interoperates { orderKey, id } task cursors both ways and syncs 5-segment pageSize queries", async () => {
    const store = new MemoryReplicaStore("rep_task_cursor_interop");
    const t1 = makeTestTask({ id: asTaskId("tsk_ci_1"), spaceId: spcA, orderKey: "a0", scheduledDate: null });
    const t2 = makeTestTask({ id: asTaskId("tsk_ci_2"), spaceId: spcA, orderKey: "a1", scheduledDate: null });
    const t3 = makeTestTask({ id: asTaskId("tsk_ci_3"), spaceId: spcA, orderKey: "a2", scheduledDate: "2026-12-20" });
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_ci",
      lastSeq: 5,
      scopeHash: "sc_ci",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_ci",
    });
    await store.applyEntriesMonotonic(
      [t1, t2, t3].map((task) =>
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId: task.spaceId,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
      ),
    );

    const serverCursor = Buffer.from(JSON.stringify({ orderKey: t1.orderKey, id: t1.id }), "utf8").toString("base64url");
    const page2 = await readReplicaTaskPage(store, {
      scheduledState: "unscheduled",
      includeCompleted: false,
      limit: 1,
      cursor: serverCursor,
    });
    expect(page2?.tasks.map((t) => t.id)).toEqual([t2.id]);
    expect(page2?.total).toBe(2);
    expect(page2?.hasMore).toBe(false);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const infKey = [...inkadeQueryKeys.tasks({ scheduledState: "unscheduled", includeCompleted: false }), "infinite"] as const;
    qc.setQueryData(infKey, {
      pages: [
        { tasks: [t1], total: 2, hasMore: true, nextCursor: serverCursor },
        { tasks: [t2], total: 2, hasMore: false, nextCursor: null },
      ],
      pageParams: [null, serverCursor],
    });

    const countKey = [...inkadeQueryKeys.tasks({ scheduledState: "unscheduled", includeCompleted: false }), "infinite", 1] as const;
    qc.setQueryData(countKey, {
      pages: [{ tasks: [t1], total: 2, hasMore: true, nextCursor: serverCursor }],
      pageParams: [null],
    });

    const t4 = makeTestTask({ id: asTaskId("tsk_ci_4"), spaceId: spcA, orderKey: "a3", scheduledDate: null });
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", t4.id, t4, {
        spaceId: t4.spaceId,
        scopeRootType: "task",
        scopeRootId: t4.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    await syncTaskCachesFromReplica(qc, store);

    const syncedInf = qc.getQueryData<{
      pages: Array<{ tasks: TaskRecord[]; total: number; hasMore: boolean; nextCursor: string | null }>;
      pageParams: Array<string | null>;
    }>(infKey);
    const page1Cursor = syncedInf?.pages[0]?.nextCursor;
    expect(typeof page1Cursor).toBe("string");
    expect(JSON.parse(Buffer.from(page1Cursor ?? "", "base64url").toString("utf8"))).toEqual({
      orderKey: t1.orderKey,
      id: t1.id,
    });
    expect(syncedInf?.pageParams[1]).toBe(page1Cursor);

    const syncedCount = qc.getQueryData<{
      pages: Array<{ tasks: TaskRecord[]; total: number; hasMore: boolean; nextCursor: string | null }>;
      pageParams: Array<string | null>;
    }>(countKey);
    expect(syncedCount?.pages[0]?.tasks).toHaveLength(1);
    expect(syncedCount?.pages[0]?.total).toBe(3);
    expect(syncedCount?.pages[0]?.hasMore).toBe(true);
  });

  test("replica-tasks boundary assertions cover AST fast-path limits, malformed bindings, status/tag guards, and cursor tie-breaks", async () => {
    const db = new Database(":memory:");
    const exec: SqliteExecutor = {
      exec: (sql) => {
        db.exec(sql);
      },
      run: (sql, params = []) => {
        const res = db.query(sql).run(...(params as SQLQueryBindings[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params = []) =>
        (db.query(sql).get(...(params as SQLQueryBindings[])) as T | null) ?? null,
      all: <T = Record<string, unknown>>(sql: string, params = []) =>
        db.query(sql).all(...(params as SQLQueryBindings[])) as T[],
      transaction: async <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const out = await fn(exec);
          db.exec("COMMIT");
          return out;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    };
    try {
      const store = new SqliteReplicaStore(exec, "rep_task_boundaries");
      await store.putMeta({
        key: "primary",
        syncEpoch: "ep_tb",
        lastSeq: 10,
        scopeHash: "sc_tb",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: 1_700_000_000_000,
        lastPushAt: null,
        serverInstanceId: "srv_tb",
      });
      const openState: WorkflowStateRecord = {
        id: asWorkflowStateId("wst_tb_open"),
        workspaceId: wsId,
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "slate",
        position: 0,
        isDefault: true,
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      };
      const doneState: WorkflowStateRecord = {
        ...openState,
        id: asWorkflowStateId("wst_tb_done"),
        name: "Done",
        category: "completed",
        position: 1,
        isDefault: false,
      };
      const openTask = makeTestTask({
        id: asTaskId("tsk_tb_open"),
        spaceId: spcA,
        orderKey: "a0",
        priority: "p2",
        statusId: openState.id,
        completedAt: null,
        canceledAt: null,
        tags: [],
      });
      const doneViaStateOnly = makeTestTask({
        id: asTaskId("tsk_tb_done_state"),
        spaceId: spcA,
        orderKey: "a1",
        priority: "p2",
        statusId: doneState.id,
        completedAt: null,
        canceledAt: null,
        tags: [],
      });
      const taggedViaEntity = makeTestTask({
        id: asTaskId("tsk_tb_secret"),
        spaceId: spcA,
        orderKey: "a2",
        priority: "p2",
        statusId: openState.id,
        completedAt: null,
        canceledAt: null,
        tags: [],
      });
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("workflow_state", openState.id, openState, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("workflow_state", doneState.id, doneState, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", openTask.id, openTask, { spaceId: spcA, scopeRootType: "task", scopeRootId: openTask.id, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", doneViaStateOnly.id, doneViaStateOnly, { spaceId: spcA, scopeRootType: "task", scopeRootId: doneViaStateOnly.id, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("task", taggedViaEntity.id, taggedViaEntity, { spaceId: spcA, scopeRootType: "task", scopeRootId: taggedViaEntity.id, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord(
          "entity_tag",
          asEntityTagId("etg_tb_secret"),
          { id: asEntityTagId("etg_tb_secret"), workspaceId: wsId, spaceId: spcA, entityType: "task", entityId: taggedViaEntity.id, tagKey: "secret", createdAt: FIXED_TEST_ISO, deletedAt: null },
          { spaceId: spcA, scopeRootType: "task", scopeRootId: taggedViaEntity.id, updatedAt: FIXED_TEST_ISO },
        ),
        buildReplicaEntityRecord("thread_binding", "bnd_tb_null", null, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
        buildReplicaEntityRecord("thread_binding", "bnd_tb_empty", {}, { scopeRootType: "workspace", scopeRootId: wsId, updatedAt: FIXED_TEST_ISO }),
      ]);

      // Status-dim exclusion guard (L339) and entity_tag loading for tag is_not (L365)
      const prioOnly = await readReplicaTasks(store, {
        filterRules: encodeFilterRulesToParam([{ dimId: "priority", operator: "is", values: ["p2"] }]),
      });
      expect(prioOnly?.some((t) => t.id === doneViaStateOnly.id)).toBe(false);
      expect(prioOnly?.some((t) => t.id === openTask.id)).toBe(true);

      const tagNotSecret = await readReplicaTasks(store, {
        filterRules: encodeFilterRulesToParam([{ dimId: "tag", operator: "is_not", values: ["secret"] }]),
      });
      expect(tagNotSecret?.some((t) => t.id === taggedViaEntity.id)).toBe(false);
      expect(tagNotSecret?.some((t) => t.id === openTask.id)).toBe(true);

      // Malformed thread_binding data (null / missing target) must not crash or match ADE rule (L268)
      const adeBound = await readReplicaTasks(store, {
        filterRules: encodeFilterRulesToParam([{ dimId: "ade", operator: "is", values: ["bound"] }]),
      });
      expect(adeBound).toEqual([]);

      // Spy AST calls to verify direct single-page fast-path for space is_not (L168), exact OBJECT_QUERY_MAX_FILTERS (L237), and exact OBJECT_QUERY_MAX_LIMIT (L465)
      const seenAsts: ObjectQueryAST[] = [];
      const origQueryAst = store.queryEntitiesByAst.bind(store);
      store.queryEntitiesByAst = (ast, scope) => {
        if (ast.entityTypes?.includes("task")) seenAsts.push(ast);
        return origQueryAst(ast, scope);
      };

      seenAsts.length = 0;
      const spaceNotPage = await readReplicaTaskPage(store, {
        filterRules: encodeFilterRulesToParam([{ dimId: "space", operator: "is_not", values: [spcB] }]),
        limit: 1,
      });
      expect(spaceNotPage?.tasks).toHaveLength(1);
      expect(seenAsts).toHaveLength(1);
      expect(seenAsts[0]?.limit).toBe(1);

      // Exact OBJECT_QUERY_MAX_FILTERS count (2 completion + 2 completed workflow_states + 46 assignee neq = 50) keeps direct single-page fast-path
      const exactFilterRules = encodeFilterRulesToParam(
        Array.from({ length: OBJECT_QUERY_MAX_FILTERS - 3 }, (_, i) => ({
          dimId: "assignee" as const,
          operator: "is_not" as const,
          values: [`usr_absent_${i}`],
        })),
      );
      seenAsts.length = 0;
      const exactFiltersPage = await readReplicaTaskPage(store, { filterRules: exactFilterRules, limit: 1 });
      expect(exactFiltersPage?.tasks).toHaveLength(1);
      expect(seenAsts).toHaveLength(1);
      expect(seenAsts[0]?.limit).toBe(1);

      // Exact OBJECT_QUERY_MAX_LIMIT stays on direct single-page fast-path, and cursor="" is ignored cleanly (L455, L465)
      seenAsts.length = 0;
      const exactMaxLimitPage = await readReplicaTaskPage(store, { cursor: "", limit: OBJECT_QUERY_MAX_LIMIT });
      expect(exactMaxLimitPage?.tasks.length).toBeGreaterThanOrEqual(2);
      expect(seenAsts).toHaveLength(1);

      // Unbootstrapped store with a task in spcB returns empty results (not null) for spcA queries (L394, L450, L469)
      await store.putMeta({
        key: "primary",
        syncEpoch: "ep_tb",
        lastSeq: 10,
        scopeHash: "sc_tb",
        bootstrapComplete: false,
        bootstrapPhase: "idle",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_tb",
      });
      expect(await readReplicaTaskPage(store, { spaceId: spcB, limit: 5 })).toEqual({
        tasks: [],
        total: 0,
        hasMore: false,
        nextCursor: null,
        complete: false,
      });
      expect(await readReplicaTasks(store, { spaceId: spcB, q: "missing" })).toEqual([]);
      expect(await readReplicaTasks(store, { statusCategory: "canceled" })).toEqual([]);

      // Direct sliceReplicaKeysetTaskPage handles empty cursor and equal orderKey tie-break by id (L624, L628)
      const tieA = makeTestTask({ id: asTaskId("tsk_slice_a"), orderKey: "k1" });
      const tieB = makeTestTask({ id: asTaskId("tsk_slice_b"), orderKey: "k1" });
      expect(sliceReplicaKeysetTaskPage([tieA, tieB], {}, "", 1).tasks.map((t) => t.id)).toEqual([tieA.id]);
      const tieCursor = Buffer.from(JSON.stringify({ orderKey: tieA.orderKey, id: tieA.id }), "utf8").toString("base64url");
      expect(sliceReplicaKeysetTaskPage([tieA, tieB], {}, tieCursor, 1).tasks.map((t) => t.id)).toEqual([tieB.id]);
    } finally {
      db.close();
    }
  });
});

describe("task cache optimism calendar schedule clearing", () => {
  test("clearing scheduledDate nullifies calendar slot/start/duration even when the patch supplies them", () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const taskId = asTaskId("tsk_calendar_clear_fallback");
    const calendarKey = inkadeQueryKeys.calendarEvents({
      start: "2026-12-01",
      end: "2026-12-31",
    });
    qc.setQueryData<CalendarScheduleOverview>(calendarKey, {
      events: [],
      tasks: [
        {
          taskId,
          taskKey: null,
          spaceId: asSpaceId("spc_calendar_clear"),
          projectId: null,
          statusId: asWorkflowStateId("wst_open"),
          priority: "none",
          title: "Calendar fallback task",
          scheduledDate: "2026-12-20",
          scheduledEndDate: "2026-12-22",
          scheduledSlot: "morning",
          scheduledStartMin: 540,
          durationMin: 60,
          dueDate: "2026-12-31",
          dueTimeMin: 1080,
          recurrenceRule: null,
          completedAt: null,
          canceledAt: null,
        },
      ],
    });

    applyOptimisticPatchToTaskCaches(
      qc,
      [
        {
          taskId,
          patch: {
            scheduledDate: null,
            scheduledSlot: "afternoon",
            scheduledStartMin: 840,
            durationMin: 90,
          },
        },
      ],
      FIXED_TEST_ISO,
    );

    const patched = qc.getQueryData<CalendarScheduleOverview>(calendarKey)?.tasks[0];
    expect(patched).toMatchObject({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    });
  });

  test("F-P2-11 readReplicaTaskPage honors trashedOnly precedence over includeTrashed", async () => {
    const store = new MemoryReplicaStore("rep_task_trashed_only");
    const wsId = asWorkspaceId("ws_rep_trash");
    const spcA = asSpaceId("spc_rep_trash");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_trash",
      lastSeq: 2,
      scopeHash: "sc_trash",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_trash",
    });
    const active = makeTestTask({ id: asTaskId("tsk_t_active"), workspaceId: wsId, spaceId: spcA, trashedAt: null });
    const trashed = makeTestTask({ id: asTaskId("tsk_t_del"), workspaceId: wsId, spaceId: spcA, trashedAt: FIXED_TEST_ISO });
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", active.id, active, { spaceId: spcA, scopeRootType: "task", scopeRootId: active.id, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("task", trashed.id, trashed, { spaceId: spcA, scopeRootType: "task", scopeRootId: trashed.id, updatedAt: FIXED_TEST_ISO }),
    ]);

    const onlyTrashed = await readReplicaTaskPage(store, { trashedOnly: true, includeCompleted: true });
    expect(onlyTrashed?.tasks.map((t) => t.id)).toEqual([trashed.id]);
    const activeOnly = await readReplicaTaskPage(store, { trashedOnly: false, includeCompleted: true });
    expect(activeOnly?.tasks.map((t) => t.id)).toEqual([active.id]);
  });
});
