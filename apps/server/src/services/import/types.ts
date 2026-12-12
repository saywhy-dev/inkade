import type {
  DocumentId,
  DocumentKind,
  DocumentRecord,
  PropertyFieldDefinition,
  WorkspaceAttachmentManifest,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityAttachmentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  EntityTagRepo,
  OutlineRepo,
  RevisionRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { AuditService } from "../audit-service.ts";
import type { DocumentService } from "../document-service.ts";

/** Exactly the collaborators `ImportService` needs; the constructor takes this shape. */
export interface ImportServiceDeps {
  readonly documentRepo: DocumentRepo;
  readonly revisionRepo: RevisionRepo;
  readonly entityLinkRepo?: EntityLinkRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
  readonly spaceRepo: SpaceRepo;
  readonly entityPropertyRepo: EntityPropertyRepo;
  readonly documentService: DocumentService;
  readonly outlineRepo: OutlineRepo;
  readonly attachmentService: AttachmentService;
  readonly entityAttachmentRepo: EntityAttachmentRepo;
  readonly auditService: AuditService;
  readonly sseHub: SseHub;
  readonly tx: TransactionRunner;
  readonly onDocumentChanged?: (workspaceId: Principal["workspaceId"], docId: DocumentId) => void;
  readonly restoreImportedDocumentCreatedAt?:
    | ((input: {
        readonly workspaceId: Principal["workspaceId"];
        readonly documentId: DocumentId;
        readonly createdAt: string;
      }) => Promise<void> | void)
    | undefined;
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

/** A parsed document candidate, format-agnostic: everything the commit stage needs to write it. */
export interface ParsedImportDocCandidate {
  readonly sourcePath: string;
  readonly folderSegments: readonly string[];
  /** Root Space slug from an Inkade workspace export; the folder path is relative to that Space. */
  readonly workspaceRootSlug?: string | undefined;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly createdAt?: string | undefined;
  readonly markdownBody: string;
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly properties: Record<string, unknown>;
  readonly sourceUrl?: string | undefined;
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
}

/** Output of the per-format parsers; the only input the commit stage reads. */
export interface InkadeWorkspaceSpaceManifestEntry {
  readonly slugPath: string;
  readonly name: string;
  readonly slug: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly defaultKind?: DocumentKind | undefined;
}

export interface ParsedImportBundle {
  readonly docs: readonly ParsedImportDocCandidate[];
  readonly attachments: readonly ParsedImportAttachmentCandidate[];
  readonly schemas: readonly ParsedSchemaFieldPlan[];
  readonly warnings: readonly string[];
  readonly attachmentManifest: WorkspaceAttachmentManifest | null;
  readonly attachmentRestore: WorkspaceAttachmentRestoreReport | null;
}

/** A created/updated document plus the candidate it came from, reused by the rebind pass. */
export interface ImportedDocument {
  readonly doc: DocumentRecord;
  readonly candidate: ParsedImportDocCandidate;
}
