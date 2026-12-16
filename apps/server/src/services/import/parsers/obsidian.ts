import { createHash } from "node:crypto";
import { basename, extname, posix } from "node:path";
import {
  extractInlineTags,
  hashTextForEmbedding,
  importMarkdownWithFrontmatter,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  parseMarkdownWithFrontmatter,
  pdfAnnotationArraySchema,
  pdfExtractedPageArraySchema,
  propertyFieldDefinitionSchema,
  SYSTEM_FRONTMATTER_KEYS,
  type PropertyFieldDefinition,
  type WorkspaceAttachmentEntry,
  type WorkspaceAttachmentManifest,
  type WorkspaceAttachmentRestoreReport,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import { guessMimeTypeFromArchivePath } from "../../../lib/archive-mime.ts";
import { parseObsidianWikiLinks } from "../../../lib/wikilink-ast.ts";
import type {
  InkadeWorkspaceSpaceManifestEntry,
  ParsedDocumentAssetMetadata,
  ParsedImportAttachmentCandidate,
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ParsedSchemaFieldPlan,
  ZipEntryFile,
} from "../types.ts";
import { folderSegmentsOf, isObsidianAttachment, normalizeFrontmatterTags } from "./common.ts";

const INKADE_SPACE_MANIFEST_PATH = "_inkade/spaces.json";
const INKADE_DOCUMENT_SCHEMAS_PATH = "_inkade/document-schemas.json";
const INKADE_DOCUMENT_ASSETS_PATH = "_inkade/document-assets.json";
const INKADE_OUTLINE_NODES_PATH = "_inkade/outline-nodes.json";
const INKADE_WARNINGS_PATH = "_inkade/warnings.json";

interface InkadeSpaceManifestIndex {
  readonly bySlugPath: ReadonlyMap<string, InkadeWorkspaceSpaceManifestEntry>;
  readonly entries: readonly InkadeWorkspaceSpaceManifestEntry[];
}

interface InkadeExportIndex {
  readonly bySlugPath: ReadonlyMap<string, InkadeWorkspaceSpaceManifestEntry>;
  readonly attachmentEntryPaths: ReadonlySet<string>;
  readonly outlineNodeIdsByDocumentPath: ReadonlyMap<string, readonly string[]>;
}

/** Reads the optional manifest emitted by Inkade's own full-workspace ZIP exports. */
function readInkadeSpaceManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): InkadeSpaceManifestIndex | null {
  const manifestBytes = entries.find((entry) => entry.path === INKADE_SPACE_MANIFEST_PATH)?.bytes;
  if (!manifestBytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(manifestBytes));
    if (!Array.isArray(parsed)) throw new Error("expected an array");
    const bySlugPath = new Map<string, InkadeWorkspaceSpaceManifestEntry>();
    const entries: InkadeWorkspaceSpaceManifestEntry[] = [];
    for (const value of parsed) {
      if (!value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      if (
        typeof item.slugPath !== "string" ||
        !item.slugPath.trim() ||
        typeof item.name !== "string" ||
        !item.name.trim()
      ) {
        continue;
      }
      const entry: InkadeWorkspaceSpaceManifestEntry = {
        ...(typeof item.id === "string" && item.id.trim() ? { id: item.id.trim() } : {}),
        slugPath: item.slugPath.trim(),
        name: item.name.trim(),
        slug: typeof item.slug === "string" && item.slug.trim() ? item.slug.trim() : "",
        ...(typeof item.icon === "string" ? { icon: item.icon } : {}),
        ...(typeof item.color === "string" ? { color: item.color } : {}),
        ...(typeof item.defaultKind === "string"
          ? { defaultKind: item.defaultKind as InkadeWorkspaceSpaceManifestEntry["defaultKind"] }
          : {}),
      };
      bySlugPath.set(entry.slugPath.toLowerCase(), entry);
      entries.push(entry);
    }
    if (bySlugPath.size === 0) throw new Error("no valid space entries");
    return { bySlugPath, entries };
  } catch (err) {
    warnings.push(
      `Ignored malformed Inkade space manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

function readInkadeAttachmentManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): WorkspaceAttachmentManifest | null {
  const bytes = entries.find((entry) => entry.path === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH)
    ?.bytes;
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object") throw new Error("expected an object");
    const candidate = parsed as Partial<WorkspaceAttachmentManifest>;
    if (!Array.isArray(candidate.attachments) || !Array.isArray(candidate.missingAttachments)) {
      throw new Error("expected attachments and missingAttachments arrays");
    }
    if (candidate.version !== INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION) {
      warnings.push(
        `Inkade attachment manifest version ${String(candidate.version)} is not supported; restore will be reported as partial.`,
      );
    }
    const manifest: WorkspaceAttachmentManifest = {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: candidate.completeness === "partial" ? "partial" : "complete",
      attachments: candidate.attachments as WorkspaceAttachmentEntry[],
      missingAttachments: candidate.missingAttachments as WorkspaceMissingAttachment[],
    };
    if (manifest.completeness === "partial") {
      warnings.push(
        `Inkade export was partial: ${manifest.missingAttachments.length} attachment(s) were missing at export time and cannot be restored.`,
      );
    }
    return manifest;
  } catch (err) {
    warnings.push(
      `Ignored malformed Inkade attachment manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

function readInkadeExportWarnings(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): void {
  const bytes = entries.find((entry) => entry.path === INKADE_WARNINGS_PATH)?.bytes;
  if (!bytes) return;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { warnings?: unknown }).warnings)
        ? (parsed as { warnings: unknown[] }).warnings
        : null;
    if (!rawList) return;
    for (const item of rawList) {
      if (typeof item === "string" && item.trim()) warnings.push(item.trim());
    }
  } catch {
    warnings.push("Ignored malformed Inkade export warnings manifest.");
  }
}

function readInkadeDocumentSchemas(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): ParsedSchemaFieldPlan[] {
  const bytes = entries.find((entry) => entry.path === INKADE_DOCUMENT_SCHEMAS_PATH)?.bytes;
  if (!bytes) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawSchemas =
      Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { schemas?: unknown }).schemas)
          ? (parsed as { schemas: unknown[] }).schemas
          : null;
    if (!rawSchemas) throw new Error("expected schemas array");
    const plans: ParsedSchemaFieldPlan[] = [];
    for (const item of rawSchemas) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (!Array.isArray(record.fields)) continue;
      const fields: PropertyFieldDefinition[] = [];
      for (const rawField of record.fields) {
        const field = propertyFieldDefinitionSchema.safeParse(rawField);
        if (field.success) fields.push(field.data);
      }
      if (fields.length === 0) continue;
      const scopeType = record.scopeType === "workspace" ? "workspace" : "space";
      const spaceSlugPath =
        typeof record.spaceSlugPath === "string" && record.spaceSlugPath.trim()
          ? record.spaceSlugPath.trim()
          : undefined;
      if (scopeType === "space" && !spaceSlugPath) continue;
      plans.push({
        folderPath: spaceSlugPath ?? "",
        fields,
        scopeType,
        ...(spaceSlugPath ? { spaceSlugPath } : {}),
      });
    }
    return plans;
  } catch (err) {
    warnings.push(
      `Ignored malformed Inkade document schema manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

function readInkadeDocumentAssetMetadata(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): ParsedDocumentAssetMetadata[] {
  const bytes = entries.find((entry) => entry.path === INKADE_DOCUMENT_ASSETS_PATH)?.bytes;
  if (!bytes) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawAssets =
      Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { assets?: unknown }).assets)
          ? (parsed as { assets: unknown[] }).assets
          : null;
    if (!rawAssets) throw new Error("expected assets array");
    const assets: ParsedDocumentAssetMetadata[] = [];
    for (const item of rawAssets) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.attachmentId !== "string" ||
        typeof record.documentPath !== "string" ||
        typeof record.assetKind !== "string"
      ) {
        continue;
      }
      const annotations = pdfAnnotationArraySchema.safeParse(record.annotations ?? []);
      const extractedPages = pdfExtractedPageArraySchema.safeParse(record.extractedPages ?? []);
      assets.push({
        attachmentId: record.attachmentId,
        documentPath: record.documentPath,
        assetKind: record.assetKind,
        pageCount:
          typeof record.pageCount === "number" && Number.isInteger(record.pageCount) && record.pageCount >= 0
            ? record.pageCount
            : 0,
        annotations: annotations.success ? annotations.data : [],
        extractedPages: extractedPages.success ? extractedPages.data : [],
      });
    }
    return assets;
  } catch (err) {
    warnings.push(
      `Ignored malformed Inkade document asset manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

function readInkadeOutlineNodeIds(
  entries: readonly ZipEntryFile[],
  warnings: string[],
): Map<string, readonly string[]> {
  const bytes = entries.find((entry) => entry.path === INKADE_OUTLINE_NODES_PATH)?.bytes;
  const result = new Map<string, readonly string[]>();
  if (!bytes) return result;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawDocs =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { documents?: unknown }).documents
        : parsed;
    if (!rawDocs || typeof rawDocs !== "object" || Array.isArray(rawDocs)) {
      throw new Error("expected documents map");
    }
    for (const [documentPath, rawIds] of Object.entries(rawDocs as Record<string, unknown>)) {
      if (!Array.isArray(rawIds)) continue;
      const ids = rawIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
      if (ids.length > 0) result.set(documentPath, ids);
    }
    return result;
  } catch (err) {
    warnings.push(
      `Ignored malformed Inkade outline node manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
    return result;
  }
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildAttachmentRestoreReport(
  manifest: WorkspaceAttachmentManifest | null,
  integrityFailures: readonly WorkspaceMissingAttachment[],
): WorkspaceAttachmentRestoreReport | null {
  if (!manifest) return null;
  return {
    completeness:
      manifest.completeness === "complete" && integrityFailures.length === 0 ? "complete" : "partial",
    restoredCount: 0,
    missingAttachments: [...manifest.missingAttachments, ...integrityFailures],
  };
}

/**
 * Obsidian vault export: every `.md` becomes an article (frontmatter title/tags/aliases preserved,
 * inline `#tags` collected, `![[embed]]` refs recorded), media files become attachments, and the
 * folder path becomes the target Space path. Inkade's own ZIP inventory additionally restores
 * bound/download-linked `.txt`/other non-media attachments and their document bindings.
 */
export function parseObsidianBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const docs: ParsedImportDocCandidate[] = [];
  const attachments: ParsedImportAttachmentCandidate[] = [];
  const warnings: string[] = [];
  const manifest = readInkadeSpaceManifest(entries, warnings);
  readInkadeExportWarnings(entries, warnings);
  const documentSchemas = readInkadeDocumentSchemas(entries, warnings);
  const documentAssetMetadata = readInkadeDocumentAssetMetadata(entries, warnings);
  const outlineNodeIdsByDocumentPath = readInkadeOutlineNodeIds(entries, warnings);
  const attachmentManifest = readInkadeAttachmentManifest(entries, warnings);
  const declaredByEntryPath = new Map<string, WorkspaceAttachmentEntry>();
  for (const item of attachmentManifest?.attachments ?? []) {
    if (!item || typeof item.entryPath !== "string" || typeof item.attachmentId !== "string") {
      continue;
    }
    declaredByEntryPath.set(item.entryPath, item);
  }
  const presentEntryPaths = new Set(entries.map((entry) => entry.path));
  const integrityFailures: WorkspaceMissingAttachment[] = [];
  for (const [entryPath, item] of declaredByEntryPath) {
    if (presentEntryPaths.has(entryPath)) continue;
    integrityFailures.push({ attachmentId: item.attachmentId, reason: "missing_file" });
    warnings.push(
      `Attachment "${item.filename}" declared in the export inventory is absent from the ZIP.`,
    );
  }

  const exportIndex: InkadeExportIndex = {
    bySlugPath: manifest?.bySlugPath ?? new Map(),
    attachmentEntryPaths: new Set(declaredByEntryPath.keys()),
    outlineNodeIdsByDocumentPath,
  };

  for (const entry of entries) {
    const ext = extname(entry.path).toLowerCase();
    if (ext === ".md" || ext === ".markdown") {
      docs.push(toObsidianDoc(entry, ext, defaultTags, exportIndex));
      continue;
    }
    const declared = declaredByEntryPath.get(entry.path);
    if (declared) {
      const actualHash = sha256Of(entry.bytes);
      if (
        declared.byteSize !== entry.bytes.byteLength ||
        (declared.sha256 && declared.sha256 !== actualHash)
      ) {
        integrityFailures.push({
          attachmentId: declared.attachmentId,
          reason: declared.sha256 && declared.sha256 !== actualHash ? "hash_mismatch" : "read_error",
        });
        warnings.push(
          `Attachment "${declared.filename}" failed export inventory verification and was not restored.`,
        );
        continue;
      }
      attachments.push({
        sourcePath: entry.path,
        filename: declared.filename || basename(entry.path),
        mimeType: declared.mimeType || guessMimeTypeFromArchivePath(entry.path, entry.bytes),
        bytes: entry.bytes,
        sourceAttachmentId: declared.attachmentId,
        expectedSha256: declared.sha256,
        expectedByteSize: declared.byteSize,
      });
      continue;
    }
    if (isObsidianAttachment(entry.path)) {
      attachments.push({
        sourcePath: entry.path,
        filename: basename(entry.path),
        mimeType: guessMimeTypeFromArchivePath(entry.path, entry.bytes),
        bytes: entry.bytes,
      });
    }
  }

  return {
    docs,
    attachments,
    schemas: documentSchemas,
    warnings,
    attachmentManifest,
    attachmentRestore: buildAttachmentRestoreReport(attachmentManifest, integrityFailures),
    ...(manifest ? { spaceManifest: manifest.entries } : {}),
    ...(documentAssetMetadata.length > 0 ? { documentAssetMetadata } : {}),
  };
}

function toObsidianDoc(
  entry: ZipEntryFile,
  ext: string,
  defaultTags: readonly string[],
  exportIndex: InkadeExportIndex,
): ParsedImportDocCandidate {
  const rawMarkdown = new TextDecoder().decode(entry.bytes);
  const parsedFm = parseMarkdownWithFrontmatter(rawMarkdown);
  const imported = importMarkdownWithFrontmatter(rawMarkdown);
  const fileStem = basename(entry.path, ext).trim() || "Untitled";
  const fmTitle =
    typeof parsedFm.frontmatter.title === "string" && parsedFm.frontmatter.title.trim()
      ? parsedFm.frontmatter.title.trim()
      : fileStem;
  const tags = [
    ...new Set([
      ...defaultTags,
      ...normalizeFrontmatterTags(parsedFm.frontmatter.tags),
      ...extractInlineTags(parsedFm.bodyMarkdown),
    ]),
  ];
  const aliases = normalizeFrontmatterTags(parsedFm.frontmatter.aliases);

  const cleanProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsedFm.frontmatter)) {
    if (k === "aliases" || SYSTEM_FRONTMATTER_KEYS.includes(k as (typeof SYSTEM_FRONTMATTER_KEYS)[number])) continue;
    cleanProps[k] = v;
  }

  const wikiLinks = parseObsidianWikiLinks(parsedFm.bodyMarkdown);
  const localAttachmentRefs = wikiLinks
    .filter((link) => link.isEmbed)
    .map((link) => link.target.trim())
    .filter(Boolean);
  const isKnownAttachmentTarget = (target: string): boolean => {
    if (isObsidianAttachment(target)) return true;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false;
    const resolved = posix.normalize(posix.join(posix.dirname(entry.path), target));
    return exportIndex.attachmentEntryPaths.has(resolved);
  };
  const relativeAttachmentRefs = [
    ...new Set(
      // Capture the destination before an optional Markdown title (e.g. `](x.png "Diagram")`).
      [...parsedFm.bodyMarkdown.matchAll(/(?:!?\[[^\]]*\]\()([^\s)]+)(?=\s|\))/g)]
        .map((match) => match[1] ?? "")
        .filter((target) => isKnownAttachmentTarget(target)),
    ),
  ];

  const rawSegments = folderSegmentsOf(entry.path);
  const [rootSlug, ...childSlugs] = rawSegments;
  const manifestChildSegments = childSlugs.map((slug, index) => {
    const slugPath = `${rootSlug}/${childSlugs.slice(0, index + 1).join("/")}`;
    return exportIndex.bySlugPath.get(slugPath.toLowerCase())?.name ?? slug;
  });
  const hasWorkspaceManifest = exportIndex.bySlugPath.size > 0 && Boolean(rootSlug);

  const outlineNodeIds = exportIndex.outlineNodeIdsByDocumentPath.get(entry.path);
  return {
    sourcePath: entry.path,
    folderSegments: hasWorkspaceManifest ? manifestChildSegments : rawSegments,
    ...(hasWorkspaceManifest && rootSlug ? { workspaceRootSlug: rootSlug } : {}),
    title: fmTitle,
    kind: imported.kind ?? "article",
    ...(imported.icon ? { icon: imported.icon } : {}),
    ...(imported.docStatus ? { docStatus: imported.docStatus } : {}),
    ...(imported.slug ? { slug: imported.slug } : {}),
    ...(imported.dailyDate ? { dailyDate: imported.dailyDate } : {}),
    ...(imported.sourceUrl ? { sourceUrl: imported.sourceUrl } : {}),
    createdAt: imported.createdAt,
    ...(imported.updatedAt ? { updatedAt: imported.updatedAt } : {}),
    ...(outlineNodeIds ? { outlineNodeIds } : {}),
    markdownBody: imported.bodyMarkdown.trim(),
    tags,
    aliases,
    properties: cleanProps,
    contentFingerprint: hashTextForEmbedding(`${fmTitle}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: wikiLinks.length,
    localAttachmentRefs,
    relativeAttachmentRefs,
  };
}
