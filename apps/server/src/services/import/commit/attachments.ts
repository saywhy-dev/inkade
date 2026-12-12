import { basename } from "node:path";
import type {
  AttachmentId,
  DocumentId,
  EntityAttachmentRole,
} from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";
import type {
  AttachmentDownload,
  ImportedDocument,
  ParsedImportDocCandidate,
} from "../types.ts";

/**
 * Uploads every attachment of the bundle before documents are written, so Obsidian `![[img]]`
 * embeds and DOCX media can bind to a real download URL in the first pass. Returned ids feed the
 * batch rollback ledger.
 */
export async function uploadImportedAttachments(
  ctx: ImportCommitContext,
  writtenStorageKeys: string[] = [],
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
    writtenStorageKeys.push(uploaded.attachment.storageKey);
    attachmentIds.push(uploaded.attachment.id);
    const entry: AttachmentDownload = {
      url: uploaded.downloadUrl,
      filename: uploaded.attachment.filename,
    };
    ctx.attachmentDownloadByKey.set(att.sourcePath.toLowerCase(), entry);
    ctx.attachmentDownloadByKey.set(basename(att.sourcePath).toLowerCase(), entry);
    ctx.attachmentDownloadByKey.set(att.filename.toLowerCase(), entry);
    if (att.sourceAttachmentId) {
      ctx.attachmentIdBySourceId.set(att.sourceAttachmentId, uploaded.attachment.id);
    }
  }
  return { attachmentIds };
}

function isAttachmentRole(value: unknown): value is EntityAttachmentRole {
  return (
    value === "inline" ||
    value === "cover" ||
    value === "source_pdf" ||
    value === "companion"
  );
}

/**
 * Re-creates `entity_attachments` from the export inventory. Documents are matched by their
 * ZIP-relative source path (stable across imports), never by the original document id.
 */
export async function restoreImportedAttachmentBindings(
  ctx: ImportCommitContext,
  importedDocMap: ReadonlyMap<DocumentId, ImportedDocument>,
): Promise<number> {
  const manifest = ctx.bundle.attachmentManifest;
  if (!manifest) return 0;
  const docBySourcePath = new Map<string, ImportedDocument>();
  for (const imported of importedDocMap.values()) {
    docBySourcePath.set(imported.candidate.sourcePath, imported);
  }

  let restored = 0;
  const seen = new Set<string>();
  for (const item of manifest.attachments) {
    const newAttachmentId = ctx.attachmentIdBySourceId.get(item.attachmentId);
    if (!newAttachmentId) continue;
    for (const binding of item.bindings) {
      // Only first-class bindings become entity_attachments; a Markdown reference is restored
      // through the rewritten relative link, not by inventing a binding that never existed.
      if (binding.source !== "entity_attachment") continue;
      const imported = docBySourcePath.get(binding.documentPath);
      if (!imported) continue;
      const role = isAttachmentRole(binding.role) ? binding.role : "inline";
      const key = `${imported.doc.id}\u0000${newAttachmentId}\u0000${role}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await ctx.deps.entityAttachmentRepo.bindEntityAttachment(ctx.principal.workspaceId, {
        spaceId: imported.doc.spaceId,
        entityType: "document",
        entityId: imported.doc.id,
        attachmentId: newAttachmentId,
        role,
      });
      restored += 1;
    }
  }
  return restored;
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
