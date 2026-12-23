import {
  buildOutlineChildrenMap,
  collectSubtreeIds,
  compareOrderKeys,
  createOrderKeysBetween,
} from "@inkade/core/pure";
import type {
  DocumentId,
  HumanAgentActorType,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
  ParsedMarkdownOutlineEntry,
  ThreadBindingId,
} from "@inkade/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { createOutlineItemNode, getOutlineItemAttrs, outlineSchema } from "./outline-schema.ts";

function buildPMTextChildren(schema: Schema, text: string): PMNode[] {
  return text.length > 0 ? [schema.text(text)] : [];
}

/**
 * Converts Inkade `OutlineNode[]` into a ProseMirror `outlineDoc` node,
 * preserving stable `nodeId` attributes and hierarchical tree structure.
 */
export function outlineToProseMirrorDoc(
  nodes: readonly OutlineNode[],
  focusRootId: OutlineNodeId | null = null,
  schema: Schema = outlineSchema,
): PMNode {
  const activeById = new Map(
    nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
  );
  const startParentId =
    focusRootId !== null && activeById.has(focusRootId) ? focusRootId : null;
  const childrenMap = buildOutlineChildrenMap(nodes);
  const visited = new Set<OutlineNodeId>();

  const itemType = schema.nodes["outlineItem"];
  const paraType = schema.nodes["outlineParagraph"];
  const noteType = schema.nodes["outlineNote"];
  const docType = schema.nodes["outlineDoc"];
  if (!itemType || !paraType || !noteType || !docType) {
    throw new Error("Invalid outline schema: missing required node types");
  }
  const paraNodeType = paraType;
  const noteNodeType = noteType;

  function buildItem(node: OutlineNode): PMNode | null {
    if (visited.has(node.id)) return null;
    visited.add(node.id);

    const children: PMNode[] = [
      paraNodeType.create(null, buildPMTextChildren(schema, node.contentMarkdown)),
    ];

    if (node.noteMarkdown && node.noteMarkdown.length > 0) {
      children.push(noteNodeType.create(null, buildPMTextChildren(schema, node.noteMarkdown)));
    }

    for (const child of childrenMap.get(node.id) ?? []) {
      const childPm = buildItem(child);
      if (childPm) children.push(childPm);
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

  const rootItems: PMNode[] = [];
  for (const rootNode of childrenMap.get(startParentId) ?? []) {
    const built = buildItem(rootNode);
    if (built) rootItems.push(built);
  }

  if (rootItems.length === 0) {
    rootItems.push(
      createOutlineItemNode({ nodeId: createClientTempNodeId() }, [paraType.create()], schema),
    );
  }

  return docType.create(null, rootItems);
}

interface ExtractedPMItem {
  readonly refId: string;
  readonly persistedId: OutlineNodeId | null;
  readonly parentRefId: string | null;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: HumanAgentActorType;
  readonly sourceBindingId: ThreadBindingId | null;
  readonly mirrorOfNodeId: OutlineNodeId | null;
  readonly rolledOverToDocId: DocumentId | null;
}

export function longestIncreasingSubsequenceIds(
  orderedIds: readonly OutlineNodeId[],
  rankById: ReadonlyMap<OutlineNodeId, number>,
): Set<OutlineNodeId> {
  if (orderedIds.length === 0) return new Set();
  const tails: number[] = [];
  const tailIndices: number[] = [];
  const prevIndex = new Array<number>(orderedIds.length).fill(-1);

  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i];
    if (id === undefined) continue;
    const rank = rankById.get(id);
    if (rank === undefined) continue;

    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tails[mid] ?? 0) < rank) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = rank;
    tailIndices[lo] = i;
    prevIndex[i] = lo > 0 ? (tailIndices[lo - 1] ?? -1) : -1;
  }

  const keep = new Set<OutlineNodeId>();
  let cur = tailIndices[tails.length - 1] ?? -1;
  while (cur >= 0) {
    const id = orderedIds[cur];
    if (id) keep.add(id);
    cur = prevIndex[cur] ?? -1;
  }
  return keep;
}

function extractPMOutlineItems(
  nextDoc: PMNode,
  scopedRootId: OutlineNodeId | null,
  prevByRawId: ReadonlyMap<string, OutlineNode>,
): {
  readonly extracted: readonly ExtractedPMItem[];
  readonly usedPersistedIds: ReadonlySet<OutlineNodeId>;
} {
  const extracted: ExtractedPMItem[] = [];
  const usedPersistedIds = new Set<OutlineNodeId>();
  const usedTempIds = new Set<string>();
  let tempCounter = 0;

  function allocateTempId(preferred: string | null): string {
    if (preferred && !prevByRawId.has(preferred) && !usedTempIds.has(preferred)) {
      usedTempIds.add(preferred);
      return preferred;
    }
    let candidate = `temp_node_${++tempCounter}`;
    while (usedTempIds.has(candidate) || prevByRawId.has(candidate)) {
      candidate = `temp_node_${++tempCounter}`;
    }
    usedTempIds.add(candidate);
    return candidate;
  }

  function walkPMItem(pmItem: PMNode, parentRefId: string | null): void {
    const attrs = getOutlineItemAttrs(pmItem.attrs);
    let contentMarkdown = "";
    let noteMarkdown = "";
    const childItems: PMNode[] = [];

    for (let i = 0; i < pmItem.childCount; i++) {
      const child = pmItem.child(i);
      if (child.type.name === "outlineParagraph") contentMarkdown = child.textContent;
      else if (child.type.name === "outlineNote") noteMarkdown = child.textContent;
      else if (child.type.name === "outlineItem") childItems.push(child);
    }

    const persistedNode = attrs.nodeId ? prevByRawId.get(attrs.nodeId) : undefined;
    const persistedId =
      persistedNode && !usedPersistedIds.has(persistedNode.id) ? persistedNode.id : null;
    if (persistedId) usedPersistedIds.add(persistedId);
    const refId = persistedId ?? allocateTempId(attrs.nodeId);

    extracted.push({
      refId,
      persistedId,
      parentRefId,
      contentMarkdown,
      noteMarkdown,
      checked: attrs.checked,
      collapsed: attrs.collapsed,
      authorType: attrs.authorType,
      sourceBindingId: attrs.sourceBindingId,
      mirrorOfNodeId: attrs.mirrorOfNodeId,
      rolledOverToDocId: attrs.rolledOverToDocId,
    });

    for (const childItem of childItems) {
      walkPMItem(childItem, refId);
    }
  }

  for (let i = 0; i < nextDoc.childCount; i++) {
    const topChild = nextDoc.child(i);
    if (topChild.type.name === "outlineItem") {
      walkPMItem(topChild, scopedRootId);
    }
  }
  return { extracted, usedPersistedIds };
}

function isEmptyUntouchedOutlinePlaceholder(
  prevScoped: readonly OutlineNode[],
  extracted: readonly ExtractedPMItem[],
): boolean {
  const first = extracted[0];
  return (
    prevScoped.length === 0 &&
    extracted.length === 1 &&
    Boolean(first) &&
    first?.persistedId === null &&
    first.contentMarkdown === "" &&
    first.noteMarkdown === "" &&
    first.checked === null
  );
}

function assignOrderKeysForSiblingGroup(
  parentRefId: string | null,
  targetSiblings: readonly ExtractedPMItem[],
  scopedRootId: OutlineNodeId | null,
  prevById: ReadonlyMap<OutlineNodeId, OutlineNode>,
  prevByRawId: ReadonlyMap<string, OutlineNode>,
  prevChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
  computedOrderKeyByRef: Map<string, string>,
  needsMoveRefs: Set<string>,
): void {
  const resolvedPrevParentId: OutlineNodeId | null =
    parentRefId === null
      ? null
      : parentRefId === scopedRootId
        ? scopedRootId
        : (prevByRawId.get(parentRefId)?.id ?? null);
  const prevSiblings =
    parentRefId === null || resolvedPrevParentId !== null
      ? (prevChildrenMap.get(resolvedPrevParentId) ?? [])
      : [];
  const prevRank = new Map<OutlineNodeId, number>();
  prevSiblings.forEach((s, idx) => prevRank.set(s.id, idx));

  const stayingIds = targetSiblings
    .map((item) => item.persistedId)
    .filter((id): id is OutlineNodeId => id !== null && prevRank.has(id));
  const anchorSet = longestIncreasingSubsequenceIds(stayingIds, prevRank);

  const anchorIndices: number[] = [];
  targetSiblings.forEach((item, idx) => {
    if (item.persistedId && anchorSet.has(item.persistedId)) {
      anchorIndices.push(idx);
      const orig = prevById.get(item.persistedId);
      if (orig) computedOrderKeyByRef.set(item.refId, orig.orderKey);
    }
  });

  let cursor = 0;
  for (let aIdx = 0; aIdx <= anchorIndices.length; aIdx++) {
    const nextAnchorTargetIdx = anchorIndices[aIdx] ?? targetSiblings.length;
    const gapCount = nextAnchorTargetIdx - cursor;
    if (gapCount > 0) {
      const prevAnchorIdx = aIdx > 0 ? (anchorIndices[aIdx - 1] ?? -1) : -1;
      const prevAnchor = prevAnchorIdx >= 0 ? targetSiblings[prevAnchorIdx] : undefined;
      const nextAnchor =
        nextAnchorTargetIdx < targetSiblings.length
          ? targetSiblings[nextAnchorTargetIdx]
          : undefined;
      const prevKey = prevAnchor
        ? (computedOrderKeyByRef.get(prevAnchor.refId) ?? null)
        : null;
      const nextKey = nextAnchor
        ? (computedOrderKeyByRef.get(nextAnchor.refId) ?? null)
        : null;
      const safeKeys =
        prevKey !== null && nextKey !== null && compareOrderKeys(prevKey, nextKey) >= 0
          ? createOrderKeysBetween(prevKey, null, gapCount)
          : createOrderKeysBetween(prevKey, nextKey, gapCount);

      for (const [g, item] of targetSiblings.slice(cursor, cursor + gapCount).entries()) {
        const safeKey = safeKeys[g];
        if (safeKey === undefined) continue;
        computedOrderKeyByRef.set(item.refId, safeKey);
        if (item.persistedId !== null) needsMoveRefs.add(item.refId);
      }
    }
    cursor = nextAnchorTargetIdx + 1;
  }

  for (const item of targetSiblings) {
    if (!item.persistedId) continue;
    const orig = prevById.get(item.persistedId);
    if (orig && orig.parentNodeId !== item.parentRefId) {
      needsMoveRefs.add(item.refId);
    }
  }
}

function buildCreateOutlineOp(
  item: ExtractedPMItem,
  orderKey: string | undefined,
): OutlineBatchOperation {
  return {
    op: "create",
    tempId: item.refId,
    parentNodeId: item.parentRefId,
    ...(orderKey ? { orderKey } : {}),
    contentMarkdown: item.contentMarkdown,
    ...(item.noteMarkdown ? { noteMarkdown: item.noteMarkdown } : {}),
    checked: item.checked,
    collapsed: item.collapsed,
    authorType: item.authorType,
    ...(item.sourceBindingId ? { sourceBindingId: item.sourceBindingId } : {}),
    ...(item.mirrorOfNodeId ? { mirrorOfNodeId: item.mirrorOfNodeId } : {}),
  };
}

function buildUpdateOutlineOp(
  item: ExtractedPMItem,
  orig: OutlineNode,
): OutlineBatchOperation | null {
  const contentChanged = item.contentMarkdown !== orig.contentMarkdown;
  const noteChanged = item.noteMarkdown !== (orig.noteMarkdown ?? "");
  const checkedChanged = item.checked !== orig.checked;
  const collapsedChanged = item.collapsed !== orig.collapsed;
  const mirrorChanged = item.mirrorOfNodeId !== (orig.mirrorOfNodeId ?? null);

  if (!contentChanged && !noteChanged && !checkedChanged && !collapsedChanged && !mirrorChanged) {
    return null;
  }
  return {
    op: "update",
    nodeId: orig.id,
    ...(contentChanged ? { contentMarkdown: item.contentMarkdown } : {}),
    ...(noteChanged ? { noteMarkdown: item.noteMarkdown } : {}),
    ...(checkedChanged ? { checked: item.checked } : {}),
    ...(collapsedChanged ? { collapsed: item.collapsed } : {}),
    ...(mirrorChanged ? { mirrorOfNodeId: item.mirrorOfNodeId } : {}),
  };
}

function buildTopLevelOutlineDeleteOps(
  prevScoped: readonly OutlineNode[],
  usedPersistedIds: ReadonlySet<OutlineNodeId>,
): OutlineBatchOperation[] {
  const deletedSet = new Set<OutlineNodeId>();
  for (const prevNode of prevScoped) {
    if (!usedPersistedIds.has(prevNode.id)) deletedSet.add(prevNode.id);
  }
  const deleteOps: OutlineBatchOperation[] = [];
  for (const prevNode of prevScoped) {
    if (!deletedSet.has(prevNode.id)) continue;
    // Only skip deleting when the immediate parent is also deleted: a surviving
    // intermediate ancestor is reparented out during `moveOps` before `deleteOps` run,
    // so deleting a higher deleted ancestor will no longer cascade to this node.
    const hasDeletedDirectParent =
      prevNode.parentNodeId !== null && deletedSet.has(prevNode.parentNodeId);
    if (!hasDeletedDirectParent) {
      deleteOps.push({ op: "delete", nodeId: prevNode.id });
    }
  }
  return deleteOps;
}

/**
 * Compiles structural and content differences between `prevNodes` and a ProseMirror
 * `nextDoc` into minimal, ordered `OutlineBatchOperation[]` (`create` / `move` / `update` / `delete`).
 * Never drops existing `nodeId`s on mid-line splits or unaffected nodes.
 */
export function prosemirrorToOutlineBatchOps(
  prevNodes: readonly OutlineNode[],
  nextDoc: PMNode,
  focusRootId: OutlineNodeId | null = null,
): OutlineBatchOperation[] {
  const allActive = prevNodes.filter((n) => n.deletedAt === null);
  const allActiveById = new Map(allActive.map((n) => [n.id, n]));
  if (focusRootId !== null && !allActiveById.has(focusRootId)) {
    // Missing or transitioning focusRootId must never fall back to root-level diffing,
    // which would treat the zoomed subtree as the entire document and delete sibling/parent nodes.
    return [];
  }
  const scopedRootId = focusRootId;
  // One subtree walk per diff. Rebuilding this set inside the filter predicate made a zoomed diff
  // O(n²) (≈113ms per autosave flush at 1,200 nodes) because `collectSubtreeIds` rebuilds the whole
  // children map on every call.
  const scopedIds =
    scopedRootId !== null
      ? new Set(collectSubtreeIds(allActive, scopedRootId, { activeOnly: true }))
      : null;
  const prevScoped = scopedIds ? allActive.filter((n) => scopedIds.has(n.id)) : allActive;
  const prevById = new Map<OutlineNodeId, OutlineNode>(prevScoped.map((n) => [n.id, n]));
  const prevByRawId = new Map<string, OutlineNode>(prevScoped.map((n) => [n.id, n]));

  const { extracted, usedPersistedIds } = extractPMOutlineItems(nextDoc, scopedRootId, prevByRawId);
  if (isEmptyUntouchedOutlinePlaceholder(prevScoped, extracted)) {
    return [];
  }

  const nextChildrenByParent = new Map<string | null, ExtractedPMItem[]>();
  for (const item of extracted) {
    const list = nextChildrenByParent.get(item.parentRefId);
    if (list) list.push(item);
    else nextChildrenByParent.set(item.parentRefId, [item]);
  }

  const prevChildrenMap = buildOutlineChildrenMap(allActive);
  const computedOrderKeyByRef = new Map<string, string>();
  const needsMoveRefs = new Set<string>();
  for (const [parentRefId, targetSiblings] of nextChildrenByParent.entries()) {
    assignOrderKeysForSiblingGroup(
      parentRefId,
      targetSiblings,
      scopedRootId,
      prevById,
      prevByRawId,
      prevChildrenMap,
      computedOrderKeyByRef,
      needsMoveRefs,
    );
  }

  const createOps: OutlineBatchOperation[] = [];
  const moveOps: OutlineBatchOperation[] = [];
  const updateOps: OutlineBatchOperation[] = [];
  for (const item of extracted) {
    const orderKey = computedOrderKeyByRef.get(item.refId);
    if (item.persistedId === null) {
      createOps.push(buildCreateOutlineOp(item, orderKey));
      continue;
    }
    const orig = prevById.get(item.persistedId);
    if (!orig) continue;
    if (needsMoveRefs.has(item.refId)) {
      moveOps.push({
        op: "move",
        nodeId: item.persistedId,
        parentNodeId: item.parentRefId,
        ...(orderKey ? { orderKey } : {}),
      });
    }
    const updateOp = buildUpdateOutlineOp(item, orig);
    if (updateOp) updateOps.push(updateOp);
  }

  const deleteOps = buildTopLevelOutlineDeleteOps(prevScoped, usedPersistedIds);
  return [...createOps, ...moveOps, ...updateOps, ...deleteOps];
}

/**
 * Converts parsed multi-line Markdown entries into ProseMirror `outlineItem` nodes
 * with unique client temporary `nodeId`s at every nesting depth ready to be inserted into an `outlineDoc`.
 */
export function parsedEntriesToProseMirrorItems(
  entries: readonly ParsedMarkdownOutlineEntry[],
  schema: Schema = outlineSchema,
): PMNode[] {
  const itemType = schema.nodes["outlineItem"];
  const paraType = schema.nodes["outlineParagraph"];
  if (!itemType || !paraType) {
    throw new Error("Invalid outline schema: missing outlineItem or outlineParagraph");
  }
  const paraNodeType = paraType;

  function toPMItem(entry: ParsedMarkdownOutlineEntry): PMNode {
    const children: PMNode[] = [
      paraNodeType.create(null, buildPMTextChildren(schema, entry.contentMarkdown)),
      ...entry.children.map(toPMItem),
    ];
    return createOutlineItemNode(
      {
        nodeId: createClientTempNodeId(),
        checked: entry.checked,
      },
      children,
      schema,
    );
  }

  return entries.map(toPMItem);
}

/**
 * Helper to detect whether pasted plain text should be parsed as multi-line structured outline items.
 */
export function isMultiLineOutlinePaste(text: string): boolean {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  return lines.length > 1;
}

/**
 * Checks whether deleting or merging an outline item at cursor offset 0 would destroy
 * an item with `sourceBindingId` or active `AdeThreadBinding`s.
 */
export function isNodeBindingProtected(
  node: Pick<OutlineNode, "id" | "sourceBindingId"> | { readonly nodeId: string | null; readonly sourceBindingId: string | null },
  bindingsCountByNode: ReadonlyMap<string, number>,
): boolean {
  const id = "id" in node ? node.id : node.nodeId;
  if (node.sourceBindingId) return true;
  if (id && (bindingsCountByNode.get(id) ?? 0) > 0) return true;
  return false;
}

/**
 * Counts all descendant `outlineItem` nodes under a ProseMirror `outlineItem` node.
 */
export function countOutlineHiddenDescendants(node: PMNode): number {
  let count = 0;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child.type.name === "outlineItem") {
      count += 1 + countOutlineHiddenDescendants(child);
    }
  }
  return count;
}

let clientTempSeq = 0;

/**
 * Generates a unique client-side temporary node ID for ProseMirror items before persistence.
 */
export function createClientTempNodeId(): string {
  clientTempSeq += 1;
  return `temp_pm_${Date.now().toString(36)}_${clientTempSeq}`;
}

export function isClientTempNodeId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith("temp_"));
}

export const OUTLINE_INLINE_TAG_REGEX =
  /(^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/g;

/**
 * Detects an active `((blockRef` trigger immediately before `cursorPos`.
 */
export function extractBlockRefTrigger(
  text: string,
  cursorPos: number,
): { readonly query: string; readonly startIndex: number } | null {
  const before = text.slice(0, Math.max(0, cursorPos));
  const lastOpen = before.lastIndexOf("((");
  if (lastOpen < 0) return null;
  const afterOpen = before.slice(lastOpen + 2);
  if (afterOpen.includes("))") || afterOpen.includes("\n")) return null;
  return { query: afterOpen, startIndex: lastOpen };
}

/**
 * Detects an active `#tag` trigger at line start or after whitespace.
 */
export function extractTagTrigger(
  text: string,
  cursorPos: number,
): { readonly query: string; readonly startIndex: number } | null {
  const before = text.slice(0, Math.max(0, cursorPos));
  const match = /(?:^|[\s(])#([a-zA-Z0-9_/\-\u4e00-\u9fa5]*)$/.exec(before);
  if (!match) return null;
  const full = match[0];
  const hashOffset = full.indexOf("#");
  return {
    query: match[1] ?? "",
    startIndex: match.index + hashOffset,
  };
}

