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
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ProjectRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { FIXED_TEST_ISO } from "../../test-helpers.ts";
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
        scopeRootType: "project",
        scopeRootId: prjA,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", tSubDone.id, tSubDone, {
        spaceId: spcA,
        scopeRootType: "project",
        scopeRootId: prjA,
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
});
