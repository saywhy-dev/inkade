import { asOutlineNodeId, CORE_ENTITY_TYPES, getOutlineBreadcrumbs } from "@inkade/core/pure";
import type { AdeThreadBinding, OutlineNode, OutlineNodeId } from "@inkade/core";
import { useMemo } from "react";
import { computeMentionDateCandidates } from "../../article/markdown-utils.ts";
import { buildDocsByKeyIndex } from "../../reader/article-reader/reader-utils.ts";
import { OUTLINE_INLINE_TAG_REGEX } from "../outline-diff-ops.ts";
import { computePreviewDeferDate } from "./pm-helpers.ts";
import type { ProseMirrorWorkspaceDocSummary, OutlineLatestState, ProseMirrorOutlineEditorProps } from "./types.ts";

export interface BuildOutlineLatestStateParams {
  readonly props: ProseMirrorOutlineEditorProps;
  readonly indexes: {
    readonly activeNodes: OutlineLatestState["activeNodes"];
    readonly activeById: OutlineLatestState["activeById"];
    readonly bindingsByNode: OutlineLatestState["bindingsByNode"];
    readonly bindingsCountByNode: OutlineLatestState["bindingsCountByNode"];
  };
  readonly focusRootId: OutlineNodeId | null;
  readonly onOpenMirrorPull: OutlineLatestState["onOpenMirrorPull"];
  readonly setFocusRootId: OutlineLatestState["setFocusRootId"];
  readonly emptyLineHint: string;
}

export function buildOutlineLatestState(params: BuildOutlineLatestStateParams): OutlineLatestState {
  const { props, indexes, focusRootId, onOpenMirrorPull, setFocusRootId, emptyLineHint } = params;
  return {
    documentId: props.documentId,
    nodes: props.nodes,
    activeNodes: indexes.activeNodes,
    activeById: indexes.activeById,
    bindingsByNode: indexes.bindingsByNode,
    bindingsCountByNode: indexes.bindingsCountByNode,
    focusRootId,
    readOnly: props.readOnly ?? false,
    viewMode: props.viewMode ?? "outline",
    highlightedNodeId: props.highlightedNodeId,
    onBatchMutate: props.onBatchMutate,
    onDeferNode: props.onDeferNode,
    onDispatchToAde: props.onDispatchToAde,
    onPromoteToArticle: props.onPromoteToArticle,
    onOpenDocument: props.onOpenDocument,
    onClickTag: props.onClickTag,
    onOpenPdfCitation: props.onOpenPdfCitation,
    onOpenBlockDeepLink: props.onOpenBlockDeepLink,
    onOpenMirroredSource: props.onOpenMirroredSource,
    onOpenMirrorPull,
    setFocusRootId,
    emptyLineHint,
  };
}

export function resolveDeferPreviewDates(deferBaseDate?: string): {
  readonly tomorrowPreviewDate: string;
  readonly nextMondayPreviewDate: string;
} {
  if (deferBaseDate && /^\d{4}-\d{2}-\d{2}$/.test(deferBaseDate)) {
    return {
      tomorrowPreviewDate: computePreviewDeferDate(deferBaseDate, "tomorrow"),
      nextMondayPreviewDate: computePreviewDeferDate(deferBaseDate, "next_monday"),
    };
  }
  const candidates = computeMentionDateCandidates();
  const tomorrow = candidates.find((c) => c.id === "date-tomorrow")?.isoDate ?? "";
  const nextMonday = candidates.find((c) => c.id === "date-next-monday")?.isoDate ?? "";
  return {
    tomorrowPreviewDate: tomorrow,
    nextMondayPreviewDate: nextMonday,
  };
}

export function getCollapsedNodeIds(activeNodes: readonly OutlineNode[]): OutlineNodeId[] {
  return activeNodes.filter((n) => n.collapsed).map((n) => n.id);
}

export function getCollapsibleParentIds(activeNodes: readonly OutlineNode[]): OutlineNodeId[] {
  const parentIds = new Set<OutlineNodeId>();
  for (const n of activeNodes) {
    if (n.parentNodeId) parentIds.add(n.parentNodeId);
  }
  return [...parentIds];
}

export function useOutlineWorkspaceIndexes(params: {
  readonly nodes: readonly OutlineNode[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly workspaceDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly workspaceTags: readonly string[];
  readonly focusRootId: OutlineNodeId | null;
  readonly resolvedRootTitle: string;
  readonly untitledLabel: string;
}) {
  const {
    nodes,
    bindings,
    workspaceDocs,
    workspaceTags,
    focusRootId,
    resolvedRootTitle,
    untitledLabel,
  } = params;

  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);

  const activeById = useMemo(
    () => new Map<OutlineNodeId, OutlineNode>(activeNodes.map((n) => [n.id, n])),
    [activeNodes],
  );

  const bindingsByNode = useMemo(() => {
    const map = new Map<OutlineNodeId, AdeThreadBinding[]>();
    for (const b of bindings) {
      if (b.target.entityType !== CORE_ENTITY_TYPES.byKey.OutlineNode) continue;
      const nodeId = asOutlineNodeId(b.target.entityId);
      const list = map.get(nodeId);
      if (list) list.push(b);
      else map.set(nodeId, [b]);
    }
    return map;
  }, [bindings]);

  const bindingsCountByNode = useMemo(() => {
    const map = new Map<OutlineNodeId, number>();
    for (const [nodeId, list] of bindingsByNode.entries()) {
      map.set(nodeId, list.length);
    }
    return map;
  }, [bindingsByNode]);

  const docsByKey = useMemo(() => buildDocsByKeyIndex(workspaceDocs), [workspaceDocs]);

  const allKnownTags = useMemo(() => {
    const set = new Set<string>(workspaceTags);
    for (const n of activeNodes) {
      for (const m of n.contentMarkdown.matchAll(OUTLINE_INLINE_TAG_REGEX)) {
        if (m[2]) set.add(m[2]);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [activeNodes, workspaceTags]);

  const breadcrumbs = useMemo(
    () => getOutlineBreadcrumbs(activeNodes, focusRootId, resolvedRootTitle, untitledLabel),
    [activeNodes, focusRootId, resolvedRootTitle, untitledLabel],
  );

  return {
    activeNodes,
    activeById,
    bindingsByNode,
    bindingsCountByNode,
    docsByKey,
    allKnownTags,
    breadcrumbs,
  };
}
