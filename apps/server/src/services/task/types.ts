import type {
  CreateOutlineNodeInput,
  CreateTaskInput,
  DocumentId,
  DocumentRecord,
  DocumentTaskRecord,
  OutlineNode,
  OutlineNodeId,
  ParsedListTasksQuery,
  SpaceId,
  TaskPriority,
  TaskRecurrenceRule,
  TaskScheduleSlot,
  UpdateOutlineNodeInput,
  UpdateTaskInput,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  RevisionLinkRepo,
  SpaceRepo,
  ThreadBindingRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";

export interface TaskServiceRepos {
  readonly tx?: TransactionRunner | undefined;
  readonly outlineRepo: OutlineRepo;
  readonly documentRepo: DocumentRepo;
  readonly revisionLinkRepo?: RevisionLinkRepo | undefined;
  readonly spaceRepo: SpaceRepo;
  readonly threadBindingRepo?: ThreadBindingRepo | undefined;
}

export type ListTasksServiceQuery = {
  readonly [K in keyof ParsedListTasksQuery]?: ParsedListTasksQuery[K] | undefined;
};

export interface TaskMutationResult {
  readonly node: OutlineNode;
  readonly document?: DocumentRecord | undefined;
  readonly task?: DocumentTaskRecord | undefined;
  readonly spawnedNextNode?: OutlineNode | null | undefined;
  readonly deletedSpawnedNodeId?: OutlineNodeId | null | undefined;
}

export interface OutlineNodeMutationResult {
  readonly node: OutlineNode;
  readonly spawnedNextNode?: OutlineNode | null | undefined;
  readonly deletedSpawnedNodeId?: OutlineNodeId | null | undefined;
}

export interface TaskOutlinePort {
  getOrCreateDailyOutline(
    principal: Principal,
    dailyDate: string,
  ): Promise<{ readonly document: DocumentRecord }>;
  createNode(
    principal: Principal,
    input: CreateOutlineNodeInput,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode>;
  updateNodeWithResult(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNodeMutationResult>;
}

export interface TaskDocumentPort {
  getDocument(principal: Principal, documentId: DocumentId): Promise<DocumentRecord>;
  updateDocument(
    principal: Principal,
    documentId: DocumentId,
    input: {
      readonly contentMarkdown?: string | undefined;
      readonly expectedVersion?: number | undefined;
      readonly changeSummary?: string | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<DocumentRecord>;
  getOrCreateTasksInboxDocument(
    principal: Principal,
    spaceId?: SpaceId,
    ctx?: ExecutionContext,
  ): Promise<DocumentRecord>;
}

export interface ResolvedTaskFields {
  readonly title: string;
  readonly priority: TaskPriority | null;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
}

export interface TaskCreateInDocumentInput {
  readonly principal: Principal;
  readonly targetDoc: DocumentRecord;
  readonly fields: ResolvedTaskFields;
  readonly rawInput: CreateTaskInput;
  readonly ctx?: ExecutionContext | undefined;
}

export interface TaskEngineAdapter {
  createInDocument(input: TaskCreateInDocumentInput): Promise<{
    readonly node: OutlineNode;
    readonly document: DocumentRecord;
    readonly task?: DocumentTaskRecord | undefined;
  }>;
  updateTask(params: {
    readonly principal: Principal;
    readonly indexed: DocumentTaskRecord;
    readonly input: UpdateTaskInput;
    readonly ctx?: ExecutionContext | undefined;
  }): Promise<TaskMutationResult>;
}
