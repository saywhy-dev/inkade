import { ID_PREFIXES, asAttachmentId, isPrefixedId, type AttachmentId } from "../ids.ts";

/**
 * Matches canonical `att_*` references with a left boundary that rejects embedded/forged
 * prefixes such as `xatt_*`, `not-att_*` or `bdv_att_*`. The optional `attachment:` token and
 * `/api/v1/attachments/<id>/download` URLs are covered because the ID itself keeps the boundary.
 */
const ATTACHMENT_REFERENCE_RE = /(?<![A-Za-z0-9_-])(?:attachment:)?att_[A-Za-z0-9_-]+/g;
const ATTACHMENT_TOKEN_PREFIX = "attachment:";

/**
 * Extracts every valid, canonical `att_*` ID from Markdown or plain text, deduplicated in
 * first-appearance order. Texts without the `att_` marker skip regex work entirely.
 */
export function extractReferencedBlobIds(text: string): AttachmentId[] {
  if (!text.includes("att_")) return [];

  const found: AttachmentId[] = [];
  const seen = new Set<AttachmentId>();
  ATTACHMENT_REFERENCE_RE.lastIndex = 0;
  for (const match of text.matchAll(ATTACHMENT_REFERENCE_RE)) {
    const raw = match[0].startsWith(ATTACHMENT_TOKEN_PREFIX)
      ? match[0].slice(ATTACHMENT_TOKEN_PREFIX.length)
      : match[0];
    if (!isPrefixedId(ID_PREFIXES.attachment, raw)) continue;
    const id = asAttachmentId(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    found.push(id);
  }
  return found;
}
