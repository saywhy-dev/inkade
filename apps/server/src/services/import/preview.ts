import {
  ACTOR_TYPES,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  IMPORT_CONFLICT_POLICIES,
  serializeMarkdownWithFrontmatter,
  type ImportConflictPolicy,
  type ImportManifestDiagnostic,
  type ImportPreviewItem,
  type ImportPreviewResult,
  type Space,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces, hasScopeAccess, listAuthorizedSummaries } from "../scope-guard.ts";
import { parseImportBundle } from "./bundle.ts";
import { recordImportDiagnostic, resolveImportCompleteness } from "./diagnostics.ts";
import { collectPayloadEntries } from "./payload.ts";
import { inspectStandaloneObjectArchiveForPreview } from "./standalone-object-zip.ts";
import {
  assertImportedCandidateFinalLimits,
  planImportedOutline,
  serializeImportedCreateMarkdown,
} from "./commit/commands.ts";
import { createFingerprintMatcher, findExistingMatch } from "./matching.ts";
import { resolveTargetSpace } from "./target-space.ts";
import type {
  ImportServiceDeps,
  InternalImportPreviewInput,
  ParsedImportDocCandidate,
} from "./types.ts";

/**
 * Dry run of an import: parses the payload, resolves the target Space, then reports per document
 * whether it would be created / overwritten / renamed / skipped, plus what would be created around
 * it (folder Spaces, schema fields, attachments, wikilinks to rebind). Writes nothing.
 */
export async function planImportPreview(
  deps: ImportServiceDeps,
  principal: Principal,
  input: InternalImportPreviewInput,
): Promise<ImportPreviewResult> {
  const rawEntries = collectPayloadEntries(input);
  const standaloneDiagnostics: ImportManifestDiagnostic[] = [];
  const standaloneWarnings: string[] = [];
  inspectStandaloneObjectArchiveForPreview(rawEntries, standaloneDiagnostics, standaloneWarnings);
  const bundle = parseImportBundle(input, rawEntries);
  const { space: rootSpace } = await resolveTargetSpace(
    deps,
    principal,
    input.targetSpaceId,
    input.format,
  );
  const policy: ImportConflictPolicy = input.conflictPolicy ?? "rename";
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const { documents: existingDocs } = await listAuthorizedSummaries(deps.kernel, principal, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
    maxDocuments: null,
  });
  const matchScope = { principal, allSpaces };
  const matchFingerprint = createFingerprintMatcher(
    deps.kernel.proseTree,
    principal.workspaceId,
    existingDocs,
    matchScope,
  );

  const tally = {
    documentsToCreate: 0,
    documentsToUpdate: 0,
    documentsSkipped: 0,
    wikilinksToRebind: 0,
  };
  const plannedSpaces = new Set<string>();
  const items: ImportPreviewItem[] = [];

  for (const doc of bundle.docs) {
    const folderPath = doc.folderSegments.join("/");
    const matchedSpace = findFolderSpace(allSpaces, doc, rootSpace);
    if (folderPath && !matchedSpace) {
      plannedSpaces.add(folderPath);
    }

    const existing = await findExistingMatch(
      doc,
      existingDocs,
      matchedSpace?.id ?? rootSpace.id,
      matchFingerprint,
      matchScope,
    );
    const action = resolvePreviewAction(policy, Boolean(existing), tally);
    const outline =
      doc.kind === DOCUMENT_KINDS.byKey.Outline
        ? planImportedOutline(
            doc.markdownBody,
            principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
            principal.actorId,
          )
        : [];
    if (action === "overwrite" && existing) {
      const fullExisting = await deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        existing.id,
      );
      if (fullExisting) {
        const mergedMarkdown =
          Object.keys(doc.properties).length > 0
            ? serializeMarkdownWithFrontmatter({
                bodyMarkdown: doc.markdownBody,
                frontmatter: doc.properties,
                existingMarkdown: fullExisting.contentMarkdown,
              })
            : doc.markdownBody;
        assertImportedCandidateFinalLimits({
          markdown: mergedMarkdown,
          explicitTags: [...new Set([...fullExisting.tags, ...doc.tags])],
          outline,
        });
      }
    } else if (action !== "skip") {
      assertImportedCandidateFinalLimits({
        title: doc.title,
        markdown: serializeImportedCreateMarkdown(doc.markdownBody, doc.properties),
        explicitTags: doc.tags,
        outline,
      });
    }
    tally.wikilinksToRebind += doc.rawWikilinksCount;
    items.push({
      sourcePath: doc.sourcePath,
      title: doc.title,
      kind: doc.kind,
      targetSpaceName: doc.folderSegments.at(-1) ?? rootSpace.name,
      action,
      wikilinksCount: doc.rawWikilinksCount,
      attachmentCount: doc.localAttachmentRefs.length,
      tags: doc.tags,
      schemaFieldsCount: Object.keys(doc.properties).length,
      dedupeMatchedDocId: existing?.id ?? null,
    });
  }

  const manifestDiagnostics = [
    ...(bundle.manifestDiagnostics ?? []),
    ...standaloneDiagnostics,
  ];
  const warnings = [...bundle.warnings, ...standaloneWarnings];
  const seenProjectSlugs = new Set<string>();
  for (const [index, project] of (bundle.tasksBundle?.projects ?? []).entries()) {
    if (!project.slug) continue;
    const existing = await deps.kernel.work.getProjectBySlug(
      principal.workspaceId,
      project.slug,
    );
    const isDuplicateInBundle = seenProjectSlugs.has(project.slug);
    const existingTags =
      existing && principal.scope.tagAllowlist !== undefined
        ? await deps.kernel.object.listTagsForEntity(principal.workspaceId, "project", existing.id)
        : undefined;
    const existingTarget = existing
      ? {
          entityType: CORE_ENTITY_TYPES.byKey.Project,
          spaceId: existing.spaceId,
          ...(existingTags !== undefined ? { tags: existingTags } : {}),
        }
      : null;
    const canReadExisting = existingTarget
      ? hasScopeAccess(principal.scope, "read", existingTarget, allSpaces)
      : false;
    if (canReadExisting || isDuplicateInBundle) {
      let resolution = "renamed with a unique slug";
      let severity: "warning" | "error" = "warning";
      if (policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
        resolution = "skipped";
      } else if (policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
        const canWriteExisting =
          canReadExisting && existingTarget
            ? hasScopeAccess(principal.scope, "write", existingTarget, allSpaces)
            : false;
        if (canReadExisting && !canWriteExisting) {
          resolution = "rejected (read-only access to existing project)";
          severity = "error";
        } else {
          resolution = "overwritten in place";
        }
      }
      recordImportDiagnostic(manifestDiagnostics, warnings, {
        manifestPath: "_inkade/tasks.json",
        severity,
        code: "conflict_resolved",
        entryPath: `_inkade/tasks.json#projects[${index}]`,
        message: `Project "${project.name}" conflicts with slug "${project.slug}" and will be ${resolution}.`,
      });
    }
    seenProjectSlugs.add(project.slug);
  }
  return {
    format: input.format,
    targetSpaceId: rootSpace.id,
    conflictPolicy: policy,
    totalFiles: bundle.docs.length + bundle.attachments.length,
    documentsToCreate: tally.documentsToCreate,
    documentsToUpdate: tally.documentsToUpdate,
    documentsSkipped: tally.documentsSkipped,
    spacesToCreate: plannedSpaces.size,
    schemaFieldsToAdd: bundle.schemas.reduce((acc, s) => acc + s.fields.length, 0),
    attachmentsToImport: bundle.attachments.length,
    wikilinksToRebind: tally.wikilinksToRebind,
    warnings,
    completeness: resolveImportCompleteness(manifestDiagnostics, bundle.attachmentRestore),
    manifestDiagnostics,
    items,
  };
}

/** The existing child Space named after the candidate's first folder segment, if any. */
function findFolderSpace(
  allSpaces: readonly Space[],
  doc: ParsedImportDocCandidate,
  rootSpace: Space,
): Space | undefined {
  if (doc.folderSegments.length === 0) return rootSpace;
  return allSpaces.find(
    (s) =>
      s.archivedAt === null &&
      s.parentId === rootSpace.id &&
      s.name.toLowerCase() === doc.folderSegments[0]?.toLowerCase(),
  );
}

function resolvePreviewAction(
  policy: ImportConflictPolicy,
  hasExisting: boolean,
  tally: {
    documentsToCreate: number;
    documentsToUpdate: number;
    documentsSkipped: number;
  },
): ImportPreviewItem["action"] {
  if (!hasExisting) {
    tally.documentsToCreate += 1;
    return "create";
  }
  if (policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
    tally.documentsSkipped += 1;
    return "skip";
  }
  if (policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
    tally.documentsToUpdate += 1;
    return "overwrite";
  }
  tally.documentsToCreate += 1;
  return "rename";
}
