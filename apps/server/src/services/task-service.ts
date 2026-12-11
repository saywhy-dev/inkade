import {
  InkadeError,
  type BatchUpdateTasksInput,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentTaskRecord,
  type OutlineNode,
  type PaginatedTaskListResponse,
  type RescheduleTaskInput,
  type TaskTargetId,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import { listTasksPageOp } from "./task/listing.ts";
import {
  batchUpdateTasksOp,
  createTaskOp,
  rescheduleTaskOp,
  updateTaskOp,
} from "./task/mutations.ts";
import type {
  ListTasksServiceQuery,
  TaskMutationResult,
  TaskServiceRepos,
} from "./task/types.ts";

export type { ListTasksServiceQuery, TaskMutationResult, TaskServiceRepos };

export class TaskService {
  constructor(
    private readonly repos: TaskServiceRepos,
    private readonly outlineService: OutlineService,
    private readonly documentService: DocumentService,
  ) {}

  async listTasks(
    principal: Principal,
    query: ListTasksServiceQuery = {},
  ): Promise<readonly WorkspaceTaskItem[]> {
    const { tasks } = await this.listTasksPage(principal, query);
    return tasks;
  }

  async listTasksPage(
    principal: Principal,
    query: ListTasksServiceQuery = {},
  ): Promise<PaginatedTaskListResponse> {
    return listTasksPageOp(this.repos, principal, query);
  }

  async createTask(
    principal: Principal,
    input: CreateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<{
    readonly node: OutlineNode;
    readonly document: DocumentRecord;
    readonly task?: DocumentTaskRecord | undefined;
  }> {
    return createTaskOp({
      repos: this.repos,
      outlineService: this.outlineService,
      documentService: this.documentService,
      principal,
      input,
      ctx,
    });
  }

  async updateTask(
    principal: Principal,
    taskId: TaskTargetId,
    input: UpdateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskMutationResult> {
    return updateTaskOp({
      repos: this.repos,
      outlineService: this.outlineService,
      documentService: this.documentService,
      principal,
      taskId,
      input,
      ctx,
    });
  }

  async rescheduleTask(
    principal: Principal,
    input: RescheduleTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskMutationResult> {
    return rescheduleTaskOp({
      repos: this.repos,
      outlineService: this.outlineService,
      documentService: this.documentService,
      principal,
      input,
      ctx,
    });
  }

  async batchUpdateTasks(
    principal: Principal,
    input: BatchUpdateTasksInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly updated: readonly OutlineNode[]; readonly spawned: readonly OutlineNode[] }> {
    return batchUpdateTasksOp({
      repos: this.repos,
      outlineService: this.outlineService,
      documentService: this.documentService,
      principal,
      input,
      ctx,
    });
  }

  async upsertTask(
    principal: Principal,
    input: {
      readonly taskId?: TaskTargetId | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly spaceId?: CreateTaskInput["spaceId"];
      readonly sourceDocId?: CreateTaskInput["sourceDocId"];
      readonly sourceHighlightId?: CreateTaskInput["sourceHighlightId"];
      readonly title?: string | undefined;
      readonly noteMarkdown?: string | undefined;
      readonly checked?: boolean | undefined;
      readonly priority?: CreateTaskInput["priority"];
      readonly scheduledDate?: string | null | undefined;
      readonly scheduledStartMin?: number | null | undefined;
      readonly scheduledSlot?: CreateTaskInput["scheduledSlot"];
      readonly dueDate?: string | null | undefined;
      readonly durationMin?: number | null | undefined;
      readonly recurrenceRule?: CreateTaskInput["recurrenceRule"];
    },
    ctx?: ExecutionContext,
  ): Promise<WorkspaceTaskItem | TaskMutationResult> {
    if (input.taskId) {
      return this.updateTask(
        principal,
        input.taskId,
        {
          title: input.title,
          noteMarkdown: input.noteMarkdown,
          checked: input.checked,
          priority: input.priority,
          scheduledDate: input.scheduledDate,
          scheduledStartMin: input.scheduledStartMin,
          scheduledSlot: input.scheduledSlot,
          dueDate: input.dueDate,
          durationMin: input.durationMin,
          recurrenceRule: input.recurrenceRule,
        },
        ctx,
      );
    }
    if (!input.title) {
      throw new InkadeError("VALIDATION_ERROR", "title is required when creating a task");
    }
    const created = await this.createTask(
      principal,
      {
        title: input.title,
        documentId: input.documentId,
        spaceId: input.spaceId,
        sourceDocId: input.sourceDocId,
        sourceHighlightId: input.sourceHighlightId,
        noteMarkdown: input.noteMarkdown,
        priority: input.priority,
        scheduledDate: input.scheduledDate,
        scheduledStartMin: input.scheduledStartMin,
        scheduledSlot: input.scheduledSlot,
        dueDate: input.dueDate,
        durationMin: input.durationMin,
        recurrenceRule: input.recurrenceRule,
        parseQuickSyntax: false,
      },
      ctx,
    );
    if (input.checked === true) {
      return this.updateTask(principal, created.node.id, { checked: true }, ctx);
    }
    return created;
  }
}
