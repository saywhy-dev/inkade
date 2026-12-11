import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  isValidOrderKey,
  type CreateTaskInput,
  type OutlineNode,
  type SyncMutationEnvelope,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import { rewriteMarkdownReferences, type DocumentPayloadPlan } from "./attachments.ts";
import {
  groupConsecutiveNodesByDoc,
  toOutlineBatchCreateOp,
  toOutlineBatchRolloverUpdateOp,
} from "./outline.ts";
import { pushTierEnvelopes } from "./push.ts";
import {
  remapPropertiesRecord,
  topologicallySortOutlineNodes,
  topologicallySortTasks,
} from "./remap.ts";
import { makeEnvelope, recordExpectedTargetEntity } from "./state.ts";
import type { AdvanceTierProgress } from "./tiers-core.ts";
import type { MigrationContext } from "./types.ts";

function countConfirmed(ctx: MigrationContext, mutationIds: readonly string[]): number {
  let count = 0;
  for (const id of mutationIds) {
    if (ctx.state.completedMutationIds.has(id)) count += 1;
  }
  return count;
}

export async function pushTaskTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const activeTasks = ctx.localBundle.tasks.filter((t) => t.trashedAt === null);
  const activeTaskIdSet = new Set<string>(activeTasks.map((t) => t.id));
  const sorted = topologicallySortTasks(activeTasks);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const task of sorted) {
    const mappedTaskId = asTaskId(mapId(task.id));
    recordExpectedTargetEntity(ctx.state, "task", mappedTaskId);
    const mappedSpaceId = asSpaceId(mapId(task.spaceId));
    const mappedProjectId = task.projectId ? asProjectId(mapId(task.projectId)) : null;
    const mappedMilestoneId = task.milestoneId
      ? asProjectMilestoneId(mapId(task.milestoneId))
      : null;
    const mappedParentTaskId =
      task.parentTaskId && activeTaskIdSet.has(task.parentTaskId)
        ? asTaskId(mapId(task.parentTaskId))
        : null;
    const mappedStatusId = asWorkflowStateId(mapId(task.statusId));
    const remappedProps = remapPropertiesRecord(task.properties, ctx.state.idMap);

    const taskInput: CreateTaskInput = {
      spaceId: mappedSpaceId,
      ...(mappedProjectId !== null ? { projectId: mappedProjectId } : {}),
      ...(mappedMilestoneId !== null ? { milestoneId: mappedMilestoneId } : {}),
      ...(mappedParentTaskId !== null ? { parentTaskId: mappedParentTaskId } : {}),
      ...(isValidOrderKey(task.orderKey) ? { orderKey: task.orderKey } : {}),
      title: task.title,
      descriptionMarkdown: rewriteMarkdownReferences(task.descriptionMarkdown, ctx.state.idMap),
      statusId: mappedStatusId,
      priority: task.priority,
      ...(task.assigneeId !== null ? { assigneeId: task.assigneeId } : {}),
      ...(task.estimate !== null ? { estimate: task.estimate } : {}),
      ...(task.scheduledDate !== null ? { scheduledDate: task.scheduledDate } : {}),
      ...(task.scheduledSlot !== null ? { scheduledSlot: task.scheduledSlot } : {}),
      ...(task.scheduledStartMin !== null ? { scheduledStartMin: task.scheduledStartMin } : {}),
      ...(task.durationMin !== null ? { durationMin: task.durationMin } : {}),
      ...(task.dueDate !== null ? { dueDate: task.dueDate } : {}),
      ...(task.dueTimeMin !== null ? { dueTimeMin: task.dueTimeMin } : {}),
      timezone: task.timezone,
      ...(task.recurrenceRule !== null ? { recurrenceRule: task.recurrenceRule } : {}),
      recurrenceMode: task.recurrenceMode,
      sourceKind: task.sourceKind,
      ...(remappedProps !== undefined ? { properties: remappedProps } : {}),
      tags: [...task.tags],
      parseQuickSyntax: false,
    };

    const mutId = `mig_tsk_create_${mappedTaskId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `task:${mappedTaskId}`, ctx.nowIso, {
        kind: "task.create",
        entityId: mappedTaskId,
        input: taskInput,
      }),
    );

    if (task.completedAt !== null || task.canceledAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_tsk_state_${mappedTaskId}`, `task:${mappedTaskId}`, ctx.nowIso, {
          kind: "task.update",
          entityId: mappedTaskId,
          patch: {
            ...(task.completedAt !== null ? { completed: true } : {}),
            ...(task.canceledAt !== null ? { canceled: true } : {}),
          },
        }),
      );
    }
  }

  await pushTierEnvelopes("task", envelopes, ctx.input.remoteClient, ctx.state);
  advance("task");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushOutlineTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const activeNodes = ctx.localBundle.outlineNodes.filter(
    (node) => node.deletedAt === null && docPlan.activeLocalDocIdSet.has(node.documentId),
  );
  const activeNodeIdSet = new Set<string>(activeNodes.map((n) => n.id));
  const sortedNodes = topologicallySortOutlineNodes(activeNodes);
  for (const node of sortedNodes) {
    recordExpectedTargetEntity(ctx.state, "outline_node", asOutlineNodeId(mapId(node.id)));
  }

  const remappedNodes: OutlineNode[] = sortedNodes.map((node) => ({
    ...node,
    documentId: asDocumentId(mapId(node.documentId)),
  }));
  const nodeBatches = groupConsecutiveNodesByDoc(remappedNodes);

  const batchMutationIds: Array<{ mutId: string; nodeCount: number }> = [];
  const envelopes = nodeBatches.map((group, batchIdx) => {
    const operations: SyncOutlineBatchOperation[] = [];
    for (const node of group.nodes) {
      const mappedNodeId = asOutlineNodeId(mapId(node.id));
      const mappedParentId =
        node.parentNodeId && activeNodeIdSet.has(node.parentNodeId)
          ? asOutlineNodeId(mapId(node.parentNodeId))
          : null;
      const mappedMirrorId =
        node.mirrorOfNodeId && activeNodeIdSet.has(node.mirrorOfNodeId)
          ? asOutlineNodeId(mapId(node.mirrorOfNodeId))
          : null;
      operations.push(
        toOutlineBatchCreateOp(node, mappedNodeId, mappedParentId, mappedMirrorId, ctx.state.idMap),
      );
      const rolloverOp = toOutlineBatchRolloverUpdateOp(node, mappedNodeId, ctx.state.idMap);
      if (rolloverOp) operations.push(rolloverOp);
    }
    const firstNodeId = operations[0]?.op === "create" ? operations[0].id : undefined;
    const mutId = `mig_outline_${group.documentId}_${firstNodeId ?? batchIdx}`;
    batchMutationIds.push({ mutId, nodeCount: group.nodes.length });
    return makeEnvelope(ctx.state, mutId, `doc:${group.documentId}`, ctx.nowIso, {
      kind: "outline.batch",
      entityId: group.documentId,
      operations,
    });
  });

  await pushTierEnvelopes("outline_node", envelopes, ctx.input.remoteClient, ctx.state);
  advance("outline_node");
  let confirmedNodes = 0;
  for (const entry of batchMutationIds) {
    if (ctx.state.completedMutationIds.has(entry.mutId)) {
      confirmedNodes += entry.nodeCount;
    }
  }
  return confirmedNodes;
}
