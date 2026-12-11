import type {
  BatchUpdateTasksInput,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
  UpdateOutlineNodeInput,
  UpdateTaskInput,
} from "@inkade/core";
import type { OutlineRepo } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type {
  TaskCreateInDocumentInput,
  TaskEngineAdapter,
  TaskMutationResult,
  TaskOutlinePort,
} from "./types.ts";

function toOutlineNodePatch(input: UpdateTaskInput): UpdateOutlineNodeInput {
  return {
    ...(input.contentMarkdown !== undefined || input.title !== undefined
      ? { contentMarkdown: input.contentMarkdown ?? input.title }
      : {}),
    ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
    ...(input.checked !== undefined || input.completed !== undefined
      ? { checked: input.checked ?? input.completed }
      : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
    ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
    ...(input.scheduledStartMin !== undefined
      ? { scheduledStartMin: input.scheduledStartMin }
      : {}),
    ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
    ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
    ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
  };
}

export async function updateOutlineTaskNode(params: {
  readonly outlineRepo: OutlineRepo;
  readonly outlineService: TaskOutlinePort;
  readonly principal: Principal;
  readonly nodeId: OutlineNodeId;
  readonly input: UpdateTaskInput;
  readonly docIdHint?: DocumentId | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<TaskMutationResult> {
  const { outlineRepo, outlineService, principal, nodeId, input, docIdHint, ctx } = params;
  const res = await outlineService.updateNodeWithResult(
    principal,
    nodeId,
    toOutlineNodePatch(input),
    docIdHint,
    ctx,
  );
  const latest = docIdHint
    ? await outlineRepo.getDocumentTaskById(principal.workspaceId, nodeId)
    : null;
  return {
    node: res.node,
    ...(latest ? { task: latest.task } : {}),
    ...(res.spawnedNextNode ? { spawnedNextNode: res.spawnedNextNode } : {}),
    ...(res.deletedSpawnedNodeId ? { deletedSpawnedNodeId: res.deletedSpawnedNodeId } : {}),
  };
}

export async function applyBatchOutlineUpdatesOp(params: {
  readonly outlineService: TaskOutlinePort;
  readonly principal: Principal;
  readonly outlineByDoc: ReadonlyMap<DocumentId, readonly OutlineNodeId[]>;
  readonly input: BatchUpdateTasksInput;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<{ readonly updated: OutlineNode[]; readonly spawned: OutlineNode[] }> {
  const { outlineService, principal, outlineByDoc, input, ctx } = params;
  const outlinePatch = toOutlineNodePatch(input);
  const updated: OutlineNode[] = [];
  const spawned: OutlineNode[] = [];

  for (const [docId, nodeIds] of outlineByDoc.entries()) {
    for (const nodeId of nodeIds) {
      const res = await outlineService.updateNodeWithResult(
        principal,
        nodeId,
        outlinePatch,
        docId,
        ctx,
      );
      updated.push(res.node);
      if (res.spawnedNextNode) spawned.push(res.spawnedNextNode);
    }
  }

  return { updated, spawned };
}

export class OutlineTaskEngineAdapter implements TaskEngineAdapter {
  constructor(
    private readonly outlineRepo: OutlineRepo,
    private readonly outlineService: TaskOutlinePort,
  ) {}

  async createInDocument(input: TaskCreateInDocumentInput) {
    const { principal, targetDoc, fields, rawInput, ctx } = input;
    const node = await this.outlineService.createNode(
      principal,
      {
        documentId: targetDoc.id,
        parentNodeId: rawInput.parentNodeId ?? null,
        contentMarkdown: fields.title,
        noteMarkdown: rawInput.noteMarkdown,
        checked: false,
        collapsed: false,
        authorType: principal.kind === "token" ? "agent" : "human",
        authorId: principal.actorId,
        ...(rawInput.sourceDocId !== undefined ? { sourceDocId: rawInput.sourceDocId } : {}),
        ...(rawInput.sourceHighlightId !== undefined
          ? { sourceHighlightId: rawInput.sourceHighlightId }
          : {}),
        priority: fields.priority,
        scheduledDate: fields.scheduledDate,
        scheduledSlot: fields.scheduledSlot,
        scheduledStartMin: fields.scheduledStartMin,
        dueDate: fields.dueDate,
        durationMin: fields.durationMin,
        recurrenceRule: fields.recurrenceRule,
      },
      ctx,
    );
    const createdTask = await this.outlineRepo.getDocumentTaskById(principal.workspaceId, node.id);
    return {
      node,
      document: targetDoc,
      ...(createdTask ? { task: createdTask.task } : {}),
    };
  }

  async updateTask(params: Parameters<TaskEngineAdapter["updateTask"]>[0]): Promise<TaskMutationResult> {
    return updateOutlineTaskNode({
      outlineRepo: this.outlineRepo,
      outlineService: this.outlineService,
      principal: params.principal,
      nodeId: params.indexed.blockKey as OutlineNodeId,
      input: params.input,
      docIdHint: params.indexed.docId,
      ctx: params.ctx,
    });
  }
}
