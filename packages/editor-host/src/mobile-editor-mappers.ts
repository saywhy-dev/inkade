import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  COMMENT_ANCHOR_KINDS,
  createId,
  createOrderKeysBetween,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  parseIndentedMarkdownToOutlineEntries,
  slugifyTitle,
} from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  BatchOutlineNodesResult,
  CommentAnchorKind,
  DocumentId,
  DocumentRecord,
  EntityCommentRecord,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
  ParsedMarkdownOutlineEntry,
} from "@inkade/core";
import type {
  MobileCanvasCommentSummary,
  MobileCanvasOutlineNodeSummary,
  MobileCanvasThreadBindingSummary,
} from "@inkade/core/pure";
import { MOBILE_PRELOAD_DOC_ID, type MobileCanvasDocumentState } from "./bridge-contract.ts";

const CANVAS_SYNTHETIC_EPOCH = "1970-01-01T00:00:00.000Z";
const CANVAS_WORKSPACE_ID = asWorkspaceId("ws_mobile_canvas");
const CANVAS_SPACE_ID = asSpaceId("spc_mobile_canvas");

export function toMobileCanvasDocumentRecord(state: MobileCanvasDocumentState): DocumentRecord {
  const safeId = asDocumentId(state.documentId || MOBILE_PRELOAD_DOC_ID);
  const slug = slugifyTitle(state.title || state.documentId || "document") || "document";
  const base = {
    id: safeId,
    workspaceId: CANVAS_WORKSPACE_ID,
    spaceId: CANVAS_SPACE_ID,
    visibility: "user" as const,
    trustTier: "owner_authored" as const,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: state.title,
    icon: null,
    docStatus: null,
    slug,
    dailyDate: null,
    contentMarkdown: state.markdown,
    contentText: state.markdown,
    excerpt: "",
    tags: [] as const,
    sourceUrl: state.sourceUrl ?? null,
    sourceMeta: null,
    properties: null,
    version: state.version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    trashGeneration: null,
    createdAt: CANVAS_SYNTHETIC_EPOCH,
    updatedAt: `${CANVAS_SYNTHETIC_EPOCH}#v${state.version}`,
  };
  if (state.documentKind === DOCUMENT_KINDS.byKey.Outline) return { ...base, kind: "outline" };
  if (state.documentKind === DOCUMENT_KINDS.byKey.Clip) return { ...base, kind: "clip" };
  return { ...base, kind: "article" };
}

export type MobileCanvasCommentSummaryInput = Omit<MobileCanvasCommentSummary, "anchorKind"> & {
  readonly anchorKind?: CommentAnchorKind | undefined;
};

export function toMobileCanvasComments(
  documentId: DocumentId,
  summaries: readonly MobileCanvasCommentSummaryInput[],
): readonly EntityCommentRecord[] {
  return summaries.map((item) => {
    const anchorKind: CommentAnchorKind = item.anchorKind ?? "text_quote";
    const quote = item.quote ?? undefined;
    return {
      id: asEntityCommentId(item.id),
      workspaceId: CANVAS_WORKSPACE_ID,
      spaceId: CANVAS_SPACE_ID,
      targetType: "document",
      targetId: documentId,
      parentId: null,
      anchorKind,
      color: item.color,
      anchor: quote ? { quote, anchorStatus: "anchored" } : null,
      bodyMarkdown: item.bodyMarkdown,
      status: item.status ?? "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: CANVAS_SYNTHETIC_EPOCH,
      updatedAt: CANVAS_SYNTHETIC_EPOCH,
      deletedAt: null,
    };
  });
}

export function filterQuoteComments(
  comments: readonly EntityCommentRecord[],
): readonly EntityCommentRecord[] {
  return comments.filter((comment) => comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote);
}

export function toMobileCanvasBindings(
  documentId: DocumentId,
  summaries: readonly MobileCanvasThreadBindingSummary[],
): readonly AdeThreadBinding[] {
  return summaries.map((item) => ({
    id: asThreadBindingId(item.id),
    workspaceId: CANVAS_WORKSPACE_ID,
    spaceId: CANVAS_SPACE_ID,
    target: { entityType: "document", entityId: documentId },
    targetTitle: null,
    anchor: null,
    adeKind: item.adeKind,
    externalWorkspaceId: null,
    externalThreadId: item.id,
    deepLink: item.deepLink ?? null,
    title: item.title,
    status: item.status,
    lastSummary: item.lastSummary ?? null,
    unreadResult: false,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    activities: [],
    pendingApproval: null,
    steeringQueue: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    lastSyncedAt: CANVAS_SYNTHETIC_EPOCH,
    createdAt: CANVAS_SYNTHETIC_EPOCH,
  }));
}

function buildFallbackOutlineNodesFromMarkdown(
  documentId: DocumentId,
  markdown: string,
): OutlineNode[] {
  const entries = parseIndentedMarkdownToOutlineEntries(markdown);
  if (entries.length === 0) return [];
  const out: OutlineNode[] = [];
  let seq = 0;

  const visit = (
    items: readonly ParsedMarkdownOutlineEntry[],
    parentNodeId: OutlineNodeId | null,
  ): void => {
    const keys = createOrderKeysBetween(null, null, items.length);
    items.forEach((entry, index) => {
      seq += 1;
      const id = asOutlineNodeId(`nod_canvas_${seq}`);
      out.push({
        id,
        documentId,
        parentNodeId,
        orderKey: keys[index] ?? `a${index}`,
        contentMarkdown: entry.contentMarkdown,
        contentText: entry.contentMarkdown,
        noteMarkdown: "",
        noteText: "",
        checked: entry.checked,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        createdAt: CANVAS_SYNTHETIC_EPOCH,
        updatedAt: CANVAS_SYNTHETIC_EPOCH,
        deletedAt: null,
      });
      if (entry.children.length > 0) {
        visit(entry.children, id);
      }
    });
  };

  visit(entries, null);
  return out;
}

export function toMobileCanvasOutlineNodes(
  documentId: DocumentId,
  summaries: readonly MobileCanvasOutlineNodeSummary[] | undefined,
  fallbackMarkdown?: string,
): readonly OutlineNode[] {
  if (summaries === undefined) {
    return fallbackMarkdown
      ? buildFallbackOutlineNodesFromMarkdown(documentId, fallbackMarkdown)
      : [];
  }
  return summaries.map((node) => ({
    id: asOutlineNodeId(node.id),
    documentId: asDocumentId(node.documentId || documentId),
    parentNodeId: node.parentNodeId ? asOutlineNodeId(node.parentNodeId) : null,
    orderKey: node.orderKey,
    contentMarkdown: node.contentMarkdown,
    contentText: node.contentText ?? node.contentMarkdown,
    noteMarkdown: node.noteMarkdown !== undefined ? node.noteMarkdown : "",
    noteText: "",
    checked: node.checked,
    collapsed: node.collapsed,
    authorType: node.authorType ?? "human",
    authorId: null,
    sourceBindingId: node.sourceBindingId ? asThreadBindingId(node.sourceBindingId) : null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: node.createdAt ?? CANVAS_SYNTHETIC_EPOCH,
    updatedAt: node.updatedAt ?? CANVAS_SYNTHETIC_EPOCH,
    deletedAt: node.deletedAt ?? null,
  }));
}

function createLocalOutlineNode(
  documentId: DocumentId,
  nodeMap: Map<OutlineNodeId, OutlineNode>,
  op: Extract<OutlineBatchOperation, { readonly op: "create" }>,
  resolveRef: (ref: string | null | undefined) => OutlineNodeId | null,
  tempIdMap: Record<string, OutlineNodeId>,
  nowIso: string,
): OutlineNode {
  const id = createId(ID_PREFIXES.outlineNode);
  if (op.tempId) tempIdMap[op.tempId] = id;
  const parentNodeId = resolveRef(op.parentNodeId);
  const siblings = [...nodeMap.values()].filter(
    (n) => n.deletedAt === null && n.parentNodeId === parentNodeId,
  );
  const lastOrderKey = siblings.at(-1)?.orderKey ?? null;
  const orderKey = op.orderKey ?? createOrderKeysBetween(lastOrderKey, null, 1)[0] ?? "a0";
  return {
    id,
    documentId,
    parentNodeId,
    orderKey,
    contentMarkdown: op.contentMarkdown,
    contentText: op.contentMarkdown,
    noteMarkdown: op.noteMarkdown !== undefined ? op.noteMarkdown : "",
    noteText: "",
    checked: op.checked ?? null,
    collapsed: op.collapsed ?? false,
    authorType: op.authorType ?? "human",
    authorId: null,
    sourceBindingId: op.sourceBindingId ? asThreadBindingId(op.sourceBindingId) : null,
    mirrorOfNodeId: op.mirrorOfNodeId !== undefined ? resolveRef(op.mirrorOfNodeId) : null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
}

function markOutlineSubtreeDeleted(
  nodeMap: Map<OutlineNodeId, OutlineNode>,
  rootId: OutlineNodeId,
  nowIso: string,
  deletedIds: OutlineNodeId[],
): void {
  const target = nodeMap.get(rootId);
  if (!target || target.deletedAt !== null) return;
  nodeMap.set(rootId, { ...target, deletedAt: nowIso, updatedAt: nowIso });
  deletedIds.push(rootId);
  for (const candidate of nodeMap.values()) {
    if (candidate.deletedAt === null && candidate.parentNodeId === rootId) {
      markOutlineSubtreeDeleted(nodeMap, candidate.id, nowIso, deletedIds);
    }
  }
}

/**
 * Applies `OutlineBatchOperation[]` optimistically in-memory while preserving every
 * existing `nodeId`, used when the bare canvas runs offline without an RPC bridge.
 */
export function applyOutlineBatchOpsLocally(
  documentId: DocumentId,
  currentNodes: readonly OutlineNode[],
  operations: readonly OutlineBatchOperation[],
): BatchOutlineNodesResult {
  const nowIso = new Date().toISOString();
  const nodeMap = new Map<OutlineNodeId, OutlineNode>(currentNodes.map((n) => [n.id, n]));
  const tempIdMap: Record<string, OutlineNodeId> = {};
  const created: OutlineNode[] = [];
  const updated: OutlineNode[] = [];
  const moved: OutlineNode[] = [];
  const deletedIds: OutlineNodeId[] = [];

  const resolveRef = (ref: string | null | undefined): OutlineNodeId | null => {
    if (!ref) return null;
    return tempIdMap[ref] ?? asOutlineNodeId(ref);
  };

  for (const op of operations) {
    if (op.op === "create") {
      const nextNode = createLocalOutlineNode(documentId, nodeMap, op, resolveRef, tempIdMap, nowIso);
      nodeMap.set(nextNode.id, nextNode);
      created.push(nextNode);
      continue;
    }

    if (op.op === "move") {
      const existing = nodeMap.get(op.nodeId);
      if (!existing) continue;
      const nextNode: OutlineNode = {
        ...existing,
        parentNodeId: resolveRef(op.parentNodeId),
        orderKey: op.orderKey ?? existing.orderKey,
        updatedAt: nowIso,
      };
      nodeMap.set(op.nodeId, nextNode);
      moved.push(nextNode);
      continue;
    }

    if (op.op === "update") {
      const existing = nodeMap.get(op.nodeId);
      if (!existing) continue;
      const nextNode: OutlineNode = {
        ...existing,
        ...(op.contentMarkdown !== undefined
          ? { contentMarkdown: op.contentMarkdown, contentText: op.contentMarkdown }
          : {}),
        ...(op.noteMarkdown !== undefined ? { noteMarkdown: op.noteMarkdown } : {}),
        ...(op.checked !== undefined ? { checked: op.checked } : {}),
        ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
        updatedAt: nowIso,
      };
      nodeMap.set(op.nodeId, nextNode);
      updated.push(nextNode);
      continue;
    }

    if (op.op === "delete" && nodeMap.has(op.nodeId)) {
      markOutlineSubtreeDeleted(nodeMap, op.nodeId, nowIso, deletedIds);
    }
  }

  return {
    documentId,
    tempIdMap,
    created,
    updated,
    moved,
    deletedIds,
    nodes: [...nodeMap.values()].filter((n) => n.deletedAt === null),
  };
}
