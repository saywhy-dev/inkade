import { zipSync, type Zippable } from "fflate";
import {
  asAttachmentId,
  buildDocumentExportFrontmatter,
  formatUtcIsoDate,
  parseMarkdownWithFrontmatter,
  renderOutlineNodesToMarkdown,
  resolveDocumentDisplayTitle,
  serializeMarkdownWithFrontmatter,
  stripMarkdownSpeakerNotes,
  type DocxExportMediaAsset,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { DocumentRepo, OutlineRepo, PropertySchemaRepo, SpaceRepo } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { AuditService } from "./audit-service.ts";
import { buildDocxBytesFromMarkdown } from "./docx-codec.ts";
import type { DocumentService } from "./document-service.ts";
import { getAllWorkspaceSpaces, listAuthorizedSummaries } from "./scope-guard.ts";

function buildSpacePathMap(spaces: readonly Space[]): Map<SpaceId, string> {
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const memo = new Map<SpaceId, string>();

  const resolvePath = (spaceId: SpaceId, visited = new Set<SpaceId>()): string => {
    const cached = memo.get(spaceId);
    if (cached !== undefined) return cached;
    const space = byId.get(spaceId);
    if (!space) return "uncategorized";
    if (visited.has(spaceId)) return space.slug;
    visited.add(spaceId);

    const path =
      space.parentId && byId.has(space.parentId)
        ? `${resolvePath(space.parentId, visited)}/${space.slug}`
        : space.slug;
    memo.set(spaceId, path);
    return path;
  };

  for (const space of spaces) {
    resolvePath(space.id);
  }
  return memo;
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

  let body = parsedExisting.bodyMarkdown.trimEnd();
  if (doc.kind === "outline") {
    const renderedOutline = renderOutlineNodesToMarkdown(outlineNodes);
    if (renderedOutline) {
      body = body ? `${body}\n\n${renderedOutline}` : renderedOutline;
    }
  }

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

export class ExportService {
  constructor(
    private readonly documentRepo: DocumentRepo,
    private readonly outlineRepo: OutlineRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly propertySchemaRepo: PropertySchemaRepo,
    private readonly documentService: DocumentService,
    private readonly auditService?: AuditService,
    private readonly attachmentService?: AttachmentService,
  ) {}

  async exportDocumentDocx(
    principal: Principal,
    documentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    const doc = await this.documentService.getDocument(principal, documentId);
    const outlineNodes =
      doc.kind === "outline" ? await this.outlineRepo.listOutlineNodes(doc.id) : [];

    let body = parseMarkdownWithFrontmatter(doc.contentMarkdown).bodyMarkdown.trimEnd();
    if (doc.kind === "outline") {
      const renderedOutline = renderOutlineNodesToMarkdown(outlineNodes);
      if (renderedOutline) {
        body = body ? `${body}\n\n${renderedOutline}` : renderedOutline;
      }
    }
    const docxMarkdown = prepareMarkdownForDocx(body);

    const media: DocxExportMediaAsset[] = [];
    if (this.attachmentService && docxMarkdown.includes("/api/v1/attachments/")) {
      const seenUrls = new Set<string>();
      const attUrlRegex =
        /(?:https?:\/\/[^/\s)"']+)?(\/api\/v1\/attachments\/([a-zA-Z0-9_-]+)\/download)/g;
      for (const match of docxMarkdown.matchAll(attUrlRegex)) {
        const fullOrPathUrl = match[0];
        const rawAttId = match[2];
        if (!fullOrPathUrl || !rawAttId || seenUrls.has(fullOrPathUrl)) continue;
        seenUrls.add(fullOrPathUrl);
        try {
          const { attachment, bytes } = await this.attachmentService.downloadAttachment(
            principal,
            asAttachmentId(rawAttId),
          );
          media.push({
            url: fullOrPathUrl,
            bytes,
            mimeType: attachment.mimeType,
            filename: attachment.filename,
          });
        } catch {
          // Graceful fallback when attachment is missing or outside caller scope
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

    await this.auditService
      ?.recordCapturedEvent(
        principal,
        {
          action: "document.export.docx",
          resource: `document:${doc.id}:export.docx`,
          spaceId: doc.spaceId,
          documentId: doc.id,
          reversible: false,
          irreversibleReason: "Exported DOCX artifacts leave server control",
          summary: `Exported "${displayTitle}" as DOCX`,
        },
        ctx,
      )
      .catch(() => {});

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
      this.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, { spaceId: doc.spaceId }),
    ]);
    const spacePaths = buildSpacePathMap(allSpaces);
    const outlineNodes =
      doc.kind === "outline" ? await this.outlineRepo.listOutlineNodes(doc.id) : [];
    const markdown = formatDocumentWithFrontmatter(
      doc,
      spacePaths.get(doc.spaceId) ?? doc.spaceId,
      outlineNodes,
      spaceSchema?.fields ?? [],
    );
    await this.auditService
      ?.recordCapturedEvent(
        principal,
        {
          action: "document.export.markdown",
          resource: `document:${doc.id}:export:markdown`,
          spaceId: doc.spaceId,
          documentId: doc.id,
          reversible: false,
          irreversibleReason: "Exported Markdown artifacts leave server control",
          summary: `Exported "${resolveDocumentDisplayTitle(doc)}" as Markdown`,
        },
        ctx,
      )
      .catch(() => {});
    return {
      filename: `${doc.slug || doc.id}.md`,
      markdown,
    };
  }

  async exportWorkspaceZip(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    const { allSpaces, documents: authorizedSummaries } = await listAuthorizedSummaries(
      {
        documentRepo: this.documentRepo,
        spaceRepo: this.spaceRepo,
      },
      principal,
    );

    const spacePaths = buildSpacePathMap(allSpaces);
    const spaceSchemas = await this.propertySchemaRepo.listSpacePropertySchemas(principal.workspaceId);
    const schemaBySpaceId = new Map<string, readonly PropertyFieldDefinition[]>();
    for (const schema of spaceSchemas) {
      if (schema.spaceId) {
        schemaBySpaceId.set(schema.spaceId, schema.fields);
      }
    }

    const encoder = new TextEncoder();
    const files: Zippable = {};
    const usedPaths = new Set<string>();
    let exportedCount = 0;

    for (const summary of authorizedSummaries) {
      const doc = await this.documentRepo.getDocumentById(principal.workspaceId, summary.id);
      if (!doc || doc.trashedAt !== null) continue;
      exportedCount++;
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
      files[candidatePath] = encoder.encode(content);
    }

    const zipBytes = zipSync(files);
    const dateStamp = formatUtcIsoDate(new Date());
    await this.auditService
      ?.recordCapturedEvent(
        principal,
        {
          action: "workspace.export.zip",
          resource: `workspace:${principal.workspaceId}:export.zip`,
          spaceId: null,
          documentId: null,
          reversible: false,
          irreversibleReason: "Exported ZIP archive leaves server control",
          summary: `Exported ${exportedCount} documents to ZIP archive`,
        },
        ctx,
      )
      .catch(() => {});
    return {
      filename: `inkade-export-${dateStamp}.zip`,
      bytes: zipBytes,
    };
  }
}
