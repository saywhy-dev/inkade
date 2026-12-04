import {
  slugifyTitle,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { ImportCommitContext } from "./context.ts";

/**
 * Builds (and caches) the nested Space tree an import targets: every folder path of the bundle is
 * created once, reusing existing children by name, and each CSV/Notion database schema plan is
 * merged into its target Space's property schema. Every mutation is audited and published.
 */
export interface ImportSpaceTree {
  readonly ensureFolderSpace: (segments: readonly string[]) => Promise<Space>;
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

/** Resolves `/a/b/c` to nested Spaces, creating missing children level by level. */
function buildFolderSpaceEnsurer(
  ctx: ImportCommitContext,
  spaceByFolderPath: Map<string, Space>,
  createdSpaceIds: SpaceId[],
): (segments: readonly string[]) => Promise<Space> {
  return async (segments: readonly string[]): Promise<Space> => {
    if (segments.length === 0) return ctx.rootSpace;
    let parent = ctx.rootSpace;
    const prefix: string[] = [];
    for (const rawSeg of segments) {
      const seg = rawSeg.trim() || "Imported";
      prefix.push(seg);
      const key = prefix.join("/");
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
  ctx.deps.sseHub.publish({
    type: "entity.changed",
    workspaceId: ctx.principal.workspaceId,
    spaceId,
    actorType: ctx.principal.actorType,
    payload: { entity: "space", action: "created", entityId: spaceId },
  });
}

/** Merges a database's inferred fields into the Space schema, keeping already-defined keys. */
async function applySchemaPlan(
  ctx: ImportCommitContext,
  targetSpace: Space,
  planFields: readonly PropertyFieldDefinition[],
): Promise<void> {
  const priorSchema = await ctx.deps.propertySchemaRepo.getSpacePropertySchema(
    ctx.principal.workspaceId,
    { spaceId: targetSpace.id },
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
  const savedSchema = await ctx.deps.propertySchemaRepo.upsertSpacePropertySchema(
    ctx.principal.workspaceId,
    { spaceId: targetSpace.id, fields: mergedFields },
  );
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.schema.update",
      resource: `space-schema:${targetSpace.id}`,
      spaceId: targetSpace.id,
      decision: "allowed",
      diffPreview: {
        oldSnippet: `${priorFields.length} schema fields`,
        newSnippet: `${savedSchema.fields.length} schema fields`,
      },
      undoPayload: {
        kind: "space_schema_restore",
        spaceId: targetSpace.id,
        priorFields: [...priorFields],
      },
      summary: `Imported schema (${planFields.length} fields) into "${targetSpace.name}"`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: "autonomous",
    },
    ctx.execCtx,
  );
  ctx.deps.sseHub.publish({
    type: "entity.changed",
    workspaceId: ctx.principal.workspaceId,
    spaceId: targetSpace.id,
    actorType: ctx.principal.actorType,
    payload: { entity: "space_schema", action: "updated", entityId: savedSchema.id },
  });
}
