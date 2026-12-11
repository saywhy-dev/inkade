import {
  evaluateViewQueryOnDocuments,
  extractArtifactBlocks,
  extractInkadeViewBlocks,
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  replaceInkadeArtifactFencesWithFallback,
  type DocumentId,
  type DocumentSummary,
  type EntityPropertySchema,
  type InkadeViewSpec,
  type PropertyFieldDefinition,
  type SpaceId,
  type ViewQueryDocumentItem,
  type ViewQueryResponse,
  type WorkspaceId,
} from "@inkade/core";
import type { AttachmentRepo } from "@inkade/db";

/**
 * Strips internal/hidden property keys (`_*`, `_source`, etc.) and optionally restricts keys to an
 * explicit `allowedKeys` publish allowlist.
 */
export function sanitizePublicDocumentProperties(
  rawProps: Readonly<Record<string, unknown>> | null | undefined,
  allowedKeys?: ReadonlySet<string> | null,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (!rawProps) return clean;
  for (const [key, value] of Object.entries(rawProps)) {
    if (key.startsWith("_") || INTERNAL_HIDDEN_PROPERTY_KEYS.has(key)) continue;
    if (allowedKeys && !allowedKeys.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

/**
 * Builds a SpaceId -> fields lookup map from workspace property schema records.
 */
export function indexSpaceSchemaFields(
  schemas: readonly EntityPropertySchema[],
): Map<SpaceId, readonly PropertyFieldDefinition[]> {
  const bySpaceId = new Map<SpaceId, readonly PropertyFieldDefinition[]>();
  for (const schema of schemas) {
    const sid = schema.scopeType === "space" ? (schema.scopeId as SpaceId | null) : null;
    if (sid) {
      bySpaceId.set(sid, schema.fields);
    }
  }
  return bySpaceId;
}

/**
 * Merges property schema definitions across a set of spaces without duplicate field keys, optionally
 * filtering to an explicit `allowedFieldKeys` set.
 */
export function mergeSpacePropertySchemaFields(
  schemaBySpaceId: ReadonlyMap<SpaceId, readonly PropertyFieldDefinition[]>,
  spaceIds: Iterable<SpaceId>,
  allowedFieldKeys?: ReadonlySet<string> | null,
): PropertyFieldDefinition[] {
  const seenKeys = new Set<string>();
  const merged: PropertyFieldDefinition[] = [];
  for (const spaceId of spaceIds) {
    for (const field of schemaBySpaceId.get(spaceId) ?? []) {
      if (seenKeys.has(field.key)) continue;
      if (allowedFieldKeys && !allowedFieldKeys.has(field.key)) continue;
      seenKeys.add(field.key);
      merged.push(field);
    }
  }
  return merged;
}

const PUBLIC_ATTACHMENT_DOWNLOAD_URL_RE =
  /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download(?=[)\s"'<>?#]|$)/g;

/**
 * Extracts canonical attachment IDs explicitly referenced via `/api/v1/attachments/<id>/download`
 * inside Markdown or outline node text so public attachment downloads stay strictly scoped to
 * media embedded in the shared document.
 */
export function extractReferencedAttachmentIdsFromTexts(texts: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const text of texts) {
    if (!text.includes("/api/v1/attachments/")) continue;
    PUBLIC_ATTACHMENT_DOWNLOAD_URL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PUBLIC_ATTACHMENT_DOWNLOAD_URL_RE.exec(text)) !== null) {
      if (match[1]) ids.add(match[1]);
    }
  }
  return ids;
}

/**
 * Rewrites authenticated `/api/v1/attachments/<id>/download` references inside public-rendered
 * Markdown into a scoped public share or digital-garden attachment endpoint.
 */
export function rewritePublicAttachmentUrls(
  markdown: string,
  buildPublicUrl: (attachmentId: string) => string,
): string {
  if (!markdown.includes("/api/v1/attachments/")) return markdown;
  PUBLIC_ATTACHMENT_DOWNLOAD_URL_RE.lastIndex = 0;
  return markdown.replace(PUBLIC_ATTACHMENT_DOWNLOAD_URL_RE, (_full, id: string) =>
    buildPublicUrl(id),
  );
}

/**
 * Degrades ```inkade-artifact``` blocks into static fallback Markdown when rendering public share
 * pages or Digital Garden HTML/JSON exports.
 */
export async function degradeArtifactBlocksInMarkdown(
  attachmentRepo: AttachmentRepo | undefined,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  markdown: string,
): Promise<string> {
  if (extractArtifactBlocks(markdown).length === 0) {
    return markdown;
  }
  const summaries = attachmentRepo
    ? await attachmentRepo.listDocumentArtifactsByDocument(workspaceId, documentId)
    : [];
  const artifactsById = new Map(
    summaries.map((item) => [
      item.id,
      { title: item.title, fallbackMarkdown: item.fallbackMarkdown },
    ]),
  );
  return replaceInkadeArtifactFencesWithFallback(markdown, artifactsById);
}

export interface ValidInkadeViewBlock {
  readonly raw: string;
  readonly parsed: { readonly ok: true; readonly spec: InkadeViewSpec };
}

export function extractValidInkadeViewBlocks(markdown: string): ValidInkadeViewBlock[] {
  return extractInkadeViewBlocks(markdown).filter(
    (block): block is ValidInkadeViewBlock => block.parsed.ok,
  );
}

/**
 * Allowlist-projects an embedded view document item for unauthenticated Public Share and
 * Public Site responses, stripping internal workspace/trust/visibility/sourceMeta/triage fields.
 */
function sanitizePublicViewDocumentItem(
  item: ViewQueryDocumentItem,
  options?: { readonly includeSpaceId?: boolean | undefined },
): ViewQueryDocumentItem {
  const sanitized = {
    id: item.id,
    ...(options?.includeSpaceId === false ? {} : { spaceId: item.spaceId }),
    kind: item.kind,
    title: item.title,
    slug: item.slug,
    dailyDate: item.dailyDate,
    excerpt: item.excerpt,
    tags: [...item.tags],
    pinned: item.pinned,
    ...(item.sourceUrl !== undefined ? { sourceUrl: item.sourceUrl } : {}),
    properties: sanitizePublicDocumentProperties(item.properties),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.publicShareToken !== undefined ? { publicShareToken: item.publicShareToken } : {}),
  };
  return sanitized as unknown as ViewQueryDocumentItem;
}

export function evaluateEmbeddedInkadeViews(input: {
  readonly blocks: readonly ValidInkadeViewBlock[];
  readonly docs: readonly DocumentSummary[];
  readonly resolveSchemaFields: (spec: InkadeViewSpec) => readonly PropertyFieldDefinition[];
  readonly postProcessSnapshot?: (response: ViewQueryResponse) => ViewQueryResponse;
  readonly includeSpaceIdInItems?: boolean | undefined;
}): Record<string, ViewQueryResponse> | undefined {
  if (input.blocks.length === 0) return undefined;
  const result: Record<string, ViewQueryResponse> = {};
  for (const block of input.blocks) {
    const rawSnapshot = evaluateViewQueryOnDocuments(
      input.docs,
      input.resolveSchemaFields(block.parsed.spec),
      block.parsed.spec,
    );
    const processed = input.postProcessSnapshot ? input.postProcessSnapshot(rawSnapshot) : rawSnapshot;
    const snapshot: ViewQueryResponse = {
      ...processed,
      documents: processed.documents.map((item) =>
        sanitizePublicViewDocumentItem(item, { includeSpaceId: input.includeSpaceIdInItems }),
      ),
    };
    result[block.raw] = snapshot;
    const trimmed = block.raw.trim();
    if (trimmed !== block.raw) {
      result[trimmed] = snapshot;
    }
  }
  return result;
}
