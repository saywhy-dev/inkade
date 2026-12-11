import {
  asDocumentId,
  asSpaceId,
  asSpacePropertySchemaId,
  asTemplateId,
} from "@inkade/core";
import type {
  CreateDocumentInput,
  CreateDocumentTemplateInput,
  CreateSpaceInput,
  DocumentRecord,
  SpacePropertySchema,
  SyncMutationEnvelope,
} from "@inkade/core";
import type { DocumentPayloadPlan } from "./attachments.ts";
import {
  extractReferencedAttachmentIds,
  isHttpUrl,
  rewriteAttachmentUrlsInText,
} from "./attachments.ts";
import { topologicallySortSpaces, mapSchemaFields } from "./remap.ts";
import { makeEnvelope } from "./state.ts";
import { pushTierEnvelopes } from "./push.ts";
import type { MigrationContext } from "./types.ts";

export interface CoreTierResult {
  readonly spaces: number;
  readonly propertySchemas: number;
  readonly templates: number;
  readonly documents: number;
}

type AdvanceProgress = (label: string) => void;

export async function pushCoreEntityTiers(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<CoreTierResult> {
  const spaces = await pushSpaceTier(ctx, advance);
  const { migrated: spaceBoundSchemas, templateBoundSchemas } = await pushSchemaTiers(ctx, advance);
  const { templates, templateSchemaExtras } = await pushTemplateTier(
    ctx,
    templateBoundSchemas,
    advance,
  );
  const documents = await pushDocumentTier(ctx, docPlan, advance);
  return {
    spaces,
    propertySchemas: spaceBoundSchemas + templateSchemaExtras,
    templates,
    documents,
  };
}

async function pushSpaceTier(ctx: MigrationContext, advance: AdvanceProgress): Promise<number> {
  const sortedSpaces = topologicallySortSpaces(ctx.localBundle.spaces).filter(
    (space) => !ctx.remapPlan.skipSpaceIds.has(space.id),
  );
  const envelopes: SyncMutationEnvelope[] = [];
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;

  for (const space of sortedSpaces) {
    const mappedSpaceId = asSpaceId(mapId(space.id));
    const mappedParentId = space.parentId ? asSpaceId(mapId(space.parentId)) : null;
    const spaceInput: CreateSpaceInput = {
      name: space.name,
      slug: ctx.remapPlan.spaceSlugByLocalId.get(space.id) ?? space.slug,
      parentId: mappedParentId,
      ...(space.icon !== undefined ? { icon: space.icon } : {}),
      ...(space.color !== undefined ? { color: space.color } : {}),
      ...(space.defaultKind !== undefined ? { defaultKind: space.defaultKind } : {}),
      sortOrder: space.sortOrder,
    };
    envelopes.push(
      makeEnvelope(ctx.state, `mig_spc_upsert_${mappedSpaceId}`, `space:${mappedSpaceId}`, ctx.nowIso, {
        kind: "space.upsert",
        entityId: mappedSpaceId,
        input: spaceInput,
      }),
    );
    if (space.archivedAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_spc_arch_${mappedSpaceId}`, `space:${mappedSpaceId}`, ctx.nowIso, {
          kind: "space.archive",
          entityId: mappedSpaceId,
          archived: true,
        }),
      );
    }
  }

  const migrated = await pushTierEnvelopes("space", envelopes, ctx.input.remoteClient, ctx.state);
  advance("space");
  return migrated;
}

function buildSchemaEnvelope(
  ctx: MigrationContext,
  schema: SpacePropertySchema,
): SyncMutationEnvelope {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const mappedSchemaId = asSpacePropertySchemaId(mapId(schema.id));
  return makeEnvelope(
    ctx.state,
    `mig_sps_${mappedSchemaId}`,
    `schema:${mappedSchemaId}`,
    ctx.nowIso,
    {
      kind: "space_property_schema.upsert",
      entityId: mappedSchemaId,
      ...(schema.spaceId !== null ? { spaceId: asSpaceId(mapId(schema.spaceId)) } : {}),
      ...(schema.templateId !== null ? { templateId: asTemplateId(mapId(schema.templateId)) } : {}),
      fields: mapSchemaFields(schema.fields),
    },
  );
}

async function pushSchemaTiers(
  ctx: MigrationContext,
  advance: AdvanceProgress,
): Promise<{ readonly migrated: number; readonly templateBoundSchemas: readonly SpacePropertySchema[] }> {
  const spaceBoundSchemas = ctx.localBundle.spacePropertySchemas.filter(
    (s) => s.templateId === null,
  );
  const templateBoundSchemas = ctx.localBundle.spacePropertySchemas.filter(
    (s) => s.templateId !== null,
  );

  const migrated = await pushTierEnvelopes(
    "space_property_schema",
    spaceBoundSchemas.map((schema) => buildSchemaEnvelope(ctx, schema)),
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("space_property_schema");
  return { migrated, templateBoundSchemas };
}

function buildTemplateEnvelope(
  ctx: MigrationContext,
  tpl: (typeof ctx.localBundle.templates)[number],
): SyncMutationEnvelope {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const mappedTemplateId = asTemplateId(mapId(tpl.id));
  const tplInput: CreateDocumentTemplateInput = {
    name: tpl.name,
    kind: tpl.kind,
    description: tpl.description,
    contentMarkdown: rewriteAttachmentUrlsInText(tpl.contentMarkdown, ctx.state.idMap),
    isDefaultDaily: tpl.isDefaultDaily,
  };
  return makeEnvelope(
    ctx.state,
    `mig_tpl_${mappedTemplateId}`,
    `tpl:${mappedTemplateId}`,
    ctx.nowIso,
    {
      kind: "document_template.upsert",
      entityId: mappedTemplateId,
      input: tplInput,
    },
  );
}

async function pushTemplateTier(
  ctx: MigrationContext,
  templateBoundSchemas: readonly SpacePropertySchema[],
  advance: AdvanceProgress,
): Promise<{ readonly templates: number; readonly templateSchemaExtras: number }> {
  const envelopes = ctx.localBundle.templates.map((tpl) => buildTemplateEnvelope(ctx, tpl));
  const templates = await pushTierEnvelopes(
    "document_template",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
  );
  let templateSchemaExtras = 0;
  if (templateBoundSchemas.length > 0) {
    templateSchemaExtras = await pushTierEnvelopes(
      "space_property_schema_template",
      templateBoundSchemas.map((schema) => buildSchemaEnvelope(ctx, schema)),
      ctx.input.remoteClient,
      ctx.state,
    );
  }
  advance("document_template");
  return { templates, templateSchemaExtras };
}

function buildDocumentEnvelope(
  ctx: MigrationContext,
  doc: DocumentRecord,
  docPlan: DocumentPayloadPlan,
): SyncMutationEnvelope {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const mappedDocId = asDocumentId(mapId(doc.id));
  const mappedSpaceId = asSpaceId(mapId(doc.spaceId));
  const contentMarkdown = docPlan.docContentByLocalId.get(doc.id) ?? "";
  const contentBlobSha256 = docPlan.docBlobShaByLocalId.get(doc.id);
  const referencedAttachmentIds = extractReferencedAttachmentIds(
    contentMarkdown,
    docPlan.validMappedAttachmentIdSet,
  );
  const docInput: CreateDocumentInput = {
    spaceId: mappedSpaceId,
    kind: doc.kind,
    title: doc.title,
    ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
    ...(doc.docStatus !== undefined ? { docStatus: doc.docStatus } : {}),
    ...(doc.slug.trim() ? { slug: doc.slug } : {}),
    ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
    contentMarkdown: contentBlobSha256 ? "" : contentMarkdown,
    tags: [...doc.tags],
    ...(isHttpUrl(doc.sourceUrl) ? { sourceUrl: doc.sourceUrl } : {}),
    ...(doc.sourceMeta !== undefined ? { sourceMeta: doc.sourceMeta } : {}),
    ...(doc.properties !== undefined ? { properties: doc.properties } : {}),
    pinned: doc.pinned,
  };
  return makeEnvelope(
    ctx.state,
    `mig_doc_create_${mappedDocId}`,
    `doc:${mappedDocId}`,
    ctx.nowIso,
    {
      kind: "document.create",
      entityId: mappedDocId,
      ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
      ...(doc.visibility === "tasks_inbox" ? { singletonKind: "tasks_inbox" as const } : {}),
      ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      ...(contentBlobSha256 ? { contentBlobSha256 } : {}),
      input: docInput,
    },
  );
}

function buildDocumentTriageEnvelope(
  ctx: MigrationContext,
  doc: DocumentRecord,
): SyncMutationEnvelope | null {
  if (
    !doc.triage ||
    !(
      doc.triage.archived ||
      doc.triage.markedUnread ||
      doc.triage.snoozedUntil !== null ||
      (doc.triage.noteMarkdown !== undefined && doc.triage.noteMarkdown !== null)
    )
  ) {
    return null;
  }
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const mappedDocId = asDocumentId(mapId(doc.id));
  return makeEnvelope(
    ctx.state,
    `mig_doc_triage_${mappedDocId}`,
    `doc:${mappedDocId}`,
    ctx.nowIso,
    {
      kind: "document.patch_meta",
      entityId: mappedDocId,
      patch: {
        triagePatch: {
          archived: doc.triage.archived,
          markedUnread: doc.triage.markedUnread,
          snoozedUntil: doc.triage.snoozedUntil,
          ...(doc.triage.noteMarkdown !== undefined
            ? { noteMarkdown: doc.triage.noteMarkdown }
            : {}),
        },
      },
    },
  );
}

async function pushDocumentTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<number> {
  const envelopes: SyncMutationEnvelope[] = [];
  const docLocalIdByMutationId = new Map<string, string>();

  for (const doc of docPlan.activeLocalDocs) {
    const createEnv = buildDocumentEnvelope(ctx, doc, docPlan);
    envelopes.push(createEnv);
    docLocalIdByMutationId.set(createEnv.mutationId, doc.id);
    const triageEnv = buildDocumentTriageEnvelope(ctx, doc);
    if (triageEnv) envelopes.push(triageEnv);
  }

  const migrated = await pushTierEnvelopes(
    "document",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
    (env, result) => {
      if (result.status === "redirected" && result.canonicalDocumentId) {
        const localDocId = docLocalIdByMutationId.get(env.mutationId);
        if (localDocId && result.canonicalDocumentId !== localDocId) {
          ctx.state.idMap.set(localDocId, result.canonicalDocumentId);
          ctx.state.redirectedDocuments.set(localDocId, result.canonicalDocumentId);
          ctx.warnings.push(
            `Document ${localDocId} was redirected by server singleton rule to ${result.canonicalDocumentId}.`,
          );
        }
      }
    },
  );
  advance("document");
  return migrated;
}
