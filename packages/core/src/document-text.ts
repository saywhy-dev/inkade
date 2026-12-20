import { isSystemSpaceId, type SpaceId } from "./ids.ts";
import { normalizeLineEndings, truncateText } from "./text.ts";
import type { DocumentVisibility } from "./types/common.ts";
import type { DocumentDisplayTitleInput } from "./types/document.ts";
import { DOCUMENT_VISIBILITIES } from "./types/common.ts";

/**
 * Identifies internal system backing documents (`visibility: "system_hidden"` or
 * `_system`-prefixed stores) that must remain hidden from normal
 * Library, Inbox, Search, and RAG user views unless explicitly requested for diagnostics.
 */
export function isSystemInternalDocument(doc: {
  readonly visibility?: DocumentVisibility | undefined;
  readonly spaceId?: SpaceId | string | null | undefined;
}): boolean {
  if (doc.visibility !== undefined) {
    return doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User;
  }
  return isSystemSpaceId(doc.spaceId);
}

/**
 * Resolves a human-friendly display title when a document has an empty stored title:
 * 1. Explicit non-empty `title`
 * 2. Cleaned first non-empty line of `excerpt` or `contentText` (up to 60 chars)
 * 3. Localized fallback label (`untitledLabel`, default `"Untitled"`)
 */
export function resolveDocumentDisplayTitle(
  doc: DocumentDisplayTitleInput,
  fallbackUntitled = "Untitled",
): string {
  const trimmedTitle = doc.title?.trim() ?? "";
  if (trimmedTitle.length > 0) {
    return trimmedTitle;
  }

  const candidateSource = doc.excerpt ?? doc.contentText ?? "";
  for (const rawLine of normalizeLineEndings(candidateSource).split("\n")) {
    const cleaned = rawLine
      .trim()
      .replace(/^(?:#{1,6}\s+|>\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) {
      return truncateText(cleaned, 60);
    }
  }

  return fallbackUntitled;
}

/**
 * Strips a leading `# Title` heading from Markdown when it matches the document's
 * canonical title, preventing duplicated H1s when the page renders an inline title.
 */
export function stripLeadingDuplicateTitle(markdown: string, title: string): string {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const safeTitle = typeof title === "string" ? title : "";
  if (!safeTitle.trim()) return safeMarkdown;
  const lines = safeMarkdown.split("\n");
  let idx = 0;
  while (idx < lines.length && lines[idx]?.trim() === "") {
    idx += 1;
  }
  const first = lines[idx]?.trim() ?? "";
  const match = /^#\s+(.+?)\s*#*\s*$/.exec(first);
  if (match && match[1]?.trim().toLowerCase() === safeTitle.trim().toLowerCase()) {
    const rest = lines.slice(idx + 1);
    while (rest.length > 0 && rest[0]?.trim() === "") {
      rest.shift();
    }
    return rest.join("\n");
  }
  return safeMarkdown;
}
