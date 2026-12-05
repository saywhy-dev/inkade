import {
  extractToc,
  type AdeThreadBinding,
  type DocumentArtifact,
  type DocumentArtifactSummary,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentSummary,
  type McpResponseFormat,
  type OutlineNode,
  type Space,
  type SpaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";

const CONCISE_EXCERPT_MAX_CHARS = 240;

export type McpFieldProjectionPolicy = "concise" | "detailed" | `omitted:${string}`;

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
} as const satisfies Record<keyof Space, McpFieldProjectionPolicy>;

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
} as const satisfies Record<keyof DocumentSummary, McpFieldProjectionPolicy>;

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
} as const satisfies Record<keyof DocumentRecord, McpFieldProjectionPolicy>;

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
} as const satisfies Record<keyof OutlineNode, McpFieldProjectionPolicy>;

export const DOCUMENT_HIGHLIGHT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  documentId: "concise",
  quote: "concise",
  prefixContext: "detailed",
  suffixContext: "detailed",
  color: "concise",
  noteMarkdown: "concise",
  bindingId: "concise",
  status: "concise",
  resolvedAt: "concise",
  resolvedByType: "detailed",
  commentCount: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} as const satisfies Record<keyof DocumentHighlight, McpFieldProjectionPolicy>;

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
} as const satisfies Record<keyof AdeThreadBinding, McpFieldProjectionPolicy>;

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
} as const satisfies Record<keyof DocumentArtifact, McpFieldProjectionPolicy>;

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

/**
 * Builds canonical slash-delimited Space slug paths (e.g. `research/01-board`).
 */
export function buildSpacePathIndex(spaces: readonly Space[]): Map<SpaceId, string> {
  const byId = new Map<SpaceId, Space>(spaces.map((space) => [space.id, space]));
  const memo = new Map<SpaceId, string>();

  const resolvePath = (id: SpaceId, seen = new Set<SpaceId>()): string => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const space = byId.get(id);
    if (!space) return "";
    if (seen.has(id)) return space.slug;
    seen.add(id);
    const parentPath =
      space.parentId && byId.has(space.parentId) ? resolvePath(space.parentId, seen) : "";
    const full = parentPath ? `${parentPath}/${space.slug}` : space.slug;
    memo.set(id, full);
    return full;
  };

  for (const space of spaces) {
    resolvePath(space.id);
  }
  return memo;
}

export function projectSpaceForMcp(
  space: Space,
  pathById: ReadonlyMap<SpaceId, string>,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: space.id,
    parentId: space.parentId,
    slug: space.slug,
    path: pathById.get(space.id) ?? space.slug,
    name: space.name,
    sortOrder: space.sortOrder,
    archivedAt: space.archivedAt,
  };
  if (space.defaultKind !== undefined) base.defaultKind = space.defaultKind;
  if (space.icon !== undefined) base.icon = space.icon;
  if (space.color !== undefined) base.color = space.color;
  if (format === "detailed") {
    base.createdAt = space.createdAt;
    base.updatedAt = space.updatedAt;
  }
  return base;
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
  > & { readonly contentMarkdown?: string | undefined },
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
  const trimmedExcerpt =
    format === "concise" && doc.excerpt.length > CONCISE_EXCERPT_MAX_CHARS
      ? `${doc.excerpt.slice(0, CONCISE_EXCERPT_MAX_CHARS - 1).trimEnd()}…`
      : doc.excerpt;

  const out: Record<string, unknown> = {
    id: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    title: doc.title,
    slug: doc.slug,
    version: doc.version,
    tags: doc.tags,
    pinned: doc.pinned,
    excerpt: trimmedExcerpt,
    updatedAt: doc.updatedAt,
    uri: `inkade://doc/${doc.id}`,
  };
  if (doc.dailyDate !== null) out.dailyDate = doc.dailyDate;
  if (doc.properties && Object.keys(doc.properties).length > 0) out.properties = doc.properties;
  if (doc.trashedAt !== null) out.trashedAt = doc.trashedAt;

  if (format === "detailed") {
    if (doc.sourceUrl) out.sourceUrl = doc.sourceUrl;
    out.lastEditedByType = doc.lastEditedByType;
    out.unreadAgentUpdate = doc.unreadAgentUpdate;
    out.createdAt = doc.createdAt;
    if (doc.trustTier) out.trustTier = doc.trustTier;
  }
  return out;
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

  const out: Record<string, unknown> = {
    id: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    title: doc.title,
    slug: doc.slug,
    version: doc.version,
    tags: doc.tags,
    pinned: doc.pinned,
    contentMarkdown: returnedBody,
    updatedAt: doc.updatedAt,
    uri: `inkade://doc/${doc.id}`,
  };
  if (headings && headings.length > 0) out.headings = headings;
  if (truncated) {
    out.truncated = true;
    out.totalChars = totalChars;
    out.returnedChars = returnedBody.length;
    out.truncationHint = `Body truncated at ${returnedBody.length}/${totalChars} chars. Raise maxChars (up to 200000), read inkade://doc/${doc.id}, or patch a specific heading from document.headings via patch_document_section.`;
  }
  if (doc.dailyDate !== null) out.dailyDate = doc.dailyDate;
  if (doc.sourceUrl) out.sourceUrl = doc.sourceUrl;
  if (doc.properties && Object.keys(doc.properties).length > 0) out.properties = doc.properties;
  if (doc.trashedAt !== null) out.trashedAt = doc.trashedAt;

  if (options.format === "detailed") {
    out.createdAt = doc.createdAt;
    out.lastEditedByType = doc.lastEditedByType;
    out.unreadAgentUpdate = doc.unreadAgentUpdate;
    if (doc.sourceMeta) out.sourceMeta = doc.sourceMeta;
    if (doc.triage) out.triage = doc.triage;
    if (doc.excerpt) out.excerpt = doc.excerpt;
  }
  return out;
}

export function projectOutlineNodeForMcp(
  node: OutlineNode,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: node.id,
    documentId: node.documentId,
    parentNodeId: node.parentNodeId,
    orderKey: node.orderKey,
    contentMarkdown: node.contentMarkdown,
  };
  if (node.noteMarkdown) out.noteMarkdown = node.noteMarkdown;
  if (node.checked !== null) out.checked = node.checked;
  if (node.collapsed) out.collapsed = node.collapsed;
  if (node.priority) out.priority = node.priority;
  if (node.scheduledDate) out.scheduledDate = node.scheduledDate;
  if (node.scheduledStartMin !== undefined && node.scheduledStartMin !== null) {
    out.scheduledStartMin = node.scheduledStartMin;
  }
  if (node.durationMin !== undefined && node.durationMin !== null) {
    out.durationMin = node.durationMin;
  }
  if (node.dueDate) out.dueDate = node.dueDate;
  if (node.recurrenceRule) out.recurrenceRule = node.recurrenceRule;
  if (node.sourceBindingId) out.sourceBindingId = node.sourceBindingId;

  if (format === "detailed") {
    out.authorType = node.authorType;
    out.authorId = node.authorId;
    if (node.scheduledSlot) out.scheduledSlot = node.scheduledSlot;
    out.createdAt = node.createdAt;
    out.updatedAt = node.updatedAt;
  }
  return out;
}

export function projectTaskItemForMcp(
  item: WorkspaceTaskItem,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: item.node.id,
    sourceEngine: item.sourceEngine,
    documentId: item.document.id,
    documentTitle: item.document.title,
    spaceId: item.document.spaceId,
    title: item.node.contentMarkdown,
    checked: item.node.checked === true,
  };
  if (item.node.priority) out.priority = item.node.priority;
  if (item.node.scheduledDate) out.scheduledDate = item.node.scheduledDate;
  if (item.node.scheduledStartMin !== undefined && item.node.scheduledStartMin !== null) {
    out.scheduledStartMin = item.node.scheduledStartMin;
  }
  if (item.node.dueDate) out.dueDate = item.node.dueDate;
  if (item.node.durationMin !== undefined && item.node.durationMin !== null) {
    out.durationMin = item.node.durationMin;
  }
  if (item.node.recurrenceRule) out.recurrenceRule = item.node.recurrenceRule;
  if (item.node.noteMarkdown) out.noteMarkdown = item.node.noteMarkdown;
  if (item.bindings.length > 0) {
    out.bindingIds = item.bindings.map((b) => b.id);
  }

  if (format === "detailed") {
    if (item.document.kind) out.documentKind = item.document.kind;
    out.tags = item.document.tags;
    if (item.subtasks) {
      out.subtaskTotal = item.subtasks.length;
      out.subtaskCompleted = item.subtasks.filter((sub) => sub.checked === true).length;
    }
    out.node = projectOutlineNodeForMcp(item.node, "detailed");
    out.bindings = item.bindings.map((b) => projectThreadBindingForMcp(b, "concise"));
  }
  return out;
}

export function projectHighlightForMcp(
  highlight: DocumentHighlight,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: highlight.id,
    documentId: highlight.documentId,
    quote: highlight.quote,
    color: highlight.color,
    noteMarkdown: highlight.noteMarkdown,
    status: highlight.status,
    resolvedAt: highlight.resolvedAt,
    updatedAt: highlight.updatedAt,
  };
  if (highlight.bindingId) out.bindingId = highlight.bindingId;
  if (highlight.commentCount !== undefined) out.commentCount = highlight.commentCount;
  if (format === "detailed") {
    out.prefixContext = highlight.prefixContext;
    out.suffixContext = highlight.suffixContext;
    out.resolvedByType = highlight.resolvedByType;
    out.createdAt = highlight.createdAt;
  }
  return out;
}

export function projectThreadBindingForMcp(
  binding: AdeThreadBinding,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: binding.id,
    documentId: binding.documentId,
    nodeId: binding.nodeId,
    adeKind: binding.adeKind,
    externalThreadId: binding.externalThreadId,
    title: binding.title,
    status: binding.status,
    unreadResult: binding.unreadResult,
    lastSyncedAt: binding.lastSyncedAt,
  };
  if (binding.lastSummary !== null) out.lastSummary = binding.lastSummary;
  if (binding.pendingApproval) out.pendingApproval = binding.pendingApproval;
  if (binding.steeringQueue && binding.steeringQueue.length > 0) {
    out.steeringQueue = binding.steeringQueue;
  }
  if (binding.progressSteps && binding.progressSteps.length > 0) {
    out.progressSteps = binding.progressSteps;
  }
  if (format === "detailed") {
    if (binding.externalWorkspaceId) out.externalWorkspaceId = binding.externalWorkspaceId;
    if (binding.deepLink) out.deepLink = binding.deepLink;
    if (binding.parentBindingId) out.parentBindingId = binding.parentBindingId;
    if (binding.selectionAnchor) out.selectionAnchor = binding.selectionAnchor;
    out.createdAt = binding.createdAt;
  }
  return out;
}

export function projectArtifactForMcp(
  artifact: DocumentArtifact | DocumentArtifactSummary,
): Record<string, unknown> {
  return {
    id: artifact.id,
    documentId: artifact.documentId,
    title: artifact.title,
    sha256: artifact.sha256,
    version: artifact.version,
    heightPx: artifact.heightPx,
    capabilities: artifact.capabilities,
    sourcesCount: artifact.sources.length,
    updatedAt: artifact.updatedAt,
  };
}
