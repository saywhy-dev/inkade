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
  sha256Hex,
  SYNC_LIFECYCLE_TRANSITIONS,
  type CreateProjectInput,
  type DocumentRecord,
  type EntityPropertySchema,
  type ObjectRecord,
  type OpenObjectUpsertPayload,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SyncDocumentUpsertPayload,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncUpsertMilestoneInput,
  type WorkflowStateRecord,
} from "@inkade/core";
import { buildSyncMigrationMutationId, remapSyncEntityReferences } from "@inkade/core/pure";
import type { MigrationOpBuildContext } from "@inkade/migration-core";
import {
  extractReferencedAttachmentIds,
  isHttpUrl,
  resolveLiveDocumentPayload,
  rewriteMarkdownReferences,
  type DocumentPayloadPlan,
} from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import { remapCustomObjectData, remapPropertiesRecord } from "./remap.ts";
import { createIdMapper } from "./remap-helpers.ts";
import { makeEnvelope } from "./state.ts";
import { buildPropertySchemaOp, buildWorkflowStateOp } from "./tiers-core.ts";
import type { MigrationContext } from "./types.ts";

export function buildProjectOps(
  ctx: MigrationContext,
  project: ProjectRecord,
  projectWorkflowStates: readonly WorkflowStateRecord[],
  projectSchemas: readonly EntityPropertySchema[],
  mapId: (raw: string) => string,
  liveIdMap: ReadonlyMap<string, string> = ctx.state.idMap,
): SyncMutationOp[] {
  const mappedId = asProjectId(mapId(project.id));
  const remappedProps = remapPropertiesRecord(project.properties, liveIdMap);
  const projectInput: CreateProjectInput = {
    spaceId: asSpaceId(mapId(project.spaceId)),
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
  const ops: SyncMutationOp[] = [
    { op: "object.upsert", entityType: "project", entityId: mappedId, payload: projectInput },
  ];
  for (const ws of projectWorkflowStates) {
    const wsOp = buildWorkflowStateOp(ctx, ws, mapId);
    if (wsOp) ops.push(wsOp);
  }
  for (const schema of projectSchemas) {
    ops.push(buildPropertySchemaOp(ctx, schema, mapId));
  }
  return ops;
}

export function buildProjectMilestoneOps(
  ms: ProjectMilestoneRecord,
  mapId: (raw: string) => string,
): SyncMutationOp[] {
  const mappedMsId = asProjectMilestoneId(mapId(ms.id));
  const mappedProjId = asProjectId(mapId(ms.projectId));
  const msInput: SyncUpsertMilestoneInput & { readonly projectId: ReturnType<typeof asProjectId> } = {
    projectId: mappedProjId,
    name: ms.name,
    description: ms.description,
    ...(ms.targetDate !== null ? { targetDate: ms.targetDate } : {}),
    sortOrder: ms.sortOrder,
  };
  const ops: SyncMutationOp[] = [
    { op: "object.upsert", entityType: "project_milestone", entityId: mappedMsId, payload: msInput },
  ];
  if (ms.completedAt !== null) {
    ops.push({
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: mappedMsId,
      payload: { projectId: mappedProjId, completed: true },
    });
  }
  return ops;
}

function computeTargetBaseSha(
  docState: NonNullable<MigrationOpBuildContext["targetDocumentState"]>,
): string {
  if (docState.contentSha256) return docState.contentSha256.toLowerCase();
  const baseMarkdown = docState.contentMarkdown === undefined ? "" : docState.contentMarkdown;
  return sha256Hex(baseMarkdown).toLowerCase();
}

function buildRedirectRewriteDocumentOps(params: {
  readonly doc: DocumentRecord;
  readonly mappedDocId: ReturnType<typeof asDocumentId>;
  readonly mappedSpaceId: ReturnType<typeof asSpaceId>;
  readonly contentMarkdown: string;
  readonly contentBlobSha256: string | undefined;
  readonly referencedAttachmentIds: ReturnType<typeof extractReferencedAttachmentIds>;
  readonly remappedProps: Record<string, unknown> | undefined;
  readonly remappedSourceMeta: DocumentRecord["sourceMeta"] | undefined;
  readonly docState: MigrationOpBuildContext["targetDocumentState"];
}): SyncMutationOp[] {
  const {
    doc, mappedDocId, mappedSpaceId, contentMarkdown, contentBlobSha256,
    referencedAttachmentIds, remappedProps, remappedSourceMeta, docState,
  } = params;
  const ops: SyncMutationOp[] = [];
  if (doc.kind !== DOCUMENT_KINDS.byKey.Outline && docState) {
    const baseSha = computeTargetBaseSha(docState);
    const nextSha = (contentBlobSha256 ? contentBlobSha256 : sha256Hex(contentMarkdown)).toLowerCase();
    if (nextSha !== baseSha) {
      ops.push({
        op: "prose.patch",
        documentId: mappedDocId,
        baseVersion: docState.version,
        baseContentSha256: baseSha,
        contentSha256: nextSha,
        ...(contentBlobSha256 ? { contentBlobSha256 } : { contentMarkdown }),
        referencedAttachmentIds,
      });
    }
  }
  const hasProps = remappedProps !== undefined && Object.keys(remappedProps).length > 0;
  const hasSourceMeta = remappedSourceMeta !== undefined && remappedSourceMeta !== null;
  const shouldPatchSpace = hasProps || hasSourceMeta || mappedSpaceId !== doc.spaceId;
  const metaPatch = {
    ...(shouldPatchSpace ? { spaceId: mappedSpaceId } : {}),
    ...(hasProps ? { propertiesPatch: remappedProps } : {}),
    ...(hasSourceMeta ? { sourceMeta: remappedSourceMeta } : {}),
  };
  if (Object.keys(metaPatch).length > 0) {
    ops.push({
      op: "object.patch",
      entityType: "document",
      entityId: mappedDocId,
      patch: metaPatch,
    });
  }
  return ops;
}

export function buildDocumentOps(
  ctx: MigrationContext,
  doc: DocumentRecord,
  docPlan: DocumentPayloadPlan,
  mapId: (raw: string) => string,
  liveIdMap: ReadonlyMap<string, string> = ctx.state.idMap,
  opCtx?: MigrationOpBuildContext,
): SyncMutationOp[] {
  if (ctx.remapPlan.skipCreateDocumentIds.has(doc.id)) return [];
  const mappedDocId = asDocumentId(mapId(doc.id));
  const mappedSpaceId = asSpaceId(mapId(doc.spaceId));
  const { contentMarkdown, contentBlobSha256 } = resolveLiveDocumentPayload(doc, liveIdMap, docPlan);
  const validMappedAttachmentIds = new Set<string>(docPlan.validMappedAttachmentIdSet);
  for (const att of ctx.localBundle.attachments) validMappedAttachmentIds.add(mapId(att.id));
  const explicitAttIds = docPlan.explicitInlineBoundAttIdsByLocalDocId.get(doc.id);
  const liveExplicitAttIds = explicitAttIds
    ? new Set<string>([...explicitAttIds, ...[...explicitAttIds].map(mapId)])
    : undefined;
  const referencedAttachmentIds = extractReferencedAttachmentIds(
    contentMarkdown,
    validMappedAttachmentIds,
  ).filter((attId) => !liveExplicitAttIds?.has(attId));
  const remappedProps = remapPropertiesRecord(doc.properties, liveIdMap);
  const remappedSourceMeta =
    doc.sourceMeta !== undefined ? remapSyncEntityReferences(doc.sourceMeta, liveIdMap) : undefined;

  if (opCtx?.isRedirectRewrite) {
    return buildRedirectRewriteDocumentOps({
      doc, mappedDocId, mappedSpaceId, contentMarkdown, contentBlobSha256,
      referencedAttachmentIds, remappedProps, remappedSourceMeta, docState: opCtx.targetDocumentState,
    });
  }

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
    ...(remappedSourceMeta !== undefined ? { sourceMeta: remappedSourceMeta } : {}),
    ...(remappedProps !== undefined ? { properties: remappedProps } : {}),
    pinned: doc.pinned,
    ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
  };
  const payload: SyncDocumentUpsertPayload = contentBlobSha256
    ? { ...docMeta, contentBlobSha256 }
    : { ...docMeta, contentMarkdown };
  const ops: SyncMutationOp[] = [
    { op: "object.upsert", entityType: "document", entityId: mappedDocId, payload },
  ];

  if (
    doc.triage &&
    (doc.triage.archived ||
      doc.triage.markedUnread ||
      doc.triage.snoozedUntil !== null ||
      (doc.triage.noteMarkdown !== undefined && doc.triage.noteMarkdown !== null))
  ) {
    ops.push({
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
    });
  }
  return ops;
}

export function buildCustomObjectOps(
  ctx: MigrationContext,
  obj: ObjectRecord,
  eligibleIdSet: ReadonlySet<string>,
  mapId: (raw: string) => string,
  liveIdMap: ReadonlyMap<string, string> = ctx.state.idMap,
): SyncMutationOp[] {
  if (!isCustomEntityType(obj.typeId)) return [];
  const mappedId = asObjectId(mapId(obj.id));
  const payload: OpenObjectUpsertPayload = {
    spaceId: obj.spaceId ? asSpaceId(mapId(obj.spaceId)) : null,
    parentId: obj.parentId && eligibleIdSet.has(obj.parentId) ? asObjectId(mapId(obj.parentId)) : null,
    title: obj.title.trim().length > 0 ? obj.title : mappedId,
    summary: rewriteMarkdownReferences(obj.summary, liveIdMap),
    icon: obj.icon,
    coverBlobId: obj.coverBlobId ? asAttachmentId(mapId(obj.coverBlobId)) : null,
    data: remapCustomObjectData(obj.data, liveIdMap),
  };
  const ops: SyncMutationOp[] = [
    { op: "object.upsert", entityType: obj.typeId, entityId: mappedId, payload },
  ];
  if (obj.trashedAt !== null) {
    ops.push({
      op: "object.lifecycle",
      entityType: obj.typeId,
      entityId: mappedId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash,
    });
  }
  return ops;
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
    if (
      doc.kind !== DOCUMENT_KINDS.byKey.Article ||
      doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User
    ) {
      continue;
    }
    const mappedDocId = asDocumentId(mapId(doc.id));
    if (!documentsApi) {
      if (isGuidance) attestedDocIds.add(mappedDocId);
      continue;
    }
    try {
      const content = rewriteMarkdownReferences(doc.contentMarkdown, ctx.state.idMap);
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
      makeEnvelope(
        ctx.state,
        buildSyncMigrationMutationId({ entityType: "space", entityId: mappedSpaceId, action: "guide" }),
        `space:${mappedSpaceId}`,
        ctx.nowIso,
        {
          op: "object.upsert",
          entityType: "space",
          entityId: mappedSpaceId,
          payload: { guidanceDocId: mappedGuideId },
        },
      ),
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
      makeEnvelope(
        ctx.state,
        buildSyncMigrationMutationId({ entityType: "project", entityId: mappedProjId, action: "docs" }),
        `project:${mappedProjId}`,
        ctx.nowIso,
        {
          op: "object.patch",
          entityType: "project",
          entityId: mappedProjId,
          patch: {
            ...(mappedDescId ? { descriptionDocId: mappedDescId } : {}),
            ...(effectiveGuideId ? { guidanceDocId: effectiveGuideId } : {}),
          },
        },
      ),
    );
  }

  if (deferredEnvelopes.length > 0) {
    await pushTierEnvelopes("deferred_guidance_refs", deferredEnvelopes, ctx.input.remoteClient, ctx.state);
  }
}
