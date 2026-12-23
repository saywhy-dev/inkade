import {
  asAttachmentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asSpaceId,
  COMMENT_STATUSES,
  ENTITY_LINK_REANCHOR_STATUSES,
  type CreateEntityLinkInput,
  type EntityCommentRecord,
  type SyncCreateEntityCommentInput,
  type SyncMutationEnvelope,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import { topologicallySortEntityComments } from "./remap.ts";
import { countConfirmed, createIdMapper } from "./remap-helpers.ts";
import {
  makeEnvelope,
  recordExpectedTargetEntity,
  replaceExpectedTargetEntity,
} from "./state.ts";
import type { AdvanceTierProgress } from "./tiers-core.ts";
import type { MigrationContext } from "./types.ts";

function remapAnchorNodeId<T extends { readonly nodeId?: string | null | undefined }>(
  anchor: T | null | undefined,
  idMap: ReadonlyMap<string, string>,
): T | null | undefined {
  if (!anchor || typeof anchor.nodeId !== "string") return anchor;
  const mappedNodeId = idMap.get(anchor.nodeId) ?? anchor.nodeId;
  return { ...anchor, nodeId: asOutlineNodeId(mappedNodeId) };
}

export async function pushEntityTagTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const activeTags = ctx.localBundle.entityTags.filter((et) => et.deletedAt === null);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];
  const localIdByMutationId = new Map<string, string>();
  const sentIdByMutationId = new Map<string, string>();

  for (const et of activeTags) {
    const mappedId = asEntityTagId(mapId(et.id));
    recordExpectedTargetEntity(ctx.state, "entity_tag", mappedId);
    const mutId = `mig_etg_${mappedId}`;
    primaryMutationIds.push(mutId);
    localIdByMutationId.set(mutId, et.id);
    sentIdByMutationId.set(mutId, mappedId);
    envelopes.push(
      makeEnvelope(
        ctx.state,
        mutId,
        `${et.entityType}:${mapId(et.entityId)}`,
        ctx.nowIso,
        {
          op: "relation.mutate",
          relation: "entity_tag",
          action: "attach",
          entityId: mappedId,
          spaceId: asSpaceId(mapId(et.spaceId)),
          targetType: et.entityType,
          targetId: mapId(et.entityId),
          tagKey: et.tagKey,
        },
      ),
    );
  }

  await pushTierEnvelopes("entity_tag", envelopes, ctx.input.remoteClient, ctx.state, (env, res) => {
    if (res.canonicalEntityId) {
      const sentId = sentIdByMutationId.get(env.mutationId);
      const localId = localIdByMutationId.get(env.mutationId);
      if (sentId && res.canonicalEntityId !== sentId) {
        replaceExpectedTargetEntity(ctx.state, "entity_tag", sentId, res.canonicalEntityId);
      }
      if (localId) {
        ctx.state.idMap.set(localId, res.canonicalEntityId);
      }
    }
  });
  advance("entity_tag");
  return countConfirmed(ctx, primaryMutationIds);
}

function buildCommentCreateInput(
  comment: EntityCommentRecord,
  mapId: (raw: string) => string,
  idMap: ReadonlyMap<string, string>,
): SyncCreateEntityCommentInput {
  const mappedTargetId = mapId(comment.targetId);
  const mappedParentId = comment.parentId ? asEntityCommentId(mapId(comment.parentId)) : null;
  const remappedAnchor = comment.anchor ? remapAnchorNodeId(comment.anchor, idMap) : null;
  return {
    targetType: comment.targetType,
    targetId: mappedTargetId,
    ...(mappedParentId !== null ? { parentId: mappedParentId } : {}),
    anchorKind: comment.anchorKind,
    color: comment.color,
    ...(remappedAnchor !== null && remappedAnchor !== undefined ? { anchor: remappedAnchor } : {}),
    bodyMarkdown: rewriteMarkdownReferences(comment.bodyMarkdown, idMap),
  };
}

export async function pushEntityCommentTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const activeComments = ctx.localBundle.entityComments.filter((c) => c.deletedAt === null);
  const sorted = topologicallySortEntityComments(activeComments);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const comment of sorted) {
    const mappedId = asEntityCommentId(mapId(comment.id));
    recordExpectedTargetEntity(ctx.state, "entity_comment", mappedId);
    const mappedTargetId = mapId(comment.targetId);
    const mappedSpaceId = asSpaceId(mapId(comment.spaceId));
    const mutId = `mig_cmt_create_${mappedId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `${comment.targetType}:${mappedTargetId}`, ctx.nowIso, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: mappedId,
        targetType: comment.targetType,
        targetId: mappedTargetId,
        spaceId: mappedSpaceId,
        input: buildCommentCreateInput(comment, mapId, ctx.state.idMap),
      }),
    );
    if (comment.status === COMMENT_STATUSES.byKey.Resolved) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_cmt_res_${mappedId}`, `${comment.targetType}:${mappedTargetId}`, ctx.nowIso, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "update",
          entityId: mappedId,
          patch: { status: COMMENT_STATUSES.byKey.Resolved },
        }),
      );
    }
  }

  await pushTierEnvelopes("entity_comment", envelopes, ctx.input.remoteClient, ctx.state);
  advance("entity_comment");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushEntityLinkTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];

  for (const link of ctx.localBundle.entityLinks) {
    const mappedId = asLinkId(mapId(link.id));
    recordExpectedTargetEntity(ctx.state, "entity_link", mappedId);
    const mappedSrcId = mapId(link.srcId);
    const mappedDstId = link.dstId ? mapId(link.dstId) : null;
    const remappedAnchor = link.anchor ? remapAnchorNodeId(link.anchor, ctx.state.idMap) : null;
    const linkInput: CreateEntityLinkInput = {
      srcType: link.srcType,
      srcId: mappedSrcId,
      dstType: link.dstType,
      ...(mappedDstId !== null ? { dstId: mappedDstId } : {}),
      ...(link.dstUnresolvedKey !== null ? { dstUnresolvedKey: link.dstUnresolvedKey } : {}),
      relationKind: link.relationKind,
      ...(remappedAnchor !== null && remappedAnchor !== undefined ? { anchor: remappedAnchor } : {}),
    };
    const mutId = `mig_lnk_create_${mappedId}`;
    primaryMutationIds.push(mutId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `${link.srcType}:${mappedSrcId}`, ctx.nowIso, {
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: mappedId,
        input: linkInput,
      }),
    );
    if (link.reanchorStatus !== ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored) {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_lnk_upd_${mappedId}`, `${link.srcType}:${mappedSrcId}`, ctx.nowIso, {
          op: "relation.mutate",
          relation: "entity_link",
          action: "update",
          entityId: mappedId,
          patch: { reanchorStatus: link.reanchorStatus },
        }),
      );
    }
  }

  await pushTierEnvelopes("entity_link", envelopes, ctx.input.remoteClient, ctx.state);
  advance("entity_link");
  return countConfirmed(ctx, primaryMutationIds);
}

export async function pushObjectBlobTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = createIdMapper(ctx.state.idMap);
  const activeBindings = ctx.localBundle.objectBlobs.filter((ob) => ob.deletedAt === null);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];
  const localIdByMutationId = new Map<string, string>();
  const sentIdByMutationId = new Map<string, string>();

  for (const ob of activeBindings) {
    const mappedId = asEntityAttachmentId(mapId(ob.id));
    recordExpectedTargetEntity(ctx.state, "object_blob", mappedId);
    const mutId = `mig_blob_${mappedId}`;
    primaryMutationIds.push(mutId);
    localIdByMutationId.set(mutId, ob.id);
    sentIdByMutationId.set(mutId, mappedId);
    const mappedTargetId = mapId(ob.objectId);
    const mappedSourceRefId = ob.sourceRefId ? mapId(ob.sourceRefId) : undefined;
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `${ob.objectType}:${mappedTargetId}`, ctx.nowIso, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: mappedId,
        blobId: asAttachmentId(mapId(ob.blobId)),
        targetType: ob.objectType,
        targetId: mappedTargetId,
        role: ob.role,
        source: ob.source,
        ...(mappedSourceRefId ? { sourceRefId: mappedSourceRefId } : {}),
      }),
    );
  }

  await pushTierEnvelopes("object_blob", envelopes, ctx.input.remoteClient, ctx.state, (env, res) => {
    if (res.canonicalEntityId) {
      const sentId = sentIdByMutationId.get(env.mutationId);
      const localId = localIdByMutationId.get(env.mutationId);
      if (sentId && res.canonicalEntityId !== sentId) {
        replaceExpectedTargetEntity(ctx.state, "object_blob", sentId, res.canonicalEntityId);
      }
      if (localId) {
        ctx.state.idMap.set(localId, res.canonicalEntityId);
      }
    }
  });
  advance("object_blob");
  return countConfirmed(ctx, primaryMutationIds);
}
