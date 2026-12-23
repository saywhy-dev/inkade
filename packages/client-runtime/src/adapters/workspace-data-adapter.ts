import type {
  BatchOutlineNodesResult, CreateDocumentInput, CreateProjectInput, CreateSavedViewInput,
  CreateSpaceInput, CreateTaskInput, DocumentId, DocumentKind, DocumentRecord, DocumentSummary,
  EntityLinkRecord, OpenEntityType, OutlineNode, PaginatedDocumentListResponse,
  PaginatedTaskListResponse, ProjectId, ProjectWithTaskStats, SavedView, SavedViewId, Space,
  SpaceId, SyncDailyAppendInput, SyncOutlineBatchOperation, TaskId, TaskRecord,
  UnifiedSearchResultItem, UpdateDocumentInput, UpdateProjectInput, UpdateSavedViewInput,
  UpdateSpaceInput, UpdateTaskInput, WorkspaceTagEntry,
} from "@inkade/core";
import type { DailyOutlineResponse, ListTasksParams } from "@inkade/sdk";
import type {
  ReadReplicaDocumentsParams, ReadReplicaEntityLinksParams,
  ReadReplicaProjectsParams, ReadReplicaSpacesOptions,
} from "../replica/replica-readers.ts";

/** Execution backing mode for a unified `WorkspaceDataAdapter`. */
export type WorkspaceDataAdapterMode = "connected" | "local_only";

export interface WorkspaceCreateDocumentInput extends CreateDocumentInput { readonly id?: DocumentId | undefined; }
export interface WorkspaceCreateTaskInput extends CreateTaskInput { readonly id?: TaskId | undefined; }
export interface WorkspaceCreateProjectInput extends CreateProjectInput { readonly id?: ProjectId | undefined; }
export interface WorkspaceCreateSpaceInput extends CreateSpaceInput { readonly id?: SpaceId | undefined; }
export interface WorkspaceDeleteOptions { readonly hard?: boolean | undefined; readonly expectedTrashGeneration?: string | undefined; }
export interface WorkspaceDeleteResult<TId extends string = string> { readonly deleted: boolean; readonly id: TId; }
export interface WorkspaceOutlineBatchOptions { readonly dailyDate?: string | undefined; }
export interface WorkspaceDailyAppendResult { readonly document: DocumentRecord; readonly node: OutlineNode; readonly created: boolean; }

export interface WorkspaceSearchParams {
  readonly query: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly entityType?: OpenEntityType | "all" | undefined;
  readonly kind?: DocumentKind | "all" | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface WorkspaceDocumentsAdapter {
  list(params?: ReadReplicaDocumentsParams): Promise<readonly DocumentSummary[]>;
  listPage(params: ReadReplicaDocumentsParams, cursor: string | null | undefined, pageSize: number): Promise<PaginatedDocumentListResponse>;
  get(documentId: DocumentId): Promise<DocumentRecord | null>;
  create(input: WorkspaceCreateDocumentInput): Promise<DocumentRecord>;
  update(documentId: DocumentId, input: UpdateDocumentInput): Promise<DocumentRecord>;
  trash(documentId: DocumentId): Promise<DocumentRecord | null>;
  restore(documentId: DocumentId): Promise<DocumentRecord | null>;
  delete(documentId: DocumentId, options?: WorkspaceDeleteOptions): Promise<WorkspaceDeleteResult<DocumentId>>;
}

export interface WorkspaceTasksAdapter {
  list(params?: ListTasksParams): Promise<readonly TaskRecord[]>;
  listPage(params?: ListTasksParams): Promise<PaginatedTaskListResponse>;
  get(taskId: TaskId): Promise<TaskRecord | null>;
  listSubtasks(parentTaskId: TaskId): Promise<readonly TaskRecord[]>;
  create(input: WorkspaceCreateTaskInput): Promise<TaskRecord>;
  update(taskId: TaskId, input: UpdateTaskInput): Promise<TaskRecord | null>;
  complete(taskId: TaskId, completed?: boolean): Promise<TaskRecord | null>;
  delete(taskId: TaskId, options?: WorkspaceDeleteOptions): Promise<WorkspaceDeleteResult<TaskId>>;
}

export interface WorkspaceProjectsAdapter {
  list(params?: ReadReplicaProjectsParams): Promise<readonly ProjectWithTaskStats[]>;
  get(projectId: ProjectId): Promise<ProjectWithTaskStats | null>;
  create(input: WorkspaceCreateProjectInput): Promise<ProjectWithTaskStats>;
  update(projectId: ProjectId, input: UpdateProjectInput): Promise<ProjectWithTaskStats | null>;
  archive(projectId: ProjectId, archived?: boolean): Promise<ProjectWithTaskStats | null>;
  delete(projectId: ProjectId): Promise<WorkspaceDeleteResult<ProjectId>>;
}

export interface WorkspaceSpacesAdapter {
  list(options?: ReadReplicaSpacesOptions): Promise<readonly Space[]>;
  get(spaceId: SpaceId): Promise<Space | null>;
  create(input: WorkspaceCreateSpaceInput): Promise<Space>;
  update(spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space | null>;
  archive(spaceId: SpaceId, archived?: boolean): Promise<Space | null>;
  delete(spaceId: SpaceId): Promise<WorkspaceDeleteResult<SpaceId>>;
}

export interface WorkspaceOutlineNodesAdapter {
  list(documentId: DocumentId): Promise<readonly OutlineNode[]>;
  batch(documentId: DocumentId, operations: readonly SyncOutlineBatchOperation[], options?: WorkspaceOutlineBatchOptions): Promise<BatchOutlineNodesResult>;
}

export interface WorkspaceDailyAdapter {
  get(date: string): Promise<DailyOutlineResponse | null>;
  append(date: string, input: SyncDailyAppendInput): Promise<WorkspaceDailyAppendResult>;
}

export interface WorkspaceSavedViewsAdapter {
  list(): Promise<readonly SavedView[]>;
  create(input: CreateSavedViewInput): Promise<SavedView>;
  update(viewId: SavedViewId, input: UpdateSavedViewInput): Promise<SavedView | null>;
  delete(viewId: SavedViewId): Promise<WorkspaceDeleteResult<SavedViewId>>;
}

export interface WorkspaceTagsAdapter {
  list(): Promise<readonly WorkspaceTagEntry[]>;
  setEntityTags(entityType: OpenEntityType, entityId: string, tags: readonly string[]): Promise<void>;
}

export interface WorkspaceLinksAdapter {
  list(params?: ReadReplicaEntityLinksParams): Promise<readonly EntityLinkRecord[]>;
}

/**
 * Host-neutral, zero-DOM, zero-React-Native data access layer unifying Connected Sync V4
 * (`ConnectedSyncAdapter`) and standalone offline vaults (`LocalVaultAdapter`).
 */
export interface WorkspaceDataAdapter {
  readonly mode: WorkspaceDataAdapterMode;
  subscribe(listener: () => void): () => void;
  readonly documents: WorkspaceDocumentsAdapter;
  readonly tasks: WorkspaceTasksAdapter;
  readonly projects: WorkspaceProjectsAdapter;
  readonly spaces: WorkspaceSpacesAdapter;
  readonly outlineNodes: WorkspaceOutlineNodesAdapter;
  readonly daily: WorkspaceDailyAdapter;
  readonly savedViews: WorkspaceSavedViewsAdapter;
  readonly tags: WorkspaceTagsAdapter;
  readonly links: WorkspaceLinksAdapter;
  searchEnriched(params: WorkspaceSearchParams): Promise<readonly UnifiedSearchResultItem[]>;
}
