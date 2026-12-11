import type {
  AttachmentId,
  AttachmentRecord,
  CreateDocumentHighlightInput,
  CreateDocumentInput,
  CreateDocumentTemplateInput,
  CreateSavedViewInput,
  CreateSpaceInput,
  DocumentHighlight,
  DocumentId,
  DocumentRecord,
  DocumentTemplate,
  HighlightComment,
  OutlineNode,
  OutlineNodeId,
  PropertyFieldDefinition,
  SavedView,
  SavedViewFilter,
  Space,
  SpacePropertySchema,
  SyncBlobChunkUploadResult,
  SyncEntityType,
  SyncMutationEnvelope,
  SyncMutationOp,
  SyncOutlineBatchOperation,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UserPreferences,
  Workspace,
  WorkspaceId,
  WorkspaceTagMeta,
} from "@inkade/core";

export type LocalToRemoteMigrationMode = "blank_remote" | "merge_existing";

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
      entityType: SyncEntityType,
      entityId: string,
    ): Promise<{
      readonly entityType: SyncEntityType;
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
      readonly documentId?: DocumentId | undefined;
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly data: Uint8Array;
      readonly extractedText?: string | undefined;
    }): Promise<{
      readonly attachment: AttachmentRecord;
      readonly downloadUrl: string;
    }>;
  };
  readonly auth?: {
    whoami(): Promise<{
      readonly workspaceId: WorkspaceId;
      readonly principalKind: "token" | "user";
      readonly tokenId: string | null;
      readonly userId: string | null;
    }>;
  } | undefined;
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
}

export interface MigratedEntitiesBreakdown {
  readonly spaces: number;
  readonly propertySchemas: number;
  readonly templates: number;
  readonly documents: number;
  readonly outlineNodes: number;
  readonly highlights: number;
  readonly highlightComments: number;
  readonly savedViews: number;
  readonly workspaceTags?: number | undefined;
  readonly preferences: number;
}

export interface MigrateLocalToRemoteInput {
  readonly mode: LocalToRemoteMigrationMode;
  readonly localClient: MigrationClientLike;
  readonly remoteClient: MigrationClientLike;
  readonly targetWorkspaceId?: WorkspaceId | undefined;
  readonly checkpoint?: Partial<MigrationCheckpoint> | undefined;
  readonly clientId?: string | undefined;
  readonly onProgress?: ((event: MigrationProgressEvent) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface MigrateLocalToRemoteResult {
  readonly mode: LocalToRemoteMigrationMode;
  readonly targetWorkspaceId: WorkspaceId;
  readonly remappedIdsCount: number;
  readonly migratedEntities: number;
  readonly migratedEntitiesByType: MigratedEntitiesBreakdown;
  readonly uploadedAttachments: number;
  readonly skippedAttachments: number;
  readonly warnings: readonly string[];
  readonly checkpoint: MigrationCheckpoint;
  readonly idMap: ReadonlyMap<string, string>;
}

export type MigrationErrorCode =
  | "REMOTE_WORKSPACE_NOT_EMPTY"
  | "SYNC_PULL_CURSOR_STALL"
  | "SYNC_MUTATION_REJECTED"
  | "MIGRATION_STEP_FAILED";

export class LocalToRemoteMigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly checkpoint: MigrationCheckpoint;

  constructor(
    code: MigrationErrorCode,
    message: string,
    checkpoint: MigrationCheckpoint,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "LocalToRemoteMigrationError";
    this.code = code;
    this.checkpoint = checkpoint;
  }
}

export interface PulledPreferencesEntry {
  readonly principalKey: string;
  readonly preferences: UserPreferences;
  readonly updatedAt: string;
}

export interface PulledWorkspaceBundle {
  readonly workspace: Workspace | null;
  readonly spaces: readonly Space[];
  readonly spacePropertySchemas: readonly SpacePropertySchema[];
  readonly templates: readonly DocumentTemplate[];
  readonly documents: readonly DocumentRecord[];
  readonly outlineNodes: readonly OutlineNode[];
  readonly highlights: readonly DocumentHighlight[];
  readonly highlightComments: readonly HighlightComment[];
  readonly savedViews: readonly SavedView[];
  readonly workspaceTags: readonly WorkspaceTagMeta[];
  readonly preferences: readonly PulledPreferencesEntry[];
  readonly attachments: readonly AttachmentRecord[];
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
  nextClientSeq: number;
}

export interface MigrationRemapPlan {
  readonly spaceSlugByLocalId: ReadonlyMap<string, string>;
  readonly skipSpaceIds: ReadonlySet<string>;
  readonly skipCreateDocumentIds: ReadonlySet<string>;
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

/** Re-exported type aliases used by tier builders to keep signatures concise. */
export type { AttachmentId, DocumentId, OutlineNodeId, WorkspaceId };
export type {
  CreateDocumentHighlightInput,
  CreateDocumentInput,
  CreateDocumentTemplateInput,
  CreateSavedViewInput,
  CreateSpaceInput,
  DocumentRecord,
  OutlineNode,
  PropertyFieldDefinition,
  SavedViewFilter,
  SpacePropertySchema,
  SyncMutationEnvelope,
  SyncMutationOp,
  SyncOutlineBatchOperation,
};
