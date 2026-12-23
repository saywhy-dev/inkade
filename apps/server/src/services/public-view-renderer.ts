import {
  evaluateViewQueryOnDocuments,
  extractArtifactBlocks,
  extractInkadeViewBlocks,
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  replaceInkadeArtifactFencesWithFallback,
  resolveDocumentDisplayTitle,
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
import type { InkadeDbKernel } from "@inkade/db";
import {
  rewriteObsidianWikiLinks,
  splitObsidianWikiLinkTokens,
  type ParsedObsidianWikiLink,
} from "../lib/wikilink-ast.ts";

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
    const sid = schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space ? (schema.scopeId as SpaceId | null) : null;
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

export interface PublicWikilinkKeySet {
  readonly publicDocKeys: ReadonlySet<string>;
  readonly privateDocKeys: ReadonlySet<string>;
}

function stripWikilinkMarkdownExtension(value: string): string {
  if (value.endsWith(".markdown")) return value.slice(0, -".markdown".length);
  if (value.endsWith(".md")) return value.slice(0, -".md".length);
  return value;
}

function normalizeWikilinkTargetForms(rawTarget: string): {
  readonly full: readonly string[];
  readonly basename: readonly string[];
} {
  const trimmedLower = rawTarget.trim().toLowerCase();
  if (!trimmedLower) return { full: [], basename: [] };
  const normalizedPath = trimmedLower
    .replace(/\\/gu, "/")
    .replace(/^(?:\.\/|\/)+/u, "");
  const withoutExtension = stripWikilinkMarkdownExtension(normalizedPath);
  const lastSlash = withoutExtension.lastIndexOf("/");
  const basename = lastSlash >= 0 ? withoutExtension.slice(lastSlash + 1) : "";
  const full = [...new Set([trimmedLower, normalizedPath, withoutExtension].filter(Boolean))];
  return { full, basename: basename ? [basename] : [] };
}

/**
 * Normalizes an Obsidian wikilink target into all lookup forms: raw lowercased target, slash-normalized
 * path, extension-stripped path, and the final basename (also without `.md` / `.markdown`).
 */
export function normalizeWikilinkLookupCandidates(rawTarget: string): string[] {
  const { full, basename } = normalizeWikilinkTargetForms(rawTarget);
  return [...new Set([...full, ...basename].filter(Boolean))];
}

function addNormalizedLookupKeys(target: Set<string>, rawValue: string): void {
  for (const key of normalizeWikilinkLookupCandidates(rawValue)) {
    target.add(key);
  }
}

function addDocLookupKeys(target: Set<string>, doc: Pick<DocumentSummary, "id" | "slug" | "title" | "excerpt" | "dailyDate">): void {
  addNormalizedLookupKeys(target, doc.id);
  addNormalizedLookupKeys(target, doc.slug);
  addNormalizedLookupKeys(target, doc.title);
  addNormalizedLookupKeys(target, resolveDocumentDisplayTitle(doc));
}

/**
 * Builds case-insensitive lookup sets separating published document keys from unpublished,
 * trashed, or system-internal workspace documents so public projections never leak private titles.
 */
export function buildPublicWikilinkKeySet(
  publicDocs: readonly Pick<DocumentSummary, "id" | "slug" | "title" | "excerpt" | "dailyDate">[],
  allWorkspaceDocs: readonly Pick<DocumentSummary, "id" | "slug" | "title" | "excerpt" | "dailyDate">[],
): PublicWikilinkKeySet {
  const publicIds = new Set(publicDocs.map((doc) => doc.id));
  const publicDocKeys = new Set<string>();
  const privateDocKeys = new Set<string>();
  for (const doc of publicDocs) {
    addDocLookupKeys(publicDocKeys, doc);
  }
  for (const doc of allWorkspaceDocs) {
    if (publicIds.has(doc.id)) continue;
    addDocLookupKeys(privateDocKeys, doc);
  }
  return { publicDocKeys, privateDocKeys };
}

const MAX_WIKILINK_ALIAS_DEPTH = 8;

function hasUnmatchedDoubleBracket(text: string): boolean {
  if (!text.includes("[[")) return false;
  const segments = splitObsidianWikiLinkTokens(text);
  if (!segments) return true;
  return segments.some((segment) => segment.kind === "text" && segment.value.includes("[["));
}

function sanitizeWikilinkAlias(
  alias: string,
  keySet: PublicWikilinkKeySet,
  preservePublicWikilink: boolean,
  depth: number,
): string {
  if (!alias.includes("[[")) return alias;
  if (depth >= MAX_WIKILINK_ALIAS_DEPTH) return "";
  const sanitized = sanitizePublicWikilinksInternal(
    alias,
    keySet,
    preservePublicWikilink,
    depth + 1,
  );
  if (hasUnmatchedDoubleBracket(sanitized)) return "";
  return sanitized;
}

function failClosedWikilinkReplacement(
  link: ParsedObsidianWikiLink,
  keySet: PublicWikilinkKeySet,
  preservePublicWikilink: boolean,
  depth: number,
): string {
  if (link.alias !== null) {
    return sanitizeWikilinkAlias(link.alias, keySet, preservePublicWikilink, depth);
  }
  return "";
}

function resolvePublicWikilinkValue(
  link: ParsedObsidianWikiLink,
  keySet: PublicWikilinkKeySet,
  preservePublicWikilink: boolean,
  depth: number,
): string | null {
  if (preservePublicWikilink) {
    if (link.alias !== null && link.alias.includes("[[")) {
      const safeAlias = sanitizeWikilinkAlias(link.alias, keySet, preservePublicWikilink, depth);
      if (safeAlias !== link.alias) {
        const prefix = link.isEmbed ? "!" : "";
        const target = link.anchor ? `${link.target}#${link.anchor}` : link.target;
        return safeAlias.length > 0
          ? `${prefix}[[${target}|${safeAlias}]]`
          : `${prefix}[[${target}]]`;
      }
    }
    return null;
  }
  if (link.alias !== null) {
    return sanitizeWikilinkAlias(link.alias, keySet, preservePublicWikilink, depth);
  }
  return link.anchor ? `${link.target}#${link.anchor}` : link.target;
}

function isHiddenOrPathLikeWikilinkTarget(targetLower: string): boolean {
  return (
    targetLower.includes("/") ||
    targetLower.includes("\\") ||
    targetLower.includes("..") ||
    targetLower.endsWith(".md") ||
    targetLower.endsWith(".markdown") ||
    targetLower.startsWith("doc_")
  );
}

function resolvePublicWikilinkReplacement(
  link: ParsedObsidianWikiLink,
  keySet: PublicWikilinkKeySet,
  preservePublicWikilink: boolean,
  depth: number,
): string | null {
  const targetLower = link.target.trim().toLowerCase();
  if (targetLower.startsWith("ade:")) {
    return failClosedWikilinkReplacement(link, keySet, preservePublicWikilink, depth);
  }
  const { full, basename } = normalizeWikilinkTargetForms(targetLower);
  if (full.some((key) => keySet.publicDocKeys.has(key))) {
    return resolvePublicWikilinkValue(link, keySet, preservePublicWikilink, depth);
  }
  const candidates = [...full, ...basename];
  if (candidates.some((key) => keySet.privateDocKeys.has(key))) {
    return failClosedWikilinkReplacement(link, keySet, preservePublicWikilink, depth);
  }
  if (candidates.some((key) => keySet.publicDocKeys.has(key))) {
    return resolvePublicWikilinkValue(link, keySet, preservePublicWikilink, depth);
  }
  if (isHiddenOrPathLikeWikilinkTarget(targetLower)) {
    return failClosedWikilinkReplacement(link, keySet, preservePublicWikilink, depth);
  }
  if (link.isEmbed) {
    return null;
  }
  if (link.alias !== null) {
    return sanitizeWikilinkAlias(link.alias, keySet, preservePublicWikilink, depth);
  }
  return link.anchor ? `${link.target}#${link.anchor}` : link.target;
}

function sanitizePublicWikilinksInternal(
  text: string,
  keySet: PublicWikilinkKeySet,
  preservePublicWikilink: boolean,
  depth: number,
): string {
  if (!text || !text.includes("[[")) return text;
  const { markdown } = rewriteObsidianWikiLinks(
    text,
    (link) => resolvePublicWikilinkReplacement(link, keySet, preservePublicWikilink, depth),
    { includeHtmlComments: true },
  );
  return markdown;
}

/**
 * Removes wikilink targets pointing to unpublished/private/trashed/system documents and internal
 * ADE thread references from public Markdown, HTML blocks/comments, nested bracket aliases, or
 * plain-text excerpts. Unresolved non-private links downgrade to plain text so public readers
 * never see dead wikilink creation prompts.
 */
export function sanitizePublicWikilinksInText(
  text: string,
  keySet: PublicWikilinkKeySet,
  options?: { readonly preservePublicWikilink?: boolean | undefined },
): string {
  const preservePublicWikilink = options?.preservePublicWikilink !== false;
  return sanitizePublicWikilinksInternal(text, keySet, preservePublicWikilink, 0);
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Returns true when a precomputed plain-text excerpt may contain a private/unpublished/trashed/system
 * document key (including a truncated trailing prefix ending in `…`) or raw `[[...]]` / `ade:` token.
 */
export function excerptMayLeakPrivateKey(
  excerpt: string,
  keySet: PublicWikilinkKeySet,
): boolean {
  if (!excerpt) return false;
  const lower = excerpt.toLowerCase();
  if (
    excerpt.includes("[[") ||
    lower.includes("ade:") ||
    lower.includes("doc_") ||
    lower.includes(".md") ||
    excerpt.includes("/") ||
    excerpt.includes("\\")
  ) {
    return true;
  }
  if (keySet.privateDocKeys.size === 0) return false;
  const isTruncated = excerpt.endsWith("…");
  const tail = isTruncated ? lower.slice(Math.max(0, lower.length - 80), -1).trimEnd() : "";
  for (const key of keySet.privateDocKeys) {
    if (key.length < 2) continue;
    if (lower.includes(key)) return true;
    if (isTruncated && tail.length > 0) {
      const minPrefix = Math.min(key.length, CJK_CHAR_RE.test(key) ? 2 : 4);
      for (let len = Math.min(key.length - 1, tail.length); len >= minPrefix; len -= 1) {
        if (tail.endsWith(key.slice(0, len))) return true;
      }
    }
  }
  return false;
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
  attachmentStore: Pick<InkadeDbKernel["blob"], "listDocumentArtifactsByDocument"> | undefined,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  markdown: string,
): Promise<string> {
  if (extractArtifactBlocks(markdown).length === 0) {
    return markdown;
  }
  const summaries = attachmentStore
    ? await attachmentStore.listDocumentArtifactsByDocument(workspaceId, documentId)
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
