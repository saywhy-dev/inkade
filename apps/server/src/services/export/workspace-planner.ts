import { posix } from "node:path";
import {
  asAttachmentId,
  buildDocumentExportFrontmatter,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  parseMarkdownWithFrontmatter,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveAllowedSpaceIds,
  serializeMarkdownWithFrontmatter,
  stripMarkdownSpeakerNotes,
  type DocumentId,
  type DocumentRecord,
  type EntityType,
  type OutlineNode,
  type PdfAnnotation,
  type PdfExtractedPage,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type WorkspaceAttachmentBinding,
  type WorkspaceDocumentAttachmentBinding,
  type WorkspaceAttachmentSource,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  extractAttachmentDownloadRefsFromMarkdown,
  type ExtractedAttachmentUrlRef,
} from "../../lib/internal-asset-urls.ts";
import { buildOutlineDocumentMarkdownForExport } from "../../lib/outline-markdown.ts";
import { buildSpacePathIndex } from "../../lib/space-tree-utils.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import type { InkadeWorkspaceSpaceManifestEntry } from "../import/types.ts";
import {
  buildEntityScopePushdown,
  hasUnrestrictedEntityReadScope,
  isUnrestrictedAdmin,
  listAuthorizedSummaries,
} from "../scope-guard.ts";

export const INKADE_DOCUMENT_SCHEMAS_PATH = "_inkade/document-schemas.json";
export const INKADE_DOCUMENT_ASSETS_PATH = "_inkade/document-assets.json";
export const INKADE_OUTLINE_NODES_PATH = "_inkade/outline-nodes.json";
export const INKADE_WARNINGS_PATH = "_inkade/warnings.json";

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

interface WorkspaceExportWarningSummary {
  readonly warnings: readonly string[];
  readonly hasUnexportedBuiltIns: boolean;
}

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
    list.sort((a, b) => {
      if (a.orderKey < b.orderKey) return -1;
      if (a.orderKey > b.orderKey) return 1;
      return a.id.localeCompare(b.id);
    });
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

export function formatDocumentWithFrontmatter(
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
 * DOCX parsing uses `remark-frontmatter`, so a leading `---` thematic break
 * in the body would otherwise be misread up to the next `---` as a `yaml` node
 * and dropped. Converting only that leading divider to `***` emits the exact
 * same `thematicBreak` node while keeping all content intact.
 */
export function prepareMarkdownForDocx(markdown: string): string {
  const withoutNotes = stripMarkdownSpeakerNotes(markdown).trimStart();
  return withoutNotes.replace(/^---(?=[ \t]*(?:\r?\n|$))/, "***");
}

function attachmentRelativeLink(documentPath: string, entryPath: string): string {
  const link = posix.relative(posix.dirname(documentPath), entryPath);
  return link.startsWith(".") ? link : `./${link}`;
}

export function rewriteExportedAttachmentUrls(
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

export async function planWorkspaceDocumentExports(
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

function bindingKey(
  attachmentId: string,
  binding: WorkspaceAttachmentBinding,
): string {
  if (binding.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return `${attachmentId}\u0000task\u0000${binding.entityId}\u0000${binding.source}\u0000${binding.role ?? ""}`;
  }
  return `${attachmentId}\u0000${binding.documentPath}\u0000${binding.documentId}\u0000${binding.source}\u0000${binding.role ?? ""}\u0000${binding.assetKind ?? ""}\u0000${binding.entityType ?? ""}\u0000${binding.nodeId ?? ""}`;
}

export function groupExportAttachmentBindings(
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
        ...(candidate.nodeId
          ? { nodeId: candidate.nodeId as WorkspaceDocumentAttachmentBinding["nodeId"] }
          : {}),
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

export function buildExportedDocumentSchemas(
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

export function buildAuthorizedSpaceManifest(
  principal: Principal,
  allSpaces: readonly Space[],
  spacePaths: ReadonlyMap<SpaceId, string>,
  exportedSpaceIds: ReadonlySet<SpaceId>,
  exportedDocumentIds: ReadonlySet<DocumentId>,
): readonly InkadeWorkspaceSpaceManifestEntry[] {
  const isUnrestrictedScope = hasUnrestrictedEntityReadScope(principal);
  const allowedSpaceIds = isUnrestrictedScope
    ? "*"
    : resolveAllowedSpaceIds(principal.scope, allSpaces);
  return allSpaces
    .filter(
      (s) =>
        isUnrestrictedScope ||
        (exportedSpaceIds.has(s.id) && (allowedSpaceIds === "*" || allowedSpaceIds.has(s.id))),
    )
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

async function countExportWarningEntities(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
): Promise<readonly (readonly [string, number])[]> {
  const workspaceId = principal.workspaceId;
  const unrestricted = isUnrestrictedAdmin(principal);
  const commentScope = buildEntityScopePushdown(principal, allSpaces, CORE_ENTITY_TYPES.byKey.EntityComment);
  const savedViewScope = buildEntityScopePushdown(principal, allSpaces, CORE_ENTITY_TYPES.byKey.SavedView);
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

export async function collectWorkspaceExportWarnings(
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

export async function collectLiveAttachmentIds(
  kernel: InkadeDbKernel,
  workspaceId: Principal["workspaceId"],
  candidateIds: Iterable<string>,
): Promise<ReadonlySet<string>> {
  const liveIds = new Set<string>();
  const checked = new Set<string>();
  for (const id of candidateIds) {
    if (checked.has(id)) continue;
    checked.add(id);
    const existing = await kernel.blob.getAttachmentById(workspaceId, asAttachmentId(id));
    if (existing) liveIds.add(id);
  }
  return liveIds;
}

export async function loadSnapshotSchemasAndSummaries(
  kernel: InkadeDbKernel,
  principal: Principal,
) {
  const { allSpaces, documents: authorizedSummaries } = await listAuthorizedSummaries(
    kernel,
    principal,
    { batchSize: 500, maxDocuments: null },
  );
  const spacePaths = buildSpacePathIndex(allSpaces);
  const docSchemas = await kernel.object.listPropertySchemas(
    principal.workspaceId,
    CORE_ENTITY_TYPES.byKey.Document,
  );
  const schemaBySpaceId = new Map<string, readonly PropertyFieldDefinition[]>();
  for (const schema of docSchemas) {
    const sid =
      schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space
        ? (schema.scopeId ?? schema.spaceId)
        : null;
    if (sid) schemaBySpaceId.set(sid, schema.fields);
  }
  return { allSpaces, authorizedSummaries, spacePaths, docSchemas, schemaBySpaceId };
}

export async function recordExportAuditSafe(
  auditService: AuditService | undefined,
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
  if (!auditService) return;
  await auditService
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
