import { z } from "zod";
import {
  documentIdSchema,
  projectIdSchema,
  spaceIdSchema,
  type DocumentId,
  type EntityChunkId,
  type OutlineNodeId,
  type ProjectId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import {
  documentKindSchema,
  semanticSearchModeSchema,
  type DocumentKind,
  type SemanticSearchMode,
} from "./common.ts";
import { contentTrustTierSchema, type ContentTrustTier } from "./trust.ts";
import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import type { EntityType } from "./common.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export interface SearchHit {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly entitySubtype?: string | null | undefined;
  readonly documentId: DocumentId | null;
  readonly nodeId: OutlineNodeId | null;
  readonly projectId?: ProjectId | null | undefined;
  readonly spaceId: SpaceId;
  readonly kind?: DocumentKind | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly snippet: string;
  readonly tags: readonly string[];
  readonly score: number;
  readonly updatedAt: string;
}

export const searchQueryInputSchema = z.object({
  q: z.string().trim().min(1).max(300),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  allowedTrustTiers: z.array(contentTrustTierSchema).max(5).optional(),
  cursor: z.string().trim().min(1).max(1024).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export type SearchQueryInput = z.input<typeof searchQueryInputSchema>;
export type ParsedSearchQueryInput = z.infer<typeof searchQueryInputSchema>;

export interface WorkspaceSummaryPinnedDocument {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly title: string;
}

export interface WorkspaceSummary {
  readonly spaces: readonly {
    readonly spaceId: SpaceId;
    readonly slug: string;
    readonly name: string;
    readonly activeCount: number;
  }[];
  readonly pinnedDocuments?: readonly WorkspaceSummaryPinnedDocument[] | undefined;
  readonly inboxCount: number;
  readonly openTaskCount?: number | undefined;
  readonly attentionThreadsCount: number;
  readonly runningThreadsCount: number;
  readonly failedThreadsCount: number;
  readonly waitingThreadsCount: number;
  readonly unreadDigestDocsCount: number;
  readonly failedBriefingsCount: number;
  readonly tags: readonly {
    readonly tag: string;
    readonly count: number;
  }[];
  readonly dailyActivity: readonly {
    readonly date: string;
    readonly documentId: DocumentId | null;
    readonly nodeCount: number;
    readonly openTaskCount: number;
    readonly completedTaskCount: number;
  }[];
}

export interface EntityChunkRecord {
  readonly id: EntityChunkId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly scopeRootType: EntityType;
  readonly scopeRootId: string;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly chunkIndex: number;
  readonly headingPath: string | null;
  readonly tokenCount: number;
  readonly snippet: string;
  readonly contentText: string;
  readonly contentHash: string;
  readonly trustTier: ContentTrustTier;
  readonly trashedAt: string | null;
  readonly updatedAt: string;
}

export interface ChunkEmbeddingRecord {
  readonly chunkId: EntityChunkId;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vector: readonly number[];
  readonly updatedAt: string;
}

export interface SearchIndexStatus {
  readonly provider: string;
  readonly model: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly totalEntities: number;
  readonly indexedEntities: number;
  readonly totalChunks: number;
  readonly indexedChunks: number;
  readonly pendingJobs: number;
  readonly lastIndexedAt: string | null;
  readonly reindexing: {
    readonly active: boolean;
    readonly processedEntities: number;
    readonly totalEntities: number;
    readonly processedChunks: number;
  };
}

export const semanticSearchInputSchema = z.object({
  q: z.string().trim().min(1).max(500),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  allowedTrustTiers: z.array(contentTrustTierSchema).max(5).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  mode: semanticSearchModeSchema.default("hybrid"),
});
export type SemanticSearchRequestInput = z.input<typeof semanticSearchInputSchema>;
export type SemanticSearchInput = z.infer<typeof semanticSearchInputSchema>;

export interface SemanticSearchHit {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly documentId?: DocumentId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly spaceId: SpaceId;
  readonly kind?: DocumentKind | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly snippet: string;
  readonly tags: readonly string[];
  readonly score: number;
  readonly keywordScore?: number | undefined;
  readonly semanticScore?: number | undefined;
  readonly matchSource: "hybrid" | "semantic" | "keyword";
  readonly headingPath?: string | null | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly chunkId?: EntityChunkId | null | undefined;
  readonly updatedAt: string;
}

export interface SemanticSearchResult {
  readonly hits: readonly SemanticSearchHit[];
  readonly mode: SemanticSearchMode;
  readonly provider: string;
  readonly model: string;
}

export interface RelatedDocumentHit {
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly similarity: number;
  readonly updatedAt: string;
}

export interface ReindexSearchResult {
  readonly indexedCount: number;
  readonly skippedCount: number;
  readonly provider: string;
  readonly model: string;
}

export const CONTEXTUAL_RELATED_MATCH_REASONS = /*#__PURE__*/ defineLiteralSet(["keyword", "comment", "semantic"]);
export type ContextualRelatedMatchReason = (typeof CONTEXTUAL_RELATED_MATCH_REASONS.values)[number];

export const contextualRelatedInputSchema = z.object({
  text: z.string().trim().min(10).max(8000),
  title: z.string().trim().max(300).optional(),
  excludeDocumentId: documentIdSchema.optional(),
  excludeLinkedIds: z.array(documentIdSchema).max(200).optional(),
  limit: z.number().int().min(1).max(5).default(3),
  minScore: z.number().min(0).max(1).default(0.15),
});
export type ContextualRelatedInput = z.input<typeof contextualRelatedInputSchema>;
export type ParsedContextualRelatedInput = z.infer<typeof contextualRelatedInputSchema>;

export interface ContextualRelatedHit {
  readonly documentId: DocumentId;
  readonly title: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly matchedExcerpt: string;
  readonly matchReason: ContextualRelatedMatchReason;
  readonly score: number;
  readonly updatedAt: string;
}

export interface ContextualRelatedResponse {
  readonly hits: readonly ContextualRelatedHit[];
}
