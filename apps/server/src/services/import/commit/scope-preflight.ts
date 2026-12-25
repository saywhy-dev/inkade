import {
  ACTOR_TYPES,
  asSpaceId,
  createObjectInputSchema,
  createSpaceInputSchema,
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  IMPORT_CONFLICT_POLICIES,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  InkadeError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveEffectivePropertySchema,
  slugifyTitle,
  stripControlPlaneProperties,
  validatePropertiesAgainstSchema,
  type ContentTrustTier,
  type OpenEntityType,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../../../lib/trust.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  assertTrustTierAllowedForWrite,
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
import { pickMinimumTrustTier, resolveTaskAuthorTrustTier } from "../../task/types.ts";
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
  resolveProjectedRootSpace,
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
  const spaceProjection = projectImportSpacesForPreflight(ctx, takenManifestSpaceIds);
  const projectedSpaces = [...spaceProjection.spaces];
  assertManifestSpacesPreflight(ctx, projectedSpaces);
  if (validated) {
    await assertStandaloneObjectsPreflight(
      ctx,
      validated,
      projectedSpaces,
      spaceProjection.importedSpaceIdBySourceId,
    );
  }
  const { resolveEffectiveSpaceSchemaFields } = await collectProjectedDocumentSchemas(
    ctx,
    projectedSpaces,
  );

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
        const targetForProps = resolveProjectedFolderSpace(
          projectedSpaces,
          resolveProjectedRootSpace(
            projectedSpaces,
            ctx.rootSpace,
            effectiveCandidate.workspaceRootSlug,
          ),
          effectiveCandidate.folderSegments.join("/"),
        );
        const sanitizedProps = stripControlPlaneProperties(effectiveCandidate.properties);
        if (sanitizedProps !== undefined && sanitizedProps !== null && targetForProps) {
          const schemaFields = await resolveEffectiveSpaceSchemaFields(targetForProps.id);
          const propValidation = validatePropertiesAgainstSchema(sanitizedProps, schemaFields);
          if (!propValidation.valid) {
            throw new InkadeError(
              "VALIDATION_ERROR",
              propValidation.errors.map((err) => err.message).join("; ") ||
                "Invalid document properties",
              { errors: propValidation.errors },
            );
          }
        }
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
    const targetForProps = resolveProjectedFolderSpace(
      projectedSpaces,
      resolveProjectedRootSpace(
        projectedSpaces,
        ctx.rootSpace,
        effectiveCandidate.workspaceRootSlug,
      ),
      effectiveCandidate.folderSegments.join("/"),
    );
    const sanitizedProps = stripControlPlaneProperties(effectiveCandidate.properties);
    if (sanitizedProps !== undefined && sanitizedProps !== null && targetForProps) {
      const schemaFields = await resolveEffectiveSpaceSchemaFields(targetForProps.id);
      const propValidation = validatePropertiesAgainstSchema(sanitizedProps, schemaFields);
      if (!propValidation.valid) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          propValidation.errors.map((err) => err.message).join("; ") ||
            "Invalid document properties",
          { errors: propValidation.errors },
        );
      }
    }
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

async function collectProjectedDocumentSchemas(
  ctx: ImportCommitContext,
  projectedSpaces: Space[],
): Promise<{
  readonly resolveEffectiveSpaceSchemaFields: (
    spaceId: SpaceId,
  ) => Promise<PropertyFieldDefinition[]>;
}> {
  const existingWorkspaceFields =
    (
      await ctx.deps.kernel.object.getPropertySchema(ctx.principal.workspaceId, {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
        scopeId: null,
      })
    )?.fields ?? [];
  const projectedWorkspaceFields: PropertyFieldDefinition[] = [...existingWorkspaceFields];
  const projectedDocSchemaFieldsBySpaceId = new Map<string, PropertyFieldDefinition[]>();
  const ensureProjectedSpaceSchemaFields = async (
    spaceId: SpaceId,
    existsInDb: boolean,
  ): Promise<PropertyFieldDefinition[]> => {
    const existing = projectedDocSchemaFieldsBySpaceId.get(spaceId);
    if (existing) return existing;
    const loaded = existsInDb
      ? (
          await ctx.deps.kernel.object.getPropertySchema(ctx.principal.workspaceId, {
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
            scopeId: spaceId,
          })
        )?.fields ?? []
      : [];
    const copy = [...loaded];
    projectedDocSchemaFieldsBySpaceId.set(spaceId, copy);
    return copy;
  };
  const mergeFieldsUnique = (
    target: PropertyFieldDefinition[],
    incoming: readonly PropertyFieldDefinition[],
  ): void => {
    const seenKeys = new Set(target.map((field) => field.key));
    for (const field of incoming) {
      if (!seenKeys.has(field.key)) {
        target.push(field);
        seenKeys.add(field.key);
      }
    }
  };
  const mergeSchemaPlanFields = async (
    spaceId: SpaceId,
    fields: readonly PropertyFieldDefinition[],
  ): Promise<void> => {
    const existsInDb = ctx.allSpaces.some((space) => space.id === spaceId);
    const merged = await ensureProjectedSpaceSchemaFields(spaceId, existsInDb);
    mergeFieldsUnique(merged, fields);
  };
  let syntheticFolderCounter = 0;
  for (const schemaPlan of ctx.bundle.schemas) {
    if (schemaPlan.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) {
      assertAdminPrincipal(ctx.principal, ctx.allSpaces);
      mergeFieldsUnique(projectedWorkspaceFields, schemaPlan.fields);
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
      await mergeSchemaPlanFields(projectedSlugTarget.id, schemaPlan.fields);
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
    await mergeSchemaPlanFields(parent.id, schemaPlan.fields);
  }
  const resolveEffectiveSpaceSchemaFields = async (
    spaceId: SpaceId,
  ): Promise<PropertyFieldDefinition[]> => {
    const chain = buildProjectedSpaceChain(projectedSpaces, spaceId);
    const spaceChain: PropertyFieldDefinition[][] = [];
    for (const space of chain) {
      const existsInDb = ctx.allSpaces.some((existing) => existing.id === space.id);
      spaceChain.push(await ensureProjectedSpaceSchemaFields(space.id, existsInDb));
    }
    return resolveEffectivePropertySchema({
      workspace: projectedWorkspaceFields,
      spaceChain,
    });
  };
  return { resolveEffectiveSpaceSchemaFields };
}

function assertManifestSpacesPreflight(
  ctx: ImportCommitContext,
  projectedSpaces: readonly Space[],
): void {
  const manifest = ctx.bundle.spaceManifest;
  if (!manifest || manifest.length === 0) return;
  const bySlugPath = new Map<string, Space>();
  for (const entry of manifest) {
    const target = findSpaceBySlugPath(projectedSpaces, entry.slugPath);
    if (target) bySlugPath.set(entry.slugPath.toLowerCase(), target);
  }
  for (const entry of manifest) {
    const segments = entry.slugPath.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    const parentPath = segments.slice(0, -1).join("/").toLowerCase();
    const parent = parentPath ? bySlugPath.get(parentPath) : undefined;
    // Orphan manifest entries are skipped with `missing_parent_space` diagnostic during commit.
    if (parentPath && !parent) continue;
    const existing = entry.id
      ? ctx.allSpaces.find((space) => space.id === entry.id)
      : undefined;
    if (existing) continue;
    const slug = entry.slug.trim() || slugifyTitle(entry.name);
    const parsed = createSpaceInputSchema.safeParse({
      parentId: parent?.id ?? null,
      name: entry.name,
      slug,
      ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      ...(entry.color !== undefined ? { color: entry.color } : {}),
      ...(entry.defaultKind !== undefined ? { defaultKind: entry.defaultKind } : {}),
      ...(entry.sortOrder !== undefined ? { sortOrder: entry.sortOrder } : {}),
    });
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid imported space "${entry.slugPath}"`, {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      });
    }
  }
}

function buildProjectedSpaceChain(allSpaces: readonly Space[], spaceId: SpaceId): Space[] {
  const byId = new Map(allSpaces.map((space) => [space.id, space]));
  const chain: Space[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(spaceId);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.push(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return chain.reverse();
}

async function assertStandaloneObjectsPreflight(
  ctx: ImportCommitContext,
  validated: ValidatedStandaloneArchive,
  projectedSpaces: readonly Space[],
  spaceIdBySourceId: ReadonlyMap<string, SpaceId>,
): Promise<void> {
  if (validated.manifest.objects.length === 0) return;
  const manifestTypeById = new Map(
    validated.manifest.objectTypes.map((type) => [type.typeId, type] as const),
  );
  const manifestFieldsByType = new Map<string, readonly PropertyFieldDefinition[]>();
  for (const type of validated.manifest.objectTypes) {
    if (type.fields.length > 0) {
      manifestFieldsByType.set(type.typeId, type.fields);
    }
  }
  const dbObjectTypeById = new Map<
    string,
    Awaited<ReturnType<ImportCommitContext["deps"]["kernel"]["object"]["getObjectType"]>>
  >();
  const getObjectType = async (typeId: OpenEntityType) => {
    if (dbObjectTypeById.has(typeId)) return dbObjectTypeById.get(typeId) ?? null;
    const loaded = await ctx.deps.kernel.object.getObjectType(ctx.principal.workspaceId, typeId);
    dbObjectTypeById.set(typeId, loaded);
    return loaded;
  };
  const dbSchemasByType = new Map<
    string,
    Awaited<ReturnType<ImportCommitContext["deps"]["kernel"]["object"]["listPropertySchemas"]>>
  >();
  const getSchemasForType = async (typeId: OpenEntityType) => {
    const cached = dbSchemasByType.get(typeId);
    if (cached) return cached;
    const loaded = await ctx.deps.kernel.object.listPropertySchemas(
      ctx.principal.workspaceId,
      typeId,
    );
    dbSchemasByType.set(typeId, loaded);
    return loaded;
  };
  const authorTier =
    ctx.principal.actorType === ACTOR_TYPES.byKey.Agent
      ? "agent_authored"
      : resolveTaskAuthorTrustTier(ctx.principal);
  for (const object of validated.manifest.objects) {
    const mappedSpaceId = object.spaceId ? spaceIdBySourceId.get(object.spaceId) : undefined;
    const targetSpace =
      (mappedSpaceId
        ? projectedSpaces.find((space) => space.id === mappedSpaceId && space.archivedAt === null)
        : undefined) ??
      (object.spaceId
        ? projectedSpaces.find((space) => space.id === object.spaceId && space.archivedAt === null)
        : undefined) ??
      findSpaceBySlugPath(projectedSpaces, object.spacePath) ??
      ctx.rootSpace;
    const existingType = await getObjectType(object.typeId);
    const manifestType = manifestTypeById.get(object.typeId);
    if (existingType ? existingType.deletedAt !== null || existingType.builtIn : !manifestType) {
      throw new InkadeError("VALIDATION_ERROR", `Object type "${object.typeId}" is not writable`);
    }
    const allowAgentWrite = existingType?.allowAgentWrite ?? manifestType?.allowAgentWrite ?? false;
    if (!allowAgentWrite && ctx.principal.actorType === ACTOR_TYPES.byKey.Agent) {
      throw new InkadeError("FORBIDDEN", `Agent writes to "${object.typeId}" are not opted in`);
    }
    const effectiveTrustTier = pickMinimumTrustTier(authorTier, object.trustTier);
    const decision = evaluateScopeAccess(
      ctx.principal.scope,
      "write",
      {
        entityType: object.typeId,
        spaceId: targetSpace.id,
        trustTier: effectiveTrustTier,
      },
      projectedSpaces,
    );
    if (!decision.allowed) {
      throw new InkadeError(
        "FORBIDDEN",
        `Import of "${object.objectId}" is outside the caller's scope`,
      );
    }
    assertTrustTierAllowedForWrite(ctx.principal.scope, object.typeId, effectiveTrustTier);
    const parsed = createObjectInputSchema.safeParse({
      typeId: object.typeId,
      spaceId: targetSpace.id,
      title: object.title,
      summary: object.summary,
      icon: object.icon,
      coverBlobId: null,
      trustTier: effectiveTrustTier,
      visibility: object.visibility,
      data: object.data,
    });
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid imported object "${object.objectId}"`, {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      });
    }
    const schemas = await getSchemasForType(object.typeId);
    const workspaceLayer =
      manifestFieldsByType.get(object.typeId) ??
      schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace)?.fields;
    const spaceChain = buildProjectedSpaceChain(projectedSpaces, targetSpace.id).map(
      (space) =>
        schemas.find(
          (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === space.id,
        )?.fields ?? [],
    );
    const effectiveFields = resolveEffectivePropertySchema({
      workspace: workspaceLayer,
      spaceChain,
    });
    if (ctx.principal.actorType === ACTOR_TYPES.byKey.Agent) {
      for (const field of effectiveFields) {
        if (field.requiredByAgent && object.data[field.key] === undefined) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Field "${field.key}" is required for agents on object "${object.objectId}"`,
          );
        }
      }
    }
    const validation = validatePropertiesAgainstSchema(object.data, effectiveFields);
    if (!validation.valid) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        validation.errors.map((err) => err.message).join("; ") ||
          `Invalid imported object data for "${object.objectId}"`,
        { errors: validation.errors },
      );
    }
  }
}

function resolveProjectedFolderSpace(
  projectedSpaces: readonly Space[],
  root: Space,
  folderPath: string,
): Space | null {
  let parent = root;
  for (const rawSegment of folderPath.split("/").filter(Boolean)) {
    const segment = rawSegment.trim() || "Imported";
    const match = projectedSpaces.find(
      (space) =>
        space.archivedAt === null &&
        space.parentId === parent.id &&
        space.name.trim().toLowerCase() === segment.toLowerCase(),
    );
    if (!match) return null;
    parent = match;
  }
  return parent;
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
