import {
  createId,
  ID_PREFIXES,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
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
  type StandaloneObjectImportReport,
  EXECUTION_MODES,
  IMPORT_FORMATS,
} from "@inkade/core";
import { createCommandPipeline, type CommandPipeline } from "../application/command-pipeline.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import {
  createPostCommitQueue,
  type PostCommitFlushDeps,
} from "../application/post-commit.ts";
import type { Principal } from "../types.ts";
import { parseImportBundle } from "./import/bundle.ts";
import { recordImportDiagnostic, resolveImportCompleteness } from "./import/diagnostics.ts";
import { collectPayloadEntries } from "./import/payload.ts";
import {
  restoreImportedAttachmentBindings,
  restoreImportedTaskAttachmentBindings,
  uploadImportedAttachments,
} from "./import/commit/attachments.ts";
import type { ImportCommitProgress } from "./import/commit/commands.ts";
import { createImportCommitContext, type ImportCommitContext } from "./import/commit/context.ts";
import {
  writeImportedDocuments,
  type ImportedDocumentWriteResult,
} from "./import/commit/doc-writer.ts";
import { assertImportCommitScope } from "./import/commit/scope-preflight.ts";
import {
  commitStandaloneObjects,
  type StandaloneObjectCommitDeps,
} from "./import/commit/standalone-objects.ts";
import {
  commitImportedTasksAndRelations,
  resolveImportedGuidanceDocRef,
} from "./import/commit/tasks-and-relations.ts";
import {
  validateStandaloneObjectArchive,
  type ValidatedStandaloneArchive,
} from "./import/standalone-object-zip.ts";
import {
  applyImportedSpaceMetadata,
  createSpaceTree,
  prewarmImportFolderSpaces,
  type ImportSpaceTree,
} from "./import/commit/space-tree.ts";
import { rebindImportedLinks } from "./import/commit/wikilink-rebind.ts";
import { ObjectService } from "./object/object-service.ts";
import { ObjectTypeService } from "./object/object-type-service.ts";
import { planImportPreview } from "./import/preview.ts";
import { resolveTargetSpace } from "./import/target-space.ts";
import type { ImportServiceDeps } from "./import/types.ts";
import { listAuthorizedSummaries, resolvePrincipalActorKey } from "./scope-guard.ts";

export type { ImportServiceDeps } from "./import/types.ts";

/**
 * Import pipeline entry point. Parsing lives in `./import/parsers/*` (one module per format) and
 * committing in `./import/commit/*` (space tree → attachments → documents → link rebind), so this
 * class only resolves targets and sequences the stages.
 */
export class ImportService {
  /**
   * Every import write goes through the shared command pipeline: one chunked, audited bulk run per
   * pass, with all side effects coalesced on the run's single post-commit queue.
   */
  private readonly commandPipeline: CommandPipeline;
  private readonly standaloneDeps: StandaloneObjectCommitDeps;

  constructor(private readonly deps: ImportServiceDeps) {
    this.commandPipeline =
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: deps.sseHub,
        auditService: deps.auditService,
        onDocumentChanged: deps.onDocumentChanged,
      });
    const objectTypes = new ObjectTypeService({ kernel: deps.kernel });
    const objects = new ObjectService({ kernel: deps.kernel });
    this.standaloneDeps = {
      kernel: deps.kernel,
      attachmentService: deps.attachmentService,
      objectTypes,
      objects,
      commandPipeline: this.commandPipeline,
    };
  }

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
  ): Promise<ImportCommitResult & { readonly objectImport: StandaloneObjectImportReport | null }> {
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
        format: IMPORT_FORMATS.byKey.Docx,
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
  ): Promise<ImportCommitResult & { readonly objectImport: StandaloneObjectImportReport | null }> {
    const transport = ctx?.transport ?? "system";
    // Decode and unzip once so validation and parsing share the same safe extraction pass.
    const rawEntries = collectPayloadEntries(input);
    // Fail-closed manifest/byte gate runs before any write, including space and blob creation.
    const validated = validateStandaloneObjectArchive(input, rawEntries);
    const bundle = parseImportBundle(input, rawEntries);
    const { space: rootSpace } = await resolveTargetSpace(
      this.deps,
      principal,
      input.targetSpaceId,
      input.format,
    );
    const batchId: AuditBatchId = createId(ID_PREFIXES.auditBatch);
    const postCommit = createPostCommitQueue();
    const { allSpaces, documents: existingDocs } = await listAuthorizedSummaries(
      this.deps.kernel,
      principal,
      { includeTrashed: false, includeSystem: false, limit: null, maxDocuments: null },
    );
    const commitCtx = createImportCommitContext({
      deps: this.deps,
      principal,
      input,
      batchId,
      transport,
      policy: input.conflictPolicy ?? "rename",
      titleOverride: titleOverride?.trim() || undefined,
      bundle,
      execCtx: createExecutionContext({
        transport,
        batchId,
        executionMode: EXECUTION_MODES.byKey.Autonomous,
        commandTransport: "import",
        postCommit,
        ...(ctx?.bridgeContext ? { bridgeContext: ctx.bridgeContext } : {}),
      }),
      postCommit,
      commandPipeline: this.commandPipeline,
      rootSpace,
      allSpaces,
      existingDocs,
    });

    await assertImportCommitScope(commitCtx, validated);

    const writtenStorageKeys: string[] = [];
    const commitProgress: ImportCommitProgress = { committedDocumentCount: 0 };
    const flushDeps: PostCommitFlushDeps = {
      syncAudit: this.deps.kernel.syncAudit,
      publish: (event) => this.deps.sseHub.publish(event),
      ...(this.deps.onDocumentChanged !== undefined
        ? { onDocumentChanged: this.deps.onDocumentChanged }
        : {}),
    };
    const committed = await this.runCommitStages(
      commitCtx,
      writtenStorageKeys,
      flushDeps,
      commitProgress,
      validated,
    ).catch(async (err: unknown) => {
      // Chunks that already committed still owe their subscribers a poke; only the never-committed
      // effects are dropped. Flushing first also settles the commit ledger below.
      await postCommit.flush(flushDeps);
      if (commitProgress.committedDocumentCount === 0) {
        // Nothing was committed: tombstone only this caller's draft rows and quarantine their
        // physical file when no live `blobs` row still owns the content-addressed key.
        await this.deps.attachmentService.deleteBlobsByStorageKeys(writtenStorageKeys, {
          actorKey: resolvePrincipalActorKey(principal),
        });
      }
      // Once any document committed, its Markdown may reference any of these blobs, so they are
      // never bulk-deleted here. Uploads no committed document references are reclaimed by the
      // attachment orphan GC.
      throw err;
    });

    if (ctx?.auditSink) {
      ctx.auditSink.recorded = true;
    }
    this.publishCommitted(principal, rootSpace, batchId, committed.docs);

    if (committed.standalone && committed.standalone.deniedLinks.length > 0) {
      for (const link of committed.standalone.deniedLinks) {
        recordImportDiagnostic(commitCtx.manifestDiagnostics, commitCtx.warnings, {
          manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
          severity: "error",
          code: "denied_link",
          itemId: `${link.srcId}->${link.dstId}`,
          message: `Skipped object link "${link.srcId}" -> "${link.dstId}": ${link.reason}.`,
        });
      }
    }
    const hasAttachmentErrors = commitCtx.manifestDiagnostics.some(
      (entry) =>
        entry.manifestPath === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH &&
        entry.severity === "error",
    );
    const attachmentRestore = bundle.attachmentRestore
      ? {
          ...bundle.attachmentRestore,
          completeness:
            bundle.attachmentRestore.completeness === "partial" || hasAttachmentErrors
              ? ("partial" as const)
              : ("complete" as const),
          restoredCount: committed.attachmentIds.length,
        }
      : undefined;
    const completeness = resolveImportCompleteness(
      commitCtx.manifestDiagnostics,
      attachmentRestore,
    );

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
      warnings: commitCtx.warnings,
      completeness,
      manifestDiagnostics: commitCtx.manifestDiagnostics,
      objectImport: committed.standalone,
      restoredProjects: committed.tasksAndRelations.restoredProjects,
      restoredTasks: committed.tasksAndRelations.restoredTasks,
      restoredLinks: committed.tasksAndRelations.restoredLinks,
      ...(attachmentRestore ? { attachmentRestore } : {}),
    };
  }

  /**
   * Runs the ordered commit stages. Only the document passes write through `commandPipeline`; the
   * Space tree and attachment blobs stay ahead of them because pass 1's `prepare` needs their ids
   * (attachment URLs, folder Space ids) before it can settle a single write contract.
   */
  private async runCommitStages(
    commitCtx: ImportCommitContext,
    writtenStorageKeys: string[],
    flushDeps: PostCommitFlushDeps,
    progress: ImportCommitProgress,
    validated: ValidatedStandaloneArchive | null,
  ): Promise<{
    readonly spaceTree: ImportSpaceTree;
    readonly attachmentIds: readonly AttachmentId[];
    readonly docs: ImportedDocumentWriteResult;
    readonly wikilinksReboundCount: number;
    readonly standalone: StandaloneObjectImportReport | null;
    readonly tasksAndRelations: {
      readonly restoredProjects: number;
      readonly restoredTasks: number;
      readonly restoredLinks: number;
    };
  }> {
    const spaceTree = await createSpaceTree(commitCtx);
    const folderSpaces = await prewarmImportFolderSpaces(commitCtx, spaceTree.ensureFolderSpace);
    const { attachmentIds } = await uploadImportedAttachments(commitCtx, writtenStorageKeys);
    const docs = await writeImportedDocuments(commitCtx, folderSpaces, progress);
    await restoreImportedAttachmentBindings(commitCtx, docs.importedDocMap);
    const wikilinksReboundCount = await rebindImportedLinks(commitCtx, docs.importedDocMap);
    const standalone = validated
      ? await commitStandaloneObjects({
          deps: this.standaloneDeps,
          validated,
          principal: commitCtx.principal,
          execCtx: commitCtx.execCtx,
          allSpaces: commitCtx.allSpaces,
          rootSpace: commitCtx.rootSpace,
          spaceIdBySourceId: commitCtx.importedSpaceIdBySourceId,
          batchId: commitCtx.batchId,
          writtenStorageKeys,
        })
      : null;
    const tasksAndRelations = await commitImportedTasksAndRelations(
      commitCtx,
      standalone ? new Map(Object.entries(standalone.objectIdMap)) : null,
    );
    await restoreImportedTaskAttachmentBindings(commitCtx);
    await applyImportedSpaceMetadata(
      commitCtx,
      spaceTree.createdManifestSpaces,
      (rawDocId, entryPath) =>
        resolveImportedGuidanceDocRef(this.deps.kernel, commitCtx, rawDocId, {
          layerKind: "space",
          manifestPath: "_inkade/spaces.json",
          entryPath,
          label: "Space",
        }),
    );
    // One coalesced `import.committed` poke, published only after pass 2 made the rebinds durable.
    await commitCtx.postCommit.flush(flushDeps);
    return { spaceTree, attachmentIds, docs, wikilinksReboundCount, standalone, tasksAndRelations };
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
