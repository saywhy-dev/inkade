import {
  InkadeError,
  slugifyTitle,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";
import { publishSpaceEntityChanged } from "../../../realtime/entity-events.ts";
import { assertScope } from "../../scope-guard.ts";

/**
 * Builds (and caches) the nested Space tree an import targets: every folder path of the bundle is
 * created once, reusing existing children by name, and each CSV/Notion database schema plan is
 * merged into its target Space's property schema. Every mutation is audited and published.
 */
export interface ImportSpaceTree {
  readonly ensureFolderSpace: (segments: readonly string[], rootSlug?: string) => Promise<Space>;
  readonly createdSpaceIds: readonly SpaceId[];
  readonly schemaUpdatedSpaceIds: readonly SpaceId[];
}

export async function createSpaceTree(ctx: ImportCommitContext): Promise<ImportSpaceTree> {
  const createdSpaceIds: SpaceId[] = [];
  const schemaUpdatedSpaceIds: SpaceId[] = [];
  const spaceByFolderPath = new Map<string, Space>([["", ctx.rootSpace]]);
  const ensureFolderSpace = buildFolderSpaceEnsurer(ctx, spaceByFolderPath, createdSpaceIds);

  for (const schemaPlan of ctx.bundle.schemas) {
    const segs = schemaPlan.folderPath.split("/").filter(Boolean);
    const targetSpace = await ensureFolderSpace(segs);
    await applySchemaPlan(ctx, targetSpace, schemaPlan.fields);
    schemaUpdatedSpaceIds.push(targetSpace.id);
  }

  return { ensureFolderSpace, createdSpaceIds, schemaUpdatedSpaceIds };
}

/** Maps a workspace-export root slug back onto the matching root Space in the target workspace. */
export function resolveImportRootSpace(
  ctx: ImportCommitContext,
  rootSlug: string | undefined,
): Space {
  const normalized = rootSlug?.trim().toLowerCase();
  if (!normalized) return ctx.rootSpace;
  return (
    ctx.allSpaces.find(
      (space) =>
        space.parentId === null &&
        space.archivedAt === null &&
        space.slug.trim().toLowerCase() === normalized,
    ) ??
    ctx.allSpaces.find(
      (space) =>
        space.parentId === null &&
        space.archivedAt === null &&
        space.name.trim().toLowerCase() === normalized,
    ) ??
    ctx.rootSpace
  );
}

/**
 * Creating a descendant Space is a scope-increasing write: with `includeDescendants: false` the new
 * child is outside the token's whitelist, so the import must fail instead of planting data the
 * caller can neither read nor clean up.
 */
export function assertCanCreateChildSpace(ctx: ImportCommitContext, parent: Space): void {
  assertScope(
    ctx.principal.scope,
    "write",
    { entityType: "space", spaceId: parent.id },
    ctx.allSpaces,
  );
  if (ctx.principal.scope.spaceIds !== "*" && !ctx.principal.scope.includeDescendants) {
    throw new InkadeError(
      "FORBIDDEN",
      `Import cannot create child spaces with a scope that excludes descendants (parent space "${parent.id}")`,
    );
  }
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
      const created = await ctx.deps.spaceRepo.createSpace(ctx.principal.workspaceId, {
        parentId: parent.id,
        name: seg,
        slug: slugifyTitle(seg),
        defaultKind: "article",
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
      decision: "allowed",
      summary: `Imported folder space "${spaceName}" (${ctx.format})`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: "autonomous",
    },
    ctx.execCtx,
  );
  publishSpaceEntityChanged(ctx.deps.sseHub, ctx.principal, spaceId, {
    entity: "space",
    action: "created",
    entityId: spaceId,
  });
}

/** Merges a database's inferred fields into the Space schema, keeping already-defined keys. */
async function applySchemaPlan(
  ctx: ImportCommitContext,
  targetSpace: Space,
  planFields: readonly PropertyFieldDefinition[],
): Promise<void> {
  const priorSchema = await ctx.deps.entityPropertyRepo.getPropertySchema(
    ctx.principal.workspaceId,
    { entityType: "document", scopeType: "space", scopeId: targetSpace.id },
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
  const savedSchema = await ctx.deps.entityPropertyRepo.upsertPropertySchema(
    ctx.principal.workspaceId,
    {
      entityType: "document",
      scopeType: "space",
      scopeId: targetSpace.id,
      spaceId: targetSpace.id,
      fields: mergedFields,
    },
  );
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.schema.update",
      resource: `entity-property-schema:${savedSchema.id}`,
      spaceId: targetSpace.id,
      decision: "allowed",
      diffPreview: {
        oldSnippet: `${priorFields.length} schema fields`,
        newSnippet: `${savedSchema.fields.length} schema fields`,
      },
      undoPayload: {
        kind: "entity_property_schema_restore",
        schemaId: savedSchema.id,
        entityType: "document",
        scopeType: "space",
        scopeId: targetSpace.id,
        priorFields: [...priorFields],
        priorSchemaVersion: priorSchema?.schemaVersion ?? 0,
      },
      summary: `Imported schema (${planFields.length} fields) into "${targetSpace.name}"`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: "autonomous",
    },
    ctx.execCtx,
  );
  publishSpaceEntityChanged(ctx.deps.sseHub, ctx.principal, targetSpace.id, {
    entity: "entity_property_schema",
    action: "updated",
    entityId: savedSchema.id,
  });
}
