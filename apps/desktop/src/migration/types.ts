import type {
  AdeThreadBinding,
  AttachmentId,
  AttachmentRecord,
  AuditPrincipalKind,
  CalendarEventCacheRecord,
  ContextPack,
  CreateDocumentArtifactInput,
  CreateTaskReminderInput,
  CustomEntityType,
  DocumentArtifact,
  DocumentAsset,
  DocumentId,
  DocumentRecord,
  DocumentTemplate,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityPropertySchema,
  EntitySyncClass,
  EntityTagRecord,
  FocusSessionRecord,
  MigrationTargetPreflight,
  ObjectBlobRecord,
  ObjectRecord,
  ObjectTypeRecord,
  OpenEntityType,
  OutlineNode,
  ProjectMilestoneRecord,
  ProjectRecord,
  PropertyFieldDefinition,
  SavedView,
  Space,
  SpaceId,
  SYNC_CLASS_A_ENTITY_TYPES,
  SyncBlobChunkUploadResult,
  SyncEntityType,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  TaskId,
  TaskRecord,
  TaskReminderRecord,
  UploadPdfWorkspaceResult,
  UserPreferences,
  WorkflowStateRecord,
  Workspace,
  WorkspaceId,
  WorkspaceTagMeta,
} from "@inkade/core";

export type { MigrationTargetPreflight };

export type LocalToRemoteMigrationMode = "blank_remote" | "merge_existing";

/** Explicit user authorization for dealing with pristine seeds on a blank_remote target. */
export type BlankRemoteSeedPolicy = "require_empty" | "clear_pristine_seeds";

export type MigrationProgressPhase =
  | "pulling_local"
  | "inspecting_remote"
  | "remapping"
  | "uploading_blobs"
  | "pushing_entities"
  | "migrating_attachments"
  | "complete";

export interface MigrationProgressEvent {
  readonly phase: MigrationProgressPhase;
  readonly done: number;
  readonly total: number;
  readonly currentItem?: string | undefined;
}

export interface MigrationClientLike {
  readonly sync: {
    pull(input: SyncPullRequest): Promise<SyncPullResponse>;
    push(input: SyncPushRequest): Promise<SyncPushResponse>;
    uploadBlobChunk(
      sha256: string,
      chunkIndex: number,
      totalChunks: number,
      bytes: Uint8Array,
    ): Promise<SyncBlobChunkUploadResult>;
    getOversizeEntity(
      entityType: OpenEntityType,
      entityId: string,
    ): Promise<{
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly contentSha256: string;
      readonly data: unknown;
    }>;
  };
  readonly attachments: {
    download(attachmentId: AttachmentId): Promise<Uint8Array>;
    upload(input: {
      readonly id?: AttachmentId | undefined;
      readonly sha256?: string | undefined;
      readonly documentId?: DocumentId | null | undefined;
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly data: Uint8Array;
      readonly extractedText?: string | undefined;
    }): Promise<{
      readonly attachment: AttachmentRecord;
      readonly downloadUrl: string;
    }>;
  };
  /** Server-authoritative seed preflight. Absent for local-only clients (strict fallback applies). */
  readonly migration?: {
    preflight(): Promise<MigrationTargetPreflight>;
    purgePristineSeeds(input: {
      readonly documentIds: readonly DocumentId[];
    }): Promise<{ readonly purgedDocumentIds: readonly DocumentId[] }>;
  } | undefined;
  readonly auth?: {
    whoami(): Promise<{
      readonly workspaceId: WorkspaceId;
      readonly principalKind: AuditPrincipalKind;
      readonly tokenId: string | null;
      readonly userId: string | null;
    }>;
  } | undefined;
  readonly documents?: {
    attestOwner(
      documentId: DocumentId,
      input?: {
        readonly expectedVersion?: number | undefined;
        readonly expectedContentHash?: string | undefined;
      },
    ): Promise<DocumentRecord>;
  } | undefined;
  readonly tasks?: {
    createReminder(taskId: TaskId, input: CreateTaskReminderInput): Promise<TaskReminderRecord>;
  } | undefined;
  readonly artifacts?: {
    create(
      documentId: DocumentId,
      input: CreateDocumentArtifactInput,
    ): Promise<{
      readonly artifact: DocumentArtifact;
      readonly fenceMarkdown: string;
    }>;
  } | undefined;
  readonly pdf?: {
    upload(input: {
      readonly file: Blob;
      readonly filename?: string | undefined;
      readonly spaceId?: SpaceId | undefined;
      readonly title?: string | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly tags?: readonly string[] | undefined;
    }): Promise<UploadPdfWorkspaceResult>;
  } | undefined;
}

export interface AssignedTaskFieldsEntry {
  readonly sequenceNumber: number | null;
  readonly taskKey: string | null;
}

export interface MigrationPhaseProgressEntry {
  readonly phase: MigrationProgressPhase;
  readonly label?: string | undefined;
  readonly done: number;
  readonly total: number;
  readonly completedAt: string;
}

export interface MigrationWrittenRange {
  readonly entityType: OpenEntityType;
  readonly count: number;
  readonly firstId: string | null;
  readonly lastId: string | null;
  readonly ids: readonly string[];
}

export interface MigrationCheckpointStore {
  load(key: string): Promise<Partial<MigrationCheckpoint> | null>;
  save(key: string, checkpoint: MigrationCheckpoint): Promise<void>;
}

export interface MigrationCheckpoint {
  readonly mode: LocalToRemoteMigrationMode;
  readonly clientId: string;
  readonly targetWorkspaceId: WorkspaceId | null;
  readonly idMapEntries: readonly (readonly [string, string])[];
  readonly redirectedDocumentEntries: readonly (readonly [string, string])[];
  readonly completedBlobSha256s: readonly string[];
  readonly completedMutationIds: readonly string[];
  readonly completedAttachmentIds: readonly string[];
  readonly skippedAttachmentIds: readonly string[];
  readonly nextClientSeq: number;
  readonly assignedTaskFields?: Readonly<Record<string, AssignedTaskFieldsEntry>> | undefined;
  readonly phaseProgress?: readonly MigrationPhaseProgressEntry[] | undefined;
  readonly writtenRanges?: readonly MigrationWrittenRange[] | undefined;
  /** True once the blank_remote target passed seed preflight; resume may skip re-checking. */
  readonly blankTargetVerified?: boolean | undefined;
  readonly storageVersion?: number | undefined;
  readonly protocolVersion?: number | undefined;
}

export type ClassAEntityType = (typeof SYNC_CLASS_A_ENTITY_TYPES.values)[number];

export interface MigratedEntitiesBreakdown {
  readonly workspaces: number;
  readonly objectTypes: number;
  readonly spaces: number;
  readonly workflowStates: number;
  readonly projects: number;
  readonly projectMilestones: number;
  readonly documents: number;
  readonly customObjects: number;
  readonly outlineNodes: number;
  readonly tasks: number;
  readonly entityTags: number;
  readonly entityComments: number;
  readonly entityLinks: number;
  readonly objectBlobs: number;
  readonly entityPropertySchemas: number;
  readonly documentTemplates: number;
  readonly savedViews: number;
  readonly workspaceTags: number;
  readonly userPreferences: number;
  readonly attachments?: number | undefined;
  readonly taskReminders?: number | undefined;
  readonly documentAssets?: number | undefined;
  readonly documentArtifacts?: number | undefined;
}

export interface EntityTypeReconciliationEntry {
  readonly entityType: OpenEntityType;
  readonly syncClass: Exclude<EntitySyncClass, "derived">;
  readonly sourcePulled: number;
  readonly sourceActive: number;
  readonly mappedToExisting: number;
  readonly targetExpected: number;
  readonly targetPushed: number;
  readonly targetVerified: number;
  readonly matched: boolean;
  readonly missingIds?: readonly string[] | undefined;
  readonly detail?: string | undefined;
}

export type ReconciliationByEntityTypeMap = Readonly<
  Record<SyncEntityType, EntityTypeReconciliationEntry>
> &
  Readonly<Partial<Record<CustomEntityType, EntityTypeReconciliationEntry>>>;

export interface MigrationReconciliationReport {
  readonly verified: boolean;
  readonly protocolVersion: number;
  readonly entityTypeManifestHash: string;
  readonly totalSourceActive: number;
  readonly totalTargetExpected: number;
  readonly totalTargetPushed: number;
  readonly totalTargetVerified: number;
  readonly byEntityType: ReconciliationByEntityTypeMap;
}

export interface MigrateLocalToRemoteInput {
  readonly mode: LocalToRemoteMigrationMode;
  readonly blankRemoteSeedPolicy?: BlankRemoteSeedPolicy | undefined;
  readonly localClient: MigrationClientLike;
  readonly remoteClient: MigrationClientLike;
  readonly targetWorkspaceId?: WorkspaceId | undefined;
  readonly checkpoint?: Partial<MigrationCheckpoint> | undefined;
  readonly checkpointStore?: MigrationCheckpointStore | undefined;
  readonly checkpointKey?: string | undefined;
  readonly clientId?: string | undefined;
  readonly onProgress?: ((event: MigrationProgressEvent) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly autoMigrateStorage?: {
    readonly fs: import("../markdown-mirror.ts").MirrorFileSystem & {
      rename?(fromPath: string, toPath: string): Promise<void>;
    };
    readonly targetDir: string;
    readonly mirrorController?: import("../markdown-mirror.ts").ScheduledMarkdownMirrorController<unknown> | undefined;
  } | undefined;
}

export interface MigrateLocalToRemoteResult {
  readonly mode: LocalToRemoteMigrationMode;
  readonly targetWorkspaceId: WorkspaceId;
  readonly remappedIdsCount: number;
  readonly migratedEntities: number;
  readonly migratedEntitiesByType: MigratedEntitiesBreakdown;
  readonly reconciliation: MigrationReconciliationReport;
  readonly assignedTaskFields: Readonly<Record<string, AssignedTaskFieldsEntry>>;
  readonly uploadedAttachments: number;
  readonly skippedAttachments: number;
  readonly warnings: readonly string[];
  readonly checkpoint: MigrationCheckpoint;
  readonly idMap: ReadonlyMap<string, string>;
}

export type MigrationErrorCode =
  | "REMOTE_WORKSPACE_NOT_EMPTY"
  | "REMOTE_WORKSPACE_PRISTINE_SEEDS"
  | "SYNC_PULL_CURSOR_STALL"
  | "SYNC_MUTATION_REJECTED"
  | "SYNC_PROTOCOL_MISMATCH"
  | "UNKNOWN_ENTITY_TYPE"
  | "RECONCILIATION_MISMATCH"
  | "STORAGE_MIGRATION_REQUIRED"
  | "MIGRATION_STEP_FAILED";

export class LocalToRemoteMigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly checkpoint: MigrationCheckpoint;
  readonly failedPhase: MigrationProgressPhase | null;
  readonly writtenRanges: readonly MigrationWrittenRange[];
  readonly checkpointPersistError?: unknown;

  constructor(
    code: MigrationErrorCode,
    message: string,
    checkpoint: MigrationCheckpoint,
    cause?: unknown,
    checkpointPersistError?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "LocalToRemoteMigrationError";
    this.code = code;
    this.checkpoint = checkpoint;
    this.failedPhase = checkpoint.phaseProgress?.at(-1)?.phase ?? null;
    this.writtenRanges = checkpoint.writtenRanges ?? [];
    if (checkpointPersistError !== undefined) {
      this.checkpointPersistError = checkpointPersistError;
    }
  }
}

export interface PulledPreferencesEntry {
  readonly principalKey: string;
  readonly preferences: UserPreferences;
  readonly updatedAt: string;
}

export interface PulledWorkspaceBundle {
  readonly workspaceSchemaVersion: number;
  readonly workspace: Workspace | null;
  readonly objectTypes: readonly ObjectTypeRecord[];
  readonly spaces: readonly Space[];
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly projects: readonly ProjectRecord[];
  readonly projectMilestones: readonly ProjectMilestoneRecord[];
  readonly documents: readonly DocumentRecord[];
  readonly customObjects: readonly ObjectRecord[];
  readonly customObjectsByType: ReadonlyMap<CustomEntityType, readonly ObjectRecord[]>;
  readonly outlineNodes: readonly OutlineNode[];
  readonly tasks: readonly TaskRecord[];
  readonly entityTags: readonly EntityTagRecord[];
  readonly entityComments: readonly EntityCommentRecord[];
  readonly entityLinks: readonly EntityLinkRecord[];
  readonly objectBlobs: readonly ObjectBlobRecord[];
  readonly entityPropertySchemas: readonly EntityPropertySchema[];
  readonly templates: readonly DocumentTemplate[];
  readonly savedViews: readonly SavedView[];
  readonly workspaceTags: readonly WorkspaceTagMeta[];
  readonly preferences: readonly PulledPreferencesEntry[];
  readonly attachments: readonly AttachmentRecord[];
  readonly documentAssets: readonly DocumentAsset[];
  readonly documentArtifacts: readonly DocumentArtifact[];
  readonly threadBindings: readonly AdeThreadBinding[];
  readonly calendarEvents: readonly CalendarEventCacheRecord[];
  readonly contextPacks: readonly ContextPack[];
  readonly taskReminders: readonly TaskReminderRecord[];
  readonly focusSessions: readonly FocusSessionRecord[];
  readonly idsByType: ReadonlyMap<OpenEntityType, ReadonlySet<string>>;
}

export interface MutableMigrationState {
  readonly mode: LocalToRemoteMigrationMode;
  readonly clientId: string;
  targetWorkspaceId: WorkspaceId | null;
  readonly idMap: Map<string, string>;
  readonly redirectedDocuments: Map<string, string>;
  readonly completedBlobSha256s: Set<string>;
  readonly completedMutationIds: Set<string>;
  readonly completedAttachmentIds: Set<string>;
  readonly skippedAttachmentIds: Set<string>;
  readonly assignedTaskFields: Map<string, AssignedTaskFieldsEntry>;
  readonly mappedExistingIdsByType: Map<OpenEntityType, Set<string>>;
  readonly expectedRemoteIdsByType: Map<OpenEntityType, Set<string>>;
  readonly pushedCountByType: Map<OpenEntityType, number>;
  readonly writtenEntityIdsByType: Map<OpenEntityType, Set<string>>;
  readonly phaseProgress: MigrationPhaseProgressEntry[];
  nextClientSeq: number;
  blankTargetVerified: boolean;
  workspaceSchemaVersion: number | null;
  readonly storageVersion: number;
  readonly protocolVersion: number;
}

export interface MigrationRemapPlan {
  readonly spaceSlugByLocalId: ReadonlyMap<string, string>;
  readonly projectSlugByLocalId: ReadonlyMap<string, string>;
  readonly projectKeyPrefixByLocalId: ReadonlyMap<string, string>;
  readonly workflowStateNameByLocalId: ReadonlyMap<string, string>;
  readonly workflowStatePositionByLocalId: ReadonlyMap<string, number>;
  readonly workflowStateIsDefaultByLocalId: ReadonlyMap<string, boolean>;
  readonly mergedSchemaFieldsByLocalId: ReadonlyMap<string, readonly PropertyFieldDefinition[]>;
  readonly skipSpaceIds: ReadonlySet<string>;
  readonly skipCreateDocumentIds: ReadonlySet<string>;
  readonly skipWorkflowStateIds: ReadonlySet<string>;
}

export interface MigrationContext {
  readonly input: MigrateLocalToRemoteInput;
  readonly state: MutableMigrationState;
  readonly localBundle: PulledWorkspaceBundle;
  readonly remoteBundle: PulledWorkspaceBundle;
  readonly targetWorkspaceId: WorkspaceId;
  readonly nowIso: string;
  readonly warnings: string[];
  readonly isResuming: boolean;
  readonly remapPlan: MigrationRemapPlan;
}
