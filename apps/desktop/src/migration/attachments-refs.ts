import { asAttachmentId } from "@inkade/core";
import type { AttachmentId } from "@inkade/core";

const ATTACHMENT_URL_PATTERN = /(\/api\/v1\/attachments\/)(att_[A-Za-z0-9_-]+)/g;

export function extractReferencedAttachmentIds(
  text: string,
  validAttachmentIds: ReadonlySet<string>,
): AttachmentId[] {
  if (!text) return [];
  const found = new Set<AttachmentId>();
  for (const match of text.matchAll(ATTACHMENT_URL_PATTERN)) {
    const rawId = match[2];
    if (rawId && validAttachmentIds.has(rawId)) {
      found.add(asAttachmentId(rawId));
    }
  }
  return Array.from(found);
}
