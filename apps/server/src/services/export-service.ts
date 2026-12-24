import { posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import {
  asAttachmentId,
  buildDocumentExportFrontmatter,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  formatUtcIsoDate,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  IMPORT_ARCHIVE_MAX_ENTRIES,
  IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
  INKADE_ERROR_CODES,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  InkadeError,
  parseMarkdownWithFrontmatter,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveAllowedSpaceIds,
  resolveDocumentDisplayTitle,
  serializeMarkdownWithFrontmatter,
  stripMarkdownSpeakerNotes,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentId,
  type DocumentRecord,
  type DocxExportMediaAsset,
  type EntityType,
  type OutlineNode,
  type PdfAnnotation,
  type PdfExtractedPage,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type WorkspaceAttachmentBinding,
  type WorkspaceAttachmentEntry,
  type WorkspaceAttachmentManifest,
  type WorkspaceAttachmentMissingReason,
  type WorkspaceAttachmentSource,
  type WorkspaceBackupManifest,
  type WorkspaceDocumentAttachmentBinding,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import { INLINE_MIGRATION_JOURNAL, type InkadeDbKernel } from "@inkade/db";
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
import {
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasUnrestrictedEntityReadScope,
  isUnrestrictedAdmin,
  listAuthorizedSummaries,
} from "./scope-guard.ts";
import type { InkadeWorkspaceSpaceManifestEntry } from "./import/types.ts";
import { buildStandaloneObjectExport } from "./export/standalone-objects.ts";
import {
  buildWorkspaceTasksAndRelationsExport,
  INKADE_RELATIONS_EXPORT_PATH,
  INKADE_TASKS_EXPORT_PATH,
} from "./export/tasks-and-relations.ts";

const INKADE_DOCUMENT_SCHEMAS_PATH = "_inkade/document-schemas.json";
const INKADE_DOCUMENT_ASSETS_PATH = "_inkade/document-assets.json";
const INKADE_OUTLINE_NODES_PATH = "_inkade/outline-nodes.json";
const INKADE_WARNINGS_PATH = "_inkade/warnings.json";

/** DFS order matching buildOutlineDocumentMarkdownForExport / materializeImportedOutline. */
function outlineNodeIdsInExportOrder(nodes: readonly OutlineNode[]): string[] {
  const active = nodes.filter((node) => node.deletedAt === null);
  const childrenByParent = new Map<string | null, OutlineNode[]>();
  for (const node of active) {
    const key = node.parentNodeId ?? null;
    const list = childrenByParent.get(key);
    if (list) list.push(node);
    else childrenByParent.set(key, [node]);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) =>
      a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : a.id.localeCompare(b.id),
    );
  }
  const ordered: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null): void => {
    for (const node of childrenByParent.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      ordered.push(node.id);
      walk(node.id);
    }
  };
  walk(null);
  return ordered;
}

interface ExportedDocumentSchemaEntry {
  readonly scopeType:
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space;
  readonly spaceSlugPath?: string | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

interface ExportedDocumentAssetMetadataEntry {
  readonly attachmentId: string;
  readonly documentPath: string;
  readonly assetKind: string;
  readonly pageCount: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly extractedPages: readonly PdfExtractedPage[];
}

interface PlannedWorkspaceDocument {
  readonly candidatePath: string;
  readonly documentId: DocumentId;
  readonly content: string;
  readonly refs: readonly ExtractedAttachmentUrlRef[];
  readonly candidates: readonly PlannedAttachmentCandidate[];
  readonly outlineNodeIds: readonly string[];
  readonly outlineNodeTimestamps: Readonly<
    Record<string, { readonly createdAt: string; readonly updatedAt: string }>
  >;
}

async function planWorkspaceDocumentExports(
  kernel: InkadeDbKernel,
  principal: Principal,
  authorizedSummaries: readonly { readonly id: DocumentId }[],
  spacePaths: ReadonlyMap<SpaceId, string>,
  schemaBySpaceId: ReadonlyMap<string, readonly PropertyFieldDefinition[]>,
): Promise<{
  readonly plannedDocs: PlannedWorkspaceDocument[];
  readonly exportedDocumentAssets: readonly ExportedDocumentAssetMetadataEntry[];
  readonly exportedCount: number;
  readonly exportedSpaceIds: Set<SpaceId>;
}> {
  const usedPaths = new Set<string>();
  const exportedSpaceIds = new Set<SpaceId>();
  const plannedDocs: PlannedWorkspaceDocument[] = [];
  const exportedDocumentAssets: ExportedDocumentAssetMetadataEntry[] = [];
  let exportedCount = 0;

  for (const summary of authorizedSummaries) {
    const doc = await kernel.proseTree.getDocumentById(principal.workspaceId, summary.id);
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
      doc.kind === DOCUMENT_KINDS.byKey.Outline ? await kernel.proseTree.listOutlineNodes(doc.id) : [];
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

    const documentBindings = await kernel.blob.listBindingsForEntity(
      principal.workspaceId,
      { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    );
    for (const binding of documentBindings) {
      candidates.push({
        attachmentId: binding.attachmentId,
        source: "entity_attachment",
        role: binding.role,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
      });
    }
    for (const node of outlineNodes) {
      if (node.deletedAt !== null) continue;
      const nodeBindings = await kernel.blob.listBindingsForEntity(
        principal.workspaceId,
        { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: node.id },
      );
      for (const binding of nodeBindings) {
        candidates.push({
          attachmentId: binding.attachmentId,
          source: "entity_attachment",
          role: binding.role,
          entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
          nodeId: node.id,
        });
      }
    }

    const companionAsset = await kernel.blob.getDocumentAssetByDocumentId(
      principal.workspaceId,
      doc.id,
    );
    if (companionAsset) {
      candidates.push({
        attachmentId: companionAsset.attachmentId,
        source: "document_asset",
        assetKind: companionAsset.assetKind,
      });
      exportedDocumentAssets.push({
        attachmentId: companionAsset.attachmentId,
        documentPath: candidatePath,
        assetKind: companionAsset.assetKind,
        pageCount: companionAsset.pageCount,
        annotations: companionAsset.annotations,
        extractedPages: companionAsset.extractedPages ?? [],
      });
    }

    const outlineNodeTimestamps: Record<string, { createdAt: string; updatedAt: string }> = {};
    for (const node of outlineNodes) {
      if (node.deletedAt !== null) continue;
      outlineNodeTimestamps[node.id] = { createdAt: node.createdAt, updatedAt: node.updatedAt };
    }
    plannedDocs.push({
      candidatePath,
      documentId: doc.id,
      content,
      refs,
      candidates,
      outlineNodeIds: outlineNodeIdsInExportOrder(outlineNodes),
      outlineNodeTimestamps,
    });
  }
  return { plannedDocs, exportedDocumentAssets, exportedCount, exportedSpaceIds };
}

function groupExportAttachmentBindings(
  plannedDocs: readonly PlannedWorkspaceDocument[],
): Map<string, WorkspaceAttachmentBinding[]> {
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
        ...(candidate.entityType ? { entityType: candidate.entityType } : {}),
        ...(candidate.nodeId ? { nodeId: candidate.nodeId as WorkspaceDocumentAttachmentBinding["nodeId"] } : {}),
      };
      const key = bindingKey(candidate.attachmentId, binding);
      if (seenBindingKeys.has(key)) continue;
      seenBindingKeys.add(key);
      const bindings = bindingsByAttachmentId.get(candidate.attachmentId) ?? [];
      bindings.push(binding);
      bindingsByAttachmentId.set(candidate.attachmentId, bindings);
    }
  }
  return bindingsByAttachmentId;
}

async function packageWorkspaceAttachments(input: {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService: AttachmentService | undefined;
  readonly bindingsByAttachmentId: ReadonlyMap<string, readonly WorkspaceAttachmentBinding[]>;
  readonly files: Zippable;
}): Promise<{
  readonly entryByAttachmentId: Map<string, string>;
  readonly manifestAttachments: WorkspaceAttachmentEntry[];
  readonly missingAttachments: WorkspaceMissingAttachment[];
}> {
  const { kernel, principal, attachmentService, bindingsByAttachmentId, files } = input;
  const entryByAttachmentId = new Map<string, string>();
  const manifestAttachments: WorkspaceAttachmentEntry[] = [];
  const missingAttachments: WorkspaceMissingAttachment[] = [];
  if (!attachmentService) {
    return { entryByAttachmentId, manifestAttachments, missingAttachments };
  }
  for (const [attachmentId, bindings] of bindingsByAttachmentId) {
    const attachmentIdTyped = asAttachmentId(attachmentId);
    // Fail-closed authorization gate: an out-of-scope id is never packaged, never hashed
    // into the inventory, and never exposed through a path/filename in the manifest.
    try {
      await attachmentService.getAttachment(principal, attachmentIdTyped);
    } catch (err) {
      if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.Forbidden) continue;
      if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
        const existingRecord = await kernel.blob.getAttachmentById(
          principal.workspaceId,
          attachmentIdTyped,
        );
        if (existingRecord) continue;
        const ownedByExportedDoc = bindings.some(
          (b) => b.source === "entity_attachment" || b.source === "document_asset",
        );
        if (isUnrestrictedAdmin(principal) || ownedByExportedDoc) {
          missingAttachments.push({ attachmentId, reason: "missing_file" });
        }
        continue;
      }
      missingAttachments.push({ attachmentId, reason: classifyAttachmentFailure(err) });
      continue;
    }
    try {
      const { attachment, bytes } = await attachmentService.downloadAttachment(
        principal,
        attachmentIdTyped,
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
        bindings: [...bindings],
      });
    } catch (err) {
      missingAttachments.push({ attachmentId, reason: classifyAttachmentFailure(err) });
    }
  }
  return { entryByAttachmentId, manifestAttachments, missingAttachments };
}

function buildExportedDocumentSchemas(
  principal: Principal,
  docSchemas: Awaited<ReturnType<InkadeDbKernel["object"]["listPropertySchemas"]>>,
  spacePaths: ReadonlyMap<SpaceId, string>,
  exportedSpaceIds: ReadonlySet<SpaceId>,
): ExportedDocumentSchemaEntry[] {
  const includeAllDocumentSchemas = hasUnrestrictedEntityReadScope(principal);
  const exportedSchemas: ExportedDocumentSchemaEntry[] = [];
  for (const schema of docSchemas) {
    if (schema.fields.length === 0) continue;
    if (schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) {
      exportedSchemas.push({ scopeType: "workspace", fields: schema.fields });
      continue;
    }
    const scopeSpaceId = schema.scopeId ?? schema.spaceId;
    if (schema.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space || scopeSpaceId === null) continue;
    const spaceId = scopeSpaceId as SpaceId;
    if (!includeAllDocumentSchemas && !exportedSpaceIds.has(spaceId)) continue;
    const spaceSlugPath = spacePaths.get(spaceId);
    if (!spaceSlugPath) continue;
    exportedSchemas.push({ scopeType: "space", spaceSlugPath, fields: schema.fields });
  }
  return exportedSchemas;
}

async function countExportWarningEntities(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
): Promise<readonly (readonly [string, number])[]> {
  const workspaceId = principal.workspaceId;
  const unrestricted = isUnrestrictedAdmin(principal);
  const commentScope = buildEntityScopePushdown(principal, allSpaces, "entity_comment");
  const savedViewScope = buildEntityScopePushdown(principal, allSpaces, "saved_view");
  const canCountSavedViews =
    unrestricted ||
    (!savedViewScope.isEmpty &&
      principal.scope.spaceIds === "*" &&
      principal.scope.tagAllowlist === undefined);

  const countComments = async (): Promise<number> => {
    if (unrestricted) {
      return (await kernel.object.listComments(workspaceId, { limit: 1 })).total;
    }
    if (commentScope.isEmpty) return 0;
    return (
      await kernel.object.listComments(workspaceId, {
        limit: 1,
        spaceIds: commentScope.filter.spaceIds,
        allowedEntityTypes: commentScope.filter.allowedEntityTypes,
        tagAllowlist: commentScope.filter.tagAllowlist,
        allowedTrustTiers: commentScope.filter.allowedTrustTiers,
      })
    ).total;
  };

  const countSavedViews = async (): Promise<number> => {
    if (!canCountSavedViews) return 0;
    return (await kernel.object.listSavedViews(workspaceId)).length;
  };

  const [commentCount, savedViewCount] = await Promise.all([
    countComments(),
    countSavedViews(),
  ]);
  return [
    ["comment", commentCount],
    ["saved view", savedViewCount],
  ];
}

interface WorkspaceExportWarningSummary {
  readonly warnings: readonly string[];
  readonly hasUnexportedBuiltIns: boolean;
}

async function collectWorkspaceExportWarnings(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
  tasksTruncated: boolean,
): Promise<WorkspaceExportWarningSummary> {
  const warnings: string[] = [];
  const entries = await countExportWarningEntities(kernel, principal, allSpaces);
  let hasUnexportedBuiltIns = false;
  for (const [label, count] of entries) {
    if (count > 0) {
      hasUnexportedBuiltIns = true;
      warnings.push(
        `Workspace ZIP export does not include ${count} built-in ${label}(s); use the SQLite database backup for full disaster recovery.`,
      );
    }
  }
  if (tasksTruncated) {
    warnings.push(
      "Workspace ZIP export truncated tasks or relations at the export pagination limit; use the SQLite database backup for full disaster recovery.",
    );
  }
  return { warnings, hasUnexportedBuiltIns };
}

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
    doc.kind === DOCUMENT_KINDS.byKey.Outline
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
  exportedDocumentIds: ReadonlySet<DocumentId>,
): readonly InkadeWorkspaceSpaceManifestEntry[] {
  const isUnrestrictedScope = hasUnrestrictedEntityReadScope(principal);
  const allowedSpaceIds = isUnrestrictedScope ? "*" : resolveAllowedSpaceIds(principal.scope, allSpaces);
  return allSpaces
    .filter((s) => isUnrestrictedScope || (exportedSpaceIds.has(s.id) && (allowedSpaceIds === "*" || allowedSpaceIds.has(s.id))))
    .map((space) => ({
      id: space.id,
      slugPath: spacePaths.get(space.id) ?? space.slug,
      name: space.name,
      slug: space.slug,
      sortOrder: space.sortOrder,
      archivedAt: space.archivedAt,
      guidanceDocId:
        space.guidanceDocId !== null &&
        (isUnrestrictedScope || exportedDocumentIds.has(space.guidanceDocId))
          ? space.guidanceDocId
          : null,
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
  readonly entityType?:
    | Extract<EntityType, "document">
    | Extract<EntityType, "outline_node">
    | undefined;
  readonly nodeId?: string | undefined;
}

/** A failed authorized attachment is classified for the manifest without leaking unauthorized ones. */
function classifyAttachmentFailure(err: unknown): WorkspaceAttachmentMissingReason {
  if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) return "missing_file";
  const message = err instanceof Error ? err.message : String(err);
  if (/SHA-256/i.test(message)) return "hash_mismatch";
  if (/missing on disk/i.test(message)) return "missing_file";
  return "read_error";
}

function bindingKey(
  attachmentId: string,
  binding: WorkspaceAttachmentBinding,
): string {
  if (binding.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return `${attachmentId}\u0000task\u0000${binding.entityId}\u0000${binding.source}\u0000${binding.role ?? ""}`;
  }
  return `${attachmentId}\u0000${binding.documentPath}\u0000${binding.documentId}\u0000${binding.source}\u0000${binding.role ?? ""}\u0000${binding.assetKind ?? ""}\u0000${binding.entityType ?? ""}\u0000${binding.nodeId ?? ""}`;
}

export interface WorkspaceZipExportResult {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly completeness: WorkspaceAttachmentManifest["completeness"];
  readonly attachmentsCount: number;
  readonly missingAttachmentsCount: number;
  readonly documentCount: number;
  readonly objectCount: number;
  readonly warnings: readonly string[];
}

function assertExportArchiveBudget(files: Zippable): void {
  const entries = Object.values(files);
  if (entries.length > IMPORT_ARCHIVE_MAX_ENTRIES) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Workspace export has ${entries.length} archive entries, exceeding the single-ZIP import budget of ${IMPORT_ARCHIVE_MAX_ENTRIES}; use scoped export or SQLite backup.`,
      { entryCount: entries.length, maxEntries: IMPORT_ARCHIVE_MAX_ENTRIES },
    );
  }
  let uncompressedBytes = 0;
  for (const data of entries) {
    if (data instanceof Uint8Array) uncompressedBytes += data.byteLength;
  }
  if (uncompressedBytes > IMPORT_ARCHIVE_MAX_TOTAL_BYTES) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Workspace export totals ${uncompressedBytes} uncompressed bytes, exceeding the single-ZIP import budget of ${IMPORT_ARCHIVE_MAX_TOTAL_BYTES}; use scoped export or SQLite backup.`,
      { uncompressedBytes, maxTotalBytes: IMPORT_ARCHIVE_MAX_TOTAL_BYTES },
    );
  }
}

export class ExportService {
  constructor(
    private readonly kernel: InkadeDbKernel,
    private readonly documentService: DocumentService,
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
      doc.kind === DOCUMENT_KINDS.byKey.Outline ? await this.kernel.proseTree.listOutlineNodes(doc.id) : [];

    const parsedBody = parseMarkdownWithFrontmatter(doc.contentMarkdown).bodyMarkdown.trimEnd();
    const body =
      doc.kind === DOCUMENT_KINDS.byKey.Outline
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
      getAllWorkspaceSpaces(this.kernel, principal.workspaceId),
      this.kernel.object.getPropertySchema(principal.workspaceId, { entityType: CORE_ENTITY_TYPES.byKey.Document, scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space, scopeId: doc.spaceId }),
    ]);
    const spacePaths = buildSpacePathIndex(allSpaces);
    const outlineNodes =
      doc.kind === DOCUMENT_KINDS.byKey.Outline ? await this.kernel.proseTree.listOutlineNodes(doc.id) : [];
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
      this.kernel,
      principal,
      { batchSize: 500, maxDocuments: null },
    );
    const spacePaths = buildSpacePathIndex(allSpaces);
    const docSchemas = await this.kernel.object.listPropertySchemas(principal.workspaceId, "document");
    const schemaBySpaceId = new Map<string, readonly PropertyFieldDefinition[]>();
    for (const schema of docSchemas) {
      const sid = schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space ? (schema.scopeId ?? schema.spaceId) : null;
      if (sid) schemaBySpaceId.set(sid, schema.fields);
    }

    const encoder = new TextEncoder();
    const files: Zippable = {};
    const { plannedDocs, exportedDocumentAssets, exportedCount, exportedSpaceIds } =
      await planWorkspaceDocumentExports(
        this.kernel,
        principal,
        authorizedSummaries,
        spacePaths,
        schemaBySpaceId,
      );
    const bindingsByAttachmentId = groupExportAttachmentBindings(plannedDocs);
    const { entryByAttachmentId, manifestAttachments, missingAttachments } =
      await packageWorkspaceAttachments({
        kernel: this.kernel,
        principal,
        attachmentService: this.attachmentService,
        bindingsByAttachmentId,
        files,
      });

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

    const attachmentManifest: WorkspaceAttachmentManifest = {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: missingAttachments.length === 0 ? "complete" : "partial",
      attachments: manifestAttachments,
      missingAttachments,
    };
    files[INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH] = encoder.encode(
      JSON.stringify(attachmentManifest, null, 2),
    );

    const standalone = await buildStandaloneObjectExport({
      kernel: this.kernel,
      principal,
      ...(this.attachmentService ? { attachmentService: this.attachmentService } : {}),
      allSpaces,
      spacePaths,
      exportedSpaceIds,
    });
    for (const spaceId of standalone.spaceIds) exportedSpaceIds.add(spaceId);
    Object.assign(files, standalone.files);
    files[INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH] = encoder.encode(
      JSON.stringify(standalone.manifest, null, 2),
    );

    const documentPathBySourceId: Record<string, string> = {};
    for (const planned of plannedDocs) {
      documentPathBySourceId[planned.documentId] = planned.candidatePath;
    }
    const tasksAndRelations = await buildWorkspaceTasksAndRelationsExport({
      kernel: this.kernel,
      principal,
      allSpaces,
      documentPathBySourceId,
    });
    for (const spaceId of tasksAndRelations.spaceIds) exportedSpaceIds.add(spaceId);
    if (tasksAndRelations.tasksManifestJson) {
      files[INKADE_TASKS_EXPORT_PATH] = encoder.encode(tasksAndRelations.tasksManifestJson);
    }
    if (tasksAndRelations.relationsManifestJson) {
      files[INKADE_RELATIONS_EXPORT_PATH] = encoder.encode(tasksAndRelations.relationsManifestJson);
    }

    const spaceManifest = buildAuthorizedSpaceManifest(
      principal,
      allSpaces,
      spacePaths,
      exportedSpaceIds,
      new Set(plannedDocs.map((planned) => planned.documentId)),
    );
    if (spaceManifest.length > 0) {
      files["_inkade/spaces.json"] = encoder.encode(JSON.stringify(spaceManifest, null, 2));
    }

    const exportedSchemas = buildExportedDocumentSchemas(
      principal,
      docSchemas,
      spacePaths,
      exportedSpaceIds,
    );
    if (exportedSchemas.length > 0) {
      files[INKADE_DOCUMENT_SCHEMAS_PATH] = encoder.encode(
        JSON.stringify({ version: 1, schemas: exportedSchemas }, null, 2),
      );
    }

    const outlineDocs = plannedDocs.filter((planned) => planned.outlineNodeIds.length > 0);
    const outlineNodesByDocumentPath = Object.fromEntries(
      outlineDocs.map((planned) => [planned.candidatePath, planned.outlineNodeIds]),
    );
    const outlineNodeTimestampsByDocumentPath = Object.fromEntries(
      outlineDocs.map((planned) => [planned.candidatePath, planned.outlineNodeTimestamps]),
    );
    if (outlineDocs.length > 0) {
      files[INKADE_OUTLINE_NODES_PATH] = encoder.encode(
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
    if (exportedDocumentAssets.length > 0) {
      files[INKADE_DOCUMENT_ASSETS_PATH] = encoder.encode(
        JSON.stringify({ version: 1, assets: exportedDocumentAssets }, null, 2),
      );
    }

    const warningSummary = await collectWorkspaceExportWarnings(
      this.kernel,
      principal,
      allSpaces,
      tasksAndRelations.truncated,
    );
    const exportWarnings = [...warningSummary.warnings];
    const isRestrictedScope = !hasUnrestrictedEntityReadScope(principal);
    if (isRestrictedScope) {
      exportWarnings.push(
        "Workspace ZIP export was generated under a restricted permission scope and contains only authorized items.",
      );
    }
    if (exportWarnings.length > 0) {
      files[INKADE_WARNINGS_PATH] = encoder.encode(JSON.stringify(exportWarnings, null, 2));
    }

    const overallCompleteness =
      isRestrictedScope ||
      attachmentManifest.completeness === "partial" ||
      standalone.manifest.completeness === "partial" ||
      warningSummary.hasUnexportedBuiltIns ||
      tasksAndRelations.truncated
        ? "partial"
        : "complete";
    const backupManifest: WorkspaceBackupManifest = {
      manifestVersion: INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
      syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      dbSchemaJournalIdx:
        INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 1,
      exportedAt: new Date().toISOString(),
      completeness: overallCompleteness,
    };
    files[INKADE_WORKSPACE_BACKUP_MANIFEST_PATH] = encoder.encode(
      JSON.stringify(backupManifest, null, 2),
    );

    assertExportArchiveBudget(files);
    const zipBytes = zipSync(files);
    if (zipBytes.byteLength > IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Workspace export compressed size (${zipBytes.byteLength} bytes) exceeds the single-ZIP import budget of ${IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES}; use scoped export or SQLite backup.`,
        { compressedBytes: zipBytes.byteLength, maxCompressedBytes: IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES },
      );
    }
    const dateStamp = formatUtcIsoDate(new Date());
    await this.recordExportAuditSafe(
      principal,
      {
        action: "workspace.export.zip",
        resource: `workspace:${principal.workspaceId}:export.zip`,
        spaceId: null,
        documentId: null,
        irreversibleReason: "Exported ZIP archive leaves server control",
        summary: `Exported ${exportedCount} documents and ${manifestAttachments.length} attachments to ZIP archive (${overallCompleteness})`,
      },
      ctx,
    );
    return {
      filename: `inkade-export-${dateStamp}.zip`,
      bytes: zipBytes,
      completeness: overallCompleteness,
      attachmentsCount: manifestAttachments.length,
      missingAttachmentsCount: missingAttachments.length,
      documentCount: exportedCount,
      objectCount: standalone.objectCount,
      warnings: exportWarnings,
    };
  }
}
