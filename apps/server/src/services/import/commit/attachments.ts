import { resolve, sep } from "node:path";
import { InkadeError, type AttachmentId } from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";
import type { AttachmentDownload, ParsedImportDocCandidate } from "../types.ts";

/**
 * Uploads every attachment of the bundle before documents are written, so Obsidian `![[img]]`
 * embeds and DOCX media can bind to a real download URL in the first pass. Returned ids feed the
 * batch rollback ledger.
 */
export async function uploadImportedAttachments(
  ctx: ImportCommitContext,
  writtenBlobPaths: string[] = [],
): Promise<{
  readonly attachmentIds: readonly AttachmentId[];
}> {
  const attachmentIds: AttachmentId[] = [];
  for (const att of ctx.bundle.attachments) {
    const uploaded = await ctx.deps.attachmentService.uploadAttachment(ctx.principal, {
      filename: att.filename,
      mimeType: att.mimeType,
      bytes: att.bytes,
    });
    if (uploaded.idempotentReplay !== true) {
      writtenBlobPaths.push(
        resolveImportedAttachmentBlobPath(
          uploaded.attachment.storageKey,
          ctx.deps.attachmentService.dataDir,
        ),
      );
    }
    attachmentIds.push(uploaded.attachment.id);
    const entry: AttachmentDownload = {
      url: uploaded.downloadUrl,
      filename: uploaded.attachment.filename,
    };
    ctx.attachmentDownloadByKey.set(att.sourcePath.toLowerCase(), entry);
    ctx.attachmentDownloadByKey.set(att.filename.toLowerCase(), entry);
  }
  return { attachmentIds };
}

/** Resolves a freshly written blob path so a failed transaction can remove its orphaned file. */
function resolveImportedAttachmentBlobPath(storageKey: string, dataDir: string): string {
  const attachmentsRoot = resolve(dataDir, "attachments");
  const blobPath = resolve(attachmentsRoot, storageKey);
  const rootWithSep = attachmentsRoot.endsWith(sep)
    ? attachmentsRoot
    : `${attachmentsRoot}${sep}`;
  if (!blobPath.startsWith(rootWithSep)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid attachment storage key");
  }
  return blobPath;
}

/** Replaces DOCX `docx-media://` placeholders with the uploaded attachment download URLs. */
export function rewriteDocxMediaReferences(
  markdown: string,
  candidate: ParsedImportDocCandidate,
  attachmentDownloadByKey: ReadonlyMap<string, AttachmentDownload>,
): string {
  if (!candidate.docxMediaRewrites || candidate.docxMediaRewrites.length === 0) {
    return markdown;
  }
  let next = markdown;
  for (const rewrite of candidate.docxMediaRewrites) {
    const uploaded = attachmentDownloadByKey.get(rewrite.attachmentKey.toLowerCase());
    if (!uploaded) continue;
    next = next.replaceAll(rewrite.placeholderUrl, uploaded.url);
  }
  return next;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Binds relative Markdown media links from an exported workspace ZIP to newly uploaded attachments. */
export function rewriteRelativeAttachmentReferences(
  markdown: string,
  candidate: ParsedImportDocCandidate,
  attachmentDownloadByKey: ReadonlyMap<string, AttachmentDownload>,
): string {
  const targets = candidate.relativeAttachmentRefs ?? [];
  if (targets.length === 0) return markdown;
  let next = markdown;
  for (const target of targets) {
    const uploaded =
      attachmentDownloadByKey.get(target.toLowerCase()) ??
      attachmentDownloadByKey.get(target.split("/").pop()?.toLowerCase() ?? "");
    if (!uploaded) continue;
    // Look only at the destination; a following title attribute stays byte-for-byte intact.
    const linkTarget = new RegExp(`\\]\\(${escapeRegExp(target)}(?=\\s|\\))`, "g");
    next = next.replace(linkTarget, () => `](${uploaded.url}`);
  }
  return next;
}
