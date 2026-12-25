import { rm } from "node:fs/promises";
import {
  formatUtcIsoDate,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentId,
  type WorkspaceAttachmentManifest,
  type WorkspaceBackupManifest,
} from "@inkade/core";
import { INLINE_MIGRATION_JOURNAL, type InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { AuditService } from "./audit-service.ts";
import type { ComputeJobRunner } from "./compute/compute-job-runner.ts";
import type { DocumentService } from "./document-service.ts";
import { exportDocumentDocxOp, exportDocumentMarkdownOp } from "./export/docx-export.ts";
import {
  planStandaloneObjectExport,
  streamStandaloneObjectExport,
} from "./export/standalone-objects.ts";
import {
  AttachmentStageSession,
  StreamingZipWriter,
} from "./export/streaming-zip-writer.ts";
import {
  buildWorkspaceTasksAndRelationsExport,
  INKADE_RELATIONS_EXPORT_PATH,
  INKADE_TASKS_EXPORT_PATH,
} from "./export/tasks-and-relations.ts";
import {
  createPrivateExportTempPath,
  createTempFileReadableStream,
  resolveExportTempDir,
} from "./export/temp-file-stream.ts";
import { withReadonlyWalSnapshot } from "./export/wal-snapshot.ts";
import { streamWorkspaceAttachments } from "./export/workspace-attachments.ts";
import {
  buildAuthorizedSpaceManifest,
  buildExportedDocumentSchemas,
  collectWorkspaceExportWarnings,
  groupExportAttachmentBindings,
  INKADE_DOCUMENT_ASSETS_PATH,
  INKADE_DOCUMENT_SCHEMAS_PATH,
  INKADE_OUTLINE_NODES_PATH,
  INKADE_WARNINGS_PATH,
  loadSnapshotSchemasAndSummaries,
  planWorkspaceDocumentExports,
  recordExportAuditSafe,
  rewriteExportedAttachmentUrls,
} from "./export/workspace-planner.ts";
import { hasUnrestrictedEntityReadScope } from "./scope-guard.ts";

interface ExportServiceOptions {
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly dataDir?: string | undefined;
  readonly dbPath?: string | undefined;
}

interface WorkspaceZipExportMetadata {
  readonly filename: string;
  readonly completeness: WorkspaceAttachmentManifest["completeness"];
  readonly attachmentsCount: number;
  readonly missingAttachmentsCount: number;
  readonly documentCount: number;
  readonly objectCount: number;
  readonly warnings: readonly string[];
}

export interface WorkspaceZipExportResult extends WorkspaceZipExportMetadata {
  readonly bytes: Uint8Array;
}

interface WorkspaceZipFileExportResult extends WorkspaceZipExportMetadata {
  readonly filePath: string;
  readonly byteLength: number;
  openStream(signal?: AbortSignal): ReadableStream<Uint8Array>;
  cleanup(): Promise<void>;
}

async function planWorkspaceZipExportPhase1(
  kernel: InkadeDbKernel,
  dbPath: string | undefined,
  principal: Principal,
  attachmentService: AttachmentService | undefined,
) {
  return await withReadonlyWalSnapshot(kernel, dbPath, async (snapshotKernel) => {
    const { allSpaces, authorizedSummaries, spacePaths, docSchemas, schemaBySpaceId } =
      await loadSnapshotSchemasAndSummaries(snapshotKernel, principal);
    const { plannedDocs, exportedDocumentAssets, exportedCount, exportedSpaceIds } =
      await planWorkspaceDocumentExports(
        snapshotKernel,
        principal,
        authorizedSummaries,
        spacePaths,
        schemaBySpaceId,
      );
    const bindingsByAttachmentId = groupExportAttachmentBindings(plannedDocs);
    const standalonePlan = await planStandaloneObjectExport({
      kernel: snapshotKernel,
      principal,
      attachmentService,
      allSpaces,
      spacePaths,
      exportedSpaceIds,
    });
    for (const spaceId of standalonePlan.spaceIds) exportedSpaceIds.add(spaceId);

    const documentPathBySourceId: Record<string, string> = {};
    for (const planned of plannedDocs) {
      documentPathBySourceId[planned.documentId] = planned.candidatePath;
    }
    const tasksAndRelations = await buildWorkspaceTasksAndRelationsExport({
      kernel: snapshotKernel,
      principal,
      allSpaces,
      documentPathBySourceId,
    });
    for (const spaceId of tasksAndRelations.spaceIds) exportedSpaceIds.add(spaceId);

    const spaceManifest = buildAuthorizedSpaceManifest(
      principal,
      allSpaces,
      spacePaths,
      exportedSpaceIds,
      new Set(plannedDocs.map((planned) => planned.documentId)),
    );
    const exportedSchemas = buildExportedDocumentSchemas(
      principal,
      docSchemas,
      spacePaths,
      exportedSpaceIds,
    );
    const warningSummary = await collectWorkspaceExportWarnings(
      snapshotKernel,
      principal,
      allSpaces,
      tasksAndRelations.truncated,
    );
    return {
      plannedDocs,
      exportedDocumentAssets,
      exportedCount,
      bindingsByAttachmentId,
      standalonePlan,
      tasksAndRelations,
      spaceManifest,
      exportedSchemas,
      warningSummary,
    };
  });
}

type PlannedWorkspaceZipSnapshot = Awaited<ReturnType<typeof planWorkspaceZipExportPhase1>>;

async function writeWorkspaceManifestEntries(input: {
  readonly writer: StreamingZipWriter;
  readonly plan: PlannedWorkspaceZipSnapshot;
  readonly attachmentManifest: WorkspaceAttachmentManifest;
  readonly standaloneManifest: Awaited<ReturnType<typeof streamStandaloneObjectExport>>["manifest"];
  readonly exportWarnings: readonly string[];
  readonly overallCompleteness: WorkspaceBackupManifest["completeness"];
}): Promise<void> {
  const {
    writer,
    plan,
    attachmentManifest,
    standaloneManifest,
    exportWarnings,
    overallCompleteness,
  } = input;
  await writer.addTextEntry(
    INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
    JSON.stringify(attachmentManifest, null, 2),
  );
  await writer.addTextEntry(
    INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
    JSON.stringify(standaloneManifest, null, 2),
  );
  if (plan.tasksAndRelations.tasksManifestJson) {
    await writer.addTextEntry(INKADE_TASKS_EXPORT_PATH, plan.tasksAndRelations.tasksManifestJson);
  }
  if (plan.tasksAndRelations.relationsManifestJson) {
    await writer.addTextEntry(
      INKADE_RELATIONS_EXPORT_PATH,
      plan.tasksAndRelations.relationsManifestJson,
    );
  }
  if (plan.spaceManifest.length > 0) {
    await writer.addTextEntry("_inkade/spaces.json", JSON.stringify(plan.spaceManifest, null, 2));
  }
  if (plan.exportedSchemas.length > 0) {
    await writer.addTextEntry(
      INKADE_DOCUMENT_SCHEMAS_PATH,
      JSON.stringify({ version: 1, schemas: plan.exportedSchemas }, null, 2),
    );
  }
  const outlineDocs = plan.plannedDocs.filter((planned) => planned.outlineNodeIds.length > 0);
  if (outlineDocs.length > 0) {
    const outlineNodesByDocumentPath = Object.fromEntries(
      outlineDocs.map((planned) => [planned.candidatePath, planned.outlineNodeIds]),
    );
    const outlineNodeTimestampsByDocumentPath = Object.fromEntries(
      outlineDocs.map((planned) => [planned.candidatePath, planned.outlineNodeTimestamps]),
    );
    await writer.addTextEntry(
      INKADE_OUTLINE_NODES_PATH,
      JSON.stringify(
        {
          version: 1,
          documents: outlineNodesByDocumentPath,
          nodeTimestamps: outlineNodeTimestampsByDocumentPath,
        },
        null,
        2,
      ),
    );
  }
  if (plan.exportedDocumentAssets.length > 0) {
    await writer.addTextEntry(
      INKADE_DOCUMENT_ASSETS_PATH,
      JSON.stringify({ version: 1, assets: plan.exportedDocumentAssets }, null, 2),
    );
  }
  if (exportWarnings.length > 0) {
    await writer.addTextEntry(INKADE_WARNINGS_PATH, JSON.stringify(exportWarnings, null, 2));
  }
  const backupManifest: WorkspaceBackupManifest = {
    manifestVersion: INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
    syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    dbSchemaJournalIdx:
      INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 1,
    exportedAt: new Date().toISOString(),
    completeness: overallCompleteness,
  };
  await writer.addTextEntry(
    INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
    JSON.stringify(backupManifest, null, 2),
  );
}

export class ExportService {
  constructor(
    private readonly kernel: InkadeDbKernel,
    private readonly documentService: DocumentService,
    private readonly auditService?: AuditService,
    private readonly attachmentService?: AttachmentService,
    private readonly options?: ExportServiceOptions,
  ) {}

  async exportDocumentDocx(
    principal: Principal,
    documentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    return await exportDocumentDocxOp(
      {
        kernel: this.kernel,
        documentService: this.documentService,
        auditService: this.auditService,
        attachmentService: this.attachmentService,
        computeJobRunner: this.options?.computeJobRunner,
      },
      principal,
      documentId,
      ctx,
    );
  }

  async exportDocumentMarkdown(
    principal: Principal,
    documentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly markdown: string }> {
    return await exportDocumentMarkdownOp(
      {
        kernel: this.kernel,
        documentService: this.documentService,
        auditService: this.auditService,
      },
      principal,
      documentId,
      ctx,
    );
  }

  /**
   * 3-phase streaming workspace ZIP exporter:
   * 1) Phase 1 plans documents, bindings, standalone objects, tasks/relations, and warnings inside
   *    an isolated WAL read-only snapshot (closed immediately before any blob/file streaming).
   * 2) Phase 2 streams attachments (Store-only for compressed media), standalone blobs, rewritten
   *    Markdown, and `_inkade/*.json` + `_inkade/backup-manifest.json` into a `0600` temp ZIP.
   * 3) Phase 3 returns the temp file descriptor + cancellable stream reader (cleaning up on error).
   */
  async exportWorkspaceZipToFile(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<WorkspaceZipFileExportResult> {
    const plan = await planWorkspaceZipExportPhase1(
      this.kernel,
      this.options?.dbPath,
      principal,
      this.attachmentService,
    );
    const hasExplicitDataDir = Boolean(this.options?.dataDir && this.options.dataDir.trim().length > 0);
    const tempDir = resolveExportTempDir(this.options?.dataDir);
    const cleanupEphemeralDir = hasExplicitDataDir
      ? undefined
      : async () => {
          await rm(tempDir, { recursive: true, force: true });
        };
    const zipFilePath = createPrivateExportTempPath(tempDir, "inkade-export", ".zip");
    const writer = await StreamingZipWriter.create({ filePath: zipFilePath });
    const stageSession = new AttachmentStageSession(tempDir);

    let finished = false;
    try {
      const { entryByAttachmentId, manifestAttachments, missingAttachments } =
        await streamWorkspaceAttachments({
          kernel: this.kernel,
          principal,
          attachmentService: this.attachmentService,
          bindingsByAttachmentId: plan.bindingsByAttachmentId,
          writer,
          stageSession,
        });
      const standalone = await streamStandaloneObjectExport({
        plan: plan.standalonePlan,
        kernel: this.kernel,
        principal,
        attachmentService: this.attachmentService,
        writer,
        stageSession,
      });
      for (const planned of plan.plannedDocs) {
        await writer.addTextEntry(
          planned.candidatePath,
          rewriteExportedAttachmentUrls(
            planned.content,
            planned.refs,
            entryByAttachmentId,
            planned.candidatePath,
          ),
        );
      }

      const attachmentManifest: WorkspaceAttachmentManifest = {
        version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
        completeness: missingAttachments.length === 0 ? "complete" : "partial",
        attachments: manifestAttachments,
        missingAttachments,
      };
      const exportWarnings = [...plan.warningSummary.warnings];
      const isRestrictedScope = !hasUnrestrictedEntityReadScope(principal);
      if (isRestrictedScope) {
        exportWarnings.push(
          "Workspace ZIP export was generated under a restricted permission scope and contains only authorized items.",
        );
      }
      const overallCompleteness =
        isRestrictedScope ||
        attachmentManifest.completeness === "partial" ||
        standalone.manifest.completeness === "partial" ||
        plan.warningSummary.hasUnexportedBuiltIns ||
        plan.tasksAndRelations.truncated
          ? "partial"
          : "complete";

      await writeWorkspaceManifestEntries({
        writer,
        plan,
        attachmentManifest,
        standaloneManifest: standalone.manifest,
        exportWarnings,
        overallCompleteness,
      });

      const { filePath, byteLength } = await writer.finish();
      finished = true;

      await recordExportAuditSafe(
        this.auditService,
        principal,
        {
          action: "workspace.export.zip",
          resource: `workspace:${principal.workspaceId}:export.zip`,
          spaceId: null,
          documentId: null,
          irreversibleReason: "Exported ZIP archive leaves server control",
          summary: `Exported ${plan.exportedCount} documents and ${manifestAttachments.length} attachments to ZIP archive (${overallCompleteness})`,
        },
        ctx,
      );

      return {
        filename: `inkade-export-${formatUtcIsoDate(new Date())}.zip`,
        filePath,
        byteLength,
        openStream: (signal?: AbortSignal) =>
          createTempFileReadableStream(filePath, { signal, onCleanup: cleanupEphemeralDir }),
        cleanup: async () => {
          try {
            await rm(filePath, { force: true });
          } finally {
            await cleanupEphemeralDir?.();
          }
        },
        completeness: overallCompleteness,
        attachmentsCount: manifestAttachments.length,
        missingAttachmentsCount: missingAttachments.length,
        documentCount: plan.exportedCount,
        objectCount: standalone.objectCount,
        warnings: exportWarnings,
      };
    } finally {
      try {
        await stageSession.close();
      } finally {
        if (!finished) {
          try {
            await writer.abortAndCleanup();
          } finally {
            await cleanupEphemeralDir?.();
          }
        }
      }
    }
  }

  /** Compatibility helper returning buffered ZIP bytes for tests and in-process callers. */
  async exportWorkspaceZip(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<WorkspaceZipExportResult> {
    const fileResult = await this.exportWorkspaceZipToFile(principal, ctx);
    try {
      const bytes = new Uint8Array(await Bun.file(fileResult.filePath).arrayBuffer());
      return {
        filename: fileResult.filename,
        bytes,
        completeness: fileResult.completeness,
        attachmentsCount: fileResult.attachmentsCount,
        missingAttachmentsCount: fileResult.missingAttachmentsCount,
        documentCount: fileResult.documentCount,
        objectCount: fileResult.objectCount,
        warnings: fileResult.warnings,
      };
    } finally {
      await fileResult.cleanup();
    }
  }
}
