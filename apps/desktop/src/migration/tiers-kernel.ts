import {
  asAttachmentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asSpaceId,
  type CreateEntityCommentInput,
  type CreateEntityLinkInput,
  type EntityCommentRecord,
  type SyncMutationEnvelope,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";
import { pushTierEnvelopes } from "./push.ts";
import { topologicallySortEntityComments } from "./remap.ts";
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
          kind: "tag.attach",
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
): CreateEntityCommentInput {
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
    authorType: comment.authorType,
    ...(comment.authorName ? { authorName: comment.authorName } : {}),
  };
}

export async function pushEntityCommentTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
        kind: "entity_comment.create",
        entityId: mappedId,
        targetType: comment.targetType,
        targetId: mappedTargetId,
        spaceId: mappedSpaceId,
        input: buildCommentCreateInput(comment, mapId, ctx.state.idMap),
      }),
    );
    if (comment.status === "resolved") {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_cmt_res_${mappedId}`, `${comment.targetType}:${mappedTargetId}`, ctx.nowIso, {
          kind: "entity_comment.update",
          entityId: mappedId,
          patch: { status: "resolved" },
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
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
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
        kind: "entity_link.create",
        entityId: mappedId,
        input: linkInput,
      }),
    );
    if (link.reanchorStatus !== "anchored") {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_lnk_upd_${mappedId}`, `${link.srcType}:${mappedSrcId}`, ctx.nowIso, {
          kind: "entity_link.update",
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

export async function pushEntityAttachmentTier(
  ctx: MigrationContext,
  advance: AdvanceTierProgress,
): Promise<number> {
  const mapId = (raw: string): string => ctx.state.idMap.get(raw) ?? raw;
  const activeBindings = ctx.localBundle.entityAttachments.filter((ea) => ea.deletedAt === null);
  const envelopes: SyncMutationEnvelope[] = [];
  const primaryMutationIds: string[] = [];
  const localIdByMutationId = new Map<string, string>();
  const sentIdByMutationId = new Map<string, string>();

  for (const ea of activeBindings) {
    const mappedId = asEntityAttachmentId(mapId(ea.id));
    recordExpectedTargetEntity(ctx.state, "entity_attachment", mappedId);
    const mutId = `mig_eat_${mappedId}`;
    primaryMutationIds.push(mutId);
    localIdByMutationId.set(mutId, ea.id);
    sentIdByMutationId.set(mutId, mappedId);
    envelopes.push(
      makeEnvelope(ctx.state, mutId, `${ea.entityType}:${mapId(ea.entityId)}`, ctx.nowIso, {
        kind: "attachment.bind_entity",
        entityId: mappedId,
        attachmentId: asAttachmentId(mapId(ea.attachmentId)),
        targetType: ea.entityType,
        targetId: mapId(ea.entityId),
        role: ea.role,
      }),
    );
  }

  await pushTierEnvelopes("entity_attachment", envelopes, ctx.input.remoteClient, ctx.state, (env, res) => {
    if (res.canonicalEntityId) {
      const sentId = sentIdByMutationId.get(env.mutationId);
      const localId = localIdByMutationId.get(env.mutationId);
      if (sentId && res.canonicalEntityId !== sentId) {
        replaceExpectedTargetEntity(ctx.state, "entity_attachment", sentId, res.canonicalEntityId);
      }
      if (localId) {
        ctx.state.idMap.set(localId, res.canonicalEntityId);
      }
    }
  });
  advance("entity_attachment");
  return countConfirmed(ctx, primaryMutationIds);
}
