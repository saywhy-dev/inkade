import { createHash } from "node:crypto";
import { posix } from "node:path";
import {
  asAttachmentId,
  INKADE_ERROR_CODES,
  InkadeError,
  type WorkspaceAttachmentBinding,
  type WorkspaceAttachmentEntry,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import { isUnrestrictedAdmin } from "../scope-guard.ts";
import {
  AttachmentStageSession,
  classifyAttachmentStreamFailure,
  type StreamingZipWriter,
} from "./streaming-zip-writer.ts";

/**
 * Builds a collision-free ZIP path for an attachment binary. `basename` plus the restrictive
 * allowlist keeps `..`, absolute paths, and driver separators out of the archive entry name.
 */
function attachmentEntryPath(attachmentId: string, rawFilename: string): string {
  const basename = rawFilename.split(/[\\/]/).pop() ?? "";
  const extname = posix.extname(basename);
  const safeStem =
    basename
      .slice(0, basename.length - extname.length)
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^[._-]+|[._-]+$/g, "")
      .slice(0, 80) || "file";
  const safeExt = extname
    ? `.${extname.slice(1).replace(/[^A-Za-z0-9]+/g, "").slice(0, 12)}`
    : "";
  return `_attachments/${attachmentId}-${safeStem}${safeExt === "." ? "" : safeExt}`;
}

function isBudgetError(err: unknown): boolean {
  return (
    err instanceof InkadeError &&
    err.code === INKADE_ERROR_CODES.byKey.ValidationError &&
    typeof err.details === "object" &&
    err.details !== null &&
    ("maxTotalBytes" in err.details || "maxEntries" in err.details || "maxCompressedBytes" in err.details)
  );
}

/**
 * Streams each authorized attachment through `resolveDownloadBlob -> openReadStream` into a
 * private staging file with incremental SHA-256 verification before pushing into `writer`.
 * Corrupt/truncated/missing blobs never emit broken ZIP entries and are recorded in
 * `missingAttachments` so the manifest reports `partial` honestly.
 */
export async function streamWorkspaceAttachments(input: {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService: AttachmentService | undefined;
  readonly bindingsByAttachmentId: ReadonlyMap<string, readonly WorkspaceAttachmentBinding[]>;
  readonly liveAttachmentIds: ReadonlySet<string>;
  readonly writer: StreamingZipWriter;
  readonly stageSession: AttachmentStageSession;
}): Promise<{
  readonly entryByAttachmentId: Map<string, string>;
  readonly manifestAttachments: WorkspaceAttachmentEntry[];
  readonly missingAttachments: WorkspaceMissingAttachment[];
}> {
  const {
    kernel,
    principal,
    attachmentService,
    bindingsByAttachmentId,
    liveAttachmentIds,
    writer,
    stageSession,
  } = input;
  const entryByAttachmentId = new Map<string, string>();
  const manifestAttachments: WorkspaceAttachmentEntry[] = [];
  const missingAttachments: WorkspaceMissingAttachment[] = [];
  if (!attachmentService) {
    return { entryByAttachmentId, manifestAttachments, missingAttachments };
  }

  for (const [attachmentId, bindings] of bindingsByAttachmentId) {
    const attachmentIdTyped = asAttachmentId(attachmentId);
    // Fail-closed authorization gate before opening blob streams: out-of-scope ids are never
    // packaged, hashed, or exposed in the manifest.
    try {
      await attachmentService.getAttachment(principal, attachmentIdTyped);
    } catch (err) {
      if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.Forbidden) continue;
      if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
        const existsInSnapshot =
          liveAttachmentIds.has(attachmentId) ||
          (await kernel.blob.getAttachmentById(principal.workspaceId, attachmentIdTyped)) !== null;
        if (existsInSnapshot) continue;
        const ownedByExportedDoc = bindings.some(
          (b) => b.source === "entity_attachment" || b.source === "document_asset",
        );
        if (isUnrestrictedAdmin(principal) || ownedByExportedDoc) {
          missingAttachments.push({ attachmentId, reason: "missing_file" });
        }
        continue;
      }
      missingAttachments.push({ attachmentId, reason: classifyAttachmentStreamFailure(err) });
      continue;
    }

    try {
      if (typeof attachmentService.resolveDownloadBlob === "function") {
        const resolved = await attachmentService.resolveDownloadBlob(principal, attachmentIdTyped);
        const staged = await stageSession.stageFromBlobHandle(
          resolved,
          writer.getRemainingTotalBytes(),
        );
        if (!staged.ok) {
          missingAttachments.push({ attachmentId, reason: staged.reason });
          continue;
        }
        const entryPath = attachmentEntryPath(staged.attachment.id, staged.attachment.filename);
        await writer.addFileHandleEntry(entryPath, staged.stageHandle, staged.byteSize, {
          filename: staged.attachment.filename,
          mimeType: staged.attachment.mimeType,
        });
        entryByAttachmentId.set(staged.attachment.id, entryPath);
        manifestAttachments.push({
          attachmentId: staged.attachment.id,
          entryPath,
          filename: staged.attachment.filename,
          mimeType: staged.attachment.mimeType,
          byteSize: staged.byteSize,
          sha256: staged.sha256,
          bindings: [...bindings],
        });
        continue;
      }

      const { attachment, bytes } = await attachmentService.downloadAttachment(
        principal,
        attachmentIdTyped,
      );
      if (bytes.byteLength !== attachment.byteSize) {
        missingAttachments.push({ attachmentId, reason: "byte_size_mismatch" });
        continue;
      }
      const actualSha256 = createHash("sha256").update(bytes).digest("hex");
      if (actualSha256 !== attachment.sha256) {
        missingAttachments.push({ attachmentId, reason: "hash_mismatch" });
        continue;
      }
      const entryPath = attachmentEntryPath(attachment.id, attachment.filename);
      await writer.addBytesEntry(entryPath, bytes, {
        filename: attachment.filename,
        mimeType: attachment.mimeType,
      });
      entryByAttachmentId.set(attachment.id, entryPath);
      manifestAttachments.push({
        attachmentId: attachment.id,
        entryPath,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        byteSize: bytes.byteLength,
        sha256: actualSha256,
        bindings: [...bindings],
      });
    } catch (err) {
      if (isBudgetError(err)) throw err;
      missingAttachments.push({ attachmentId, reason: classifyAttachmentStreamFailure(err) });
    }
  }

  return { entryByAttachmentId, manifestAttachments, missingAttachments };
}
