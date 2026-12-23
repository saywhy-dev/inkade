import { asOutlineNodeId } from "@inkade/core/pure";
import type {
  BatchOutlineNodesResult,
  DocumentId,
  HumanAgentActorType,
  OutlineNode,
  OutlineNodeId,
  ThreadBindingId,
} from "@inkade/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { longestIncreasingSubsequenceIds } from "../outline-diff-ops.ts";
import { createOutlineItemNode, getOutlineItemAttrs } from "../outline-schema.ts";
import {
  findEnclosingOutlineItem,
  findItemPosByNodeId,
  findNoteInItem,
  getChildOutlineItems,
  getParaBoundsInItem,
} from "./pm-helpers.ts";

export interface PmItemSnapshot {
  readonly nodeId: string | null;
  readonly parentId: string | null;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: HumanAgentActorType;
  readonly sourceBindingId: ThreadBindingId | null;
  readonly mirrorOfNodeId: OutlineNodeId | null;
  readonly rolledOverToDocId: DocumentId | null;
  readonly childIds: readonly (string | null)[];
}

export function areNodesFieldEquivalent(a: OutlineNode, b: OutlineNode): boolean {
  return (
    a.contentMarkdown === b.contentMarkdown &&
    (a.noteMarkdown ?? "") === (b.noteMarkdown ?? "") &&
    a.checked === b.checked &&
    a.collapsed === b.collapsed &&
    a.authorType === b.authorType &&
    a.sourceBindingId === b.sourceBindingId &&
    (a.mirrorOfNodeId ?? null) === (b.mirrorOfNodeId ?? null) &&
    (a.rolledOverToDocId ?? null) === (b.rolledOverToDocId ?? null)
  );
}

function areNodesStructurallyEquivalent(a: OutlineNode, b: OutlineNode): boolean {
  return (
    areNodesFieldEquivalent(a, b) &&
    a.parentNodeId === b.parentNodeId &&
    a.orderKey === b.orderKey &&
    a.deletedAt === b.deletedAt
  );
}

export function findSiblingInsertPosInContainer(
  container: PMNode,
  containerPos: number,
  isRoot: boolean,
  targetId: OutlineNodeId,
  serverSiblings: readonly OutlineNode[],
): number {
  const serverRank = new Map<string, number>();
  serverSiblings.forEach((n, idx) => serverRank.set(n.id, idx));
  const targetRank = serverRank.get(targetId) ?? Number.MAX_SAFE_INTEGER;

  let offset = isRoot ? 0 : containerPos + 1;
  for (let i = 0; i < container.childCount; i++) {
    const child = container.child(i);
    if (child.type.name === "outlineItem") {
      const childId = getOutlineItemAttrs(child.attrs).nodeId;
      const childRank = childId ? serverRank.get(childId) : undefined;
      if (childRank !== undefined && childRank > targetRank) {
        return offset;
      }
    }
    offset += child.nodeSize;
  }
  return offset;
}

export function buildSinglePMItemFromNode(node: OutlineNode, schema: Schema): PMNode {
  const paraType = schema.nodes["outlineParagraph"]!;
  const noteType = schema.nodes["outlineNote"]!;

  const children: PMNode[] = [
    paraType.create(
      null,
      node.contentMarkdown.length > 0 ? [schema.text(node.contentMarkdown)] : [],
    ),
  ];
  if (node.noteMarkdown && node.noteMarkdown.length > 0) {
    children.push(noteType.create(null, [schema.text(node.noteMarkdown)]));
  }
  return createOutlineItemNode(
    {
      nodeId: node.id,
      checked: node.checked,
      collapsed: node.collapsed,
      authorType: node.authorType,
      sourceBindingId: node.sourceBindingId,
      mirrorOfNodeId: node.mirrorOfNodeId ?? null,
      rolledOverToDocId: node.rolledOverToDocId ?? null,
    },
    children,
    schema,
  );
}

function resolveCaretPosInDoc(
  doc: PMNode,
  nodeId: string,
  preferNote: boolean,
  offset: number,
): number | null {
  const itemPos = findItemPosByNodeId(doc, nodeId);
  if (itemPos === null) return null;
  const item = doc.nodeAt(itemPos);
  if (!item || item.type.name !== "outlineItem") return null;

  if (preferNote) {
    const noteInfo = findNoteInItem(item, itemPos);
    if (noteInfo) {
      const clamped = Math.min(Math.max(0, offset), noteInfo.node.content.size);
      return noteInfo.pos + 1 + clamped;
    }
  }

  const bounds = getParaBoundsInItem(item, itemPos);
  return bounds.from + Math.min(Math.max(0, offset), bounds.to - bounds.from);
}

export function mergeBatchResultWithExternalNodes(
  currentSynced: readonly OutlineNode[],
  startNodes: readonly OutlineNode[],
  result: BatchOutlineNodesResult,
): OutlineNode[] {
  const startById = new Map<OutlineNodeId, OutlineNode>(startNodes.map((n) => [n.id, n]));
  const currentById = new Map<OutlineNodeId, OutlineNode>(currentSynced.map((n) => [n.id, n]));
  const deletedByBatch = new Set<OutlineNodeId>(result.deletedIds);
  const mutatedByBatch = new Map<OutlineNodeId, OutlineNode>();
  for (const n of result.created) mutatedByBatch.set(n.id, n);
  for (const n of result.updated) mutatedByBatch.set(n.id, n);
  for (const n of result.moved) mutatedByBatch.set(n.id, n);

  const merged = new Map<OutlineNodeId, OutlineNode>();
  for (const n of result.nodes) merged.set(n.id, n);

  for (const n of currentSynced) {
    if (deletedByBatch.has(n.id)) continue;
    const batchNode = mutatedByBatch.get(n.id);
    if (batchNode) {
      merged.set(n.id, batchNode);
      continue;
    }
    const startNode = startById.get(n.id);
    const inResult = merged.get(n.id);
    const changedBySse =
      !startNode || !areNodesStructurallyEquivalent(n, startNode) || n.updatedAt !== startNode.updatedAt;
    if (changedBySse && (!inResult || (startNode && areNodesStructurallyEquivalent(inResult, startNode)))) {
      merged.set(n.id, n);
    }
  }

  for (const [id, startNode] of startById.entries()) {
    if (!currentById.has(id) && !mutatedByBatch.has(id) && !deletedByBatch.has(id)) {
      const inResult = merged.get(id);
      if (inResult && areNodesStructurallyEquivalent(inResult, startNode)) {
        merged.delete(id);
      }
    }
  }

  return [...merged.values()];
}

export function snapshotPmOutlineDoc(
  doc: PMNode,
  scopedRootId: OutlineNodeId | null,
  activeBaseCount: number,
  baseById: ReadonlyMap<OutlineNodeId, OutlineNode>,
) {
  const pmById = new Map<string, PmItemSnapshot>();
  const pmChildrenByParent = new Map<string | null, (string | null)[]>();

  function walk(container: PMNode, parentId: string | null): (string | null)[] {
    const childIds: (string | null)[] = [];
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
      if (child.type.name !== "outlineItem") continue;
      const attrs = getOutlineItemAttrs(child.attrs);
      let contentMarkdown = "";
      let noteMarkdown = "";
      for (let j = 0; j < child.childCount; j++) {
        const grand = child.child(j);
        if (grand.type.name === "outlineParagraph") contentMarkdown = grand.textContent;
        else if (grand.type.name === "outlineNote") noteMarkdown = grand.textContent;
      }
      const nestedChildIds = walk(child, attrs.nodeId);
      childIds.push(attrs.nodeId);
      if (attrs.nodeId) {
        pmById.set(attrs.nodeId, {
          nodeId: attrs.nodeId,
          parentId,
          contentMarkdown,
          noteMarkdown,
          checked: attrs.checked,
          collapsed: attrs.collapsed,
          authorType: attrs.authorType,
          sourceBindingId: attrs.sourceBindingId,
          mirrorOfNodeId: attrs.mirrorOfNodeId,
          rolledOverToDocId: attrs.rolledOverToDocId,
          childIds: nestedChildIds,
        });
      }
    }
    pmChildrenByParent.set(parentId, childIds);
    return childIds;
  }

  walk(doc, scopedRootId);

  let emptyPlaceholderId: string | null = null;
  let isEmptySinglePlaceholder = false;
  if (doc.childCount === 1) {
    const onlyItem = doc.child(0);
    if (onlyItem.type.name === "outlineItem") {
      const attrs = getOutlineItemAttrs(onlyItem.attrs);
      const isKnownBase = attrs.nodeId ? baseById.has(asOutlineNodeId(attrs.nodeId)) : false;
      if (
        (activeBaseCount === 0 || !isKnownBase) &&
        onlyItem.child(0).textContent === "" &&
        !findNoteInItem(onlyItem, 0) &&
        attrs.checked === null &&
        getChildOutlineItems(onlyItem).length === 0
      ) {
        isEmptySinglePlaceholder = true;
        emptyPlaceholderId = attrs.nodeId;
      }
    }
  }

  return { pmById, pmChildrenByParent, emptyPlaceholderId, isEmptySinglePlaceholder };
}

export function computeLocallyReorderedIds(
  baseChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
  pmChildrenByParent: ReadonlyMap<string | null, readonly (string | null)[]>,
): Set<string> {
  const locallyReorderedIds = new Set<string>();
  for (const [parentId, baseSibs] of baseChildrenMap.entries()) {
    const baseRank = new Map<OutlineNodeId, number>();
    baseSibs.forEach((s, idx) => baseRank.set(s.id, idx));
    const pmSibs = (pmChildrenByParent.get(parentId) ?? [])
      .filter((cid): cid is string => typeof cid === "string" && cid.length > 0)
      .map((cid) => asOutlineNodeId(cid))
      .filter((cid) => baseRank.has(cid));
    const anchors = longestIncreasingSubsequenceIds(pmSibs, baseRank);
    for (const cid of pmSibs) {
      if (!anchors.has(cid)) locallyReorderedIds.add(cid);
    }
  }
  return locallyReorderedIds;
}

export function captureSelectionAnchor(doc: PMNode, sel: { readonly $anchor: Parameters<typeof findEnclosingOutlineItem>[0]; readonly $head: Parameters<typeof findEnclosingOutlineItem>[0]; readonly anchor: number; readonly empty: boolean }) {
  const anchorInfo = findEnclosingOutlineItem(sel.$anchor);
  const headInfo = findEnclosingOutlineItem(sel.$head);
  return {
    anchor: sel.anchor,
    empty: sel.empty,
    anchorNodeId: anchorInfo ? getOutlineItemAttrs(anchorInfo.item.attrs).nodeId : null,
    anchorIsNote: anchorInfo ? anchorInfo.isNote : false,
    anchorOffset: anchorInfo ? sel.$anchor.parentOffset : 0,
    anchorItemPos: anchorInfo ? anchorInfo.itemPos : -1,
    headNodeId: headInfo ? getOutlineItemAttrs(headInfo.item.attrs).nodeId : null,
    headIsNote: headInfo ? headInfo.isNote : false,
    headOffset: headInfo ? sel.$head.parentOffset : 0,
  };
}

export type CapturedSelectionAnchor = ReturnType<typeof captureSelectionAnchor>;

export function restoreHumanCaretSelection(
  tr: Transaction,
  captured: ReturnType<typeof captureSelectionAnchor>,
  isComposing: boolean,
): void {
  if (captured.anchorNodeId) {
    const newAnchorItemPos = findItemPosByNodeId(tr.doc, captured.anchorNodeId);
    if (isComposing && newAnchorItemPos === captured.anchorItemPos) {
      return;
    }
    const resolvedAnchor = resolveCaretPosInDoc(
      tr.doc,
      captured.anchorNodeId,
      captured.anchorIsNote,
      captured.anchorOffset,
    );
    if (resolvedAnchor !== null) {
      const resolvedHead = captured.empty
        ? resolvedAnchor
        : captured.headNodeId
          ? (resolveCaretPosInDoc(
              tr.doc,
              captured.headNodeId,
              captured.headIsNote,
              captured.headOffset,
            ) ?? resolvedAnchor)
          : resolvedAnchor;
      tr.setSelection(TextSelection.create(tr.doc, resolvedAnchor, resolvedHead));
      return;
    }
  }
  const mappedAnchor = Math.max(0, Math.min(tr.doc.content.size, tr.mapping.map(captured.anchor, -1)));
  tr.setSelection(TextSelection.near(tr.doc.resolve(mappedAnchor)));
}
