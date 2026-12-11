import {
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
} from "@inkade/core";
import type {
  CreateDocumentHighlightInput,
  CreateSavedViewInput,
  OutlineNode,
  SyncMutationEnvelope,
} from "@inkade/core";
import type { DocumentPayloadPlan } from "./attachments.ts";
import { rewriteAttachmentUrlsInText } from "./attachments.ts";
import { mapSavedViewFilter, topologicallySortOutlineNodes } from "./remap.ts";
import { groupConsecutiveNodesByDoc, toOutlineBatchCreateOp } from "./outline.ts";
import { makeEnvelope, resolveRemotePrincipalKey } from "./state.ts";
import { pushTierEnvelopes } from "./push.ts";
import type { MigrationContext } from "./types.ts";

export interface DetailTierResult {
  readonly outlineNodes: number;
  readonly highlights: number;
  readonly highlightComments: number;
  readonly savedViews: number;
  readonly workspaceTags: number;
  readonly preferences: number;
}

type AdvanceProgress = (label: string) => void;

export async function pushDetailEntityTiers(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<DetailTierResult> {
  const outlineNodes = await pushOutlineTier(ctx, docPlan, advance);
  const highlights = await pushHighlightTier(ctx, docPlan, advance);
  const highlightComments = await pushCommentTier(ctx, docPlan, advance);
  const savedViews = await pushSavedViewTier(ctx, advance);
  const workspaceTags = await pushWorkspaceTagTier(ctx, advance);
  const preferences = await pushPreferencesTier(ctx, advance);
  return {
    outlineNodes,
    highlights,
    highlightComments,
    savedViews,
    workspaceTags,
    preferences,
  };
}

async function pushOutlineTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<number> {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const activeNodes = ctx.localBundle.outlineNodes.filter(
    (node) => node.deletedAt === null && docPlan.activeLocalDocIdSet.has(node.documentId),
  );
  const activeNodeIdSet = new Set<string>(activeNodes.map((n) => n.id));
  const sortedNodes = topologicallySortOutlineNodes(activeNodes);
  const remappedNodes: OutlineNode[] = sortedNodes.map((node) => ({
    ...node,
    documentId: asDocumentId(mapId(node.documentId)),
  }));
  const nodeBatches = groupConsecutiveNodesByDoc(remappedNodes);

  const envelopes = nodeBatches.map((group, batchIdx) => {
    const operations = group.nodes.map((node) => {
      const mappedNodeId = asOutlineNodeId(mapId(node.id));
      const mappedParentId =
        node.parentNodeId && activeNodeIdSet.has(node.parentNodeId)
          ? asOutlineNodeId(mapId(node.parentNodeId))
          : null;
      const mappedMirrorId =
        node.mirrorOfNodeId && activeNodeIdSet.has(node.mirrorOfNodeId)
          ? asOutlineNodeId(mapId(node.mirrorOfNodeId))
          : null;
      return toOutlineBatchCreateOp(
        node,
        mappedNodeId,
        mappedParentId,
        mappedMirrorId,
        ctx.state.idMap,
      );
    });
    const firstNodeId = operations[0]?.op === "create" ? operations[0].id : undefined;
    return makeEnvelope(
      ctx.state,
      `mig_outline_${group.documentId}_${firstNodeId ?? batchIdx}`,
      `doc:${group.documentId}`,
      ctx.nowIso,
      { kind: "outline.batch", entityId: group.documentId, operations },
    );
  });

  await pushTierEnvelopes("outline_node", envelopes, ctx.input.remoteClient, ctx.state);
  advance("outline_node");
  return activeNodes.length;
}

async function pushHighlightTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<number> {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const activeHighlights = ctx.localBundle.highlights.filter((h) =>
    docPlan.activeLocalDocIdSet.has(h.documentId),
  );
  const envelopes: SyncMutationEnvelope[] = [];

  for (const hl of activeHighlights) {
    const mappedHlId = asHighlightId(mapId(hl.id));
    const mappedDocId = asDocumentId(mapId(hl.documentId));
    const hlInput: CreateDocumentHighlightInput = {
      anchorKind: hl.anchorKind ?? "quote",
      quote: hl.quote,
      prefixContext: hl.prefixContext,
      suffixContext: hl.suffixContext,
      color: hl.color,
      noteMarkdown: rewriteAttachmentUrlsInText(hl.noteMarkdown, ctx.state.idMap),
    };
    envelopes.push(
      makeEnvelope(ctx.state, `mig_hl_${mappedHlId}`, `doc:${mappedDocId}`, ctx.nowIso, {
        kind: "highlight.create",
        entityId: mappedHlId,
        documentId: mappedDocId,
        baseDocVersion: docPlan.docVersionByMappedDocId.get(mappedDocId) ?? 1,
        input: hlInput,
      }),
    );
    if (hl.status === "resolved") {
      envelopes.push(
        makeEnvelope(ctx.state, `mig_hl_res_${mappedHlId}`, `doc:${mappedDocId}`, ctx.nowIso, {
          kind: "highlight.patch",
          entityId: mappedHlId,
          documentId: mappedDocId,
          patch: {
            status: "resolved",
            ...(hl.resolvedAt !== null ? { resolvedAt: hl.resolvedAt } : {}),
            ...(hl.resolvedByType !== null ? { resolvedByType: hl.resolvedByType } : {}),
          },
        }),
      );
    }
  }

  await pushTierEnvelopes("document_highlight", envelopes, ctx.input.remoteClient, ctx.state);
  advance("document_highlight");
  return activeHighlights.length;
}

async function pushCommentTier(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  advance: AdvanceProgress,
): Promise<number> {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const activeHighlightIdSet = new Set<string>(
    ctx.localBundle.highlights
      .filter((h) => docPlan.activeLocalDocIdSet.has(h.documentId))
      .map((h) => h.id),
  );
  const activeComments = ctx.localBundle.highlightComments.filter(
    (c) => docPlan.activeLocalDocIdSet.has(c.documentId) && activeHighlightIdSet.has(c.highlightId),
  );

  const envelopes = activeComments.map((comment) => {
    const mappedCommentId = asHighlightCommentId(mapId(comment.id));
    const mappedHlId = asHighlightId(mapId(comment.highlightId));
    const mappedDocId = asDocumentId(mapId(comment.documentId));
    return makeEnvelope(
      ctx.state,
      `mig_cmt_${mappedCommentId}`,
      `doc:${mappedDocId}`,
      ctx.nowIso,
      {
        kind: "highlight_comment.create",
        entityId: mappedCommentId,
        highlightId: mappedHlId,
        documentId: mappedDocId,
        bodyMarkdown: rewriteAttachmentUrlsInText(comment.bodyMarkdown, ctx.state.idMap),
      },
    );
  });

  const migrated = await pushTierEnvelopes(
    "highlight_comment",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("highlight_comment");
  return migrated;
}

async function pushSavedViewTier(
  ctx: MigrationContext,
  advance: AdvanceProgress,
): Promise<number> {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const envelopes = ctx.localBundle.savedViews.map((view) => {
    const mappedViewId = asSavedViewId(mapId(view.id));
    const viewInput: CreateSavedViewInput = {
      name: view.name,
      ...(view.icon !== undefined ? { icon: view.icon } : {}),
      ...(view.color !== undefined ? { color: view.color } : {}),
      filter: mapSavedViewFilter(view.filter, ctx.state.idMap),
      displayMode: view.displayMode,
      groupByField: view.groupByField,
      visibleColumns: view.visibleColumns ? [...view.visibleColumns] : null,
      columnWidths: view.columnWidths ? { ...view.columnWidths } : null,
      sortRules: view.sortRules ? [...view.sortRules] : null,
      sortOrder: view.sortOrder,
    };
    return makeEnvelope(
      ctx.state,
      `mig_view_${mappedViewId}`,
      `view:${mappedViewId}`,
      ctx.nowIso,
      { kind: "saved_view.upsert", entityId: mappedViewId, input: viewInput },
    );
  });

  const migrated = await pushTierEnvelopes(
    "saved_view",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("saved_view");
  return migrated;
}

async function pushWorkspaceTagTier(
  ctx: MigrationContext,
  advance: AdvanceProgress,
): Promise<number> {
  const envelopes = ctx.localBundle.workspaceTags.map((tag) =>
    makeEnvelope(ctx.state, `mig_tag_${tag.tagKey}`, `tag:${tag.tagKey}`, ctx.nowIso, {
      kind: "tag.upsert_meta",
      entityId: tag.tagKey,
      input: {
        displayName: tag.displayName,
        color: tag.color,
        icon: tag.icon,
        description: tag.description,
      },
    }),
  );

  const migrated = await pushTierEnvelopes(
    "workspace_tag",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("workspace_tag");
  return migrated;
}

async function pushPreferencesTier(
  ctx: MigrationContext,
  advance: AdvanceProgress,
): Promise<number> {
  if (ctx.localBundle.preferences.length === 0) {
    advance("preferences");
    return 0;
  }
  const latestPref = [...ctx.localBundle.preferences].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )[0];
  if (!latestPref) {
    advance("preferences");
    return 0;
  }
  const targetPrincipalKey = await resolveRemotePrincipalKey(
    ctx.input.remoteClient,
    latestPref.principalKey,
  );
  const envelopes = [
    makeEnvelope(
      ctx.state,
      `mig_pref_${targetPrincipalKey}`,
      `pref:${targetPrincipalKey}`,
      ctx.nowIso,
      { kind: "preferences.patch", entityId: targetPrincipalKey, patch: latestPref.preferences },
    ),
  ];
  const migrated = await pushTierEnvelopes(
    "preferences",
    envelopes,
    ctx.input.remoteClient,
    ctx.state,
  );
  advance("preferences");
  return migrated;
}
