import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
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

let MobileRow: typeof import("../components/native/MobileRow.tsx").MobileRow;
let LibraryDocumentRow: typeof import("../features/library/LibraryDocumentRow.tsx").LibraryDocumentRow;
let SearchResultRow: typeof import("../features/search/SearchResultRow.tsx").SearchResultRow;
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
});
