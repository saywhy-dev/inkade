import {
  extractToc,
  type AdeThreadBinding,
  type ArtifactHtmlValidationResult,
  type AuditLogRecord,
  type ContextPack,
  type DocumentArtifact,
  type DocumentArtifactSummary,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentSummary,
  type DocumentTemplate,
  type GetViewerContextResult,
  type HighlightComment,
  type HighlightCommentThread,
  type McpResponseFormat,
  type OutlineNode,
  type PropertySchemaValidationResult,
  type RenderedContextPack,
  type RevisionDiffResult,
  type Space,
  type SpaceId,
  type SpacePropertySchema,
  type WakeEnvelope,
  type WorkspaceHighlightItem,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { AttachmentUploadSpec } from "../services/attachment-service.ts";
import type { WhoAmIScopeResult } from "../services/token-service.ts";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";

const CONCISE_EXCERPT_MAX_CHARS = 240;

export type McpFieldProjectionPolicy = "concise" | "detailed" | `omitted:${string}`;

export type PolicyFieldFilter<T> = (
  value: unknown,
  entity: T,
  format: McpResponseFormat,
) => boolean;

export type PolicyFieldTransform<T> = (
  value: unknown,
  entity: T,
  format: McpResponseFormat,
) => unknown;

export interface ProjectEntityOptions<T extends object> {
  readonly shouldInclude?: Partial<Record<keyof T & string, PolicyFieldFilter<T>>> | undefined;
  readonly transform?: Partial<Record<keyof T & string, PolicyFieldTransform<T>>> | undefined;
  readonly extras?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Runtime policy-driven entity projection engine.
 * Reads `*_MCP_FIELD_POLICY` at runtime so field visibility changes take effect immediately
 * without parallel manual `if (format === "detailed")` branching.
 */
export function projectEntityByPolicy<T extends object>(
  entity: T,
  policy: Readonly<Record<keyof T & string, McpFieldProjectionPolicy>>,
  format: McpResponseFormat = "concise",
  options?: ProjectEntityOptions<T>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const record = entity as Readonly<Record<string, unknown>>;
  const entries = Object.entries(policy) as Array<[keyof T & string, McpFieldProjectionPolicy]>;

  for (const [key, rule] of entries) {
    if (rule.startsWith("omitted:")) continue;
    if (rule === "detailed" && format !== "detailed") continue;

    const rawValue = record[key];
    const filterFn = options?.shouldInclude?.[key];
    if (filterFn) {
      if (!filterFn(rawValue, entity, format)) continue;
    } else if (rawValue === undefined) {
      continue;
    }

    const transformFn = options?.transform?.[key];
    out[key] = transformFn ? transformFn(rawValue, entity, format) : rawValue;
  }

  if (options?.extras) {
    for (const [key, value] of Object.entries(options.extras)) {
      if (value !== undefined) {
        out[key] = value;
      }
    }
  }
  return out;
}

const isNonNull = (value: unknown): boolean => value !== null && value !== undefined;
const isTruthy = (value: unknown): boolean => Boolean(value);
const isNonEmptyRecord = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0;
const isNonEmptyArray = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/**
 * Compile-time exhaustiveness policies for every core entity projected to MCP.
 * Adding ANY field (even optional) to a core domain entity in `@inkade/core`
 * immediately fails `bun run typecheck` here until explicitly classified as
 * `"concise"`, `"detailed"`, or `"omitted:<reason>"`.
 */
export const SPACE_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  parentId: "concise",
  slug: "concise",
  name: "concise",
  icon: "concise",
  color: "concise",
  defaultKind: "concise",
  sortOrder: "concise",
  archivedAt: "concise",
  createdAt: "detailed",
  updatedAt: "detailed",
} satisfies Record<keyof Space, McpFieldProjectionPolicy>;

export const DOCUMENT_SUMMARY_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  kind: "concise",
  visibility: "omitted:system_docs_filtered_before_mcp",
  trustTier: "detailed",
  triage: "omitted:available_on_get_document_detailed",
  title: "concise",
  slug: "concise",
  icon: "detailed",
  docStatus: "detailed",
  dailyDate: "concise",
  excerpt: "concise",
  tags: "concise",
  sourceUrl: "detailed",
  sourceMeta: "omitted:available_on_get_document_detailed",
  properties: "concise",
  version: "concise",
  pinned: "concise",
  unreadAgentUpdate: "detailed",
  lastEditedByType: "detailed",
  trashedAt: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof DocumentSummary, McpFieldProjectionPolicy>;

export const DOCUMENT_READ_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  kind: "concise",
  visibility: "omitted:system_docs_filtered_before_mcp",
  trustTier: "omitted:emitted_on_top_level_envelope",
  triage: "detailed",
  title: "concise",
  slug: "concise",
  icon: "detailed",
  docStatus: "detailed",
  dailyDate: "concise",
  excerpt: "detailed",
  tags: "concise",
  sourceUrl: "concise",
  sourceMeta: "detailed",
  properties: "concise",
  version: "concise",
  pinned: "concise",
  unreadAgentUpdate: "detailed",
  lastEditedByType: "detailed",
  trashedAt: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
  contentMarkdown: "concise",
  contentText: "omitted:duplicate_plain_text_of_contentMarkdown",
} satisfies Record<keyof DocumentRecord, McpFieldProjectionPolicy>;

export const OUTLINE_NODE_MCP_FIELD_POLICY = {
  id: "concise",
  documentId: "concise",
  parentNodeId: "concise",
  orderKey: "concise",
  contentMarkdown: "concise",
  contentText: "omitted:duplicate_plain_text_of_contentMarkdown",
  noteMarkdown: "concise",
  noteText: "omitted:duplicate_plain_text_of_noteMarkdown",
  checked: "concise",
  collapsed: "concise",
  authorType: "detailed",
  authorId: "detailed",
  sourceBindingId: "concise",
  sourceDocId: "concise",
  sourceHighlightId: "concise",
  mirrorOfNodeId: "omitted:internal_mirror_pointer",
  mirrorCount: "omitted:ui_badge_counter",
  rolledOverToDocId: "omitted:historical_rollover_pointer",
  priority: "concise",
  scheduledDate: "concise",
  scheduledSlot: "detailed",
  scheduledStartMin: "concise",
  dueDate: "concise",
  durationMin: "concise",
  recurrenceRule: "concise",
  completedAt: "omitted:derived_from_checked_and_updatedAt",
  spawnedNextNodeId: "omitted:returned_directly_on_mutation_receipt",
  createdAt: "detailed",
  updatedAt: "detailed",
  deletedAt: "omitted:deleted_nodes_filtered_before_mcp",
} satisfies Record<keyof OutlineNode, McpFieldProjectionPolicy>;

export const WORKSPACE_TASK_ITEM_MCP_FIELD_POLICY = {
  taskId: "omitted:projected_as_id",
  sourceEngine: "concise",
  blockKey: "omitted:internal_markdown_block_key",
  lineIndex: "omitted:internal_markdown_line_index",
  node: "detailed",
  document: "omitted:flattened_to_documentId_documentTitle_spaceId_documentKind_tags",
  bindings: "detailed",
  subtasks: "omitted:summarized_as_subtaskTotal_subtaskCompleted",
} satisfies Record<keyof WorkspaceTaskItem, McpFieldProjectionPolicy>;

export const TASK_FLATTENED_MCP_FIELD_POLICY = {
  id: "concise",
  documentId: "concise",
  documentTitle: "concise",
  spaceId: "concise",
  title: "concise",
  checked: "concise",
  priority: "concise",
  scheduledDate: "concise",
  scheduledStartMin: "concise",
  dueDate: "concise",
  durationMin: "concise",
  recurrenceRule: "concise",
  noteMarkdown: "concise",
  bindingIds: "concise",
  documentKind: "detailed",
  tags: "detailed",
  subtaskTotal: "detailed",
  subtaskCompleted: "detailed",
} satisfies Record<string, McpFieldProjectionPolicy>;

export const DOCUMENT_HIGHLIGHT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  documentId: "concise",
  anchorKind: "concise",
  quote: "concise",
  prefixContext: "detailed",
  suffixContext: "detailed",
  color: "concise",
  noteMarkdown: "concise",
  bindingId: "concise",
  status: "concise",
  anchorStatus: "concise",
  resolvedAt: "concise",
  resolvedByType: "detailed",
  commentCount: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof DocumentHighlight, McpFieldProjectionPolicy>;

export const THREAD_BINDING_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  documentId: "concise",
  documentTitle: "omitted:available_from_document_lookup",
  nodeId: "concise",
  selectionAnchor: "detailed",
  adeKind: "concise",
  externalWorkspaceId: "detailed",
  externalThreadId: "concise",
  deepLink: "detailed",
  title: "concise",
  status: "concise",
  lastSummary: "concise",
  unreadResult: "concise",
  lastSyncedAt: "concise",
  createdAt: "detailed",
  runningSince: "omitted:ui_elapsed_timer_hint",
  parentBindingId: "detailed",
  progressSteps: "concise",
  pendingApproval: "concise",
  steeringQueue: "concise",
} satisfies Record<keyof AdeThreadBinding, McpFieldProjectionPolicy>;

export const DOCUMENT_ARTIFACT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  documentId: "concise",
  title: "concise",
  htmlSource: "omitted:large_html_payload_not_echoed_in_receipts",
  capabilities: "concise",
  sources: "omitted:summarized_as_sourcesCount",
  fallbackMarkdown: "omitted:large_markdown_fallback_not_echoed_in_receipts",
  heightPx: "concise",
  sha256: "concise",
  version: "concise",
  createdAt: "omitted:compact_receipt_uses_updatedAt",
  updatedAt: "concise",
  deletedAt: "omitted:deleted_artifacts_not_returned",
} satisfies Record<keyof DocumentArtifact, McpFieldProjectionPolicy>;

/**
 * Emits compact JSON text (zero pretty-print whitespace overhead) paired with
 * MCP 2025/2026 `structuredContent` for typed runtime validation and programmatic consumers.
 */
export function mcpSuccess<T extends Record<string, unknown>>(structured: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

export function projectSpaceForMcp(
  space: Space,
  pathById: ReadonlyMap<SpaceId, string>,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(space, SPACE_MCP_FIELD_POLICY, format, {
    extras: {
      path: pathById.get(space.id) ?? space.slug,
    },
  });
}

/**
 * Compact confirmation receipt for mutating document operations — strips `contentText`
 * and `workspaceId`, and omits `contentMarkdown` unless explicitly requested (`returnContent: true`).
 */
export function projectDocumentReceiptForMcp(
  doc: Pick<
    DocumentRecord,
    | "id"
    | "spaceId"
    | "kind"
    | "title"
    | "slug"
    | "version"
    | "tags"
    | "pinned"
    | "dailyDate"
    | "sourceUrl"
    | "properties"
    | "trashedAt"
    | "updatedAt"
  > &
    Partial<Pick<DocumentRecord, "icon" | "docStatus">> & {
      readonly contentMarkdown?: string | undefined;
    },
  options?: { readonly returnContent?: boolean | undefined },
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    title: doc.title,
    slug: doc.slug,
    version: doc.version,
    tags: doc.tags,
    pinned: doc.pinned,
    updatedAt: doc.updatedAt,
    uri: `inkade://doc/${doc.id}`,
  };
  if (doc.icon !== null && doc.icon !== undefined) out.icon = doc.icon;
  if (doc.docStatus !== null && doc.docStatus !== undefined) out.docStatus = doc.docStatus;
  if (doc.dailyDate !== null) out.dailyDate = doc.dailyDate;
  if (doc.sourceUrl) out.sourceUrl = doc.sourceUrl;
  if (doc.properties && Object.keys(doc.properties).length > 0) out.properties = doc.properties;
  if (doc.trashedAt !== null) out.trashedAt = doc.trashedAt;
  if (options?.returnContent && doc.contentMarkdown !== undefined) {
    out.contentMarkdown = doc.contentMarkdown;
  }
  return out;
}

export function projectDocumentSummaryForMcp(
  doc: DocumentSummary,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(doc, DOCUMENT_SUMMARY_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      icon: isNonNull,
      docStatus: isNonNull,
      dailyDate: isNonNull,
      properties: isNonEmptyRecord,
      trashedAt: isNonNull,
      sourceUrl: isTruthy,
      trustTier: isTruthy,
    },
    transform: {
      excerpt: (raw, _entity, activeFormat) => {
        const excerpt = typeof raw === "string" ? raw : "";
        return activeFormat === "concise" && excerpt.length > CONCISE_EXCERPT_MAX_CHARS
          ? `${excerpt.slice(0, CONCISE_EXCERPT_MAX_CHARS - 1).trimEnd()}…`
          : excerpt;
      },
    },
    extras: {
      uri: `inkade://doc/${doc.id}`,
    },
  });
}

/**
 * Projects a full `DocumentRecord` for `get_document`:
 * - Always strips duplicated `contentText` and internal `workspaceId`.
 * - Extracts Markdown heading TOC (`headings`) for article/clip docs.
 * - Enforces `maxChars` truncation with an actionable recovery hint when oversized.
 */
export function projectDocumentReadForMcp(
  doc: DocumentRecord,
  options: {
    readonly format: McpResponseFormat;
    readonly maxChars: number;
  },
): Record<string, unknown> {
  const rawBody = doc.contentMarkdown;
  const totalChars = rawBody.length;
  const truncated = totalChars > options.maxChars;
  const returnedBody = truncated ? rawBody.slice(0, options.maxChars) : rawBody;
  const headings =
    doc.kind !== "outline"
      ? extractToc(rawBody).map((item) => ({
          level: item.depth,
          text: item.text,
          slug: item.slug,
        }))
      : undefined;

  return projectEntityByPolicy(doc, DOCUMENT_READ_MCP_FIELD_POLICY, options.format, {
    shouldInclude: {
      icon: isNonNull,
      docStatus: isNonNull,
      dailyDate: isNonNull,
      sourceUrl: isTruthy,
      properties: isNonEmptyRecord,
      trashedAt: isNonNull,
      sourceMeta: isTruthy,
      triage: isTruthy,
      excerpt: isTruthy,
    },
    transform: {
      contentMarkdown: () => returnedBody,
    },
    extras: {
      uri: `inkade://doc/${doc.id}`,
      ...(headings && headings.length > 0 ? { headings } : {}),
      ...(truncated
        ? {
            truncated: true,
            totalChars,
            returnedChars: returnedBody.length,
            truncationHint: `Body truncated at ${returnedBody.length}/${totalChars} chars. Raise maxChars (up to 200000), read inkade://doc/${doc.id}, or patch a specific heading from document.headings via patch_document_section.`,
          }
        : {}),
    },
  });
}

export function projectOutlineNodeForMcp(
  node: OutlineNode,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(node, OUTLINE_NODE_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      noteMarkdown: isTruthy,
      checked: isNonNull,
      collapsed: isTruthy,
      priority: isTruthy,
      scheduledDate: isTruthy,
      scheduledStartMin: isNonNull,
      durationMin: isNonNull,
      dueDate: isTruthy,
      recurrenceRule: isTruthy,
      sourceBindingId: isTruthy,
      sourceDocId: isTruthy,
      sourceHighlightId: isTruthy,
      scheduledSlot: isTruthy,
    },
  });
}

export function projectTaskItemForMcp(
  item: WorkspaceTaskItem,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const flattened = {
    id: item.node.id,
    documentId: item.document.id,
    documentTitle: item.document.title,
    spaceId: item.document.spaceId,
    title: item.node.contentMarkdown,
    checked: item.node.checked === true,
    priority: item.node.priority ?? undefined,
    scheduledDate: item.node.scheduledDate ?? undefined,
    scheduledStartMin: item.node.scheduledStartMin ?? undefined,
    dueDate: item.node.dueDate ?? undefined,
    durationMin: item.node.durationMin ?? undefined,
    recurrenceRule: item.node.recurrenceRule ?? undefined,
    noteMarkdown: item.node.noteMarkdown || undefined,
    bindingIds: item.bindings.length > 0 ? item.bindings.map((b) => b.id) : undefined,
    documentKind: item.document.kind ?? undefined,
    tags: item.document.tags,
    subtaskTotal: item.subtasks ? item.subtasks.length : undefined,
    subtaskCompleted: item.subtasks
      ? item.subtasks.filter((sub) => sub.checked === true).length
      : undefined,
  };

  const flattenedProjected = projectEntityByPolicy(
    flattened,
    TASK_FLATTENED_MCP_FIELD_POLICY,
    format,
  );

  return projectEntityByPolicy(item, WORKSPACE_TASK_ITEM_MCP_FIELD_POLICY, format, {
    transform: {
      node: () => projectOutlineNodeForMcp(item.node, "detailed"),
      bindings: () => item.bindings.map((b) => projectThreadBindingForMcp(b, "concise")),
    },
    extras: flattenedProjected,
  });
}

export function projectHighlightForMcp(
  highlight: DocumentHighlight,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const normalized: DocumentHighlight = {
    ...highlight,
    anchorStatus: highlight.anchorStatus ?? "anchored",
  };
  return projectEntityByPolicy(normalized, DOCUMENT_HIGHLIGHT_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      bindingId: isTruthy,
      commentCount: (value) => value !== undefined,
    },
  });
}

export function projectThreadBindingForMcp(
  binding: AdeThreadBinding,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(binding, THREAD_BINDING_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      lastSummary: isNonNull,
      pendingApproval: isTruthy,
      steeringQueue: isNonEmptyArray,
      progressSteps: isNonEmptyArray,
      externalWorkspaceId: isTruthy,
      deepLink: isTruthy,
      parentBindingId: isTruthy,
      selectionAnchor: isTruthy,
    },
  });
}

export function projectArtifactForMcp(
  artifact: DocumentArtifact | DocumentArtifactSummary,
): Record<string, unknown> {
  const fullArtifact: DocumentArtifact = {
    ...artifact,
    htmlSource: "htmlSource" in artifact ? artifact.htmlSource : "",
    deletedAt: "deletedAt" in artifact ? artifact.deletedAt : null,
  };
  return projectEntityByPolicy(fullArtifact, DOCUMENT_ARTIFACT_MCP_FIELD_POLICY, "concise", {
    extras: {
      sourcesCount: artifact.sources.length,
    },
  });
}

export interface ProjectableSearchHit {
  readonly documentId: string;
  readonly nodeId?: string | null | undefined;
  readonly spaceId: string;
  readonly kind: string;
  readonly title: string;
  readonly snippet: string;
  readonly tags?: readonly string[] | undefined;
  readonly score?: number | undefined;
  readonly keywordScore?: number | undefined;
  readonly semanticScore?: number | undefined;
  readonly matchSource?: "hybrid" | "semantic" | "keyword" | undefined;
  readonly headingPath?: string | null | undefined;
  readonly chunkId?: string | null | undefined;
  readonly entityType?: "document" | "outline_node" | undefined;
  readonly updatedAt?: string | undefined;
  readonly trustTier: string;
  readonly untrustedDataNotice?: string | undefined;
}

const SEARCH_HIT_MCP_FIELD_POLICY: Record<
  keyof ProjectableSearchHit,
  McpFieldProjectionPolicy
> = {
  documentId: "concise",
  nodeId: "concise",
  spaceId: "concise",
  kind: "concise",
  title: "concise",
  snippet: "concise",
  tags: "detailed",
  score: "detailed",
  keywordScore: "detailed",
  semanticScore: "detailed",
  matchSource: "detailed",
  headingPath: "detailed",
  chunkId: "detailed",
  entityType: "detailed",
  updatedAt: "detailed",
  trustTier: "concise",
  untrustedDataNotice: "concise",
};

export function projectSearchHitForMcp(
  hit: ProjectableSearchHit,
  format: McpResponseFormat = "concise",
  options?: { readonly includeScoreInConcise?: boolean | undefined },
): Record<string, unknown> {
  const projected = projectEntityByPolicy(hit, SEARCH_HIT_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      nodeId: (value, _e, activeFormat) =>
        activeFormat === "detailed" ? value !== undefined : isTruthy(value),
      untrustedDataNotice: isTruthy,
    },
    extras: {
      uri: `inkade://doc/${hit.documentId}`,
    },
  });
  if (format === "concise" && options?.includeScoreInConcise) {
    if (hit.score !== undefined) projected.score = hit.score;
    if (hit.matchSource !== undefined) projected.matchSource = hit.matchSource;
  }
  return projected;
}

export function projectDocumentRevisionForMcp(rev: DocumentRevision): Record<string, unknown> {
  return {
    id: rev.id,
    version: rev.version,
    changeSummary: rev.changeSummary,
    actorType: rev.actorType,
    actorId: rev.actorId,
    batchId: rev.batchId,
    createdAt: rev.createdAt,
  };
}

export function projectRevisionDiffForMcp(diff: RevisionDiffResult): Record<string, unknown> {
  return {
    additions: diff.additions,
    deletions: diff.deletions,
    hunks: diff.hunks.map((hunk) => ({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: [...hunk.lines],
    })),
    unifiedPatch: diff.unifiedPatch,
  };
}

export function projectContextPackSummaryForMcp(pack: ContextPack): Record<string, unknown> {
  return {
    id: pack.id,
    slug: pack.slug,
    name: pack.name,
    description: pack.description,
    maxTokens: pack.maxTokens,
    uri: `inkade://pack/${pack.slug}`,
  };
}

export function projectRenderedContextPackForMcp(
  rendered: RenderedContextPack,
): Record<string, unknown> {
  const { workspaceId: _omitWorkspaceId, ...safePack } = rendered.pack;
  return {
    pack: safePack,
    uri: rendered.uri,
    slug: rendered.pack.slug,
    name: rendered.pack.name,
    renderedMarkdown: rendered.renderedMarkdown,
    totalTokens: rendered.totalTokens,
    budgetTokens: rendered.budgetTokens,
    truncated: rendered.truncated,
    omittedCount: rendered.omittedCount,
    truncatedCount: rendered.truncatedCount,
    breakdown: rendered.breakdown.map((entry) => ({ ...entry })),
    items: rendered.items.map((item) => ({ ...item })),
  };
}

export function projectTemplateSummaryForMcp(tpl: DocumentTemplate): Record<string, unknown> {
  return {
    id: tpl.id,
    name: tpl.name,
    kind: tpl.kind,
    description: tpl.description,
    isDefaultDaily: tpl.isDefaultDaily,
    updatedAt: tpl.updatedAt,
  };
}

export function projectUploadSpecForMcp(spec: AttachmentUploadSpec) {
  return {
    uploadUrl: spec.uploadUrl,
    method: spec.method,
    contentTypes: [...spec.contentTypes],
    documentId: spec.documentId,
    filename: spec.filename,
    mimeType: spec.mimeType,
  };
}

export function projectSpacePropertySchemaForMcp(
  schema: SpacePropertySchema,
): Record<string, unknown> {
  return {
    id: schema.id,
    spaceId: schema.spaceId,
    templateId: schema.templateId,
    fields: schema.fields.map((field) => ({ ...field })),
    updatedAt: schema.updatedAt,
  };
}

export function projectSchemaValidationForMcp(
  validation: PropertySchemaValidationResult,
): Record<string, unknown> {
  return {
    valid: validation.valid,
    errors: validation.errors.map((issue) => ({ ...issue })),
    warnings: validation.warnings.map((issue) => ({ ...issue })),
    missingRequired: [...validation.missingRequired],
    normalizedProperties: { ...validation.normalizedProperties },
  };
}

function projectHighlightCommentForMcp(comment: HighlightComment): Record<string, unknown> {
  return {
    id: comment.id,
    highlightId: comment.highlightId,
    documentId: comment.documentId,
    authorType: comment.authorType,
    authorId: comment.authorId,
    authorName: comment.authorName,
    bodyMarkdown: comment.bodyMarkdown,
    sentToAgentAt: comment.sentToAgentAt,
    wakeEventId: comment.wakeEventId,
    createdAt: comment.createdAt,
  };
}

export function projectHighlightCommentThreadForMcp(
  thread: HighlightCommentThread,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return {
    highlight: projectHighlightForMcp(thread.highlight, format),
    comments: thread.comments.map(projectHighlightCommentForMcp),
  };
}

export function projectWorkspaceHighlightForMcp(
  item: WorkspaceHighlightItem,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return {
    ...projectHighlightForMcp(item, format),
    documentTitle: item.documentTitle,
    documentKind: item.documentKind,
    spaceId: item.spaceId,
    documentTags: [...item.documentTags],
  };
}

export function projectReplyCommentThreadResultForMcp(res: {
  readonly highlight: DocumentHighlight;
  readonly comment: HighlightComment;
}): Record<string, unknown> {
  return {
    highlight: projectHighlightForMcp(res.highlight, "detailed"),
    comment: projectHighlightCommentForMcp(res.comment),
    resolved: res.highlight.status === "resolved",
  };
}

export function projectRequestHumanDecisionResultForMcp(res: {
  readonly binding: AdeThreadBinding;
  readonly questionId: string;
}): Record<string, unknown> {
  return {
    binding: projectThreadBindingForMcp(res.binding, "detailed"),
    questionId: res.questionId,
    documentId: res.binding.documentId,
  };
}

export function projectWakeEventForMcp(wake: WakeEnvelope): Record<string, unknown> {
  return {
    id: wake.id,
    bindingId: wake.bindingId,
    documentId: wake.documentId,
    targetAdeKind: wake.targetAdeKind,
    targetExternalThreadId: wake.targetExternalThreadId,
    targetWorkspacePath: wake.targetWorkspacePath,
    ...(wake.targetTokenId !== undefined ? { targetTokenId: wake.targetTokenId } : {}),
    senderKind: wake.senderKind,
    senderName: wake.senderName,
    reason: wake.reason,
    summary: wake.summary,
    formattedPromptText: wake.formattedPromptText,
    sourcePayload: { ...wake.sourcePayload },
    deliveryStatus: wake.deliveryStatus,
    attemptCount: wake.attemptCount,
    ...(wake.lastError !== undefined ? { lastError: wake.lastError } : {}),
    createdAt: wake.createdAt,
    deliveredAt: wake.deliveredAt,
    ackedAt: wake.ackedAt,
  };
}

export function projectArtifactValidationForMcp(
  validation: ArtifactHtmlValidationResult,
): Record<string, unknown> {
  return {
    valid: validation.valid,
    byteSize: validation.byteSize,
    title: validation.title,
    errors: [...validation.errors],
    warnings: [...validation.warnings],
  };
}

export function projectAuditLogForMcp(log: AuditLogRecord): Record<string, unknown> {
  return {
    id: log.id,
    principalKind: log.principalKind,
    tokenId: log.tokenId,
    tokenName: log.tokenName,
    transport: log.transport,
    action: log.action,
    resource: log.resource,
    spaceId: log.spaceId,
    documentId: log.documentId,
    decision: log.decision,
    reason: log.reason,
    summary: log.summary,
    createdAt: log.createdAt,
    ...(log.beforeRevisionId !== undefined ? { beforeRevisionId: log.beforeRevisionId } : {}),
    ...(log.afterRevisionId !== undefined ? { afterRevisionId: log.afterRevisionId } : {}),
    ...(log.diffPreview !== undefined ? { diffPreview: log.diffPreview } : {}),
    ...(log.reversible !== undefined ? { reversible: log.reversible } : {}),
    ...(log.irreversibleReason !== undefined ? { irreversibleReason: log.irreversibleReason } : {}),
    ...(log.batchId !== undefined ? { batchId: log.batchId } : {}),
    ...(log.executionMode !== undefined ? { executionMode: log.executionMode } : {}),
    ...(log.reversedByAuditId !== undefined ? { reversedByAuditId: log.reversedByAuditId } : {}),
    ...(log.undoPayload !== undefined ? { undoPayload: log.undoPayload } : {}),
  };
}

export function projectWhoAmIScopeForMcp(
  info: WhoAmIScopeResult,
  activeToolsets: readonly string[],
) {
  const pathById = buildSpacePathIndex(info.visibleSpaces);
  return {
    principalKind: info.principalKind,
    tokenId: info.tokenId,
    tokenName: info.tokenName,
    userId: info.userId,
    scope: { ...info.scope } as Record<string, unknown>,
    visibleSpaceIds: info.visibleSpaces.map((s) => s.id as string),
    visibleSpaces: info.visibleSpaces.map((space) =>
      projectSpaceForMcp(space, pathById, "concise"),
    ),
    effectiveSummary: info.effectiveSummary,
    activeToolsets: [...activeToolsets],
  };
}

export function projectViewerContextForMcp(
  res: GetViewerContextResult,
):
  | { readonly visible: true; readonly context: Record<string, unknown> }
  | { readonly visible: false; readonly reason: string } {
  if (res.visible) {
    return {
      visible: true,
      context: { ...res.context },
    };
  }
  return {
    visible: false,
    reason: res.reason,
  };
}
