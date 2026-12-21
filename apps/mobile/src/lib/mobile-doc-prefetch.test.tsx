import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

function dispatchMouseDown(element: HTMLElement): void {
  const MouseCtor = element.ownerDocument.defaultView?.MouseEvent ?? MouseEvent;
  element.dispatchEvent(new MouseCtor("mousedown", { bubbles: true }));
}
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

import type { MobileInboxEntry } from "../features/inbox/inbox-helpers.ts";
let MobileRow: typeof import("../components/native/MobileRow.tsx").MobileRow;
let LibraryDocumentRow: typeof import("../features/library/LibraryDocumentRow.tsx").LibraryDocumentRow;
let SearchResultRow: typeof import("../features/search/SearchResultRow.tsx").SearchResultRow;
let InboxTriageList: typeof import("../features/inbox/InboxTriageList.tsx").InboxTriageList;
let prefetchMobileDocumentFromReplica: typeof import("./mobile-doc-prefetch.ts").prefetchMobileDocumentFromReplica;

let activeScreen: RenderedMobileScreen | null = null;

function makeOutlineNode(documentId: DocumentRecord["id"]): OutlineNode {
  return {
    id: asOutlineNodeId("nod_prefetch_1"),
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Prefetched outline node",
    contentText: "Prefetched outline node",
    noteMarkdown: "",
    noteText: "",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T09:00:00.000Z",
    deletedAt: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function makeReplicaDoc(
  overrides: Partial<DocumentRecord> & Pick<DocumentRecord, "id" | "title">,
): DocumentRecord {
  const { id, title, ...rest } = overrides;
  return {
    id,
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    visibility: "user",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: `# ${title}\n\nReplica body`,
    contentText: `${title} Replica body`,
    excerpt: "Replica body",
    tags: ["mobile"],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T09:00:00.000Z",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
    ...rest,
  };
}

async function unmountActive(): Promise<void> {
  if (!activeScreen) return;
  await activeScreen.unmount();
  activeScreen = null;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ MobileRow } = await import("../components/native/MobileRow.tsx"));
  ({ LibraryDocumentRow } = await import("../features/library/LibraryDocumentRow.tsx"));
  ({ SearchResultRow } = await import("../features/search/SearchResultRow.tsx"));
  ({ InboxTriageList } = await import("../features/inbox/InboxTriageList.tsx"));
  ({ prefetchMobileDocumentFromReplica } = await import("./mobile-doc-prefetch.ts"));
});

afterEach(async () => {
  await unmountActive();
});

describe("Task 4.3: press-in local replica prefetch (Library & Search)", () => {
  test("MobileRow forwards onPressIn without triggering onPress when gesture cancels or swipes away", async () => {
    const events: string[] = [];
    activeScreen = await renderMobileScreen(
      React.createElement(MobileRow, {
        testID: "row-press-in-probe",
        title: "Touch Probe",
        onPressIn: () => events.push("press_in"),
        onPress: () => events.push("press"),
      }),
    );
    const screen = activeScreen;
    const row = screen.getByTestId("row-press-in-probe");

    act(() => {
      dispatchMouseDown(row);
    });
    expect(events).toEqual(["press_in"]);
    expect(screen.routerCalls).toEqual([]);
  });

  test("LibraryDocumentRow and SearchResultRow prewarm document and outline nodes on press-in without navigating on aborted tap", async () => {
    const docId = asDocumentId("doc_library_warm");
    const outlineDocId = asDocumentId("doc_search_outline_warm");
    const docRecord = makeReplicaDoc({ id: docId, title: "Warm Library Note" });
    const outlineRecord = makeReplicaDoc({
      id: outlineDocId,
      title: "Warm Outline Note",
      kind: "outline",
      contentMarkdown: "",
      contentText: "",
    });
    const outlineNode = makeOutlineNode(outlineDocId);

    const summary: DocumentSummary = {
      id: docRecord.id,
      workspaceId: docRecord.workspaceId,
      spaceId: docRecord.spaceId,
      kind: docRecord.kind,
      visibility: docRecord.visibility,
      title: docRecord.title,
      slug: docRecord.slug,
      dailyDate: docRecord.dailyDate,
      excerpt: docRecord.excerpt,
      tags: docRecord.tags,
      version: docRecord.version,
      pinned: docRecord.pinned,
      unreadAgentUpdate: docRecord.unreadAgentUpdate,
      lastEditedByType: docRecord.lastEditedByType,
      trashedAt: docRecord.trashedAt,
      createdAt: docRecord.createdAt,
      updatedAt: docRecord.updatedAt,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };

    const spaceById = new Map();
    activeScreen = await renderMobileScreen(
      React.createElement(
        "div",
        null,
        React.createElement(LibraryDocumentRow, {
          doc: summary,
          spaceById,
          kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
          locale: "en-US",
          hapticsEnabled: false,
        }),
        React.createElement(SearchResultRow, {
          testID: "search-outline-probe",
          item: {
            entityType: "document",
            entityId: outlineDocId,
            id: outlineDocId,
            documentId: outlineDocId,
            projectId: null,
            title: outlineRecord.title,
            kind: "outline",
            excerpt: "",
            snippetMarkdown: "",
            spaceId: outlineRecord.spaceId,
            tags: outlineRecord.tags,
            updatedAt: outlineRecord.updatedAt,
            source: "local",
            score: 1,
          },
          space: undefined,
          kindLabel: "Outline",
          locale: "en-US",
          hapticsEnabled: false,
        }),
      ),
      { isOnline: true },
    );
    const screen = activeScreen;
    screen.queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    await screen.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: docRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 10,
        version: 1,
        updatedAt: docRecord.updatedAt,
        data: docRecord,
      },
      {
        key: `document:${outlineDocId}`,
        entityType: "document",
        entityId: outlineDocId,
        spaceId: outlineRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: outlineDocId,
        syncSeq: 11,
        version: 1,
        updatedAt: outlineRecord.updatedAt,
        data: outlineRecord,
      },
      {
        key: `outline_node:${outlineNode.id}`,
        entityType: "outline_node",
        entityId: outlineNode.id,
        spaceId: outlineRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: outlineDocId,
        syncSeq: 12,
        version: 1,
        updatedAt: outlineRecord.updatedAt,
        data: outlineNode,
      },
    ]);

    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();
    expect(screen.queryClient.getQueryData(inkadeQueryKeys.outlineNodes(outlineDocId))).toBeUndefined();

    // Press in and release away (never click / onPress)
    act(() => {
      dispatchMouseDown(screen.getByTestId(`library-doc-row-${docId}`));
      dispatchMouseDown(screen.getByTestId("search-outline-probe"));
    });

    await screen.waitFor(() => screen.queryClient.getQueryData(inkadeQueryKeys.document(docId)));
    await screen.waitFor(() =>
      screen.queryClient.getQueryData(inkadeQueryKeys.outlineNodes(outlineDocId)),
    );

    expect(
      screen.queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title,
    ).toBe("Warm Library Note");
    expect(screen.routerCalls).toEqual([]);
    expect(useAppStore.getState().toasts).toEqual([]);
  });

  test("fails closed silently on out-of-scope, entity-denied, disconnected, or trashed docs without caching or toasting", async () => {
    const secretDoc = makeReplicaDoc({
      id: asDocumentId("doc_forbidden_1"),
      spaceId: asSpaceId("spc_inbox"),
      title: "Secret Out Of Scope",
      tags: ["restricted"],
    });
    const trashedDoc = makeReplicaDoc({
      id: asDocumentId("doc_trashed_1"),
      spaceId: asSpaceId("spc_research"),
      title: "Trashed Note",
      trashedAt: "2026-12-08T10:00:00.000Z",
    });

    activeScreen = await renderMobileScreen(React.createElement("div", { "data-testid": "noop" }));
    const screen = activeScreen;
    screen.queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    await screen.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${secretDoc.id}`,
        entityType: "document",
        entityId: secretDoc.id,
        spaceId: secretDoc.spaceId,
        scopeRootType: "document",
        scopeRootId: secretDoc.id,
        syncSeq: 20,
        version: 1,
        updatedAt: secretDoc.updatedAt,
        data: secretDoc,
      },
      {
        key: `document:${trashedDoc.id}`,
        entityType: "document",
        entityId: trashedDoc.id,
        spaceId: trashedDoc.spaceId,
        scopeRootType: "document",
        scopeRootId: trashedDoc.id,
        syncSeq: 21,
        version: 1,
        updatedAt: trashedDoc.updatedAt,
        data: trashedDoc,
      },
    ]);

    // 1. Disconnected scope fails closed
    useAppStore.getState().clearConnection();
    expect(
      await prefetchMobileDocumentFromReplica({
        queryClient: screen.queryClient,
        documentId: secretDoc.id,
        replicaStore: screen.replicaStore,
      }),
    ).toBe(false);
    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(secretDoc.id))).toBeUndefined();

    // 2. Narrow spaceIds & entityType allowlist fails closed without caching unauthorized payload
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_scoped",
      whoami: {
        ...screen.seedState.whoami,
        scope: {
          permission: "read",
          spaceIds: [asSpaceId("spc_research")],
          includeDescendants: true,
          allowedEntityTypes: ["document"],
          denyHardDelete: true,
        },
      },
    });
    expect(
      await prefetchMobileDocumentFromReplica({
        queryClient: screen.queryClient,
        documentId: secretDoc.id,
        replicaStore: screen.replicaStore,
      }),
    ).toBe(false);
    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(secretDoc.id))).toBeUndefined();

    // 3. Entity type exclusion fails closed
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_tasks_only",
      whoami: {
        ...screen.seedState.whoami,
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          allowedEntityTypes: ["task"],
          denyHardDelete: true,
        },
      },
    });
    expect(
      await prefetchMobileDocumentFromReplica({
        queryClient: screen.queryClient,
        documentId: secretDoc.id,
        replicaStore: screen.replicaStore,
      }),
    ).toBe(false);

    // 4. Trashed doc is rejected cleanly even under full scope
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_full",
      whoami: screen.seedState.whoami,
    });
    expect(
      await prefetchMobileDocumentFromReplica({
        queryClient: screen.queryClient,
        documentId: trashedDoc.id,
        replicaStore: screen.replicaStore,
      }),
    ).toBe(false);
    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(trashedDoc.id))).toBeUndefined();
    expect(useAppStore.getState().toasts).toEqual([]);
    expect(screen.routerCalls).toEqual([]);
  });

  test("InboxTriageList prewarms clip, digest, and approval document targets on press-in and fails silently when out of scope", async () => {
    const clipDocId = asDocumentId("doc_inbox_clip_warm");
    const digestDocId = asDocumentId("doc_inbox_digest_warm");
    const approvalDocId = asDocumentId("doc_inbox_approval_warm");
    const deniedDocId = asDocumentId("doc_inbox_denied");

    const clipRecord = makeReplicaDoc({
      id: clipDocId,
      title: "Inbox Clip Outline",
      kind: "outline",
      contentMarkdown: "",
      contentText: "",
    });
    const clipNode = makeOutlineNode(clipDocId);
    const digestRecord = makeReplicaDoc({ id: digestDocId, title: "Inbox Digest Doc" });
    const approvalRecord = makeReplicaDoc({ id: approvalDocId, title: "Approval Target Doc" });
    const deniedRecord = makeReplicaDoc({
      id: deniedDocId,
      spaceId: asSpaceId("spc_forbidden"),
      title: "Unauthorized Clip",
    });

    const toSummary = (doc: DocumentRecord): DocumentSummary => ({
      id: doc.id,
      workspaceId: doc.workspaceId,
      spaceId: doc.spaceId,
      kind: doc.kind,
      visibility: doc.visibility,
      title: doc.title,
      slug: doc.slug,
      dailyDate: doc.dailyDate,
      excerpt: doc.excerpt,
      tags: doc.tags,
      version: doc.version,
      pinned: doc.pinned,
      unreadAgentUpdate: doc.unreadAgentUpdate,
      lastEditedByType: doc.lastEditedByType,
      trashedAt: doc.trashedAt,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    });

    const approvalBinding: AdeThreadBinding = {
      id: asThreadBindingId("bnd_inbox_approval_warm"),
      workspaceId: asWorkspaceId("ws_prefetch"),
      spaceId: approvalRecord.spaceId,
      target: { entityType: "document", entityId: approvalDocId },
      targetTitle: approvalRecord.title,
      anchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "thr_approval_1",
      deepLink: null,
      title: "Pending write approval",
      status: "waiting_input",
      unreadResult: true,
      lastSummary: null,
      activities: [],
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Apply patch",
        risk: "medium",
        question: "Approve document edit?",
      },
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      lastSyncedAt: "2026-12-08T09:00:00.000Z",
      createdAt: "2026-12-08T09:00:00.000Z",
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      steeringQueue: [],
    };

    const entries: MobileInboxEntry[] = [
      {
        id: `clip:${clipDocId}`,
        kind: "clip",
        bucket: "clips",
        priority: 2,
        sortAt: clipRecord.updatedAt,
        unread: true,
        snoozedUntil: null,
        item: {
          doc: toSummary(clipRecord),
          isClip: true,
          isUnread: true,
          sourceHost: null,
        },
        doc: toSummary(clipRecord),
      },
      {
        id: `digest:${digestDocId}`,
        kind: "digest",
        bucket: "pending",
        priority: 1,
        sortAt: digestRecord.updatedAt,
        unread: true,
        snoozedUntil: null,
        doc: toSummary(digestRecord),
        batchId: null,
        batchSummary: "Agent summarized notes",
      },
      {
        id: `approval:${approvalBinding.id}`,
        kind: "approval",
        bucket: "pending",
        priority: 0,
        sortAt: approvalBinding.lastSyncedAt,
        unread: true,
        snoozedUntil: null,
        binding: approvalBinding,
      },
      {
        id: `clip:${deniedDocId}`,
        kind: "clip",
        bucket: "clips",
        priority: 3,
        sortAt: deniedRecord.updatedAt,
        unread: true,
        snoozedUntil: null,
        item: {
          doc: toSummary(deniedRecord),
          isClip: true,
          isUnread: true,
          sourceHost: null,
        },
        doc: toSummary(deniedRecord),
      },
    ];

    const noop = () => undefined;
    activeScreen = await renderMobileScreen(
      React.createElement(InboxTriageList, {
        isPending: false,
        isError: false,
        totalItemsCount: entries.length,
        visibleItems: entries,
        spaceById: new Map(),
        readingProgressMap: {},
        hapticsEnabled: false,
        refreshing: false,
        hasNextPage: false,
        isFetchingNextPage: false,
        onRefresh: noop,
        onRetry: noop,
        onLoadMore: noop,
        onOpenClip: noop,
        onArchive: noop,
        onMove: noop,
        onTrash: noop,
        onOpenDigest: noop,
        onOpenTarget: noop,
        onShowAll: noop,
      }),
    );
    const screen = activeScreen;
    screen.queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });

    await screen.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${clipDocId}`,
        entityType: "document",
        entityId: clipDocId,
        spaceId: clipRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: clipDocId,
        syncSeq: 20,
        version: 1,
        updatedAt: clipRecord.updatedAt,
        data: clipRecord,
      },
      {
        key: `outline_node:${clipNode.id}`,
        entityType: "outline_node",
        entityId: clipNode.id,
        spaceId: clipRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: clipDocId,
        syncSeq: 21,
        version: 1,
        updatedAt: clipRecord.updatedAt,
        data: clipNode,
      },
      {
        key: `document:${digestDocId}`,
        entityType: "document",
        entityId: digestDocId,
        spaceId: digestRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: digestDocId,
        syncSeq: 22,
        version: 1,
        updatedAt: digestRecord.updatedAt,
        data: digestRecord,
      },
      {
        key: `document:${approvalDocId}`,
        entityType: "document",
        entityId: approvalDocId,
        spaceId: approvalRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: approvalDocId,
        syncSeq: 23,
        version: 1,
        updatedAt: approvalRecord.updatedAt,
        data: approvalRecord,
      },
      {
        key: `document:${deniedDocId}`,
        entityType: "document",
        entityId: deniedDocId,
        spaceId: deniedRecord.spaceId,
        scopeRootType: "document",
        scopeRootId: deniedDocId,
        syncSeq: 24,
        version: 1,
        updatedAt: deniedRecord.updatedAt,
        data: deniedRecord,
      },
    ]);

    act(() => {
      dispatchMouseDown(screen.getByTestId(`inbox-row-${clipDocId}`));
      dispatchMouseDown(screen.getByTestId(`inbox-digest-${digestDocId}`));
      dispatchMouseDown(screen.getByTestId(`inbox-approval-${approvalBinding.id}`));
    });

    await screen.waitFor(() => screen.queryClient.getQueryData(inkadeQueryKeys.document(clipDocId)));
    await screen.waitFor(() =>
      screen.queryClient.getQueryData(inkadeQueryKeys.outlineNodes(clipDocId)),
    );
    await screen.waitFor(() => screen.queryClient.getQueryData(inkadeQueryKeys.document(digestDocId)));
    await screen.waitFor(() =>
      screen.queryClient.getQueryData(inkadeQueryKeys.document(approvalDocId)),
    );

    // Narrow scope forbids `spc_forbidden` without caching, navigating, or toasting on aborted press-in.
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_scoped_inbox",
      whoami: {
        ...screen.seedState.whoami,
        scope: {
          permission: "read",
          spaceIds: [clipRecord.spaceId],
          includeDescendants: true,
          allowedEntityTypes: ["document"],
          denyHardDelete: true,
        },
      },
    });
    act(() => {
      dispatchMouseDown(screen.getByTestId(`inbox-row-${deniedDocId}`));
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(deniedDocId))).toBeUndefined();
    expect(screen.routerCalls).toEqual([]);
    expect(useAppStore.getState().toasts).toEqual([]);
  });

  test("fails closed on press-in prefetch when scope.allowedTrustTiers excludes external_clip document", async () => {
    const externalClipDoc = makeReplicaDoc({
      id: asDocumentId("doc_external_clip_trust_1"),
      spaceId: asSpaceId("spc_research"),
      kind: "clip",
      title: "Untrusted Web Clip",
      trustTier: "external_clip",
      tags: ["clip"],
    });
    const externalClipSummary: DocumentSummary = {
      id: externalClipDoc.id,
      workspaceId: externalClipDoc.workspaceId,
      spaceId: externalClipDoc.spaceId,
      kind: externalClipDoc.kind,
      visibility: externalClipDoc.visibility,
      trustTier: externalClipDoc.trustTier,
      title: externalClipDoc.title,
      slug: externalClipDoc.slug,
      dailyDate: externalClipDoc.dailyDate,
      excerpt: externalClipDoc.excerpt,
      tags: externalClipDoc.tags,
      version: externalClipDoc.version,
      pinned: externalClipDoc.pinned,
      unreadAgentUpdate: externalClipDoc.unreadAgentUpdate,
      lastEditedByType: externalClipDoc.lastEditedByType,
      trashedAt: externalClipDoc.trashedAt,
      createdAt: externalClipDoc.createdAt,
      updatedAt: externalClipDoc.updatedAt,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };

    activeScreen = await renderMobileScreen(
      React.createElement(LibraryDocumentRow, {
        doc: externalClipSummary,
        spaceById: new Map(),
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        locale: "en-US",
        hapticsEnabled: false,
      }),
      { isOnline: true },
    );
    const screen = activeScreen;
    screen.queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    await screen.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${externalClipDoc.id}`,
        entityType: "document",
        entityId: externalClipDoc.id,
        spaceId: externalClipDoc.spaceId,
        scopeRootType: "document",
        scopeRootId: externalClipDoc.id,
        syncSeq: 30,
        version: 1,
        updatedAt: externalClipDoc.updatedAt,
        data: externalClipDoc,
      },
    ]);

    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_owner_only",
      whoami: {
        ...screen.seedState.whoami,
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          allowedEntityTypes: ["document"],
          allowedTrustTiers: ["owner_authored"],
          denyHardDelete: true,
        },
      },
    });

    // 1. Direct call with no trustTierHint must still fail closed after post-read trustTier verification
    expect(
      await prefetchMobileDocumentFromReplica({
        queryClient: screen.queryClient,
        documentId: externalClipDoc.id,
        replicaStore: screen.replicaStore,
        spaceIdHint: externalClipDoc.spaceId,
        tagsHint: externalClipDoc.tags,
      }),
    ).toBe(false);
    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(externalClipDoc.id))).toBeUndefined();

    // 2. Press-in on LibraryDocumentRow must not populate queryClient cache for excluded trustTier
    act(() => {
      dispatchMouseDown(screen.getByTestId(`library-doc-row-${externalClipDoc.id}`));
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(screen.queryClient.getQueryData(inkadeQueryKeys.document(externalClipDoc.id))).toBeUndefined();
    expect(screen.routerCalls).toEqual([]);
    expect(useAppStore.getState().toasts).toEqual([]);
  });
});
