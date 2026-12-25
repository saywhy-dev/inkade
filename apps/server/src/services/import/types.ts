import type {
  DocumentId,
  DocumentKind,
  ContentTrustTier,
  DocumentRecord,
  DocumentStatus,
  EntityLinkAnchor,
  EntityLinkReanchorStatus,
  EntityLinkRelationKind,
  ImportManifestDiagnostic,
  ImportPreviewInput,
  InkadeWorkspaceSpaceManifestEntry,
  OpenEntityType,
  PdfAnnotation,
  PdfExtractedPage,
  ProjectStatus,
  PropertyFieldDefinition,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  TaskPriority,
  TaskRecurrenceMode,
  TaskRecurrenceRule,
  TaskScheduleSlot,
  TaskSourceKind,
  WorkspaceAttachmentManifest,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { AuditService } from "../audit-service.ts";
import type { ComputeJobRunner } from "../compute/compute-job-runner.ts";
import type { DocumentService } from "../document-service.ts";

/**
 * Server-internal import input extending the public HTTP JSON contract with direct binary delivery
 * (`payloadBytes` or a `0600` `payloadFilePath` owned by the caller) to avoid Base64 round-trips.
 */
export type InternalImportPreviewInput = Omit<
  ImportPreviewInput,
  "payloadBase64" | "payloadText"
> & {
  readonly payloadBase64?: string | undefined;
  readonly payloadText?: string | undefined;
  readonly payloadBytes?: Uint8Array | undefined;
  readonly payloadFilePath?: string | undefined;
};

export type InternalImportCommitInput = InternalImportPreviewInput;

/** Exactly the collaborators `ImportService` needs; the constructor takes this shape. */
export interface ImportServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly documentService: DocumentService;
  readonly attachmentService: AttachmentService;
  readonly auditService: AuditService;
  readonly sseHub: SseHub;
  /**
   * The workspace's shared command pipeline. Hosts pass `services.commandPipeline`; when absent the
   * import service builds one over the same kernel/sse/audit collaborators.
   */
  readonly commandPipeline?: CommandPipeline | undefined;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly onDocumentChanged?: (workspaceId: Principal["workspaceId"], docId: DocumentId) => void;
}

/** Where an imported attachment ended up, so Markdown/embeds can be pointed at it. */
export interface AttachmentDownload {
  readonly url: string;
  readonly filename: string;
}

/** One file of an import payload, already unzipped (or synthesized from a single text payload). */
export interface ZipEntryFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface OutlineNodeTimestamp {
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A parsed document candidate, format-agnostic: everything the commit stage needs to write it. */
export interface ParsedImportDocCandidate {
  readonly sourcePath: string;
  readonly folderSegments: readonly string[];
  /** Root Space slug from an Inkade workspace export; the folder path is relative to that Space. */
  readonly workspaceRootSlug?: string | undefined;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly icon?: string | undefined;
  readonly docStatus?: DocumentStatus | undefined;
  readonly slug?: string | undefined;
  readonly dailyDate?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  /** Original exported outline node ids in materialization order, for attachment rebinding. */
  readonly outlineNodeIds?: readonly string[] | undefined;
  /** Original exported outline node timestamps keyed by original node id. */
  readonly outlineNodeTimestamps?:
    | Readonly<Record<string, OutlineNodeTimestamp>>
    | undefined;
  readonly markdownBody: string;
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly properties: Record<string, unknown>;
  readonly sourceUrl?: string | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly sourceMeta?: Record<string, unknown> | undefined;
  readonly contentFingerprint: string;
  readonly rawWikilinksCount: number;
  readonly localAttachmentRefs: readonly string[];
  readonly relativeAttachmentRefs?: readonly string[] | undefined;
  readonly notionLinkTargets?:
    | readonly {
        readonly rawHref: string;
        readonly strippedTitle: string;
      }[]
    | undefined;
  readonly docxMediaRewrites?:
    | readonly {
        readonly placeholderUrl: string;
        readonly attachmentKey: string;
      }[]
    | undefined;
}

export interface ParsedImportAttachmentCandidate {
  readonly sourcePath: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  /** Original attachment id from an Inkade export inventory; used to restore entity bindings. */
  readonly sourceAttachmentId?: string | undefined;
  readonly expectedSha256?: string | undefined;
  readonly expectedByteSize?: number | undefined;
}

export interface ParsedSchemaFieldPlan {
  readonly folderPath: string;
  readonly fields: readonly PropertyFieldDefinition[];
  /** Exported Inkade document schemas carry their original scope explicitly. */
  readonly scopeType?:
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space
    | undefined;
  /** Full slug path ("research/sub") for an exported space-scoped document schema. */
  readonly spaceSlugPath?: string | undefined;
}

export type { InkadeWorkspaceSpaceManifestEntry };

export interface ParsedDocumentAssetMetadata {
  readonly attachmentId: string;
  readonly documentPath: string;
  readonly assetKind: string;
  readonly pageCount: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly extractedPages: readonly PdfExtractedPage[];
}

export interface ParsedImportProjectCandidate {
  readonly sourceId: string;
  readonly sourceSpaceId: string | null;
  readonly name: string;
  readonly summary: string;
  readonly status: ProjectStatus;
  readonly archived: boolean;
  readonly archivedAt?: string | undefined;
  readonly leadId?: string | undefined;
  readonly descriptionDocId?: string | undefined;
  readonly guidanceDocId?: string | undefined;
  readonly slug?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly startDate?: string | undefined;
  readonly targetDate?: string | undefined;
  readonly properties?: Record<string, unknown> | undefined;
  readonly sortOrder: number;
}

export interface ParsedImportTaskCandidate {
  readonly sourceId: string;
  readonly sourceSpaceId: string | null;
  readonly sourceProjectId: string | null;
  readonly sourceParentTaskId: string | null;
  readonly title: string;
  readonly descriptionMarkdown: string;
  readonly statusId: string | null;
  readonly priority?: TaskPriority | undefined;
  readonly orderKey?: string | undefined;
  readonly estimate?: number | undefined;
  readonly timezone?: string | undefined;
  readonly scheduledDate?: string | undefined;
  readonly scheduledEndDate?: string | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly scheduledStartMin?: number | undefined;
  readonly durationMin?: number | undefined;
  readonly dueDate?: string | undefined;
  readonly dueTimeMin?: number | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | undefined;
  readonly recurrenceMode?: TaskRecurrenceMode | undefined;
  readonly properties?: Record<string, unknown> | undefined;
  readonly tags: readonly string[];
  readonly trustTier?: ContentTrustTier | undefined;
  readonly sourceKind?: TaskSourceKind | undefined;
  readonly assigneeId?: string | undefined;
  readonly milestoneId?: string | undefined;
  readonly reporterId?: string | undefined;
  readonly completedAt: string | null;
  readonly canceledAt: string | null;
  readonly trashedAt: string | null;
}

export interface ParsedImportTasksBundle {
  readonly projects: readonly ParsedImportProjectCandidate[];
  readonly tasks: readonly ParsedImportTaskCandidate[];
}

export interface ParsedImportRelationCandidate {
  readonly sourceId: string;
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: string | null;
  readonly dstType: OpenEntityType;
  readonly dstId: string | null;
  readonly dstSpaceId: string | null;
  readonly dstUnresolvedKey: string | null;
  readonly relationKind: EntityLinkRelationKind;
  readonly reanchorStatus?: EntityLinkReanchorStatus | undefined;
  readonly anchor?: EntityLinkAnchor | undefined;
}

export interface ParsedImportBundle {
  readonly docs: readonly ParsedImportDocCandidate[];
  readonly attachments: readonly ParsedImportAttachmentCandidate[];
  readonly schemas: readonly ParsedSchemaFieldPlan[];
  readonly warnings: readonly string[];
  readonly attachmentManifest: WorkspaceAttachmentManifest | null;
  readonly attachmentRestore: WorkspaceAttachmentRestoreReport | null;
  readonly manifestDiagnostics?: readonly ImportManifestDiagnostic[] | undefined;
  /** Optional Inkade `_inkade/spaces.json` manifest so custom space ids round-trip. */
  readonly spaceManifest?: readonly InkadeWorkspaceSpaceManifestEntry[] | undefined;
  /** Optional PDF/audio DocumentAsset metadata sidecar. */
  readonly documentAssetMetadata?: readonly ParsedDocumentAssetMetadata[] | undefined;
  /** Optional Inkade `_inkade/tasks.json` manifest emitted by local-vault backups. */
  readonly tasksBundle?: ParsedImportTasksBundle | undefined;
  /** Optional Inkade `_inkade/relations.json` manifest emitted by local-vault backups. */
  readonly relationsBundle?: readonly ParsedImportRelationCandidate[] | undefined;
  /** Optional `sourceDocumentId -> archivePath` mapping from `_inkade/relations.json`. */
  readonly documentPathBySourceId?: Readonly<Record<string, string>> | undefined;
}

/** A created/updated document plus the candidate it came from, reused by the rebind pass. */
export interface ImportedDocument {
  readonly doc: DocumentRecord;
  readonly candidate: ParsedImportDocCandidate;
}
