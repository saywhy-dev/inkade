import {
  asAttachmentId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  INKADE_ERROR_CODES,
  InkadeError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  parseMarkdownWithFrontmatter,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocxExportMediaAsset,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { buildDocxBytesFromMarkdown } from "../../lib/docx/index.ts";
import { extractAttachmentDownloadRefsFromMarkdown } from "../../lib/internal-asset-urls.ts";
import { buildOutlineDocumentMarkdownForExport } from "../../lib/outline-markdown.ts";
import { buildSpacePathIndex } from "../../lib/space-tree-utils.ts";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { AuditService } from "../audit-service.ts";
import type { ComputeJobRunner } from "../compute/compute-job-runner.ts";
import type { DocumentService } from "../document-service.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  formatDocumentWithFrontmatter,
  prepareMarkdownForDocx,
  recordExportAuditSafe,
} from "./workspace-planner.ts";

export interface DocumentExportDeps {
  readonly kernel: InkadeDbKernel;
  readonly documentService: DocumentService;
  readonly auditService?: AuditService | undefined;
  readonly attachmentService?: AttachmentService | undefined;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
}

export async function exportDocumentDocxOp(
  deps: DocumentExportDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
  const doc = await deps.documentService.getDocument(principal, documentId);
  const outlineNodes =
    doc.kind === DOCUMENT_KINDS.byKey.Outline
      ? await deps.kernel.proseTree.listOutlineNodes(doc.id)
      : [];

  const parsedBody = parseMarkdownWithFrontmatter(doc.contentMarkdown).bodyMarkdown.trimEnd();
  const body =
    doc.kind === DOCUMENT_KINDS.byKey.Outline
      ? buildOutlineDocumentMarkdownForExport(parsedBody, outlineNodes)
      : parsedBody;
  const docxMarkdown = prepareMarkdownForDocx(body);

  const media: DocxExportMediaAsset[] = [];
  if (deps.attachmentService) {
    for (const ref of extractAttachmentDownloadRefsFromMarkdown(docxMarkdown)) {
      try {
        const { attachment, bytes } = await deps.attachmentService.downloadAttachment(
          principal,
          asAttachmentId(ref.attachmentId),
        );
        media.push({
          url: ref.rawUrl,
          bytes,
          mimeType: attachment.mimeType,
          filename: attachment.filename,
        });
      } catch (err) {
        if (
          err instanceof InkadeError &&
          (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
            err.code === INKADE_ERROR_CODES.byKey.Forbidden)
        ) {
          // intentional-fallback: referenced media outside the caller's scope or already deleted
          // is omitted from the export; emitting the document body still succeeds fail-closed.
          continue;
        }
        throw err;
      }
    }
  }

  const displayTitle = resolveDocumentDisplayTitle(doc);
  const { bytes } = deps.computeJobRunner
    ? await deps.computeJobRunner.exportDocx(
        {
          title: displayTitle,
          markdown: docxMarkdown,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          ...(media.length > 0
            ? {
                media: media.map((item) => ({
                  url: item.url,
                  dataBase64: Buffer.from(
                    item.bytes.buffer,
                    item.bytes.byteOffset,
                    item.bytes.byteLength,
                  ).toString("base64"),
                  mimeType: item.mimeType,
                  ...(item.filename !== undefined ? { filename: item.filename } : {}),
                })),
              }
            : {}),
        },
        { priority: "export" },
      )
    : await buildDocxBytesFromMarkdown({
        title: displayTitle,
        markdown: docxMarkdown,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        media,
      });

  await recordExportAuditSafe(
    deps.auditService,
    principal,
    {
      action: "document.export.docx",
      resource: `document:${doc.id}.docx`,
      spaceId: doc.spaceId,
      documentId: doc.id,
      irreversibleReason: "Exported DOCX artifacts leave server control",
      summary: `Exported "${displayTitle}" as DOCX`,
    },
    ctx,
  );

  return {
    filename: `${doc.slug || doc.id}.docx`,
    bytes,
  };
}

export async function exportDocumentMarkdownOp(
  deps: Pick<DocumentExportDeps, "kernel" | "documentService" | "auditService">,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<{ readonly filename: string; readonly markdown: string }> {
  const doc = await deps.documentService.getDocument(principal, documentId);
  const [allSpaces, spaceSchema] = await Promise.all([
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
    deps.kernel.object.getPropertySchema(principal.workspaceId, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
      scopeId: doc.spaceId,
    }),
  ]);
  const spacePaths = buildSpacePathIndex(allSpaces);
  const outlineNodes =
    doc.kind === DOCUMENT_KINDS.byKey.Outline
      ? await deps.kernel.proseTree.listOutlineNodes(doc.id)
      : [];
  const markdown = formatDocumentWithFrontmatter(
    doc,
    spacePaths.get(doc.spaceId) ?? doc.spaceId,
    outlineNodes,
    spaceSchema?.fields ?? [],
  );
  await recordExportAuditSafe(
    deps.auditService,
    principal,
    {
      action: "document.export.markdown",
      resource: `document:${doc.id}:export:markdown`,
      spaceId: doc.spaceId,
      documentId: doc.id,
      irreversibleReason: "Exported Markdown artifacts leave server control",
      summary: `Exported "${resolveDocumentDisplayTitle(doc)}" as Markdown`,
    },
    ctx,
  );
  return {
    filename: `${doc.slug || doc.id}.md`,
    markdown,
  };
}
