import {
  extractWikilinks,
  PROPERTY_FIELD_TYPES,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { formatTimestamp } from "../../shell/dates.ts";

export interface OutboundRelationItem {
  readonly key: string;
  readonly targetId: DocumentId;
  readonly title: string;
  readonly kind: DocumentSummary["kind"];
  readonly label?: string | undefined;
}

/** Resolves schema relations and canonical Markdown wikilinks from a document to workspace docs. */
export function buildOutboundRelations(
  doc: Pick<DocumentRecord, "id" | "properties" | "contentMarkdown">,
  allDocs: readonly DocumentSummary[],
  schemaFields: readonly PropertyFieldDefinition[],
): readonly OutboundRelationItem[] {
  const items: OutboundRelationItem[] = [];
  const seenDocIds = new Set<string>();
  const docById = new Map(allDocs.map((d) => [d.id, d]));

  for (const field of schemaFields) {
    if (field.type !== PROPERTY_FIELD_TYPES.byKey.RelationDoc) continue;
    const rawVal = doc.properties?.[field.key];
    if (typeof rawVal !== "string" || !rawVal) continue;
    const matched = docById.get(rawVal as DocumentId);
    if (!matched || matched.id === doc.id) continue;
    seenDocIds.add(matched.id);
    items.push({
      key: `${field.key}:${matched.id}`,
      targetId: matched.id,
      title: matched.title,
      kind: matched.kind,
      label: field.label,
    });
  }

  const wikilinks = extractWikilinks(doc.contentMarkdown);
  if (wikilinks.length > 0) {
    const eligibleDocs = allDocs.filter(
      (candidate) => candidate.trashedAt === null && candidate.id !== doc.id,
    );
    for (const wikilink of wikilinks) {
      const matched = findWorkspaceDocByTarget(
        eligibleDocs,
        wikilink.targetSlugOrTitle,
        (candidate) => resolveDocumentDisplayTitle(candidate),
      );
      if (!matched || seenDocIds.has(matched.id)) continue;
      seenDocIds.add(matched.id);
      items.push({
        key: `wiki:${matched.id}`,
        targetId: matched.id,
        title: matched.title,
        kind: matched.kind,
      });
    }
  }

  return items;
}

export type ShareExpiryPreset = "never" | "24h" | "7d" | "30d";

export const SHARE_EXPIRY_LABEL_KEYS = {
  never: "inspector.shareExpiryNever",
  "24h": "inspector.shareExpiry24h",
  "7d": "inspector.shareExpiry7d",
  "30d": "inspector.shareExpiry30d",
} as const satisfies Readonly<Record<ShareExpiryPreset, string>>;

/** Computes an ISO expiry timestamp relative to now for share links. */
export function computeExpiryIso(preset: ShareExpiryPreset): string | null {
  if (preset === "never") return null;
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces the first unprotected occurrence of `targetTitle` with a `[[wikilink]]`. */
export function insertWikilinkOnce(text: string, targetTitle: string): string | null {
  const escaped = escapeRegExp(targetTitle);
  const protectedOrTarget = new RegExp(
    "(```[\\s\\S]*?```|`[^`\\n]*`|\\[\\[[^[\\]]*\\]\\]|\\[[^\\]\\n]*\\]\\([^)\\n]*\\))|(" +
      escaped +
      ")",
    "gi",
  );
  let replaced = false;
  const next = text.replace(protectedOrTarget, (full, protectedSpan, matchedTarget) => {
    if (protectedSpan || replaced || !matchedTarget) return full;
    replaced = true;
    return matchedTarget === targetTitle
      ? `[[${targetTitle}]]`
      : `[[${targetTitle}|${matchedTarget}]]`;
  });
  return replaced ? next : null;
}

/** Builds an attachment download URL using the resolved API base URL. */
export function buildAttachmentDownloadUrl(baseUrl: string, attachmentId: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const path = `/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`;
  return trimmed ? `${trimmed}${path}` : path;
}

/** Formats an ISO timestamp concisely in the viewer's local time (`MM-DD HH:mm` / `YYYY-MM-DD HH:mm`). */
export function formatInspectorTimestamp(iso: string, includeYear = true): string {
  return formatTimestamp(iso, { variant: includeYear ? "local-full" : "local-short" });
}

/** Returns true when a Space schema field is unset/blank. */
export function isSchemaFieldValueMissing(
  field: Pick<PropertyFieldDefinition, "key">,
  properties: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  const currentVal = properties?.[field.key];
  return (
    currentVal === undefined ||
    currentVal === null ||
    currentVal === "" ||
    (Array.isArray(currentVal) && currentVal.length === 0)
  );
}

/** Returns required Space schema fields that are currently unset on a document. */
export function getMissingRequiredSchemaFields(
  doc: Pick<DocumentRecord, "properties"> | null | undefined,
  schemaFields: readonly PropertyFieldDefinition[],
): readonly PropertyFieldDefinition[] {
  if (!doc || schemaFields.length === 0) return [];
  return schemaFields.filter(
    (field) => field.requiredByAgent && isSchemaFieldValueMissing(field, doc.properties),
  );
}
