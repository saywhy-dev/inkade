import type { DocumentId } from "@inkade/core";
import { DEFAULT_BULK_CHUNK_SIZE } from "../../../application/command-pipeline.ts";
import { createFingerprintMatcher } from "../matching.ts";
import type { ImportedDocument } from "../types.ts";
import {
  importDocumentWriteCommand,
  type ImportCommitProgress,
  type ImportDocumentWriteInput,
  type ImportDocumentWriteState,
} from "./commands.ts";
import type { ImportCommitContext } from "./context.ts";
import { rewriteDocxMediaReferences, rewriteRelativeAttachmentReferences } from "./attachments.ts";
import type { ImportFolderSpaceIndex } from "./space-tree.ts";

export interface ImportedDocumentWriteResult {
  readonly createdDocumentIds: readonly DocumentId[];
  readonly updatedDocumentIds: readonly DocumentId[];
  readonly importedDocMap: ReadonlyMap<DocumentId, ImportedDocument>;
  readonly skippedCount: number;
}

/**
 * Pass 1 of the commit: writes every parsed document (create, overwrite, or skip per the conflict
 * policy) as one chunked command pipeline run, then hands the recorded documents to the rebind pass.
 * Every side effect (reindex, the single coalesced `import.committed` poke) stays queued on the
 * import's shared post-commit queue until both passes have committed.
 */
export async function writeImportedDocuments(
  ctx: ImportCommitContext,
  folderSpaces: ImportFolderSpaceIndex,
  progress: ImportCommitProgress = { committedDocumentCount: 0 },
): Promise<ImportedDocumentWriteResult> {
  const state: ImportDocumentWriteState = {
    createdDocumentIds: [],
    updatedDocumentIds: [],
    importedDocMap: new Map(),
    matchFingerprint: createFingerprintMatcher(
      ctx.deps.kernel.proseTree,
      ctx.principal.workspaceId,
      ctx.existingDocs,
      ctx.matchScope,
    ),
    progress,
    skippedCount: 0,
  };

  await ctx.commandPipeline.runBulkChunked(
    importDocumentWriteCommand(ctx, state),
    ctx.principal,
    buildImportDocumentInputs(ctx, folderSpaces),
    ctx.execCtx,
    { chunkSize: DEFAULT_BULK_CHUNK_SIZE },
  );

  // Register every restored document's source ID even when it has zero attachments so
  // `_inkade/relations.json` can resolve links involving plain/unattached documents.
  const docPathBySourceId = ctx.bundle.documentPathBySourceId;
  if (docPathBySourceId) {
    const docIdByPath = new Map<string, DocumentId>();
    for (const imported of state.importedDocMap.values()) {
      docIdByPath.set(imported.candidate.sourcePath, imported.doc.id);
    }
    for (const [sourceId, archivePath] of Object.entries(docPathBySourceId)) {
      const mappedId = docIdByPath.get(archivePath);
      if (mappedId) {
        ctx.importedDocIdBySourceId.set(sourceId, mappedId);
      }
    }
  }

  return {
    createdDocumentIds: state.createdDocumentIds,
    updatedDocumentIds: state.updatedDocumentIds,
    importedDocMap: state.importedDocMap,
    skippedCount: state.skippedCount,
  };
}

/**
 * Resolves one input per candidate before the bulk run: attachment references are rewritten once
 * here (never per chunk) and the target Space is a plain map lookup, so a 50-item `prepare` fan-out
 * cannot race on Space creation.
 */
function buildImportDocumentInputs(
  ctx: ImportCommitContext,
  folderSpaces: ImportFolderSpaceIndex,
): readonly ImportDocumentWriteInput[] {
  return ctx.bundle.docs.map((candidate) => {
    const effective =
      ctx.titleOverride && ctx.bundle.docs.length === 1
        ? { ...candidate, title: ctx.titleOverride }
        : candidate;
    return {
      candidate: effective,
      markdownBody: rewriteRelativeAttachmentReferences(
        rewriteDocxMediaReferences(
          effective.markdownBody,
          effective,
          ctx.attachmentDownloadByKey,
        ),
        effective,
        ctx.attachmentDownloadByKey,
      ),
      targetSpaceId: folderSpaces.spaceIdFor(effective),
    };
  });
}
