import {
  asDocumentId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  computeGuidanceContentHash,
  type CreateDocumentInput,
  type CreateMilestoneInput,
  type CreateProjectInput,
  type DocumentRecord,
  type SyncMutationEnvelope,
} from "@inkade/core";
import {
  extractReferencedAttachmentIds,
  isHttpUrl,
  type DocumentPayloadPlan,
} from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import { remapPropertiesRecord } from "./remap.ts";
import {
  makeEnvelope,
  recordExpectedTargetEntity,
  replaceExpectedTargetEntity,
} from "./state.ts";
import type { AdvanceTierProgress } from "./tiers-core.ts";
import type { MigrationContext } from "./types.ts";

function countConfirmed(ctx: MigrationContext, mutationIds: readonly string[]): number {
  let count = 0;
  for (const id of mutationIds) {
    if (ctx.state.completedMutationIds.has(id)) count += 1;
  }
  return count;
}

export async function pushProjectTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
        kind: "project.create",
        entityId: mappedId,
        input: projectInput,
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const ms of ctx.localBundle.projectMilestones) {
    const mappedMsId = asProjectMilestoneId(mapId(ms.id));
    const mappedProjId = asProjectId(mapId(ms.projectId));
    recordExpectedTargetEntity(ctx.state, "project_milestone", mappedMsId);
    const msInput: CreateMilestoneInput = {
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
        kind: "project_milestone.upsert",
        entityId: mappedMsId,
        projectId: mappedProjId,
        input: msInput,
      }),
    );
    if (ms.completedAt !== null) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_mls_done_${mappedMsId}`, `project:${mappedProjId}`, ctx.nowIso, {
          kind: "project_milestone.upsert",
          entityId: mappedMsId,
          projectId: mappedProjId,
          input: { completed: true },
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
    ...(remappedProps !== undefined ? { properties: remappedProps } : {}),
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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

export async function pushDocumentTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
    if (result.status === "redirected" && result.canonicalEntityId) {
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
    if (doc.kind !== "article" || doc.visibility !== "user") continue;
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
        kind: "space.upsert",
        entityId: mappedSpaceId,
        input: { guidanceDocId: mappedGuideId },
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
        kind: "project.update",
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
