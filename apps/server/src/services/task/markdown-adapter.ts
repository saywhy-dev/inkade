import {
  appendMarkdownTaskLineSafe,
  asOutlineNodeId,
  InkadeError,
  type BatchUpdateTasksInput,
  type DocumentId,
  type DocumentTaskRecord,
  type ExtractedMarkdownTask,
  type OutlineNode,
  type OutlineNodeId,
  type updateMarkdownTaskLine,
} from "@inkade/core";
import type { OutlineRepo } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  applyMarkdownTaskLinePatch,
  buildMarkdownTaskPatch,
  resolveMarkdownTaskNode,
  resolveRefreshedMarkdownTask,
  toMarkdownOutlineNode,
} from "./markdown-patch.ts";
import type {
  TaskCreateInDocumentInput,
  TaskDocumentPort,
  TaskEngineAdapter,
  TaskMutationResult,
} from "./types.ts";

export class MarkdownTaskEngineAdapter implements TaskEngineAdapter {
  constructor(
    private readonly outlineRepo: OutlineRepo,
    private readonly documentService: TaskDocumentPort,
  ) {}

  async createInDocument(input: TaskCreateInDocumentInput) {
    const { principal, targetDoc, fields, ctx } = input;
    const { markdown, createdTask } = appendMarkdownTaskLineSafe(targetDoc.contentMarkdown, {
      title: fields.title,
      completed: false,
      priority: fields.priority,
      scheduledDate: fields.scheduledDate,
      scheduledStartMin: fields.scheduledStartMin,
      durationMin: fields.durationMin,
      dueDate: fields.dueDate,
      recurrenceRule: fields.recurrenceRule,
    });
    if (!createdTask) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Unable to parse newly appended Markdown task in target document",
      );
    }
    const updatedDoc = await this.documentService.updateDocument(
      principal,
      targetDoc.id,
      {
        contentMarkdown: markdown,
        expectedVersion: targetDoc.version,
        changeSummary: "Added task via task board",
      },
      ctx,
    );

    const indexedList = await this.outlineRepo.listDocumentTasks(principal.workspaceId, {
      sourceEngine: "markdown",
      spaceId: updatedDoc.spaceId,
    });
    const resolved = resolveMarkdownTaskNode(indexedList, updatedDoc, createdTask);

    return {
      node: resolved.node,
      document: updatedDoc,
      ...(resolved.task ? { task: resolved.task } : {}),
    };
  }

  async updateTask(params: Parameters<TaskEngineAdapter["updateTask"]>[0]): Promise<TaskMutationResult> {
    const { principal, indexed, input, ctx } = params;
    const doc = await this.documentService.getDocument(principal, indexed.docId);
    const { nextCompleted, patch } = buildMarkdownTaskPatch(input);
    const patched = applyMarkdownTaskLinePatch(doc.contentMarkdown, indexed, patch, nextCompleted);

    let deletedSpawnedNodeId: OutlineNodeId | null = null;
    const deletedSpawnedTask = patched.deletedSpawnedTask;
    if (deletedSpawnedTask) {
      const preRows = await this.outlineRepo.listDocumentTasks(principal.workspaceId, {
        sourceEngine: "markdown",
        spaceId: doc.spaceId,
      });
      const deletedRow = preRows.find(
        (row) => row.task.docId === doc.id && row.task.blockKey === deletedSpawnedTask.blockKey,
      );
      if (deletedRow) {
        deletedSpawnedNodeId = asOutlineNodeId(deletedRow.task.id);
      }
    }

    const updatedDoc = await this.documentService.updateDocument(
      principal,
      doc.id,
      {
        contentMarkdown: patched.markdown,
        expectedVersion: doc.version,
        changeSummary: "Updated task via task board",
      },
      ctx,
    );

    const refreshedRows = await this.outlineRepo.listDocumentTasks(principal.workspaceId, {
      sourceEngine: "markdown",
      spaceId: updatedDoc.spaceId,
    });
    const finalTask = resolveRefreshedMarkdownTask(
      refreshedRows,
      indexed,
      patched.updatedTask,
      updatedDoc.updatedAt,
    );
    const spawnedNextNode = patched.spawnedTask
      ? resolveMarkdownTaskNode(refreshedRows, updatedDoc, patched.spawnedTask).node
      : null;

    return {
      node: toMarkdownOutlineNode(finalTask, patched.updatedTask.bodyMarkdown),
      document: updatedDoc,
      task: finalTask,
      ...(spawnedNextNode ? { spawnedNextNode } : {}),
      ...(deletedSpawnedNodeId ? { deletedSpawnedNodeId } : {}),
    };
  }

  async applyBatchUpdates(params: {
    readonly principal: Principal;
    readonly markdownByDoc: ReadonlyMap<DocumentId, readonly DocumentTaskRecord[]>;
    readonly input: BatchUpdateTasksInput;
    readonly ctx?: ExecutionContext | undefined;
  }): Promise<{ readonly updated: OutlineNode[]; readonly spawned: OutlineNode[] }> {
    const { principal, markdownByDoc, input, ctx } = params;
    if (markdownByDoc.size === 0) return { updated: [], spawned: [] };
    const { nextCompleted, patch: markdownPatch } = buildMarkdownTaskPatch(input);
    const updated: OutlineNode[] = [];
    const spawned: OutlineNode[] = [];

    for (const [docId, docTasks] of markdownByDoc.entries()) {
      const doc = await this.documentService.getDocument(principal, docId);
      let workingMarkdown = doc.contentMarkdown;
      const pendingNodes: Array<{
        readonly prevTask: DocumentTaskRecord;
        readonly patchedTask: NonNullable<ReturnType<typeof updateMarkdownTaskLine>>["updatedTask"];
      }> = [];
      const pendingSpawned: ExtractedMarkdownTask[] = [];

      for (const task of docTasks) {
        const res = applyMarkdownTaskLinePatch(workingMarkdown, task, markdownPatch, nextCompleted);
        workingMarkdown = res.markdown;
        pendingNodes.push({ prevTask: task, patchedTask: res.updatedTask });
        if (res.spawnedTask) {
          pendingSpawned.push(res.spawnedTask);
        }
      }

      const updatedDoc = await this.documentService.updateDocument(
        principal,
        docId,
        {
          contentMarkdown: workingMarkdown,
          expectedVersion: doc.version,
          changeSummary: "Batch updated tasks via task board",
        },
        ctx,
      );

      const refreshedRows = await this.outlineRepo.listDocumentTasks(principal.workspaceId, {
        sourceEngine: "markdown",
        spaceId: updatedDoc.spaceId,
      });
      for (const { prevTask, patchedTask } of pendingNodes) {
        updated.push(
          toMarkdownOutlineNode(
            resolveRefreshedMarkdownTask(refreshedRows, prevTask, patchedTask, updatedDoc.updatedAt),
            patchedTask.bodyMarkdown,
          ),
        );
      }
      for (const spawnedTask of pendingSpawned) {
        spawned.push(resolveMarkdownTaskNode(refreshedRows, updatedDoc, spawnedTask).node);
      }
    }

    return { updated, spawned };
  }
}
