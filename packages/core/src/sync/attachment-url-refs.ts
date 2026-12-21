import { asAttachmentId, isPrefixedId, type AttachmentId } from "../ids-pure.ts";

const ATTACHMENT_URL_PATTERN = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/g;

/**
 * Extracts deduplicated canonical `att_...` IDs referenced via `/api/v1/attachments/<id>/download` URLs.
 */
export function extractReferencedAttachmentIds(markdown: string): AttachmentId[] {
  if (!markdown) return [];
  const found = new Set<AttachmentId>();
  ATTACHMENT_URL_PATTERN.lastIndex = 0;
  let match = ATTACHMENT_URL_PATTERN.exec(markdown);
  while (match !== null) {
    const rawId = match[1];
    if (rawId && isPrefixedId("att", rawId)) {
      found.add(asAttachmentId(rawId));
    }
    match = ATTACHMENT_URL_PATTERN.exec(markdown);
  }
  return [...found];
}
