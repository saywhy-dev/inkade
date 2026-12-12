import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type AttachmentId,
  type AuditBatchId,
  type DocumentId,
  type DocumentRecord,
  type ImportCommitInput,
  type ImportCommitResult,
  type ImportConflictPolicy,
  type ImportPreviewInput,
  type ImportPreviewResult,
  type Space,
  type SpaceId,
} from "@inkade/core";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import { parseImportBundle } from "./import/bundle.ts";
import {
  restoreImportedAttachmentBindings,
  uploadImportedAttachments,
} from "./import/commit/attachments.ts";
import { createImportCommitContext } from "./import/commit/context.ts";
import { writeImportedDocuments } from "./import/commit/doc-writer.ts";
import { assertImportCommitScope } from "./import/commit/scope-preflight.ts";
import { createSpaceTree } from "./import/commit/space-tree.ts";
import { rebindImportedLinks } from "./import/commit/wikilink-rebind.ts";
import { planImportPreview } from "./import/preview.ts";
import { resolveTargetSpace } from "./import/target-space.ts";
import type { ImportServiceDeps } from "./import/types.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";

export type { ImportServiceDeps } from "./import/types.ts";

/**
 * Import pipeline entry point. Parsing lives in `./import/parsers/*` (one module per format) and
 * committing in `./import/commit/*` (space tree → attachments → documents → link rebind), so this
 * class only resolves targets and sequences the stages.
 */
export class ImportService {
  constructor(private readonly deps: ImportServiceDeps) {}

  async previewImport(
    principal: Principal,
    input: ImportPreviewInput,
  ): Promise<ImportPreviewResult> {
    return planImportPreview(this.deps, principal, input);
  }

  async commitImport(
    principal: Principal,
    input: ImportCommitInput,
    ctx?: ExecutionContext,
  ): Promise<ImportCommitResult> {
    return this.commitImportInternal(principal, input, undefined, ctx);
  }

  async importSingleDocx(
    principal: Principal,
    options: {
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly spaceId?: SpaceId | undefined;
      readonly title?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly conflictPolicy?: ImportConflictPolicy | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<{
    readonly document: DocumentRecord;
    readonly attachmentIds: readonly AttachmentId[];
    readonly batchId: AuditBatchId;
    readonly warnings: readonly string[];
  }> {
    const cleanFilename = options.filename.trim() || "document.docx";
    const payloadBase64 = Buffer.from(options.bytes).toString("base64");
    const result = await this.commitImportInternal(
      principal,
      {
        format: "docx",
        filename: cleanFilename,
        payloadBase64,
        ...(options.spaceId ? { targetSpaceId: options.spaceId } : {}),
        conflictPolicy: options.conflictPolicy ?? "rename",
        ...(options.tags && options.tags.length > 0 ? { defaultTags: [...options.tags] } : {}),
      },
      options.title?.trim() || undefined,
      ctx,
    );
    const targetDocId = result.createdDocumentIds[0] ?? result.updatedDocumentIds[0];
    if (!targetDocId) {
      throw new InkadeError("CONFLICT", "DOCX import was skipped due to conflict policy");
    }
    const document = await this.deps.documentService.getDocument(principal, targetDocId);
    return {
      document,
      attachmentIds: result.attachmentIds,
      batchId: result.batchId,
      warnings: result.warnings,
    };
  }

  /** Runs the parse → space tree → attachments → documents → rebind stages in one audited batch. */
  private async commitImportInternal(
    principal: Principal,
    input: ImportCommitInput,
    titleOverride?: string,
    ctx?: ExecutionContext,
  ): Promise<ImportCommitResult> {
    const transport = ctx?.transport ?? "system";
    const bundle = parseImportBundle(input);
    const { space: rootSpace } = await resolveTargetSpace(
      this.deps,
      principal,
      input.targetSpaceId,
      input.format,
    );
    const batchId: AuditBatchId = createId(ID_PREFIXES.auditBatch);
    const commitCtx = createImportCommitContext({
      deps: this.deps,
      principal,
      input,
      batchId,
      transport,
      policy: input.conflictPolicy ?? "rename",
      titleOverride: titleOverride?.trim() || undefined,
      bundle,
      execCtx: ctx,
      suppressedCtx: createExecutionContext({
        transport,
        batchId,
        executionMode: "autonomous",
        suppressAudit: true,
        ...(ctx?.bridgeContext ? { bridgeContext: ctx.bridgeContext } : {}),
      }),
      rootSpace,
      allSpaces: await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
      existingDocs: await this.deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      }),
    });

    assertImportCommitScope(commitCtx);

    const writtenStorageKeys: string[] = [];
    const committed = await this.deps.tx
      .runInTx(async () => {
        const spaceTree = await createSpaceTree(commitCtx);
        const { attachmentIds } = await uploadImportedAttachments(commitCtx, writtenStorageKeys);
        const docs = await writeImportedDocuments(commitCtx, spaceTree.ensureFolderSpace);
        const restoredBindingsCount = await restoreImportedAttachmentBindings(
          commitCtx,
          docs.importedDocMap,
        );
        const wikilinksReboundCount = await rebindImportedLinks(commitCtx, docs.importedDocMap);
        return { spaceTree, attachmentIds, docs, restoredBindingsCount, wikilinksReboundCount };
      })
      .catch(async (err: unknown) => {
        await this.deps.attachmentService.deleteBlobsByStorageKeys(writtenStorageKeys);
        throw err;
      });

    if (ctx?.auditSink) {
      ctx.auditSink.recorded = true;
    }
    this.publishCommitted(principal, rootSpace, batchId, committed.docs);

    return {
      batchId,
      format: input.format,
      createdDocumentIds: [...committed.docs.createdDocumentIds],
      updatedDocumentIds: [...committed.docs.updatedDocumentIds],
      skippedCount: committed.docs.skippedCount,
      createdSpaceIds: [...committed.spaceTree.createdSpaceIds],
      attachmentIds: [...committed.attachmentIds],
      schemaUpdatedSpaceIds: [...committed.spaceTree.schemaUpdatedSpaceIds],
      wikilinksReboundCount: committed.wikilinksReboundCount,
      warnings: bundle.warnings,
      ...(bundle.attachmentRestore
        ? {
            attachmentRestore: {
              ...bundle.attachmentRestore,
              restoredCount: committed.attachmentIds.length,
            },
          }
        : {}),
    };
  }

  private publishCommitted(
    principal: Principal,
    rootSpace: Space,
    batchId: AuditBatchId,
    docs: {
      readonly createdDocumentIds: readonly DocumentId[];
      readonly updatedDocumentIds: readonly DocumentId[];
    },
  ): void {
    this.deps.sseHub.publish({
      type: "import.committed",
      workspaceId: principal.workspaceId,
      spaceId: rootSpace.id,
      actorType: principal.actorType,
      payload: {
        batchId,
        createdCount: docs.createdDocumentIds.length,
        updatedCount: docs.updatedDocumentIds.length,
      },
    });
  }
}
