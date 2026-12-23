import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  computeGuidanceContentHash,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  isCustomEntityType,
  SYNC_MUTATION_STATUSES,
  type CreateProjectInput,
  type CustomEntityType,
  type DocumentRecord,
  type OpenObjectUpsertPayload,
  type SyncDocumentUpsertPayload,
  type SyncMutationEnvelope,
  type SyncUpsertMilestoneInput,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import {
  extractReferencedAttachmentIds,
  isHttpUrl,
  rewriteMarkdownReferences,
  type DocumentPayloadPlan,
} from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import {
  remapCustomObjectData,
  remapPropertiesRecord,
  topologicallySortCustomObjects,
} from "./remap.ts";
import { countConfirmed, createIdMapper } from "./remap-helpers.ts";
import {
  incrementPushedEntityCount,
  makeEnvelope,
  recordExpectedTargetEntity,
  replaceExpectedTargetEntity,
} from "./state.ts";
import type { AdvanceTierProgress } from "./tiers-core.ts";
import type { MigrationContext } from "./types.ts";

export async function pushProjectTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const activeProjects = ctx.localBundle.projects.filter((p) => p.archivedAt === null);
  const primaryMutationIds: string[] = [];
  const envelopes: SyncMutationEnvelope[] = [];

  for (const project of activeProjects) {
    const mappedId = asProjectId(mapId(project.id));
    recordExpectedTargetEntity(ctx.state, "project", mappedId);
    const mappedSpaceId = asSpaceId(mapId(project.spaceId));
    const remappedProps = remapPropertiesRecord(project.properties, ctx.state.idMap);
    const projectInput: CreateProjectInput = {
      spaceId: mappedSpaceId,
      slug: ctx.remapPlan.projectSlugByLocalId.get(project.id) ?? project.slug,
      keyPrefix: ctx.remapPlan.projectKeyPrefixByLocalId.get(project.id) ?? project.keyPrefix,
      name: project.name,
      summary: project.summary,
      ...(project.icon !== null ? { icon: project.icon } : {}),
      color: project.color,
      status: project.status,
      ...(project.leadId !== null ? { leadId: project.leadId } : {}),
      ...(project.startDate !== null ? { startDate: project.startDate } : {}),
      ...(project.targetDate !== null ? { targetDate: project.targetDate } : {}),
      ...(remappedProps !== undefined ? { properties: remappedProps } : {}),
      sortOrder: project.sortOrder,
    };
    const mutId = `mig_prj_create_${mappedId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `project:${mappedId}`, ctx.nowIso, {
        op: "object.upsert",
        entityType: "project",
        entityId: mappedId,
        payload: projectInput,
      }),
    );
  }

  await pushTierEnvelopes("project", envelopes, ctx.input.remoteClient, ctx.state);
  advance("project");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushProjectMilestoneTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const ms of ctx.localBundle.projectMilestones) {
    const mappedMsId = asProjectMilestoneId(mapId(ms.id));
    const mappedProjId = asProjectId(mapId(ms.projectId));
    recordExpectedTargetEntity(ctx.state, "project_milestone", mappedMsId);
    const msInput: SyncUpsertMilestoneInput & { readonly projectId: ReturnType<typeof asProjectId> } = {
      projectId: mappedProjId,
      name: ms.name,
      description: ms.description,
      ...(ms.targetDate !== null ? { targetDate: ms.targetDate } : {}),
      sortOrder: ms.sortOrder,
    };
    const mutId = `mig_mls_upsert_${mappedMsId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `project:${mappedProjId}`, ctx.nowIso, {
        op: "object.upsert",
        entityType: "project_milestone",
        entityId: mappedMsId,
        payload: msInput,
      }),
    );
    if (ms.completedAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_mls_done_${mappedMsId}`, `project:${mappedProjId}`, ctx.nowIso, {
          op: "object.upsert",
          entityType: "project_milestone",
          entityId: mappedMsId,
          payload: { projectId: mappedProjId, completed: true },
        }),
      );
    }
  }

  await pushTierEnvelopes("project_milestone", envelopes, ctx.input.remoteClient, ctx.state);
  advance("project_milestone");
  return countConfirmed(ctx, primaryMutationIds);
}

function buildDocumentCreateEnvelope(
  ctx: MigrationContext,
  doc: DocumentRecord,
  docPlan: DocumentPayloadPlan,
): SyncMutationEnvelope {
  const mapId = createIdMapper(ctx.state.idMap);
  const mappedDocId = asDocumentId(mapId(doc.id));
  const mappedSpaceId = asSpaceId(mapId(doc.spaceId));
  const contentMarkdown = docPlan.docContentByLocalId.get(doc.id) ?? "";
  const contentBlobSha256 = docPlan.docBlobShaByLocalId.get(doc.id);
  const explicitAttIds = docPlan.explicitInlineBoundAttIdsByLocalDocId.get(doc.id);
  const referencedAttachmentIds = extractReferencedAttachmentIds(
    contentMarkdown,
    docPlan.validMappedAttachmentIdSet,
  ).filter((attId) => !explicitAttIds?.has(attId));
  const remappedProps = remapPropertiesRecord(doc.properties, ctx.state.idMap);

  const docMeta = {
    spaceId: mappedSpaceId,
    kind: doc.kind,
    title: doc.title,
    ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
    ...(doc.docStatus !== undefined ? { docStatus: doc.docStatus } : {}),
    ...(doc.slug.trim() ? { slug: doc.slug } : {}),
    ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
    tags: [...doc.tags],
    ...(isHttpUrl(doc.sourceUrl) ? { sourceUrl: doc.sourceUrl } : {}),
    ...(doc.sourceMeta !== undefined ? { sourceMeta: doc.sourceMeta } : {}),
    ...(remappedProps !== undefined ? { properties: remappedProps } : {}),
    pinned: doc.pinned,
    ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
  };
  const payload: SyncDocumentUpsertPayload = contentBlobSha256
    ? { ...docMeta, contentBlobSha256 }
    : { ...docMeta, contentMarkdown };
  return makeEnvelope(
    ctx.state,
    `mig_doc_create_${mappedDocId}`,
    `doc:${mappedDocId}`,
    ctx.nowIso,
    {
      op: "object.upsert",
      entityType: "document",
      entityId: mappedDocId,
      payload,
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
  const mapId = createIdMapper(ctx.state.idMap);
  const mappedDocId = asDocumentId(mapId(doc.id));
  return makeEnvelope(
    ctx.state,
    `mig_doc_triage_${mappedDocId}`,
    `doc:${mappedDocId}`,
    ctx.nowIso,
    {
      op: "object.patch",
      entityType: "document",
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

export async function pushDocumentTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];
  const docLocalIdByMutationId = new Map<string, string>();
  const sentDocIdByMutationId = new Map<string, string>();

  for (const doc of docPlan.activeLocalDocs) {
    if (ctx.remapPlan.skipCreateDocumentIds.has(doc.id)) {
      continue;
    }
    const mappedDocId = asDocumentId(mapId(doc.id));
    recordExpectedTargetEntity(ctx.state, "document", mappedDocId);
    const createEnv = buildDocumentCreateEnvelope(ctx, doc, docPlan);
    primaryMutationIds.push(createEnv.mutationId);
    docLocalIdByMutationId.set(createEnv.mutationId, doc.id);
    sentDocIdByMutationId.set(createEnv.mutationId, mappedDocId);
    envelopes.push(createEnv);
    const triageEnv = buildDocumentTriageEnvelope(ctx, doc);
    if (triageEnv) envelopes.push(triageEnv);
  }

  await pushTierEnvelopes("document", envelopes, ctx.input.remoteClient, ctx.state, (env, result) => {
    if (result.status === SYNC_MUTATION_STATUSES.byKey.Redirected && result.canonicalEntityId) {
      const localDocId = docLocalIdByMutationId.get(env.mutationId);
      const sentDocId = sentDocIdByMutationId.get(env.mutationId);
      if (sentDocId && result.canonicalEntityId !== sentDocId) {
        replaceExpectedTargetEntity(ctx.state, "document", sentDocId, result.canonicalEntityId);
      }
      if (localDocId && result.canonicalEntityId !== localDocId) {
        ctx.state.idMap.set(localDocId, result.canonicalEntityId);
        ctx.state.redirectedDocuments.set(localDocId, result.canonicalEntityId);
        ctx.warnings.push(
          `Document ${localDocId} was redirected by server singleton rule to ${result.canonicalEntityId}.`,
        );
      }
    }
  });
  advance("document");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function attestAndLinkDeferredGuidance(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
): Promise<void> {
  const mapId = createIdMapper(ctx.state.idMap);
  const guidanceDocIds = new Set<string>();
  for (const space of ctx.localBundle.spaces) {
    if (space.guidanceDocId) guidanceDocIds.add(space.guidanceDocId);
  }
  for (const project of ctx.localBundle.projects) {
    if (project.guidanceDocId) guidanceDocIds.add(project.guidanceDocId);
  }

  const attestedDocIds = new Set<string>();
  const documentsApi = ctx.input.remoteClient.documents;
  for (const doc of docPlan.activeLocalDocs) {
    const isGuidance = guidanceDocIds.has(doc.id);
    if (!isGuidance && !doc.ownerAttestedAt) continue;
    if (doc.kind !== DOCUMENT_KINDS.byKey.Article || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User) continue;
    const mappedDocId = asDocumentId(mapId(doc.id));
    if (!documentsApi) {
      if (isGuidance) attestedDocIds.add(mappedDocId);
      continue;
    }
    try {
      const content = docPlan.docContentByLocalId.get(doc.id) ?? doc.contentMarkdown;
      await documentsApi.attestOwner(mappedDocId, {
        expectedContentHash: computeGuidanceContentHash(doc.title, content),
      });
      attestedDocIds.add(mappedDocId);
    } catch (error) {
      if (isGuidance) {
        ctx.warnings.push(
          `Skipped binding guidanceDocId ${mappedDocId}: owner attestation unavailable (${
            error instanceof Error ? error.message : String(error)
          }).`,
        );
      }
    }
  }

  const deferredEnvelopes: SyncMutationEnvelope[] = [];
  for (const space of ctx.localBundle.spaces) {
    if (ctx.remapPlan.skipSpaceIds.has(space.id) || !space.guidanceDocId) continue;
    const mappedSpaceId = asSpaceId(mapId(space.id));
    const mappedGuideId = asDocumentId(mapId(space.guidanceDocId));
    if (!attestedDocIds.has(mappedGuideId)) continue;
    deferredEnvelopes.push(
      makeEnvelope(ctx.state, `mig_spc_guide_${mappedSpaceId}`, `space:${mappedSpaceId}`, ctx.nowIso, {
        op: "object.upsert",
        entityType: "space",
        entityId: mappedSpaceId,
        payload: { guidanceDocId: mappedGuideId },
      }),
    );
  }

  for (const project of ctx.localBundle.projects) {
    if (!project.descriptionDocId && !project.guidanceDocId) continue;
    const mappedProjId = asProjectId(mapId(project.id));
    const mappedDescId = project.descriptionDocId ? asDocumentId(mapId(project.descriptionDocId)) : undefined;
    const mappedGuideId = project.guidanceDocId ? asDocumentId(mapId(project.guidanceDocId)) : undefined;
    const effectiveGuideId = mappedGuideId && attestedDocIds.has(mappedGuideId) ? mappedGuideId : undefined;
    if (!mappedDescId && !effectiveGuideId) continue;
    deferredEnvelopes.push(
      makeEnvelope(ctx.state, `mig_prj_docs_${mappedProjId}`, `project:${mappedProjId}`, ctx.nowIso, {
        op: "object.patch",
        entityType: "project",
        entityId: mappedProjId,
        patch: {
          ...(mappedDescId ? { descriptionDocId: mappedDescId } : {}),
          ...(effectiveGuideId ? { guidanceDocId: effectiveGuideId } : {}),
        },
      }),
    );
  }

  if (deferredEnvelopes.length > 0) {
    await pushTierEnvelopes("deferred_guidance_refs", deferredEnvelopes, ctx.input.remoteClient, ctx.state);
  }
}

export async function pushCustomObjectTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const eligible = ctx.localBundle.customObjects.filter(
    (obj) => obj.deletedAt === null && obj.visibility === DOCUMENT_VISIBILITIES.byKey.User && isCustomEntityType(obj.typeId),
  );
  const eligibleIdSet = new Set<string>(eligible.map((obj) => obj.id));
  const sorted = topologicallySortCustomObjects(eligible);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryTargets: Array<{ readonly mutId: string; readonly typeId: CustomEntityType }> = [];

  for (const obj of sorted) {
    if (!isCustomEntityType(obj.typeId)) continue;
    const mappedId = asObjectId(mapId(obj.id));
    recordExpectedTargetEntity(ctx.state, obj.typeId, mappedId);
    const mappedParentId =
      obj.parentId && eligibleIdSet.has(obj.parentId) ? asObjectId(mapId(obj.parentId)) : null;
    const payload: OpenObjectUpsertPayload = {
      spaceId: obj.spaceId ? asSpaceId(mapId(obj.spaceId)) : null,
      parentId: mappedParentId,
      title: obj.title.trim().length > 0 ? obj.title : mappedId,
      summary: rewriteMarkdownReferences(obj.summary, ctx.state.idMap),
      icon: obj.icon,
      coverBlobId: obj.coverBlobId ? asAttachmentId(mapId(obj.coverBlobId)) : null,
      data: remapCustomObjectData(obj.data, ctx.state.idMap),
    };
    const mutId = `mig_obj_upsert_${mappedId}`;
    primaryTargets.push({ mutId, typeId: obj.typeId });
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `obj:${mappedId}`, ctx.nowIso, {
        op: "object.upsert",
        entityType: obj.typeId,
        entityId: mappedId,
        payload,
      }),
    );
    if (obj.trashedAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_obj_trash_${mappedId}`, `obj:${mappedId}`, ctx.nowIso, {
          op: "object.lifecycle",
          entityType: obj.typeId,
          entityId: mappedId,
          transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash,
        }),
      );
    }
  }

  await pushTierEnvelopes("custom_objects", envelopes, ctx.input.remoteClient, ctx.state);
  advance("custom_objects");
  let confirmed = 0;
  for (const target of primaryTargets) {
    if (ctx.state.completedMutationIds.has(target.mutId)) {
      incrementPushedEntityCount(ctx.state, target.typeId, 1);
      confirmed += 1;
    }
  }
  return confirmed;
}
