import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type OutlineNode,
  type Space,
} from "@inkade/core";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";

export const WEB_TEST_ISO = "2026-12-01T00:00:00.000Z";

export function makeTestDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    title: "Test Document",
    slug: "test-document",
    dailyDate: null,
    contentMarkdown: "# Test Document\n\nBody.",
    contentText: "Test Document Body.",
    excerpt: "Test Document Body.",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function makeTestNode(overrides: Partial<OutlineNode> = {}): OutlineNode {
  return {
    id: asOutlineNodeId("nod_web_test_1"),
    documentId: asDocumentId("doc_web_test_1"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Outline item",
    contentText: "Outline item",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function makeTestSpace(overrides: Partial<Space> = {}): Space {
  return {
    id: asSpaceId("spc_research"),
    workspaceId: asWorkspaceId("ws_default"),
    parentId: null,
    name: "Research",
    slug: "research",
    icon: "book",
    sortOrder: 0,
    archivedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function makeTestBinding(
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_web_test_1"),
    nodeId: null,
    selectionAnchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId: "thr_test_1",
    deepLink: "/threads/thr_test_1",
    title: "Test Agent Thread",
    status: "running",
    unreadResult: false,
    lastSummary: null,
    lastSyncedAt: WEB_TEST_ISO,
    createdAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function createTestInkadeClient(
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): InkadeClient {
  return createInkadeClient({
    baseUrl: "http://localhost:3456",
    fetch:
      fetchImpl ??
      (() =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        )),
  });
}
