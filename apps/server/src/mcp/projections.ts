import {
  DOCUMENT_KINDS,
  extractToc,
  MCP_RESPONSE_FORMATS,
  type DocumentRecord,
  type DocumentSummary,
  type McpResponseFormat,
  type OutlineNode,
  type Space,
  type SpaceId,
} from "@inkade/core";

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
    if (
      rule === MCP_RESPONSE_FORMATS.byKey.Detailed &&
      format !== MCP_RESPONSE_FORMATS.byKey.Detailed
    ) {
      continue;
    }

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

export const isNonNull = (value: unknown): boolean => value !== null && value !== undefined;
export const isTruthy = (value: unknown): boolean => Boolean(value);
export const isNonEmptyRecord = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0;
export const isNonEmptyArray = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

export const SPACE_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  parentId: "concise",
  slug: "concise",
  name: "concise",
  icon: "concise",
  color: "concise",
  defaultKind: "concise",
  guidanceDocId: "concise",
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
  ownerAttestedAt: "detailed",
  ownerAttestedBy: "omitted:internal_user_id",
  ownerAttestedHash: "omitted:internal_attestation_digest",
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
  readingMinutes: "detailed",
  version: "concise",
  pinned: "concise",
  unreadAgentUpdate: "detailed",
  lastEditedByType: "detailed",
  trashedAt: "concise",
  trashGeneration: "omitted:internal_trash_precondition",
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
  ownerAttestedAt: "detailed",
  ownerAttestedBy: "omitted:internal_user_id",
  ownerAttestedHash: "omitted:internal_attestation_digest",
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
  readingMinutes: "detailed",
  version: "concise",
  pinned: "concise",
  unreadAgentUpdate: "detailed",
  lastEditedByType: "detailed",
  trashedAt: "concise",
  trashGeneration: "omitted:internal_trash_precondition",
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
  mirrorOfNodeId: "omitted:internal_mirror_pointer",
  mirrorCount: "omitted:ui_badge_counter",
  rolledOverToDocId: "omitted:historical_rollover_pointer",
  embeddedEntity: "concise",
  createdAt: "detailed",
  updatedAt: "detailed",
  deletedAt: "omitted:deleted_nodes_filtered_before_mcp",
} satisfies Record<keyof OutlineNode, McpFieldProjectionPolicy>;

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
    shouldInclude: { guidanceDocId: isNonNull },
    extras: { path: pathById.get(space.id) ?? space.slug },
  });
}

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
      ownerAttestedAt: isNonNull,
      properties: isNonEmptyRecord,
      trashedAt: isNonNull,
      sourceUrl: isTruthy,
      trustTier: isTruthy,
    },
    transform: {
      excerpt: (raw, _entity, activeFormat) => {
        let excerpt = "";
        if (typeof raw === "string") excerpt = raw;
        return activeFormat === MCP_RESPONSE_FORMATS.byKey.Concise && excerpt.length > CONCISE_EXCERPT_MAX_CHARS
          ? `${excerpt.slice(0, CONCISE_EXCERPT_MAX_CHARS - 1).trimEnd()}…`
          : excerpt;
      },
    },
    extras: { uri: `inkade://doc/${doc.id}` },
  });
}

export function projectDocumentReadForMcp(
  doc: DocumentRecord,
  options: { readonly format: McpResponseFormat; readonly maxChars: number },
): Record<string, unknown> {
  const rawBody = doc.contentMarkdown;
  const totalChars = rawBody.length;
  const truncated = totalChars > options.maxChars;
  const returnedBody = truncated ? rawBody.slice(0, options.maxChars) : rawBody;
  const headings =
    doc.kind !== DOCUMENT_KINDS.byKey.Outline
      ? extractToc(rawBody).map((item) => ({ level: item.depth, text: item.text, slug: item.slug }))
      : undefined;

  return projectEntityByPolicy(doc, DOCUMENT_READ_MCP_FIELD_POLICY, options.format, {
    shouldInclude: {
      icon: isNonNull,
      docStatus: isNonNull,
      dailyDate: isNonNull,
      ownerAttestedAt: isNonNull,
      sourceUrl: isTruthy,
      properties: isNonEmptyRecord,
      trashedAt: isNonNull,
      sourceMeta: isTruthy,
      triage: isTruthy,
      excerpt: isTruthy,
    },
    transform: { contentMarkdown: () => returnedBody },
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
      sourceBindingId: isTruthy,
      embeddedEntity: isNonNull,
    },
  });
}
