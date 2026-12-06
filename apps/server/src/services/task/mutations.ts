import {
  defaultStartMinForSlot,
  InkadeError,
  isPrefixedId,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  slotForScheduledStartMin,
  type BatchUpdateTasksInput,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentTaskRecord,
  type OutlineNode,
  type OutlineNodeId,
  type RescheduleTaskInput,
  type TaskTargetId,
  type UpdateTaskInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  loadAuthorizedDocument,
  resolveOutlineNodeDocumentId,
  type LoadAuthorizedDocumentDeps,
} from "../scope-guard.ts";
import { MarkdownTaskEngineAdapter } from "./markdown-adapter.ts";
import {
  applyBatchOutlineUpdatesOp,
  OutlineTaskEngineAdapter,
  updateOutlineTaskNode,
} from "./outline-adapter.ts";
import type {
  ResolvedTaskFields,
  TaskDocumentPort,
  TaskMutationResult,
  TaskOutlinePort,
  TaskServiceRepos,
} from "./types.ts";

export function resolveTaskMutationFields(input: CreateTaskInput): ResolvedTaskFields {
  const rawText = (input.title ?? input.contentMarkdown ?? "").trim();
  if (!rawText) {
    throw new InkadeError("VALIDATION_ERROR", "Task title or contentMarkdown is required");
  }
  const useQuickSyntax = input.parseQuickSyntax !== false;
  const parsed = useQuickSyntax
    ? parseQuickTaskSyntax(rawText, parseIsoToLocalCalendarDate(input.referenceDate))
    : { title: rawText };

  const scheduledDate = input.scheduledDate !== undefined ? input.scheduledDate : (parsed.scheduledDate ?? null);
  let scheduledStartMin: number | null = null;
  if (input.scheduledStartMin !== undefined) {
    scheduledStartMin = input.scheduledStartMin;
  } else if (parsed.scheduledStartMin !== undefined) {
    scheduledStartMin = parsed.scheduledStartMin;
  } else if (input.scheduledSlot) {
    scheduledStartMin = defaultStartMinForSlot(input.scheduledSlot);
  } else if (parsed.scheduledSlot) {
    scheduledStartMin = defaultStartMinForSlot(parsed.scheduledSlot);
  }
  const priority = input.priority !== undefined ? input.priority : (parsed.priority ?? null);
  let scheduledSlot: CreateTaskInput["scheduledSlot"] | null = null;
  if (input.scheduledSlot !== undefined) {
    scheduledSlot = input.scheduledSlot;
  } else if (parsed.scheduledSlot !== undefined) {
    scheduledSlot = parsed.scheduledSlot;
  } else if (scheduledStartMin !== null) {
    scheduledSlot = slotForScheduledStartMin(scheduledStartMin);
  }
  const durationMin =
    input.durationMin !== undefined ? input.durationMin : (parsed.durationMin ?? null);
  const dueDate = input.dueDate !== undefined ? input.dueDate : (parsed.dueDate ?? null);
  const recurrenceRule =
    input.recurrenceRule !== undefined ? input.recurrenceRule : (parsed.recurrenceRule ?? null);

  return {
    title: parsed.title,
    priority,
    scheduledDate,
    scheduledSlot,
    scheduledStartMin,
    durationMin,
    dueDate,
    recurrenceRule,
  };
}

export async function createTaskOp(params: {
  readonly repos: TaskServiceRepos;
  readonly outlineService: TaskOutlinePort;
  readonly documentService: TaskDocumentPort;
  readonly principal: Principal;
  readonly input: CreateTaskInput;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<{
  readonly node: OutlineNode;
  readonly document: DocumentRecord;
  readonly task?: DocumentTaskRecord | undefined;
}> {
  const { repos, outlineService, documentService, principal, input, ctx } = params;
  const authDeps: LoadAuthorizedDocumentDeps = {
    documentRepo: repos.documentRepo,
    spaceRepo: repos.spaceRepo,
  };
  const fields = resolveTaskMutationFields(input);
  let targetDoc: DocumentRecord;

  if (input.documentId) {
    targetDoc = (
      await loadAuthorizedDocument(authDeps, principal, input.documentId, "append", {
        allowTrashed: true,
      })
    ).doc;
    if (targetDoc.kind !== "outline") {
      const mdAdapter = new MarkdownTaskEngineAdapter(repos.outlineRepo, documentService);
      return mdAdapter.createInDocument({ principal, targetDoc, fields, rawInput: input, ctx });
    }
  } else if (fields.scheduledDate) {
    targetDoc = (await outlineService.getOrCreateDailyOutline(principal, fields.scheduledDate)).document;
  } else {
    targetDoc = await documentService.getOrCreateTasksInboxDocument(principal, input.spaceId, ctx);
  }

  const outlineAdapter = new OutlineTaskEngineAdapter(repos.outlineRepo, outlineService);
  return outlineAdapter.createInDocument({ principal, targetDoc, fields, rawInput: input, ctx });
}

export async function updateTaskOp(params: {
  readonly repos: TaskServiceRepos;
  readonly outlineService: TaskOutlinePort;
  readonly documentService: TaskDocumentPort;
  readonly principal: Principal;
  readonly taskId: TaskTargetId;
  readonly input: UpdateTaskInput;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<TaskMutationResult> {
  const { repos, outlineService, documentService, principal, taskId, input, ctx } = params;
  const indexed = await repos.outlineRepo.getDocumentTaskById(principal.workspaceId, taskId);
  if (!indexed) {
    if (isPrefixedId("nod", taskId)) {
      return updateOutlineTaskNode({
        outlineRepo: repos.outlineRepo,
        outlineService,
        principal,
        nodeId: taskId,
        input,
        ctx,
      });
    }
    throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
  }

  if (indexed.task.sourceEngine === "outline") {
    return new OutlineTaskEngineAdapter(repos.outlineRepo, outlineService).updateTask({
      principal,
      indexed: indexed.task,
      input,
      ctx,
    });
  }

  const runMarkdownUpdate = async (): Promise<TaskMutationResult> => {
    const currentIndexed = await repos.outlineRepo.getDocumentTaskById(principal.workspaceId, taskId);
    if (!currentIndexed) {
      throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
    }
    const adapter =
      currentIndexed.task.sourceEngine === "outline"
        ? new OutlineTaskEngineAdapter(repos.outlineRepo, outlineService)
        : new MarkdownTaskEngineAdapter(repos.outlineRepo, documentService);
    return adapter.updateTask({ principal, indexed: currentIndexed.task, input, ctx });
  };

  return repos.tx ? repos.tx.runInTx(runMarkdownUpdate) : runMarkdownUpdate();
}

export async function rescheduleTaskOp(params: {
  readonly repos: TaskServiceRepos;
  readonly outlineService: TaskOutlinePort;
  readonly documentService: TaskDocumentPort;
  readonly principal: Principal;
  readonly input: RescheduleTaskInput;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<TaskMutationResult> {
  const { input } = params;
  return updateTaskOp({
    repos: params.repos,
    outlineService: params.outlineService,
    documentService: params.documentService,
    principal: params.principal,
    taskId: input.nodeId,
    input: {
      scheduledDate: input.scheduledDate,
      ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
      ...(input.scheduledStartMin !== undefined
        ? { scheduledStartMin: input.scheduledStartMin }
        : {}),
      ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
    },
    ctx: params.ctx,
  });
}

async function partitionBatchTaskTargets(
  repos: TaskServiceRepos,
  principal: Principal,
  nodeIds: readonly TaskTargetId[],
) {
  const authDeps: LoadAuthorizedDocumentDeps = {
    documentRepo: repos.documentRepo,
    spaceRepo: repos.spaceRepo,
  };
  const outlineByDoc = new Map<DocumentId, OutlineNodeId[]>();
  const markdownByDoc = new Map<DocumentId, DocumentTaskRecord[]>();
  const verifiedDocs = new Set<DocumentId>();

  const verifyDocWriteScope = async (docId: DocumentId) => {
    if (verifiedDocs.has(docId)) return;
    await loadAuthorizedDocument(authDeps, principal, docId, "write", { allowTrashed: true });
    verifiedDocs.add(docId);
  };

  for (const id of [...new Set(nodeIds)]) {
    const indexed = await repos.outlineRepo.getDocumentTaskById(principal.workspaceId, id);
    if (indexed && indexed.task.sourceEngine === "markdown") {
      await verifyDocWriteScope(indexed.task.docId);
      const bucket = markdownByDoc.get(indexed.task.docId) ?? [];
      bucket.push(indexed.task);
      markdownByDoc.set(indexed.task.docId, bucket);
    } else if (isPrefixedId("nod", id)) {
      const docId = await resolveOutlineNodeDocumentId(repos.outlineRepo, principal.workspaceId, id);
      await verifyDocWriteScope(docId);
      const bucket = outlineByDoc.get(docId) ?? [];
      bucket.push(id);
      outlineByDoc.set(docId, bucket);
    } else {
      throw new InkadeError("NOT_FOUND", `Task "${id}" not found`);
    }
  }

  return { outlineByDoc, markdownByDoc };
}

export async function batchUpdateTasksOp(params: {
  readonly repos: TaskServiceRepos;
  readonly outlineService: TaskOutlinePort;
  readonly documentService: TaskDocumentPort;
  readonly principal: Principal;
  readonly input: BatchUpdateTasksInput;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<{ readonly updated: readonly OutlineNode[]; readonly spawned: readonly OutlineNode[] }> {
  const { repos, outlineService, documentService, principal, input, ctx } = params;
  const runBatch = async (): Promise<{
    readonly updated: readonly OutlineNode[];
    readonly spawned: readonly OutlineNode[];
  }> => {
    const { outlineByDoc, markdownByDoc } = await partitionBatchTaskTargets(
      repos,
      principal,
      input.nodeIds,
    );

    const outlineResult = await applyBatchOutlineUpdatesOp({
      outlineService,
      principal,
      outlineByDoc,
      input,
      ctx,
    });
    const mdAdapter = new MarkdownTaskEngineAdapter(repos.outlineRepo, documentService);
    const mdResult = await mdAdapter.applyBatchUpdates({ principal, markdownByDoc, input, ctx });

    return {
      updated: [...outlineResult.updated, ...mdResult.updated],
      spawned: [...outlineResult.spawned, ...mdResult.spawned],
    };
  };

  return repos.tx ? repos.tx.runInTx(runBatch) : runBatch();
}
