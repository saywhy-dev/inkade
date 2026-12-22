import { z } from "zod";
import {
  CAPTURE_CLIENT_MAX_LENGTH,
  CAPTURE_SOURCES,
  isSafeCaptureOriginUrl,
  isValidCaptureClient,
} from "../contracts/capture-source-pure.ts";
import {
  documentIdSchema,
  entityCommentIdSchema,
  outlineNodeIdSchema,
  spaceIdSchema,
  threadBindingIdSchema,
  type ApiTokenId,
  type AuditBatchId,
  type AuditLogId,
  type DocumentId,
  type EntityCommentId,
  type OutlineNodeId,
  type RevisionId,
  type SpaceId,
  type UserId,
  type WorkspaceId,
} from "../ids.ts";
import { normalizeDocumentSlug } from "../markdown/ast.ts";
import { isSafeExternalUrl } from "../url.ts";
import {
  dailyDateSchema,
  documentKindSchema,
  isoTimestampSchema,
  sectionPatchModeSchema,
  type ActorType,
  type DocumentKind,
  type DocumentVisibility,
  type ExecutionMode,
} from "./common.ts";
import type { EntityLinkRelationKind } from "./entity-link.ts";
import type { ContentTrustTier } from "./trust.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const DOCUMENT_STATUSES = /*#__PURE__*/ defineLiteralSet(["draft", "active", "evergreen", "archived"]);
export type DocumentStatus = (typeof DOCUMENT_STATUSES.values)[number];
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES.values);

export const documentIconSchema = z.string().trim().min(1).max(32);

export interface DocumentTriageState {
  readonly archived: boolean;
  readonly snoozedUntil: string | null;
  readonly markedUnread: boolean;
  readonly noteMarkdown: string | null;
}

export const documentTriagePatchSchema = z.object({
  archived: z.boolean().optional(),
  snoozedUntil: isoTimestampSchema.nullable().optional(),
  markedUnread: z.boolean().optional(),
  noteMarkdown: z.string().max(10_000).nullable().optional(),
});
export type DocumentTriagePatch = z.infer<typeof documentTriagePatchSchema>;

export interface DocumentSummaryBase {
  readonly id: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly visibility: DocumentVisibility;
  readonly trustTier: ContentTrustTier;
  readonly ownerAttestedAt: string | null;
  readonly ownerAttestedBy: UserId | null;
  readonly ownerAttestedHash: string | null;
  readonly triage: DocumentTriageState | null;
  readonly title: string;
  readonly icon: string | null;
  readonly docStatus: DocumentStatus | null;
  readonly slug: string;
  readonly dailyDate: string | null;
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly sourceUrl: string | null;
  readonly sourceMeta: Record<string, unknown> | null;
  readonly properties: Record<string, unknown> | null;
  readonly readingMinutes?: number | undefined;
  readonly version: number;
  readonly pinned: boolean;
  readonly unreadAgentUpdate: boolean;
  readonly lastEditedByType: ActorType;
  readonly trashedAt: string | null;
  readonly trashGeneration: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OutlineDocumentSummary extends DocumentSummaryBase {
  readonly kind: "outline";
}

export interface ArticleDocumentSummary extends DocumentSummaryBase {
  readonly kind: "article";
}

export interface ClipDocumentSummary extends DocumentSummaryBase {
  readonly kind: "clip";
}

export type DocumentSummary =
  | OutlineDocumentSummary
  | ArticleDocumentSummary
  | ClipDocumentSummary;

export interface PaginatedDocumentListResponse {
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface DocumentBase extends DocumentSummaryBase {
  readonly contentMarkdown: string;
  readonly contentText: string;
}

export interface OutlineDocument extends DocumentBase {
  readonly kind: "outline";
}

export interface ArticleDocument extends DocumentBase {
  readonly kind: "article";
}

export interface ClipDocument extends DocumentBase {
  readonly kind: "clip";
}

export type Document = OutlineDocument | ArticleDocument | ClipDocument;
export type DocumentRecord = Document;

export interface DocumentRevision {
  readonly id: RevisionId;
  readonly documentId: DocumentId;
  readonly version: number;
  readonly contentMarkdown: string;
  readonly changeSummary: string | null;
  readonly actorType: ActorType;
  readonly actorId: UserId | ApiTokenId | null;
  readonly createdAt: string;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly reversedByAuditId?: AuditLogId | null | undefined;
}

export interface DocumentRevisionSummary extends Omit<DocumentRevision, "contentMarkdown"> {
  readonly contentChars: number;
}

export interface PaginatedDocumentRevisionsResponse {
  readonly revisions: readonly DocumentRevisionSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface DocumentDisplayTitleInput {
  readonly title?: string | null | undefined;
  readonly excerpt?: string | null | undefined;
  readonly contentText?: string | null | undefined;
}

export const diffPreviewSchema = z.object({
  oldSnippet: z.string(),
  newSnippet: z.string(),
});
export type DiffPreview = z.infer<typeof diffPreviewSchema>;

export interface TocEntry {
  readonly depth: number;
  readonly text: string;
  readonly slug: string;
  readonly path: readonly string[];
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface ExtractedWikilink {
  readonly raw: string;
  readonly targetSlugOrTitle: string;
  readonly anchorText: string | null;
  readonly alias: string | null;
  readonly contextSnippet: string;
}

export interface RevisionDiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

export interface RevisionDiffResult {
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: readonly RevisionDiffHunk[];
  readonly unifiedPatch: string;
}

export const VIEWER_CONTEXT_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["reader", "editor", "outline", "diff"]);
export type ViewerContextViewMode = (typeof VIEWER_CONTEXT_VIEW_MODES.values)[number];
export const viewerContextViewModeSchema = z.enum(VIEWER_CONTEXT_VIEW_MODES.values);

export interface ViewerContextSnapshot {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId | null;
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly viewMode: ViewerContextViewMode;
  readonly headingSlug: string | null;
  readonly activeNodeId: OutlineNodeId | null;
  readonly selectedQuote: string | null;
  readonly selectedCommentId: EntityCommentId | null;
  readonly updatedAt: string;
}

export type GetViewerContextResult =
  | {
      readonly visible: true;
      readonly context: ViewerContextSnapshot;
    }
  | {
      readonly visible: false;
      readonly reason: "out_of_scope" | "unavailable";
    };

export interface UnlinkedMentionItem {
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly nodeId: OutlineNodeId | null;
  readonly snippet: string;
  readonly matchCount: number;
}

export interface DocumentGraphNode {
  readonly id: DocumentId;
  readonly title: string;
  readonly slug: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly tags: readonly string[];
  readonly depth: number;
}

export const DOCUMENT_GRAPH_EDGE_KINDS = /*#__PURE__*/ defineLiteralSet(["link", "semantic"]);
export type DocumentGraphEdgeKind = (typeof DOCUMENT_GRAPH_EDGE_KINDS.values)[number];

export const DOCUMENT_GRAPH_EDGE_DIRECTIONS = /*#__PURE__*/ defineLiteralSet(["out", "in"]);
export type DocumentGraphEdgeDirection = (typeof DOCUMENT_GRAPH_EDGE_DIRECTIONS.values)[number];

export interface DocumentGraphEdgeBase {
  readonly id: string;
  readonly sourceDocumentId: DocumentId;
  readonly targetDocumentId: DocumentId;
  readonly anchorText: string | null;
  readonly direction: DocumentGraphEdgeDirection;
}

export interface DocumentGraphLinkEdge extends DocumentGraphEdgeBase {
  readonly kind: "link";
  readonly relationKind: EntityLinkRelationKind | null;
  readonly evidenceQuote: string | null;
}

export interface DocumentGraphSemanticEdge extends DocumentGraphEdgeBase {
  readonly kind: "semantic";
  readonly relationKind: null;
  readonly evidenceQuote: null;
  readonly weight: number;
}

export type DocumentGraphEdge = DocumentGraphLinkEdge | DocumentGraphSemanticEdge;

export interface DocumentGraph {
  readonly centerDocumentId: DocumentId;
  readonly nodes: readonly DocumentGraphNode[];
  readonly edges: readonly DocumentGraphEdge[];
}

const safeSourceUrlSchema = z.string().url().refine(isSafeExternalUrl, {
  message: "sourceUrl must use http:// or https://",
});

import {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
} from "../sync/budgets.ts";

export {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
};

/**
 * Validates and canonicalizes an explicit document slug without falling back to "untitled".
 */
export const documentSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .transform((raw, ctx) => {
    const normalized = normalizeDocumentSlug(raw);
    if (normalized === null || normalized.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "Document slug must contain at least one URL-safe character",
      });
      return z.NEVER;
    }
    return normalized;
  })
  .pipe(
    z
      .string()
      .min(1, "Document slug must contain at least one URL-safe character")
      .max(160),
  );

export const createDocumentInputSchema = z.object({
  spaceId: spaceIdSchema,
  kind: documentKindSchema,
  title: z.string().trim().max(300).default(""),
  icon: documentIconSchema.nullable().optional(),
  docStatus: documentStatusSchema.nullable().optional(),
  slug: documentSlugSchema.optional(),
  dailyDate: dailyDateSchema.nullable().optional(),
  contentMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).default(""),
  tags: z.array(z.string().trim().min(1)).default([]),
  sourceUrl: safeSourceUrlSchema.optional(),
  sourceMeta: z.record(z.string(), z.unknown()).nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  pinned: z.boolean().default(false),
});
export type CreateDocumentInput = z.input<typeof createDocumentInputSchema>;
export type ParsedCreateDocumentInput = z.infer<typeof createDocumentInputSchema>;

export const updateDocumentInputSchema = z.object({
  spaceId: spaceIdSchema.optional(),
  title: z.string().trim().max(300).optional(),
  icon: documentIconSchema.nullable().optional(),
  docStatus: documentStatusSchema.nullable().optional(),
  slug: documentSlugSchema.optional(),
  contentMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  sourceUrl: safeSourceUrlSchema.nullable().optional(),
  sourceMeta: z.record(z.string(), z.unknown()).nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  triage: documentTriagePatchSchema.optional(),
  pinned: z.boolean().optional(),
  unreadAgentUpdate: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
  changeSummary: z.string().trim().max(500).nullable().optional(),
  syncBacklinks: z.boolean().optional(),
});
export type UpdateDocumentInput = z.infer<typeof updateDocumentInputSchema>;

/** Hard single-request cap for `POST /api/v1/documents/batch-triage`. */
export const BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS = 100;

export const batchTriageDocumentsInputSchema = z
  .object({
    documentIds: z
      .array(documentIdSchema)
      .min(1)
      .max(BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS),
    expectedVersions: z.record(documentIdSchema, z.number().int().positive()).optional(),
    spaceId: spaceIdSchema.optional(),
    triage: documentTriagePatchSchema.optional(),
  })
  .superRefine((val, ctx) => {
    const hasTriageField =
      val.triage !== undefined &&
      (val.triage.archived !== undefined ||
        val.triage.snoozedUntil !== undefined ||
        val.triage.markedUnread !== undefined ||
        val.triage.noteMarkdown !== undefined);
    if (val.spaceId === undefined && !hasTriageField) {
      ctx.addIssue({
        code: "custom",
        path: ["triage"],
        message: "At least one triage field or target spaceId must be provided",
      });
    }
  });
export type BatchTriageDocumentsInput = z.input<typeof batchTriageDocumentsInputSchema>;
export type ParsedBatchTriageDocumentsInput = z.infer<typeof batchTriageDocumentsInputSchema>;

export interface BatchTriageDocumentsResponse {
  readonly documents: readonly DocumentRecord[];
  readonly updatedCount: number;
}

export const scaffoldSectionInputSchema = z.object({
  heading: z.string().trim().min(1).max(300),
  level: z.number().int().min(1).max(6).optional(),
  pendingId: z.string().trim().min(1).max(120).optional(),
  pendingLabel: z.string().trim().min(1).max(500).optional(),
  initialMarkdown: z.string().optional(),
});
export type ScaffoldSectionInput = z.input<typeof scaffoldSectionInputSchema>;

export const scaffoldDocumentInputSchema = z.object({
  spaceId: spaceIdSchema,
  title: z.string().trim().min(1).max(300),
  slug: documentSlugSchema.optional(),
  introMarkdown: z.string().optional(),
  tags: z.array(z.string().trim().min(1)).default([]),
  bindingId: threadBindingIdSchema.optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  pinned: z.boolean().default(false),
  sections: z.array(scaffoldSectionInputSchema).min(1).max(50),
});
export type ScaffoldDocumentInput = z.input<typeof scaffoldDocumentInputSchema>;
export type ParsedScaffoldDocumentInput = z.infer<typeof scaffoldDocumentInputSchema>;

export const patchDocumentSectionInputSchema = z
  .object({
    headingPath: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    targetPendingId: z.string().trim().min(1).max(120).optional(),
    mode: sectionPatchModeSchema.default("replace"),
    markdown: z.string(),
    createIfMissing: z.boolean().default(false),
    expectedVersion: z.number().int().positive().optional(),
    changeSummary: z.string().trim().max(500).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.targetPendingId && !val.headingPath) {
      ctx.addIssue({
        code: "custom",
        path: ["headingPath"],
        message: "Either targetPendingId or headingPath must be provided",
      });
    }
  });
export type PatchDocumentSectionInput = z.input<typeof patchDocumentSectionInputSchema>;
export type ParsedPatchDocumentSectionInput = z.infer<typeof patchDocumentSectionInputSchema>;

export const ingestClipUrlInputSchema = z
  .object({
    url: z.string().url(),
    spaceId: spaceIdSchema.optional(),
    tags: z.array(z.string().trim().min(1)).default([]),
    title: z.string().trim().min(1).max(300).optional(),
    mirrorImages: z.boolean().default(true),
    saveHtmlSnapshot: z.boolean().default(true),
    captureSource: z.enum(CAPTURE_SOURCES.values).optional(),
    captureOriginUrl: z
      .string()
      .trim()
      .min(1)
      .refine(isSafeCaptureOriginUrl, {
        message: "captureOriginUrl must use http:// or https://",
      })
      .optional(),
    captureClient: z
      .string()
      .trim()
      .min(1)
      .max(CAPTURE_CLIENT_MAX_LENGTH)
      .refine(isValidCaptureClient, {
        message: "captureClient must not contain control characters",
      })
      .optional(),
  })
  .superRefine((val, ctx) => {
    if ((val.captureOriginUrl !== undefined || val.captureClient !== undefined) && !val.captureSource) {
      ctx.addIssue({
        code: "custom",
        path: ["captureSource"],
        message: "captureSource is required when captureOriginUrl or captureClient is specified",
      });
    }
  });
export type IngestClipUrlInput = z.input<typeof ingestClipUrlInputSchema>;
export type ParsedIngestClipUrlInput = z.infer<typeof ingestClipUrlInputSchema>;

export const updateViewerContextInputSchema = z.object({
  documentId: documentIdSchema.nullable(),
  viewMode: viewerContextViewModeSchema.default("reader"),
  headingSlug: z.string().trim().min(1).max(300).nullable().optional(),
  activeNodeId: outlineNodeIdSchema.nullable().optional(),
  selectedQuote: z.string().trim().min(1).max(2000).nullable().optional(),
  selectedCommentId: entityCommentIdSchema.nullable().optional(),
});
export type UpdateViewerContextInput = z.input<typeof updateViewerContextInputSchema>;
export type ParsedUpdateViewerContextInput = z.infer<typeof updateViewerContextInputSchema>;
