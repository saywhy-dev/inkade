import type {
  DocumentId,
  DocumentKind,
  DocumentRecord,
  DocumentStatus,
  ImportManifestDiagnostic,
  PdfAnnotation,
  PdfExtractedPage,
  PropertyFieldDefinition,
  WorkspaceAttachmentManifest,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { AuditService } from "../audit-service.ts";
import type { DocumentService } from "../document-service.ts";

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
  /** Exported Inkade document schemas carry their original scope explicitly. */
  readonly scopeType?: "workspace" | "space" | undefined;
  /** Full slug path ("research/sub") for an exported space-scoped document schema. */
  readonly spaceSlugPath?: string | undefined;
}

/** Output of the per-format parsers; the only input the commit stage reads. */
export interface InkadeWorkspaceSpaceManifestEntry {
  readonly id?: string | undefined;
  readonly slugPath: string;
  readonly name: string;
  readonly slug: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly defaultKind?: DocumentKind | undefined;
}

export interface ParsedDocumentAssetMetadata {
  readonly attachmentId: string;
  readonly documentPath: string;
  readonly assetKind: string;
  readonly pageCount: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly extractedPages: readonly PdfExtractedPage[];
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
}

/** A created/updated document plus the candidate it came from, reused by the rebind pass. */
export interface ImportedDocument {
  readonly doc: DocumentRecord;
  readonly candidate: ParsedImportDocCandidate;
}
