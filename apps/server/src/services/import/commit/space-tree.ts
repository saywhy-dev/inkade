import {
  createSpaceInputSchema,
  InkadeError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  asSpaceId,
  slugifyTitle,
  type DocumentId,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  AUDIT_DECISIONS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  EXECUTION_MODES,
} from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";
import { publishSpaceEntityChanged } from "../../../realtime/entity-events.ts";
import { assertAdminPrincipal, assertScope } from "../../scope-guard.ts";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type {
  InkadeWorkspaceSpaceManifestEntry,
  ParsedImportDocCandidate,
} from "../types.ts";

/**
 * Builds (and caches) the nested Space tree an import targets: every folder path of the bundle is
 * created once, reusing existing children by name, and each CSV/Notion database schema plan is
 * merged into its target Space's property schema. Every mutation is audited and published.
 */
export interface CreatedManifestSpaceRecord {
  readonly spaceId: SpaceId;
  readonly entry: InkadeWorkspaceSpaceManifestEntry;
}

export interface ImportSpaceTree {
  readonly ensureFolderSpace: (segments: readonly string[], rootSlug?: string) => Promise<Space>;
  readonly createdSpaceIds: readonly SpaceId[];
  readonly schemaUpdatedSpaceIds: readonly SpaceId[];
  readonly createdManifestSpaces: readonly CreatedManifestSpaceRecord[];
}

/** Candidate → target Space, resolved by a deterministic pre-warm pass instead of during a chunk. */
export interface ImportFolderSpaceIndex {
  readonly spaceIdFor: (candidate: ParsedImportDocCandidate) => SpaceId;
}

const IMPORT_SPACE_ID_RE = /^spc_[A-Za-z0-9_-]+$/;

/** Preserves exported custom space ids so custom-object `spaceId` references round-trip. */
async function materializeManifestSpaces(
  ctx: ImportCommitContext,
  createdSpaceIds: SpaceId[],
  createdManifestSpaces: CreatedManifestSpaceRecord[],
): Promise<void> {
  const manifest = ctx.bundle.spaceManifest;
  if (!manifest || manifest.length === 0) return;
  const sorted = [...manifest].sort((a, b) => {
    const depthDiff =
      a.slugPath.split("/").filter(Boolean).length - b.slugPath.split("/").filter(Boolean).length;
    return depthDiff !== 0 ? depthDiff : a.slugPath.localeCompare(b.slugPath);
  });
  const bySlugPath = new Map<string, Space>();
  for (const entry of sorted) {
    const segments = entry.slugPath.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    const parentPath = segments.slice(0, -1).join("/").toLowerCase();
    const parent = parentPath ? bySlugPath.get(parentPath) : undefined;
    if (parentPath && !parent) {
      recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
        manifestPath: "_inkade/spaces.json",
        severity: "error",
        code: "missing_parent_space",
        entryPath: entry.slugPath,
        ...(entry.id ? { itemId: entry.id } : {}),
        message: `Space manifest entry "${entry.slugPath}" references missing parent "${parentPath}".`,
      });
      continue;
    }
    const parentId = parent?.id ?? null;
    const slug = entry.slug.trim() || slugifyTitle(entry.name);
    const existingById = entry.id
      ? ctx.allSpaces.find((space) => space.id === entry.id)
      : undefined;
    const existingByPath =
      existingById ??
      ctx.allSpaces.find(
        (space) =>
          space.archivedAt === null &&
          space.parentId === parentId &&
          (space.slug.toLowerCase() === slug.toLowerCase() ||
            space.name.trim().toLowerCase() === entry.name.trim().toLowerCase()),
      );
    if (existingByPath) {
      if (entry.id) ctx.importedSpaceIdBySourceId.set(entry.id, existingByPath.id);
      bySlugPath.set(entry.slugPath.toLowerCase(), existingByPath);
      continue;
    }
    if (parent) {
      assertCanCreateChildSpace(ctx, parent);
    } else {
      assertScope(
        ctx.principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null },
        ctx.allSpaces,
      );
    }
    let requestedId =
      entry.id && IMPORT_SPACE_ID_RE.test(entry.id)
        ? asSpaceId(entry.id)
        : undefined;
    // `spaces.id` is a global SQLite primary key: an exported id from another workspace (or the
    // same multi-workspace database) must be remapped instead of throwing UNIQUE constraint.
    if (
      requestedId &&
      (await ctx.deps.kernel.workspaceAuth.spaceIdExists(requestedId))
    ) {
      requestedId = undefined;
    }
    const parsedSpace = createSpaceInputSchema.safeParse({
      parentId,
      name: entry.name,
      slug,
      ...(entry.icon ? { icon: entry.icon } : {}),
      ...(entry.color ? { color: entry.color } : {}),
      ...(entry.defaultKind ? { defaultKind: entry.defaultKind } : {}),
      ...(entry.sortOrder !== undefined ? { sortOrder: entry.sortOrder } : {}),
    });
    if (!parsedSpace.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid imported space "${entry.slugPath}"`, {
        issues: parsedSpace.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      });
    }
    const created = await ctx.deps.kernel.workspaceAuth.createSpace(
      ctx.principal.workspaceId,
      {
        parentId: parsedSpace.data.parentId,
        name: parsedSpace.data.name,
        slug: parsedSpace.data.slug ?? slug,
        ...(parsedSpace.data.icon ? { icon: parsedSpace.data.icon } : {}),
        ...(parsedSpace.data.color ? { color: parsedSpace.data.color } : {}),
        ...(parsedSpace.data.defaultKind ? { defaultKind: parsedSpace.data.defaultKind } : {}),
        ...(parsedSpace.data.sortOrder !== undefined ? { sortOrder: parsedSpace.data.sortOrder } : {}),
      },
      requestedId ? { id: requestedId } : undefined,
    );
    if (entry.id) ctx.importedSpaceIdBySourceId.set(entry.id, created.id);
    ctx.allSpaces.push(created);
    bySlugPath.set(entry.slugPath.toLowerCase(), created);
    createdSpaceIds.push(created.id);
    createdManifestSpaces.push({ spaceId: created.id, entry });
    await recordSpaceCreated(ctx, created.id, created.name);
  }
}

/**
 * Applies deferred manifest space metadata (`guidanceDocId` and `archivedAt`) strictly after all
 * documents, schemas, tasks, projects, and relations have been committed, so archived parents and
 * guidance articles resolve cleanly without falling back to root space or escalating trust tiers.
 */
export async function applyImportedSpaceMetadata(
  ctx: ImportCommitContext,
  createdManifestSpaces: readonly CreatedManifestSpaceRecord[],
  resolveGuidanceDocRef: (
    rawDocId: string,
    entryPath: string,
  ) => Promise<DocumentId | undefined>,
): Promise<void> {
  if (createdManifestSpaces.length === 0) return;

  for (const { spaceId, entry } of createdManifestSpaces) {
    if (!entry.guidanceDocId) continue;
    const mappedDocId = await resolveGuidanceDocRef(entry.guidanceDocId, entry.slugPath);
    if (!mappedDocId) continue;
    const updated = await ctx.deps.kernel.workspaceAuth.updateSpace(
      ctx.principal.workspaceId,
      spaceId,
      { guidanceDocId: mappedDocId },
    );
    const idx = ctx.allSpaces.findIndex((space) => space.id === spaceId);
    if (idx >= 0) ctx.allSpaces[idx] = updated;
  }

  // Archive deepest children first so parent-child ordering stays consistent.
  const toArchive = createdManifestSpaces
    .filter(({ entry }) => typeof entry.archivedAt === "string" && entry.archivedAt.length > 0)
    .sort((a, b) => {
      const depthDiff =
        b.entry.slugPath.split("/").filter(Boolean).length -
        a.entry.slugPath.split("/").filter(Boolean).length;
      return depthDiff !== 0 ? depthDiff : a.entry.slugPath.localeCompare(b.entry.slugPath);
    });
  for (const { spaceId, entry } of toArchive) {
    const archivedAt = entry.archivedAt;
    if (typeof archivedAt !== "string" || archivedAt.length === 0) continue;
    const archived = await ctx.deps.kernel.workspaceAuth.archiveSpace(
      ctx.principal.workspaceId,
      spaceId,
    );
    ctx.deps.kernel.sqlite
      .query("UPDATE spaces SET archived_at = ? WHERE workspace_id = ? AND id = ?")
      .run(archivedAt, ctx.principal.workspaceId, spaceId);
    ctx.deps.kernel.sqlite
      .query("UPDATE objects SET trashed_at = ? WHERE workspace_id = ? AND type_id = 'space' AND id = ?")
      .run(archivedAt, ctx.principal.workspaceId, spaceId);
    const preserved = { ...archived, archivedAt };
    const idx = ctx.allSpaces.findIndex((space) => space.id === spaceId);
    if (idx >= 0) ctx.allSpaces[idx] = preserved;
  }
}

/**
 * Pure projection of the manifest space tree (existing + would-be-created spaces) AND the exact
 * source-space-id -> target-space-id remapping the commit will materialize. Pre-flight scope
 * checks and the commit `resolveProjectedImportSpace` share this single projection so tasks and
 * projects are authorized against the same target space they will actually be written into.
 */
export interface ImportSpaceProjection {
  readonly spaces: readonly Space[];
  readonly bySlugPath: ReadonlyMap<string, Space>;
  readonly importedSpaceIdBySourceId: ReadonlyMap<string, SpaceId>;
}

export interface ProjectImportSpaceTreeInput {
  readonly initialSpaces: readonly Space[];
  readonly workspaceId: Space["workspaceId"];
  readonly manifest: readonly InkadeWorkspaceSpaceManifestEntry[] | undefined;
  /** Ids already owned globally by another workspace; commit remaps those instead of reusing. */
  readonly takenSpaceIds?: ReadonlySet<string> | undefined;
}

export function isImportSpaceIdCandidate(value: string): boolean {
  return IMPORT_SPACE_ID_RE.test(value);
}

function projectImportSpaceTree(input: ProjectImportSpaceTreeInput): ImportSpaceProjection {
  const spaces: Space[] = [...input.initialSpaces];
  const bySlugPath = new Map<string, Space>();
  const importedSpaceIdBySourceId = new Map<string, SpaceId>();
  const manifest = input.manifest;
  if (!manifest || manifest.length === 0) {
    return { spaces, bySlugPath, importedSpaceIdBySourceId };
  }
  const sorted = [...manifest].sort((a, b) => {
    const depthDiff =
      a.slugPath.split("/").filter(Boolean).length - b.slugPath.split("/").filter(Boolean).length;
    return depthDiff !== 0 ? depthDiff : a.slugPath.localeCompare(b.slugPath);
  });
  let syntheticCounter = 0;
  for (const entry of sorted) {
    const segments = entry.slugPath.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    const parentPath = segments.slice(0, -1).join("/").toLowerCase();
    const parent = parentPath ? bySlugPath.get(parentPath) : undefined;
    if (parentPath && !parent) continue;
    const parentId = parent?.id ?? null;
    const slug = entry.slug.trim() || slugifyTitle(entry.name);
    const existingById = entry.id ? spaces.find((space) => space.id === entry.id) : undefined;
    const existingByPath =
      existingById ??
      spaces.find(
        (space) =>
          space.archivedAt === null &&
          space.parentId === parentId &&
          (space.slug.toLowerCase() === slug.toLowerCase() ||
            space.name.trim().toLowerCase() === entry.name.trim().toLowerCase()),
      );
    if (existingByPath) {
      if (entry.id) importedSpaceIdBySourceId.set(entry.id, existingByPath.id);
      bySlugPath.set(entry.slugPath.toLowerCase(), existingByPath);
      continue;
    }
    syntheticCounter += 1;
    const requestedId =
      entry.id && IMPORT_SPACE_ID_RE.test(entry.id) && !input.takenSpaceIds?.has(entry.id)
        ? asSpaceId(entry.id)
        : asSpaceId(`spc_preflight_${syntheticCounter}`);
    const projected: Space = {
      id: requestedId,
      workspaceId: input.workspaceId,
      parentId,
      slug,
      name: entry.name,
      icon: entry.icon ?? null,
      color: entry.color ?? null,
      defaultKind: entry.defaultKind ?? null,
      guidanceDocId: null,
      sortOrder: entry.sortOrder ?? 0,
      archivedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    spaces.push(projected);
    if (entry.id) importedSpaceIdBySourceId.set(entry.id, projected.id);
    bySlugPath.set(entry.slugPath.toLowerCase(), projected);
  }
  return { spaces, bySlugPath, importedSpaceIdBySourceId };
}

export function projectImportSpacesForPreflight(
  ctx: ImportCommitContext,
  takenSpaceIds?: ReadonlySet<string>,
): ImportSpaceProjection {
  return projectImportSpaceTree({
    initialSpaces: ctx.allSpaces,
    workspaceId: ctx.principal.workspaceId,
    manifest: ctx.bundle.spaceManifest,
    ...(takenSpaceIds !== undefined ? { takenSpaceIds } : {}),
  });
}

/** Shared source-space resolver used by both pre-flight projection and commit materialization. */
export function resolveProjectedImportSpace(
  sourceSpaceId: string | null,
  spaces: readonly Space[],
  importedSpaceIdBySourceId: ReadonlyMap<string, SpaceId>,
  rootSpaceId: SpaceId,
): { readonly spaceId: SpaceId; readonly fellBackToRoot: boolean } {
  if (sourceSpaceId) {
    const mapped = importedSpaceIdBySourceId.get(sourceSpaceId);
    if (mapped && spaces.some((s) => s.id === mapped && s.archivedAt === null)) {
      return { spaceId: mapped, fellBackToRoot: false };
    }
    const direct = spaces.find((s) => s.id === sourceSpaceId && s.archivedAt === null);
    if (direct) return { spaceId: direct.id, fellBackToRoot: false };
    return { spaceId: rootSpaceId, fellBackToRoot: true };
  }
  return { spaceId: rootSpaceId, fellBackToRoot: false };
}

export function findSpaceBySlugPath(
  allSpaces: readonly Space[],
  slugPath: string,
): Space | undefined {
  const segments = slugPath.split("/").filter(Boolean);
  if (segments.length === 0) return undefined;
  let parent: Space | undefined;
  for (const segment of segments) {
    const normalized = segment.trim().toLowerCase();
    const parentId = parent?.id ?? null;
    const match = allSpaces.find(
      (space) =>
        space.archivedAt === null &&
        space.parentId === parentId &&
        (space.slug.toLowerCase() === normalized ||
          space.name.trim().toLowerCase() === normalized),
    );
    if (!match) return undefined;
    parent = match;
  }
  return parent;
}

export async function createSpaceTree(ctx: ImportCommitContext): Promise<ImportSpaceTree> {
  const createdSpaceIds: SpaceId[] = [];
  const schemaUpdatedSpaceIds: SpaceId[] = [];
  const createdManifestSpaces: CreatedManifestSpaceRecord[] = [];
  const spaceByFolderPath = new Map<string, Space>([["", ctx.rootSpace]]);
  const ensureFolderSpace = buildFolderSpaceEnsurer(ctx, spaceByFolderPath, createdSpaceIds);

  await materializeManifestSpaces(ctx, createdSpaceIds, createdManifestSpaces);

  for (const schemaPlan of ctx.bundle.schemas) {
    if (schemaPlan.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) {
      assertAdminPrincipal(ctx.principal, ctx.allSpaces);
      await applySchemaPlan(ctx, null, schemaPlan.fields, "workspace");
      continue;
    }
    let targetSpace: Space | undefined = schemaPlan.spaceSlugPath
      ? findSpaceBySlugPath(ctx.allSpaces, schemaPlan.spaceSlugPath)
      : undefined;
    if (!targetSpace) {
      const segs = schemaPlan.folderPath.split("/").filter(Boolean);
      targetSpace = await ensureFolderSpace(segs);
    }
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: targetSpace.id },
      ctx.allSpaces,
    );
    await applySchemaPlan(ctx, targetSpace, schemaPlan.fields, "space");
    schemaUpdatedSpaceIds.push(targetSpace.id);
  }

  return { ensureFolderSpace, createdSpaceIds, schemaUpdatedSpaceIds, createdManifestSpaces };
}

/**
 * Creates every folder Space the bundle targets before the chunked write pass starts. Folder Spaces
 * are a sequential, name-deduped mutation, so doing it once up front keeps a 50-item `prepare`
 * fan-out from creating the same Space twice (and keeps the write pass free of lock-taking work).
 */
export async function prewarmImportFolderSpaces(
  ctx: ImportCommitContext,
  ensureFolderSpace: ImportSpaceTree["ensureFolderSpace"],
): Promise<ImportFolderSpaceIndex> {
  const spaceIdByKey = new Map<string, SpaceId>();
  for (const candidate of ctx.bundle.docs) {
    const key = folderSpaceKey(candidate);
    if (spaceIdByKey.has(key)) continue;
    const space = await ensureFolderSpace(candidate.folderSegments, candidate.workspaceRootSlug);
    spaceIdByKey.set(key, space.id);
  }
  return {
    spaceIdFor: (candidate) => {
      const spaceId = spaceIdByKey.get(folderSpaceKey(candidate));
      if (spaceId === undefined) {
        throw new Error(
          `Import invariant: folder Space for "${candidate.sourcePath}" was not pre-warmed`,
        );
      }
      return spaceId;
    },
  };
}

function folderSpaceKey(candidate: ParsedImportDocCandidate): string {
  return `${candidate.workspaceRootSlug?.trim().toLowerCase() ?? ""}\u0000${candidate.folderSegments
    .map((segment) => segment.trim().toLowerCase())
    .join("/")}`;
}

/** Maps a workspace-export root slug back onto the matching root Space in the given space list. */
export function resolveProjectedRootSpace(
  spaces: readonly Space[],
  fallbackRoot: Space,
  rootSlug: string | undefined,
): Space {
  const normalized = rootSlug?.trim().toLowerCase();
  if (!normalized) return fallbackRoot;
  return (
    spaces.find(
      (space) =>
        space.parentId === null &&
        space.archivedAt === null &&
        space.slug.trim().toLowerCase() === normalized,
    ) ??
    spaces.find(
      (space) =>
        space.parentId === null &&
        space.archivedAt === null &&
        space.name.trim().toLowerCase() === normalized,
    ) ??
    fallbackRoot
  );
}

/** Maps a workspace-export root slug back onto the matching root Space in the target workspace. */
export function resolveImportRootSpace(
  ctx: ImportCommitContext,
  rootSlug: string | undefined,
): Space {
  return resolveProjectedRootSpace(ctx.allSpaces, ctx.rootSpace, rootSlug);
}

/**
 * Creating a descendant Space is a scope-increasing write: with `includeDescendants: false` the new
 * child is outside the token's whitelist, so the import must fail instead of planting data the
 * caller can neither read nor clean up.
 */
export function assertCanCreateChildSpaceIn(
  ctx: ImportCommitContext,
  parent: Space,
  allSpaces: readonly Space[],
): void {
  assertScope(
    ctx.principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parent.id },
    allSpaces,
  );
  if (ctx.principal.scope.spaceIds !== "*" && !ctx.principal.scope.includeDescendants) {
    throw new InkadeError(
      "FORBIDDEN",
      `Import cannot create child spaces with a scope that excludes descendants (parent space "${parent.id}")`,
    );
  }
}

export function assertCanCreateChildSpace(ctx: ImportCommitContext, parent: Space): void {
  assertCanCreateChildSpaceIn(ctx, parent, ctx.allSpaces);
}

/** Resolves `/a/b/c` to nested Spaces, creating missing children level by level. */
function buildFolderSpaceEnsurer(
  ctx: ImportCommitContext,
  spaceByFolderPath: Map<string, Space>,
  createdSpaceIds: SpaceId[],
): (segments: readonly string[]) => Promise<Space> {
  return async (segments: readonly string[], rootSlug?: string): Promise<Space> => {
    const rootSpace = resolveImportRootSpace(ctx, rootSlug);
    if (segments.length === 0) return rootSpace;
    let parent = rootSpace;
    const prefix: string[] = [];
    for (const rawSeg of segments) {
      const seg = rawSeg.trim() || "Imported";
      prefix.push(seg);
      const key = `${rootSpace.id}:${prefix.join("/")}`;
      const cached = spaceByFolderPath.get(key);
      if (cached) {
        parent = cached;
        continue;
      }
      const existingChild = ctx.allSpaces.find(
        (s) =>
          s.archivedAt === null &&
          s.parentId === parent.id &&
          s.name.trim().toLowerCase() === seg.toLowerCase(),
      );
      if (existingChild) {
        spaceByFolderPath.set(key, existingChild);
        parent = existingChild;
        continue;
      }

      assertCanCreateChildSpace(ctx, parent);
      const created = await ctx.deps.kernel.workspaceAuth.createSpace(ctx.principal.workspaceId, {
        parentId: parent.id,
        name: seg,
        slug: slugifyTitle(seg),
        defaultKind: DOCUMENT_KINDS.byKey.Article,
      });
      ctx.allSpaces.push(created);
      spaceByFolderPath.set(key, created);
      createdSpaceIds.push(created.id);
      await recordSpaceCreated(ctx, created.id, created.name);
      parent = created;
    }
    return parent;
  };
}

async function recordSpaceCreated(
  ctx: ImportCommitContext,
  spaceId: SpaceId,
  spaceName: string,
): Promise<void> {
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.space.create",
      resource: `space:${spaceId}`,
      spaceId,
      decision: AUDIT_DECISIONS.byKey.Allowed,
      summary: `Imported folder space "${spaceName}" (${ctx.format})`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    ctx.execCtx,
  );
  publishSpaceEntityChanged(ctx.deps.sseHub, ctx.principal, spaceId, {
    entity: "space",
    action: "created",
    entityId: spaceId,
  });
}

/** Merges a database's inferred fields into the Space or workspace document schema. */
async function applySchemaPlan(
  ctx: ImportCommitContext,
  targetSpace: Space | null,
  planFields: readonly PropertyFieldDefinition[],
  scopeType:
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space
    | typeof PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
): Promise<void> {
  const scopeId = scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && targetSpace ? targetSpace.id : null;
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && !targetSpace) return;
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) {
    assertAdminPrincipal(ctx.principal, ctx.allSpaces);
  } else if (targetSpace) {
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: targetSpace.id },
      ctx.allSpaces,
    );
  }
  const priorSchema = await ctx.deps.kernel.object.getPropertySchema(
    ctx.principal.workspaceId,
    { entityType: CORE_ENTITY_TYPES.byKey.Document, scopeType, scopeId },
  );
  const priorFields = priorSchema?.fields ?? [];
  const mergedFields = [...priorFields];
  const existingKeys = new Set(priorFields.map((f) => f.key));
  for (const f of planFields) {
    if (!existingKeys.has(f.key)) {
      mergedFields.push(f);
      existingKeys.add(f.key);
    }
  }
  const savedSchema = await ctx.deps.kernel.object.upsertPropertySchema(
    ctx.principal.workspaceId,
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      scopeType,
      ...(scopeId ? { scopeId } : {}),
      ...(scopeId ? { spaceId: scopeId } : {}),
      fields: mergedFields,
    },
  );
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.schema.update",
      resource: `entity-property-schema:${savedSchema.id}`,
      spaceId: scopeId,
      decision: AUDIT_DECISIONS.byKey.Allowed,
      diffPreview: {
        oldSnippet: `${priorFields.length} schema fields`,
        newSnippet: `${savedSchema.fields.length} schema fields`,
      },
      undoPayload: {
        kind: "entity_property_schema_restore",
        schemaId: savedSchema.id,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        scopeType,
        scopeId,
        priorFields: [...priorFields],
        priorSchemaVersion: priorSchema?.schemaVersion ?? 0,
      },
      summary: `Imported schema (${planFields.length} fields) into "${targetSpace?.name ?? "workspace"}"`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    ctx.execCtx,
  );
  if (targetSpace) {
    publishSpaceEntityChanged(ctx.deps.sseHub, ctx.principal, targetSpace.id, {
      entity: "entity_property_schema",
      action: "updated",
      entityId: savedSchema.id,
    });
  }
}
