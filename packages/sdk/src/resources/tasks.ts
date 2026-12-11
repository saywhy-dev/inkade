import type {
  BatchUpdateTasksInput,
  CreateTaskInput,
  DocumentRecord,
  OutlineNode,
  PaginatedTaskListResponse,
  RescheduleTaskInput,
  TaskTargetId,
  UpdateTaskInput,
  WorkspaceTaskItem,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";
import type { TaskListFilter } from "../query-keys.ts";

export type ListTasksParams = TaskListFilter;

export interface CreateTaskResponse {
  readonly node: OutlineNode;
  readonly document: DocumentRecord;
}

export interface UpdateTaskResponse {
  readonly node: OutlineNode;
  readonly document?: DocumentRecord | undefined;
  readonly spawnedNextNode?: OutlineNode | null | undefined;
  readonly deletedSpawnedNodeId?: TaskTargetId | null | undefined;
}

export interface BatchUpdateTasksResponse {
  readonly updated: readonly OutlineNode[];
  readonly spawned: readonly OutlineNode[];
}

export interface TasksResource {
  list(params?: ListTasksParams): Promise<readonly WorkspaceTaskItem[]>;
  listPage(params?: ListTasksParams): Promise<PaginatedTaskListResponse>;
  create(
    input: CreateTaskInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<CreateTaskResponse>;
  update(taskId: TaskTargetId, input: UpdateTaskInput): Promise<UpdateTaskResponse>;
  batchUpdate(input: BatchUpdateTasksInput): Promise<BatchUpdateTasksResponse>;
  reschedule(input: RescheduleTaskInput): Promise<OutlineNode>;
}

export function createTasksResource(transport: InkadeHttpTransport): TasksResource {
  const listPage = async (params: ListTasksParams = {}): Promise<PaginatedTaskListResponse> => {
    const query = buildQuery({
      status: params.status,
      sourceEngine: params.sourceEngine,
      spaceId: params.spaceId,
      docId: params.docId,
      tag: params.tag,
      priority: params.priority,
      bucket: params.bucket,
      scheduledDate: params.scheduledDate,
      dueDate: params.dueDate,
      includeAnytime: params.includeAnytime,
      limit: params.limit,
      offset: params.offset,
    });
    const res = await transport.requestJson<Partial<PaginatedTaskListResponse>>(
      `/api/v1/tasks${query}`,
    );
    const tasks = res.tasks ?? [];
    return {
      tasks,
      total: res.total ?? tasks.length,
      hasMore: Boolean(res.hasMore),
    };
  };

  return {
    async list(params = {}) {
      const { tasks } = await listPage(params);
      return tasks;
    },

    listPage,

    create(input, options) {
      return transport.requestJson<CreateTaskResponse>("/api/v1/tasks", {
        method: "POST",
        body: JSON.stringify(input),
        ...(options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : {}),
      });
    },

    update(taskId, input) {
      return transport.requestJson<UpdateTaskResponse>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
    },

    batchUpdate(input) {
      return transport.requestJson<BatchUpdateTasksResponse>("/api/v1/tasks/batch-update", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    async reschedule(input) {
      const res = await transport.requestJson<{ readonly node: OutlineNode }>(
        "/api/v1/tasks/reschedule",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      return res.node;
    },
  };
}
