import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { SEED_FIXED_ISO, type MutableMobileSeedState } from "./rn-mock-fixtures.ts";

export interface MockSyncOpInput {
  readonly op?: unknown;
  readonly entityType?: unknown;
  readonly entityId?: unknown;
  readonly payload?: unknown;
  readonly operations?: unknown;
}

export interface MockJsonRouteResult {
  readonly status: number;
  readonly payload: unknown;
}

function applyDocumentUpsertOp(state: MutableMobileSeedState, op: MockSyncOpInput): boolean {
  if (
    op.op !== "object.upsert" ||
    op.entityType !== "document" ||
    typeof op.entityId !== "string" ||
    !op.payload ||
    typeof op.payload !== "object"
  ) {
    return false;
  }
  const p = op.payload as Record<string, unknown>;
  const docId = asDocumentId(op.entityId);
  const title = typeof p.title === "string" ? p.title : "";
  const contentMarkdown = typeof p.contentMarkdown === "string" ? p.contentMarkdown : "";
  const kind = p.kind === "outline" || p.kind === "clip" ? p.kind : "article";
  const spaceId = asSpaceId(
    typeof p.spaceId === "string" ? p.spaceId : (state.spaces[0]?.id ?? "spc_inbox"),
  );
  const created: DocumentRecord = {
    id: docId,
    workspaceId: state.whoami.workspaceId,
    spaceId,
    kind,
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: null,
    docStatus: null,
    slug: typeof p.slug === "string" ? p.slug : docId,
    dailyDate: typeof p.dailyDate === "string" ? p.dailyDate : null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 120),
    tags: Array.isArray(p.tags) ? (p.tags as string[]) : [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: Boolean(p.pinned),
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.documents = [...state.documents.filter((d) => d.id !== docId), created];
  return true;
}

function applyOutlineCreateStep(
  state: MutableMobileSeedState,
  targetDocId: ReturnType<typeof asDocumentId>,
  step: Record<string, unknown>,
  tempMap: Map<string, ReturnType<typeof asOutlineNodeId>>,
): void {
  const list = [...(state.outlineNodesByDocId[targetDocId] ?? [])];
  const nodeId = asOutlineNodeId(
    typeof step.nodeId === "string" ? step.nodeId : `nod_mock_${list.length + 1}`,
  );
  if (typeof step.tempId === "string") tempMap.set(step.tempId, nodeId);
  const rawParent = typeof step.parentNodeId === "string" ? step.parentNodeId : null;
  const parentNodeId = rawParent ? (tempMap.get(rawParent) ?? asOutlineNodeId(rawParent)) : null;
  const contentMarkdown = typeof step.contentMarkdown === "string" ? step.contentMarkdown : "";
  const created: OutlineNode = {
    id: nodeId,
    documentId: targetDocId,
    parentNodeId,
    orderKey: typeof step.orderKey === "string" ? step.orderKey : `a${list.length}`,
    contentMarkdown,
    contentText: contentMarkdown,
    noteMarkdown: "",
    noteText: "",
    checked: typeof step.checked === "boolean" ? step.checked : null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
    deletedAt: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
  list.push(created);
  state.outlineNodesByDocId[targetDocId] = list;
}

function applyOutlineUpdateStep(
  state: MutableMobileSeedState,
  targetDocId: ReturnType<typeof asDocumentId> | undefined,
  step: Record<string, unknown>,
): void {
  if (typeof step.nodeId !== "string") return;
  const existingDocNodes = targetDocId ? state.outlineNodesByDocId[targetDocId] : undefined;
  if (targetDocId && existingDocNodes) {
    const nextChecked =
      typeof step.checked === "boolean" || step.checked === null ? step.checked : undefined;
    state.outlineNodesByDocId[targetDocId] = existingDocNodes.map((n) =>
      n.id === step.nodeId
        ? {
            ...n,
            ...(typeof step.contentMarkdown === "string"
              ? { contentMarkdown: step.contentMarkdown, contentText: step.contentMarkdown }
              : {}),
            ...(nextChecked !== undefined ? { checked: nextChecked } : {}),
          }
        : n,
    );
  }
  if (typeof step.checked === "boolean") {
    const nextChecked = step.checked;
    for (const [date, nodes] of Object.entries(state.dailyNodesByDate)) {
      state.dailyNodesByDate[date] = nodes.map((n) =>
        n.id === step.nodeId ? { ...n, checked: nextChecked } : n,
      );
    }
  }
}

export function applyMockDocumentAndOutlineSyncOp(
  state: MutableMobileSeedState,
  op: MockSyncOpInput,
): boolean {
  if (applyDocumentUpsertOp(state, op)) return true;
  if (op.op !== "outline.batch" || !Array.isArray(op.operations)) return false;

  const targetDocId = typeof op.entityId === "string" ? asDocumentId(op.entityId) : undefined;
  const tempMap = new Map<string, ReturnType<typeof asOutlineNodeId>>();
  for (const step of op.operations as Array<Record<string, unknown>>) {
    if (step.op === "create" && targetDocId) {
      applyOutlineCreateStep(state, targetDocId, step, tempMap);
    } else if (step.op === "update") {
      applyOutlineUpdateStep(state, targetDocId, step);
    }
  }
  return true;
}

export function handleMockMediaAndIngestRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (path === "/api/v1/attachments" && method === "POST") {
    return {
      status: 201,
      payload: {
        attachment: {
          id: "att_mobile_mock_1",
          workspaceId: state.whoami.workspaceId,
          mimeType: typeof body.mimeType === "string" ? body.mimeType : "image/png",
          byteSize: 4,
          sha256: "sha_mock_1",
          storageKey: "attachments/mock-capture.png",
          filename: typeof body.filename === "string" ? body.filename : "mock-capture.png",
          createdAt: SEED_FIXED_ISO,
        },
        downloadUrl: "/api/v1/attachments/att_mobile_mock_1/download",
      },
    };
  }
  if (/^\/api\/v1\/attachments\/[^/]+\/bind$/.test(path) && method === "POST") {
    return { status: 200, payload: { binding: { id: "eab_mobile_mock_1" } } };
  }
  if (path === "/api/v1/import/commit" && method === "POST") {
    return {
      status: 201,
      payload: {
        batchId: "bat_mobile_import_1",
        format: "obsidian",
        createdDocumentIds: ["doc_mobile_import_1"],
        updatedDocumentIds: [],
        skippedCount: 0,
        createdSpaceIds: [],
        attachmentIds: [],
        schemaUpdatedSpaceIds: [],
        wikilinksReboundCount: 0,
        warnings: [],
      },
    };
  }
  if (path === "/api/v1/ingest/audio" && method === "POST") {
    return {
      status: 201,
      payload: {
        text: "Voice note transcript",
        language: "en",
        durationSec: 3,
        attachmentId: "att_voice_mock_1",
        assetId: "ast_voice_mock_1",
      },
    };
  }
  return null;
}
