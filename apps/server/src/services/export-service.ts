import { posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import {
  asAttachmentId, buildDocumentExportFrontmatter, formatUtcIsoDate, parseMarkdownWithFrontmatter,
  resolveAllowedSpaceIds, resolveDocumentDisplayTitle, serializeMarkdownWithFrontmatter,
  stripMarkdownSpeakerNotes, type DocxExportMediaAsset, type DocumentId, type DocumentRecord,
  type OutlineNode, type PropertyFieldDefinition, type Space, type SpaceId,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  type WorkspaceAttachmentBinding,
  type WorkspaceAttachmentEntry,
  type WorkspaceAttachmentManifest,
  type WorkspaceAttachmentMissingReason,
  type WorkspaceAttachmentSource,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import type {
  AttachmentRepo, DocumentRepo, EntityAttachmentRepo, EntityPropertyRepo, OutlineRepo, SpaceRepo,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { extractAttachmentDownloadRefsFromMarkdown } from "../lib/internal-asset-urls.ts";
import type { ExtractedAttachmentUrlRef } from "../lib/internal-asset-urls.ts";
import { buildOutlineDocumentMarkdownForExport } from "../lib/outline-markdown.ts";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { AuditService } from "./audit-service.ts";
import { buildDocxBytesFromMarkdown } from "../lib/docx/index.ts";
import type { DocumentService } from "./document-service.ts";
import { getAllWorkspaceSpaces, listAuthorizedSummaries } from "./scope-guard.ts";
import type { InkadeWorkspaceSpaceManifestEntry } from "./import/types.ts";

/**
 * DOCX parsing uses `remark-frontmatter`, so a leading `---` thematic break
 * in the body would otherwise be misread up to the next `---` as a `yaml` node
 * and dropped. Converting only that leading divider to `***` emits the exact
 * same `thematicBreak` node while keeping all content intact.
 */
function prepareMarkdownForDocx(markdown: string): string {
  const withoutNotes = stripMarkdownSpeakerNotes(markdown).trimStart();
  return withoutNotes.replace(/^---(?=[ \t]*(?:\r?\n|$))/, "***");
}

function formatDocumentWithFrontmatter(
  doc: DocumentRecord,
  spacePath: string,
  outlineNodes: readonly OutlineNode[],
  schemaFields: readonly PropertyFieldDefinition[] = [],
): string {
  const { frontmatter, keyOrder } = buildDocumentExportFrontmatter(doc, spacePath, schemaFields);
  const parsedExisting = parseMarkdownWithFrontmatter(doc.contentMarkdown);

  const body =
    doc.kind === "outline"
      ? buildOutlineDocumentMarkdownForExport(parsedExisting.bodyMarkdown, outlineNodes)
      : parsedExisting.bodyMarkdown.trimEnd();

  return serializeMarkdownWithFrontmatter({
    bodyMarkdown: body,
    frontmatter,
    existingMarkdown:
      parsedExisting.hasFrontmatter && parsedExisting.warnings.length === 0
        ? doc.contentMarkdown
        : undefined,
    keyOrder,
  });
}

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

/** Resolves a ZIP-relative link from a document entry to a bundled attachment entry. */
function attachmentRelativeLink(documentPath: string, entryPath: string): string {
  const link = posix.relative(posix.dirname(documentPath), entryPath);
  return link.startsWith(".") ? link : `./${link}`;
}

function rewriteExportedAttachmentUrls(
  markdown: string,
  refs: readonly ExtractedAttachmentUrlRef[],
  entryByAttachmentId: ReadonlyMap<string, string>,
  documentPath: string,
): string {
  let next = markdown;
  for (const ref of refs) {
    const entryPath = entryByAttachmentId.get(ref.attachmentId);
    if (!entryPath) continue;
    next = next.replaceAll(ref.rawUrl, attachmentRelativeLink(documentPath, entryPath));
  }
  return next;
}

function buildAuthorizedSpaceManifest(
  principal: Principal,
  allSpaces: readonly Space[],
  spacePaths: ReadonlyMap<SpaceId, string>,
  exportedSpaceIds: ReadonlySet<SpaceId>,
): readonly InkadeWorkspaceSpaceManifestEntry[] {
  const isUnrestrictedScope =
    principal.scope.spaceIds === "*" &&
    principal.scope.tagAllowlist === undefined &&
    principal.scope.allowedEntityTypes === undefined;
  const allowedSpaceIds = isUnrestrictedScope ? "*" : resolveAllowedSpaceIds(principal.scope, allSpaces);
  return allSpaces
    .filter((s) => isUnrestrictedScope || (exportedSpaceIds.has(s.id) && (allowedSpaceIds === "*" || allowedSpaceIds.has(s.id))))
    .map((space) => ({
      slugPath: spacePaths.get(space.id) ?? space.slug,
      name: space.name,
      slug: space.slug,
      ...(space.icon ? { icon: space.icon } : {}),
      ...(space.color ? { color: space.color } : {}),
      ...(space.defaultKind ? { defaultKind: space.defaultKind } : {}),
    }));
}

interface PlannedAttachmentCandidate {
  readonly attachmentId: string;
  readonly source: WorkspaceAttachmentSource;
  readonly role?: string | undefined;
  readonly assetKind?: string | undefined;
}

/** A failed authorized attachment is classified for the manifest without leaking unauthorized ones. */
function classifyAttachmentFailure(err: unknown): WorkspaceAttachmentMissingReason {
  const message = err instanceof Error ? err.message : String(err);
  if (/SHA-256/i.test(message)) return "hash_mismatch";
  if (/missing on disk/i.test(message)) return "missing_file";
  return "read_error";
}

function bindingKey(
  attachmentId: string,
  binding: WorkspaceAttachmentBinding,
): string {
  return `${attachmentId}\u0000${binding.documentPath}\u0000${binding.documentId}\u0000${binding.source}\u0000${binding.role ?? ""}\u0000${binding.assetKind ?? ""}`;
}

export interface WorkspaceZipExportResult {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly completeness: WorkspaceAttachmentManifest["completeness"];
  readonly attachmentsCount: number;
  readonly missingAttachmentsCount: number;
  readonly documentCount: number;
}

export class ExportService {
  constructor(
    private readonly documentRepo: DocumentRepo,
    private readonly outlineRepo: OutlineRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly entityPropertyRepo: EntityPropertyRepo,
    private readonly documentService: DocumentService,
    private readonly entityAttachmentRepo: EntityAttachmentRepo,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly auditService?: AuditService,
    private readonly attachmentService?: AttachmentService,
  ) {}

  private async recordExportAuditSafe(
    principal: Principal,
    payload: {
      readonly action: string;
      readonly resource: string;
      readonly spaceId: SpaceId | null;
      readonly documentId: DocumentId | null;
      readonly irreversibleReason: string;
      readonly summary: string;
    },
    ctx?: ExecutionContext,
  ): Promise<void> {
    if (!this.auditService) return;
    await this.auditService
      .recordCapturedEvent(
        principal,
        {
          ...payload,
          reversible: false,
        },
        ctx,
      )
      .catch((err) => {
        console.warn("Export audit event failed:", payload.action, err);
      });
  }

  async exportDocumentDocx(
    principal: Principal,
    documentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    const doc = await this.documentService.getDocument(principal, documentId);
    const outlineNodes =
      doc.kind === "outline" ? await this.outlineRepo.listOutlineNodes(doc.id) : [];

    const parsedBody = parseMarkdownWithFrontmatter(doc.contentMarkdown).bodyMarkdown.trimEnd();
    const body =
      doc.kind === "outline"
        ? buildOutlineDocumentMarkdownForExport(parsedBody, outlineNodes)
        : parsedBody;
    const docxMarkdown = prepareMarkdownForDocx(body);

    const media: DocxExportMediaAsset[] = [];
    if (this.attachmentService) {
      for (const ref of extractAttachmentDownloadRefsFromMarkdown(docxMarkdown)) {
        try {
          const { attachment, bytes } = await this.attachmentService.downloadAttachment(
            principal,
            asAttachmentId(ref.attachmentId),
          );
          media.push({
            url: ref.rawUrl,
            bytes,
            mimeType: attachment.mimeType,
            filename: attachment.filename,
          });
        } catch {
          // intentional-fallback: referenced media outside the caller's scope or already deleted
          // is omitted from the export; emitting the document body still succeeds fail-closed.
        }
      }
    }

    const displayTitle = resolveDocumentDisplayTitle(doc);
    const { bytes } = await buildDocxBytesFromMarkdown({
      title: displayTitle,
      markdown: docxMarkdown,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      media,
    });

    await this.recordExportAuditSafe(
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

  async exportDocumentMarkdown(
    principal: Principal,
    documentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly markdown: string }> {
    const doc = await this.documentService.getDocument(principal, documentId);
    const [allSpaces, spaceSchema] = await Promise.all([
      getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId),
      this.entityPropertyRepo.getPropertySchema(principal.workspaceId, { entityType: "document", scopeType: "space", scopeId: doc.spaceId }),
    ]);
    const spacePaths = buildSpacePathIndex(allSpaces);
    const outlineNodes =
      doc.kind === "outline" ? await this.outlineRepo.listOutlineNodes(doc.id) : [];
    const markdown = formatDocumentWithFrontmatter(
      doc,
      spacePaths.get(doc.spaceId) ?? doc.spaceId,
      outlineNodes,
      spaceSchema?.fields ?? [],
    );
    await this.recordExportAuditSafe(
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

  async exportWorkspaceZip(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<WorkspaceZipExportResult> {
    const { allSpaces, documents: authorizedSummaries } = await listAuthorizedSummaries(
      {
        documentRepo: this.documentRepo,
        spaceRepo: this.spaceRepo,
      },
      principal,
    );

    const spacePaths = buildSpacePathIndex(allSpaces);
    const docSchemas = await this.entityPropertyRepo.listPropertySchemas(principal.workspaceId, "document");
    const schemaBySpaceId = new Map<string, readonly PropertyFieldDefinition[]>();
    for (const schema of docSchemas) {
      const sid = schema.scopeType === "space" ? (schema.scopeId ?? schema.spaceId) : null;
      if (sid) schemaBySpaceId.set(sid, schema.fields);
    }

    const encoder = new TextEncoder();
    const files: Zippable = {};
    const usedPaths = new Set<string>();
    const exportedSpaceIds = new Set<SpaceId>();
    const plannedDocs: Array<{
      readonly candidatePath: string;
      readonly documentId: DocumentId;
      readonly content: string;
      readonly refs: readonly ExtractedAttachmentUrlRef[];
      readonly candidates: readonly PlannedAttachmentCandidate[];
    }> = [];
    let exportedCount = 0;

    for (const summary of authorizedSummaries) {
      const doc = await this.documentRepo.getDocumentById(principal.workspaceId, summary.id);
      if (!doc || doc.trashedAt !== null) continue;
      exportedCount++;
      exportedSpaceIds.add(doc.spaceId);
      const spacePath = spacePaths.get(doc.spaceId) ?? "uncategorized";
      const baseName = doc.slug || doc.id;
      let candidatePath = `${spacePath}/${baseName}.md`;
      let suffix = 2;
      while (usedPaths.has(candidatePath)) {
        candidatePath = `${spacePath}/${baseName}-${suffix}.md`;
        suffix++;
      }
      usedPaths.add(candidatePath);

      const outlineNodes =
        doc.kind === "outline" ? await this.outlineRepo.listOutlineNodes(doc.id) : [];
      const content = formatDocumentWithFrontmatter(
        doc,
        spacePath,
        outlineNodes,
        schemaBySpaceId.get(doc.spaceId) ?? [],
      );
      const refs = extractAttachmentDownloadRefsFromMarkdown(content);
      const candidates: PlannedAttachmentCandidate[] = refs.map((ref) => ({
        attachmentId: ref.attachmentId,
        source: "markdown_ref",
      }));

      const documentBindings = await this.entityAttachmentRepo.listBindingsForEntity(
        principal.workspaceId,
        { entityType: "document", entityId: doc.id },
      );
      for (const binding of documentBindings) {
        candidates.push({
          attachmentId: binding.attachmentId,
          source: "entity_attachment",
          role: binding.role,
        });
      }
      for (const node of outlineNodes) {
        const nodeBindings = await this.entityAttachmentRepo.listBindingsForEntity(
          principal.workspaceId,
          { entityType: "outline_node", entityId: node.id },
        );
        for (const binding of nodeBindings) {
          candidates.push({
            attachmentId: binding.attachmentId,
            source: "entity_attachment",
            role: binding.role,
          });
        }
      }

      const companionAsset = await this.attachmentRepo.getDocumentAssetByDocumentId(
        principal.workspaceId,
        doc.id,
      );
      if (companionAsset) {
        candidates.push({
          attachmentId: companionAsset.attachmentId,
          source: "document_asset",
          assetKind: companionAsset.assetKind,
        });
      }

      plannedDocs.push({ candidatePath, documentId: doc.id, content, refs, candidates });
    }

    const bindingsByAttachmentId = new Map<string, WorkspaceAttachmentBinding[]>();
    const seenBindingKeys = new Set<string>();
    for (const planned of plannedDocs) {
      for (const candidate of planned.candidates) {
        const binding: WorkspaceAttachmentBinding = {
          documentPath: planned.candidatePath,
          documentId: planned.documentId,
          source: candidate.source,
          ...(candidate.role ? { role: candidate.role } : {}),
          ...(candidate.assetKind ? { assetKind: candidate.assetKind } : {}),
        };
        const key = bindingKey(candidate.attachmentId, binding);
        if (seenBindingKeys.has(key)) continue;
        seenBindingKeys.add(key);
        const bindings = bindingsByAttachmentId.get(candidate.attachmentId) ?? [];
        bindings.push(binding);
        bindingsByAttachmentId.set(candidate.attachmentId, bindings);
      }
    }

    const entryByAttachmentId = new Map<string, string>();
    const manifestAttachments: WorkspaceAttachmentEntry[] = [];
    const missingAttachments: WorkspaceMissingAttachment[] = [];
    if (this.attachmentService) {
      for (const [attachmentId, bindings] of bindingsByAttachmentId) {
        // Fail-closed authorization gate: an out-of-scope id is never packaged, never hashed
        // into the inventory, and never exposed through a path/filename in the manifest.
        try {
          await this.attachmentService.getAttachment(principal, asAttachmentId(attachmentId));
        } catch {
          continue;
        }
        try {
          const { attachment, bytes } = await this.attachmentService.downloadAttachment(
            principal,
            asAttachmentId(attachmentId),
          );
          const entryPath = attachmentEntryPath(attachment.id, attachment.filename);
          files[entryPath] = bytes;
          entryByAttachmentId.set(attachment.id, entryPath);
          manifestAttachments.push({
            attachmentId: attachment.id,
            entryPath,
            filename: attachment.filename,
            mimeType: attachment.mimeType,
            byteSize: attachment.byteSize,
            sha256: attachment.sha256,
            bindings,
          });
        } catch (err) {
          missingAttachments.push({
            attachmentId,
            reason: classifyAttachmentFailure(err),
          });
        }
      }
    }
    for (const planned of plannedDocs) {
      files[planned.candidatePath] = encoder.encode(
        rewriteExportedAttachmentUrls(
          planned.content,
          planned.refs,
          entryByAttachmentId,
          planned.candidatePath,
        ),
      );
    }

    const spaceManifest = buildAuthorizedSpaceManifest(
      principal,
      allSpaces,
      spacePaths,
      exportedSpaceIds,
    );
    if (spaceManifest.length > 0) {
      files["_inkade/spaces.json"] = encoder.encode(JSON.stringify(spaceManifest, null, 2));
    }

    const attachmentManifest: WorkspaceAttachmentManifest = {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: missingAttachments.length === 0 ? "complete" : "partial",
      attachments: manifestAttachments,
      missingAttachments,
    };
    files[INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH] = encoder.encode(
      JSON.stringify(attachmentManifest, null, 2),
    );

    const zipBytes = zipSync(files);
    const dateStamp = formatUtcIsoDate(new Date());
    await this.recordExportAuditSafe(
      principal,
      {
        action: "workspace.export.zip",
        resource: `workspace:${principal.workspaceId}:export.zip`,
        spaceId: null,
        documentId: null,
        irreversibleReason: "Exported ZIP archive leaves server control",
        summary: `Exported ${exportedCount} documents and ${manifestAttachments.length} attachments to ZIP archive (${attachmentManifest.completeness})`,
      },
      ctx,
    );
    return {
      filename: `inkade-export-${dateStamp}.zip`,
      bytes: zipBytes,
      completeness: attachmentManifest.completeness,
      attachmentsCount: manifestAttachments.length,
      missingAttachmentsCount: missingAttachments.length,
      documentCount: exportedCount,
    };
  }
}
