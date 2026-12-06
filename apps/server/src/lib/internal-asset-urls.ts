import { basename } from "node:path";

export const INTERNAL_ATTACHMENT_UPLOAD_PATH = "/api/v1/attachments" as const;

const ATTACHMENT_DOWNLOAD_PATH_RE = /\/api\/v1\/attachments\/([^/?#]+)\/download/i;
const ATTACHMENT_DOWNLOAD_GLOBAL_RE =
  /(?:https?:\/\/[^/\s)"']+)?(\/api\/v1\/attachments\/([a-zA-Z0-9_-]+)\/download)/g;
const PDF_ASSET_FILE_PATH_RE = /\/api\/v1\/pdf-assets\/([^/?#]+)\/file/i;

export function buildAttachmentDownloadUrl(attachmentId: string): string {
  return `/api/v1/attachments/${attachmentId}/download`;
}

export function parseAttachmentDownloadUrl(rawUrl: string): string | null {
  const match = ATTACHMENT_DOWNLOAD_PATH_RE.exec(rawUrl.trim());
  return match?.[1] ?? null;
}

export interface ExtractedAttachmentUrlRef {
  readonly rawUrl: string;
  readonly normalizedUrl: string;
  readonly attachmentId: string;
}

export function extractAttachmentDownloadRefsFromMarkdown(
  markdown: string,
): ExtractedAttachmentUrlRef[] {
  if (!markdown.includes("/api/v1/attachments/")) {
    return [];
  }
  const seenUrls = new Set<string>();
  const refs: ExtractedAttachmentUrlRef[] = [];
  for (const match of markdown.matchAll(ATTACHMENT_DOWNLOAD_GLOBAL_RE)) {
    const rawUrl = match[0];
    const attachmentId = match[2];
    if (!rawUrl || !attachmentId || seenUrls.has(rawUrl)) continue;
    seenUrls.add(rawUrl);
    refs.push({
      rawUrl,
      normalizedUrl: buildAttachmentDownloadUrl(attachmentId),
      attachmentId,
    });
  }
  return refs;
}

export function buildPdfAssetFileUrl(assetId: string): string {
  return `/api/v1/pdf-assets/${assetId}/file`;
}

export function parsePdfAssetFileUrl(rawUrl: string): string | null {
  const match = PDF_ASSET_FILE_PATH_RE.exec(rawUrl.trim());
  return match?.[1] ?? null;
}

export function normalizeAttachmentFilename(
  rawFilename: string,
  fallback = "attachment.bin",
): string {
  return basename(rawFilename.trim() || fallback);
}
