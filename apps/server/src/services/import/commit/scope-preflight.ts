import {
  ACTOR_TYPES,
  asSpaceId,
  DOCUMENT_KINDS,
  IMPORT_CONFLICT_POLICIES,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  InkadeError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type ContentTrustTier,
  type Space,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../../../lib/trust.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  isWorkspaceOwnerPrincipal,
} from "../../scope-guard.ts";
import {
  createFingerprintMatcher,
  findExistingMatch,
  type FingerprintMatcher,
} from "../matching.ts";
import type { ParsedImportDocCandidate } from "../types.ts";
import {
  assertImportedCandidateFinalLimits,
  assertPlannedOutlineInlineTags,
  planImportedOutline,
  planImportOverwriteWrite,
  resolveRestoredDocumentTrustTier,
  serializeImportedCreateMarkdown,
} from "./commands.ts";
import type { ValidatedStandaloneArchive } from "../standalone-object-zip.ts";
import type { ImportCommitContext } from "./context.ts";
import { assertStandaloneObjectTypesAuthorized } from "./standalone-objects.ts";
import { assertImportTasksPreflightScope } from "./tasks-preflight.ts";
import {
  assertCanCreateChildSpace,
  assertCanCreateChildSpaceIn,
  findSpaceBySlugPath,
  isImportSpaceIdCandidate,
  projectImportSpacesForPreflight,
  resolveImportRootSpace,
} from "./space-tree.ts";

/** No real Space carries this id; it disables title matching for folders the import will create. */
const NO_EXISTING_TARGET_SPACE = asSpaceId("space_import_preflight_pending");

/**
 * Ids declared by a workspace space manifest may collide with a space in another workspace because
 * `spaces.id` is globally unique. The commit remaps those collisions; pre-flight must exclude them
 * from projected reuse so both paths authorize the same target space.
 */
async function collectTakenManifestSpaceIds(ctx: ImportCommitContext): Promise<ReadonlySet<string>> {
  const manifest = ctx.bundle.spaceManifest;
  if (!manifest || manifest.length === 0) return new Set<string>();
  const candidates = [
    ...new Set(
      manifest
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string" && isImportSpaceIdCandidate(id)),
    ),
  ];
  const taken = new Set<string>();
  await Promise.all(
    candidates.map(async (id) => {
      if (ctx.allSpaces.some((space) => space.id === id)) return;
      if (await ctx.deps.kernel.workspaceAuth.spaceIdExists(id)) taken.add(id);
    }),
  );
  return taken;
}

/**
 * Checks caller authorization for every row the commit would create before any mutation begins.
 * The writer still re-checks each row, but the pre-flight pass guarantees a scope denial in a
 * later document cannot leave earlier documents, spaces, or blobs behind — including the outline
 * node rows an imported outline materializes, whose inline `#tags` the document body's Markdown AST
 * cannot see (a line the outline reader turns into a node but Markdown reads as a heading/code).
 */
export async function assertImportCommitScope(
  ctx: ImportCommitContext,
  validated: ValidatedStandaloneArchive | null,
): Promise<void> {
  assertNonEmptyWritePrincipal(ctx.principal, "import documents");
  assertScope(
    ctx.principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: ctx.rootSpace.id },
    ctx.allSpaces,
  );
  const fatalBackupManifestDiagnostics = ctx.manifestDiagnostics.filter(
    (diag) =>
      diag.manifestPath === INKADE_WORKSPACE_BACKUP_MANIFEST_PATH &&
      diag.severity === "error" &&
      (diag.code === "malformed_manifest" || diag.code === "unsupported_version"),
  );
  if (fatalBackupManifestDiagnostics.length > 0) {
    const first = fatalBackupManifestDiagnostics[0]!;
    throw new InkadeError("VALIDATION_ERROR", first.message, {
      manifestDiagnostics: fatalBackupManifestDiagnostics,
    });
  }
  if (validated) {
    await assertStandaloneObjectTypesAuthorized({
      deps: ctx.deps,
      principal: ctx.principal,
      allSpaces: ctx.allSpaces,
      validated,
    });
  }

  const takenManifestSpaceIds = await collectTakenManifestSpaceIds(ctx);
  const projectedSpaces = [
    ...projectImportSpacesForPreflight(ctx, takenManifestSpaceIds).spaces,
  ];
  let syntheticFolderCounter = 0;
  for (const schemaPlan of ctx.bundle.schemas) {
    if (schemaPlan.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) {
      assertAdminPrincipal(ctx.principal, ctx.allSpaces);
      continue;
    }
    const projectedSlugTarget = schemaPlan.spaceSlugPath
      ? findSpaceBySlugPath(projectedSpaces, schemaPlan.spaceSlugPath)
      : undefined;
    if (projectedSlugTarget) {
      assertScope(
        ctx.principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: projectedSlugTarget.id },
        projectedSpaces,
      );
      continue;
    }
    let parent = ctx.rootSpace;
    for (const rawSegment of schemaPlan.folderPath.split("/").filter(Boolean)) {
      const segment = rawSegment.trim() || "Imported";
      const existingChild = projectedSpaces.find(
        (space) =>
          space.archivedAt === null &&
          space.parentId === parent.id &&
          space.name.trim().toLowerCase() === segment.toLowerCase(),
      );
      if (existingChild) {
        parent = existingChild;
        continue;
      }
      assertCanCreateChildSpaceIn(ctx, parent, projectedSpaces);
      syntheticFolderCounter += 1;
      const projected: Space = {
        id: asSpaceId(`spc_preflight_folder_${syntheticFolderCounter}`),
        workspaceId: ctx.principal.workspaceId,
        parentId: parent.id,
        slug: segment,
        name: segment,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
        sortOrder: 0,
        archivedAt: null,
        createdAt: "",
        updatedAt: "",
      };
      projectedSpaces.push(projected);
      parent = projected;
    }
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: parent.id },
      projectedSpaces,
    );
  }

  const matchFingerprint = createFingerprintMatcher(
    ctx.deps.kernel.proseTree,
    ctx.principal.workspaceId,
    ctx.existingDocs,
    ctx.matchScope,
  );
  const plannedTitles = new Set(ctx.activeTitleSet);
  for (const candidate of ctx.bundle.docs) {
    const effectiveCandidate =
      ctx.titleOverride && ctx.bundle.docs.length === 1
        ? { ...candidate, title: ctx.titleOverride }
        : candidate;
    const root = resolveImportRootSpace(ctx, effectiveCandidate.workspaceRootSlug);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: root.id },
      ctx.allSpaces,
    );
    const { parent, hasMissingSegments } = resolveExistingFolderSpace(
      ctx,
      root,
      effectiveCandidate.folderSegments.join("/"),
    );
    if (hasMissingSegments) assertCanCreateChildSpace(ctx, parent);
    const derivedTrustTier = deriveDocumentTrustTier(
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        kind: effectiveCandidate.kind,
        sourceUrl: effectiveCandidate.sourceUrl ?? null,
        sourceMeta: effectiveCandidate.sourceMeta ?? null,
        properties: effectiveCandidate.properties ?? null,
        lastEditedByType: ctx.principal.actorType,
      },
      { isWorkspaceOwner: isWorkspaceOwnerPrincipal(ctx.principal) },
    );
    const trustTier = resolveRestoredDocumentTrustTier(
      derivedTrustTier,
      effectiveCandidate.trustTier,
    );
    assertScope(
      ctx.principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: parent.id,
        tags: [...effectiveCandidate.tags],
        trustTier,
      },
      ctx.allSpaces,
    );
    assertImportedOutlineInlineTags(ctx, effectiveCandidate, parent, trustTier);
    const outline =
      effectiveCandidate.kind === DOCUMENT_KINDS.byKey.Outline
        ? planImportedOutline(
            effectiveCandidate.markdownBody,
            ctx.principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
            ctx.principal.actorId,
          )
        : [];
    if (ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
      const matched = await assertOverwriteTargetWritable(
        ctx,
        effectiveCandidate,
        parent,
        hasMissingSegments,
        matchFingerprint,
      );
      if (!matched) {
        assertImportedCandidateFinalLimits({
          title: effectiveCandidate.title,
          markdown: serializeImportedCreateMarkdown(
            effectiveCandidate.markdownBody,
            effectiveCandidate.properties,
          ),
          explicitTags: effectiveCandidate.tags,
          outline,
        });
      }
      continue;
    }
    const matched = await findExistingMatch(
      effectiveCandidate,
      ctx.existingDocs,
      hasMissingSegments ? NO_EXISTING_TARGET_SPACE : parent.id,
      matchFingerprint,
      ctx.matchScope,
    );
    if (matched !== null && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
      continue;
    }
    let projectedTitle = effectiveCandidate.title;
    if (ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Rename && (matched !== null || plannedTitles.has(projectedTitle.trim().toLowerCase()))) {
      let counter = 2;
      while (plannedTitles.has(`${effectiveCandidate.title} (${counter})`.toLowerCase())) {
        counter += 1;
      }
      projectedTitle = `${effectiveCandidate.title} (${counter})`;
    }
    plannedTitles.add(projectedTitle.toLowerCase());
    assertImportedCandidateFinalLimits({
      title: projectedTitle,
      markdown: serializeImportedCreateMarkdown(
        effectiveCandidate.markdownBody,
        effectiveCandidate.properties,
      ),
      explicitTags: effectiveCandidate.tags,
      outline,
    });
  }
  // Relations are intentionally resolved after docs/projects/tasks/objects exist: their target ids
  // only exist post-mapping, and the commit stage fails closed per link (denied/missing endpoints
  // are skipped with a structured diagnostic instead of aborting the whole restore).
  await assertImportTasksPreflightScope(ctx, takenManifestSpaceIds);
}

/**
 * `overwrite` commits an existing document in the space/tag/trust-tier shape it already has, so its
 * full write contract must be settled before chunk 1 writes anything. Otherwise a denied overwrite
 * that only surfaces in a later chunk leaves earlier documents, spaces, and blobs behind.
 */
async function assertOverwriteTargetWritable(
  ctx: ImportCommitContext,
  candidate: ParsedImportDocCandidate,
  parent: Space,
  hasMissingSegments: boolean,
  matchFingerprint: FingerprintMatcher,
): Promise<boolean> {
  const matched = await findExistingMatch(
    candidate,
    ctx.existingDocs,
    hasMissingSegments ? NO_EXISTING_TARGET_SPACE : parent.id,
    matchFingerprint,
    ctx.matchScope,
  );
  if (matched === null) return false;
  const existing = await ctx.deps.kernel.proseTree.getDocumentById(
    ctx.principal.workspaceId,
    matched.id,
  );
  // A target that vanished between the summary snapshot and now fails closed in `prepare`.
  if (existing === null) return true;
  await planImportOverwriteWrite({
    allSpaces: ctx.allSpaces,
    kernel: ctx.deps.kernel,
    principal: ctx.principal,
    existing,
    candidate,
    markdownBody: candidate.markdownBody,
    outline:
      candidate.kind === DOCUMENT_KINDS.byKey.Outline
        ? planImportedOutline(
            candidate.markdownBody,
            ctx.principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
            ctx.principal.actorId,
          )
        : [],
  });
  return true;
}

/** Every outline node row the import would persist must pass the unified inline `#tag` guard. */
function assertImportedOutlineInlineTags(
  ctx: ImportCommitContext,
  candidate: ParsedImportDocCandidate,
  space: Space,
  trustTier: ContentTrustTier,
): void {
  if (candidate.kind !== DOCUMENT_KINDS.byKey.Outline) return;
  const ops = planImportedOutline(
    candidate.markdownBody,
    ctx.principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
    ctx.principal.actorId,
  );
  if (ops.length === 0) return;
  assertPlannedOutlineInlineTags(ctx, ctx.principal, ops, {
    spaceId: space.id,
    tags: [...candidate.tags],
    trustTier,
  });
}

/** Finds the deepest existing prefix without creating or mutating any Space. */
function resolveExistingFolderSpace(
  ctx: ImportCommitContext,
  root: Space,
  folderPath: string,
): { readonly parent: Space; readonly hasMissingSegments: boolean } {
  let parent = root;
  for (const rawSegment of folderPath.split("/").filter(Boolean)) {
    const segment = rawSegment.trim() || "Imported";
    const existingChild = ctx.allSpaces.find(
      (space) =>
        space.archivedAt === null &&
        space.parentId === parent.id &&
        space.name.trim().toLowerCase() === segment.toLowerCase(),
    );
    if (!existingChild) return { parent, hasMissingSegments: true };
    parent = existingChild;
  }
  return { parent, hasMissingSegments: false };
}
