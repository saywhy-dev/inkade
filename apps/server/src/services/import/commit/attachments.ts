import { basename } from "node:path";
import {
  ASSET_KINDS,
  CORE_ENTITY_TYPES,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  OBJECT_BLOB_ROLES,
  type AssetKind,
  type AttachmentId,
  type DocumentId,
  type ObjectBlobRole,
  type OpenEntityType,
  type WorkspaceTaskAttachmentBinding,
} from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";
import { prepareInlineBlobRefs } from "../../inline-blob-refs.ts";
import { hasScopeAccess } from "../../scope-guard.ts";
import { recordImportDiagnostic } from "../diagnostics.ts";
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
  // Lock-free authorization of freshly uploaded blobs before any binding pass runs.
  const prepared = await prepareInlineBlobRefs(
    ctx.deps.kernel,
    ctx.principal,
    [],
    ctx.allSpaces,
    attachmentIds,
  );
  for (const id of prepared.authorizedBlobIds) ctx.authorizedAttachmentIds.add(id);
  return { attachmentIds };
}

function isAttachmentRole(value: unknown): value is ObjectBlobRole {
  return OBJECT_BLOB_ROLES.is(value);
}

function isAssetKind(value: unknown): value is AssetKind {
  return typeof value === "string" && (ASSET_KINDS.values as readonly string[]).includes(value);
}

/**
 * Re-creates `object_blobs` from the export inventory. Documents are matched by their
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

  const assetMetadataByKey = new Map(
    (ctx.bundle.documentAssetMetadata ?? []).map((entry) => [
      `${entry.attachmentId}\u0000${entry.documentPath}`,
      entry,
    ]),
  );
  let restored = 0;
  const seen = new Set<string>();
  for (const item of manifest.attachments) {
    const newAttachmentId = ctx.attachmentIdBySourceId.get(item.attachmentId);
    if (!newAttachmentId || !ctx.authorizedAttachmentIds.has(newAttachmentId)) {
      recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "missing_attachment",
        entryPath: item.entryPath,
        itemId: item.attachmentId,
        message: `Attachment "${item.attachmentId}" could not be bound because its uploaded blob is unavailable.`,
      });
      continue;
    }
    for (const binding of item.bindings) {
      // Only first-class bindings become object_blobs; a Markdown reference is restored
      // through the rewritten relative link, not by inventing a binding that never existed.
      if (binding.source !== "entity_attachment" && binding.source !== "document_asset") {
        continue;
      }
      // Task bindings are restored after `commitImportedTasksAndRelations` populates task ID maps.
      if (binding.entityType === CORE_ENTITY_TYPES.byKey.Task) {
        continue;
      }
      const imported = docBySourcePath.get(binding.documentPath);
      if (!imported) {
        recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
          manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          severity: "error",
          code: "missing_document",
          entryPath: binding.documentPath,
          itemId: item.attachmentId,
          message: `Attachment "${item.attachmentId}" binding references missing document "${binding.documentPath}".`,
        });
        continue;
      }
      if (typeof binding.documentId === "string" && binding.documentId.trim().length > 0) {
        ctx.importedDocIdBySourceId.set(binding.documentId.trim(), imported.doc.id);
      }

      if (binding.source === "entity_attachment") {
        const role = isAttachmentRole(binding.role) ? binding.role : "inline";
        let entityType: OpenEntityType = CORE_ENTITY_TYPES.byKey.Document;
        let entityId: string = imported.doc.id;
        if (binding.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode || binding.nodeId) {
          const mappedNodeId = binding.nodeId
            ? ctx.outlineNodeIdBySourceId.get(binding.nodeId)
            : undefined;
          if (!mappedNodeId) {
            recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
              manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
              severity: "error",
              code: "missing_outline_node",
              entryPath: binding.documentPath,
              itemId: binding.nodeId ?? item.attachmentId,
              message: `Attachment "${item.attachmentId}" binding references missing outline node "${binding.nodeId ?? "unknown"}" in "${binding.documentPath}".`,
            });
            continue;
          }
          entityType = CORE_ENTITY_TYPES.byKey.OutlineNode;
          entityId = mappedNodeId;
        }
        const key = `${entityType}:${entityId}\u0000${newAttachmentId}\u0000${role}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await ctx.deps.kernel.blob.bindEntityAttachment(ctx.principal.workspaceId, {
          spaceId: imported.doc.spaceId,
          entityType,
          entityId,
          attachmentId: newAttachmentId,
          role,
        });
      } else {
        const assetKind: AssetKind = isAssetKind(binding.assetKind)
          ? binding.assetKind
          : item.mimeType.startsWith("audio/")
            ? "audio"
            : "pdf";
        const key = `document_asset:${imported.doc.id}\u0000${newAttachmentId}\u0000${assetKind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const metadata = assetMetadataByKey.get(
          `${item.attachmentId}\u0000${binding.documentPath}`,
        );
        await ctx.deps.kernel.blob.createDocumentAsset(ctx.principal.workspaceId, {
          attachmentId: newAttachmentId,
          companionDocumentId: imported.doc.id,
          assetKind,
          ...(metadata
            ? {
                pageCount: metadata.pageCount,
                annotations: metadata.annotations,
                extractedPages: metadata.extractedPages,
              }
            : {}),
        });
      }
      restored += 1;
    }
  }
  return restored;
}

/**
 * Restores task-level `object_blobs` bindings after `commitImportedTasksAndRelations` has
 * populated `importedTaskIdBySourceId`, enforcing fail-closed write scope checks on each task.
 */
export async function restoreImportedTaskAttachmentBindings(
  ctx: ImportCommitContext,
): Promise<number> {
  const manifest = ctx.bundle.attachmentManifest;
  if (!manifest) return 0;

  let restored = 0;
  const seen = new Set<string>();
  const taskEntityType = CORE_ENTITY_TYPES.byKey.Task;

  for (const item of manifest.attachments) {
    const taskBindings = item.bindings.filter(
      (binding): binding is WorkspaceTaskAttachmentBinding =>
        binding.entityType === taskEntityType && binding.source === "entity_attachment",
    );
    if (taskBindings.length === 0) continue;

    const newAttachmentId = ctx.attachmentIdBySourceId.get(item.attachmentId);
    if (!newAttachmentId || !ctx.authorizedAttachmentIds.has(newAttachmentId)) {
      const alreadyReported = ctx.manifestDiagnostics.some(
        (diag) =>
          diag.manifestPath === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH &&
          diag.code === "missing_attachment" &&
          diag.itemId === item.attachmentId,
      );
      if (!alreadyReported) {
        recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
          manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          severity: "error",
          code: "missing_attachment",
          entryPath: item.entryPath,
          itemId: item.attachmentId,
          message: `Attachment "${item.attachmentId}" could not be bound to a task because its uploaded blob is unavailable.`,
        });
      }
      continue;
    }

    for (const binding of taskBindings) {
      const sourceTaskId = typeof binding.entityId === "string" ? binding.entityId.trim() : "";
      const mappedTaskId = sourceTaskId ? ctx.importedTaskIdBySourceId.get(sourceTaskId) : undefined;
      if (!mappedTaskId) {
        recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
          manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: item.entryPath,
          itemId: sourceTaskId || item.attachmentId,
          message: `Attachment "${item.attachmentId}" binding references missing task "${sourceTaskId || "unknown"}".`,
        });
        continue;
      }

      const task = await ctx.deps.kernel.work.getTaskById(ctx.principal.workspaceId, mappedTaskId);
      if (!task) {
        recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
          manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: item.entryPath,
          itemId: sourceTaskId,
          message: `Attachment "${item.attachmentId}" binding references unavailable task "${sourceTaskId}".`,
        });
        continue;
      }

      if (
        !hasScopeAccess(
          ctx.principal.scope,
          "write",
          {
            entityType: taskEntityType,
            spaceId: task.spaceId,
            tags: task.tags,
            trustTier: task.trustTier,
          },
          ctx.allSpaces,
        )
      ) {
        recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
          manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          severity: "error",
          code: "denied_link",
          entryPath: item.entryPath,
          itemId: sourceTaskId,
          message: `Attachment "${item.attachmentId}" could not be bound to task "${sourceTaskId}" due to insufficient scope permissions.`,
        });
        continue;
      }

      const role = isAttachmentRole(binding.role) ? binding.role : "inline";
      const key = `${taskEntityType}:${task.id}\u0000${newAttachmentId}\u0000${role}`;
      if (seen.has(key)) continue;
      seen.add(key);

      await ctx.deps.kernel.blob.bindEntityAttachment(ctx.principal.workspaceId, {
        spaceId: task.spaceId,
        entityType: taskEntityType,
        entityId: task.id,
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
