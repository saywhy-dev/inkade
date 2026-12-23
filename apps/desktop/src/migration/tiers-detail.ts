import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  CORE_ENTITY_TYPES,
  isValidOrderKey,
  type CreateTaskInput,
  type OutlineNode,
  type OutlineNodeId,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
  type TaskRecord,
} from "@inkade/core";
import { sortEntitiesTopologically } from "@inkade/migration-core";
import { rewriteMarkdownReferences, type DocumentPayloadPlan } from "./attachments.ts";
import {
  groupConsecutiveNodesByDoc,
  toOutlineBatchCreateOp,
  toOutlineBatchRolloverUpdateOp,
} from "./outline.ts";
import { remapPropertiesRecord } from "./remap.ts";
import type { MigrationContext } from "./types.ts";

export function buildTaskOps(
  ctx: MigrationContext,
  task: TaskRecord,
  activeTaskIdSet: ReadonlySet<string>,
  mapId: (raw: string) => string,
): SyncMutationOp[] {
  const mappedTaskId = asTaskId(mapId(task.id));
  const remappedProps = remapPropertiesRecord(task.properties, ctx.state.idMap);
  const taskInput: CreateTaskInput = {
    spaceId: asSpaceId(mapId(task.spaceId)),
    ...(task.projectId ? { projectId: asProjectId(mapId(task.projectId)) } : {}),
    ...(task.milestoneId ? { milestoneId: asProjectMilestoneId(mapId(task.milestoneId)) } : {}),
    ...(task.parentTaskId && activeTaskIdSet.has(task.parentTaskId)
      ? { parentTaskId: asTaskId(mapId(task.parentTaskId)) }
      : {}),
    ...(isValidOrderKey(task.orderKey) ? { orderKey: task.orderKey } : {}),
    title: task.title,
    descriptionMarkdown: rewriteMarkdownReferences(task.descriptionMarkdown, ctx.state.idMap),
    statusId: asWorkflowStateId(mapId(task.statusId)),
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
  const ops: SyncMutationOp[] = [
    { op: "object.upsert", entityType: "task", entityId: mappedTaskId, payload: taskInput },
  ];
  if (task.completedAt !== null || task.canceledAt !== null) {
    ops.push({
      op: "object.patch",
      entityType: "task",
      entityId: mappedTaskId,
      patch: {
        ...(task.completedAt !== null ? { completed: true } : {}),
        ...(task.canceledAt !== null ? { canceled: true } : {}),
      },
    });
  }
  return ops;
}

export function buildAllOutlineBatchOps(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  mapId: (raw: string) => string,
): SyncMutationOp[] {
  const activeNodes = ctx.localBundle.outlineNodes.filter(
    (node) => node.deletedAt === null && docPlan.activeLocalDocIdSet.has(node.documentId),
  );
  if (activeNodes.length === 0) return [];
  const activeNodeIdSet = new Set<string>(activeNodes.map((n) => n.id));
  const nodeById = new Map<string, OutlineNode>(activeNodes.map((n) => [n.id, n]));
  const sortedNodes = sortEntitiesTopologically(
    activeNodes.map((n) => ({
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      id: n.id,
      parentIds: [n.parentNodeId, n.mirrorOfNodeId].filter((id): id is OutlineNodeId => id !== null),
    })),
  )
    .map((entry) => nodeById.get(entry.id))
    .filter((n): n is OutlineNode => n !== undefined);

  const remappedNodes: OutlineNode[] = sortedNodes.map((node) => ({
    ...node,
    documentId: asDocumentId(mapId(node.documentId)),
  }));
  return groupConsecutiveNodesByDoc(remappedNodes).map((group) => {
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
    return { op: "outline.batch", entityId: group.documentId, operations };
  });
}
