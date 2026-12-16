import { asAttachmentId, extractReferencedBlobIds, type AttachmentId } from "@inkade/core";

const ATTACHMENT_URL_PATTERN = /(\/api\/v1\/attachments\/)(att_[A-Za-z0-9_-]+)/g;
const ATTACHMENT_TOKEN_PATTERN = /(?<![A-Za-z0-9_-])(attachment:)(att_[A-Za-z0-9_-]+)/g;

export function rewriteAttachmentTokens(
  text: string,
  idMap: ReadonlyMap<string, string>,
): string {
  if (!text || idMap.size === 0 || !text.includes("att_")) return text;
  const withUrls = text.replace(ATTACHMENT_URL_PATTERN, (_full, prefix: string, attId: string) => {
    const mapped = idMap.get(attId) ?? attId;
    return `${prefix}${mapped}`;
  });
  return withUrls.replace(ATTACHMENT_TOKEN_PATTERN, (_full, prefix: string, attId: string) => {
    const mapped = idMap.get(attId) ?? attId;
    return `${prefix}${mapped}`;
  });
}

export function extractReferencedAttachmentIds(
  text: string,
  validAttachmentIds: ReadonlySet<string>,
): AttachmentId[] {
  if (!text) return [];
  return extractReferencedBlobIds(text)
    .filter((attId) => validAttachmentIds.has(attId))
    .map((attId) => asAttachmentId(attId));
}
