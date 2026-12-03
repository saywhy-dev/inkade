import type { DocumentRecord, PropertyFieldDefinition } from "@inkade/core";

export type ShareExpiryPreset = "never" | "24h" | "7d" | "30d";

/** Formats attachment byte counts into human-readable units. */
export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/** Computes an ISO expiry timestamp relative to now for share links. */
export function computeExpiryIso(preset: ShareExpiryPreset): string | null {
  if (preset === "never") return null;
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

export function escapeRegExp(input: string): string {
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

/** Builds a public share URL using the resolved host base URL. */
export function buildPublicShareUrl(baseUrl: string, token: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const path = `/share/${encodeURIComponent(token)}`;
  return trimmed ? `${trimmed}${path}` : path;
}

/** Builds an attachment download URL using the resolved API base URL. */
export function buildAttachmentDownloadUrl(baseUrl: string, attachmentId: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const path = `/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`;
  return trimmed ? `${trimmed}${path}` : path;
}

/** Formats an ISO timestamp concisely (`MM-DD HH:mm` or `YYYY-MM-DD HH:mm`). */
export function formatInspectorTimestamp(iso: string, includeYear = true): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 10);
  const formatted = new Date(ts).toISOString();
  return includeYear
    ? formatted.slice(0, 16).replace("T", " ")
    : formatted.slice(5, 16).replace("T", " ");
}

/** Returns required Space schema fields that are currently unset on a document. */
export function getMissingRequiredSchemaFields(
  doc: Pick<DocumentRecord, "properties"> | null | undefined,
  schemaFields: readonly PropertyFieldDefinition[],
): readonly PropertyFieldDefinition[] {
  if (!doc || schemaFields.length === 0) return [];
  return schemaFields.filter((field) => {
    if (!field.requiredByAgent) return false;
    const currentVal = doc.properties?.[field.key];
    return (
      currentVal === undefined ||
      currentVal === null ||
      currentVal === "" ||
      (Array.isArray(currentVal) && currentVal.length === 0)
    );
  });
}
