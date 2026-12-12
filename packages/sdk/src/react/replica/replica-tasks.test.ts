import { describe, expect, test } from "bun:test";
import {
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
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ProjectRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  settlePushResult,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
import { FIXED_TEST_ISO } from "../../test-helpers.ts";
import { resolveTaskScopeRoot } from "../sync/local-first-task-helpers.ts";
import {
  buildReplicaEntityRecord,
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
        kind: "task.create",
        entityId: taskId,
        input: { spaceId: spcA, projectId: prjId, title: "Offline task" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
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
});
