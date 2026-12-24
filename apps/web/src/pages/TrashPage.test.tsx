import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type DocumentRecord,
  type DocumentSummary,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/client-runtime";
import { createSdkSyncTransport, MemoryOutboxStore, MemoryReplicaStore, SyncEngine } from "@inkade/sync-engine";
import { TRASH_QUERY_KEY } from "./trash/trash-pagination.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  makeTestTask,
} from "../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../test-utils/render-with-app.tsx";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { buildWorkspaceTabFromMatches } from "../features/shell/route-meta.ts";
import { TrashPage } from "./TrashPage.tsx";

function makeTrashedDoc(id: string, title: string): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title,
      slug: id,
      excerpt: title,
      trashedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    }),
    properties: null,
  };
}

function createStatefulTrashClient(params: {
  readonly initialDocs: DocumentSummary[];
  readonly pageSize: number;
  readonly onRestore?: (id: string) => Promise<DocumentRecord>;
}) {
  const serverDocs = [...params.initialDocs];
  const requestedUrls: string[] = [];

  const client = createTestInkadeClient((input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);
    if (url.includes("/api/v1/documents")) {
      const parsed = new URL(url);
      const cursor = parsed.searchParams.get("cursor");
      const start = cursor
        ? (() => {
            const idx = serverDocs.findIndex((d) => d.id === cursor);
            return idx >= 0 ? idx + 1 : 0;
          })()
        : 0;
      const slice = serverDocs.slice(start, start + params.pageSize);
      const hasMore = start + slice.length < serverDocs.length;
      const nextCursor = hasMore ? (slice[slice.length - 1]?.id ?? null) : null;
      return Promise.resolve(
        new Response(
          JSON.stringify({ documents: slice, total: serverDocs.length, hasMore, nextCursor }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  });

  if (params.onRestore) {
    client.documents.restore = params.onRestore;
  } else {
    client.documents.restore = (id) => {
      const idx = serverDocs.findIndex((d) => d.id === id);
      const removed = idx >= 0 ? serverDocs.splice(idx, 1)[0]! : makeTrashedDoc(id, id);
      return Promise.resolve({ ...removed, trashedAt: null, contentMarkdown: "", contentText: "" });
    };
  }

  return { client, serverDocs, requestedUrls };
}

function makeTrashQueryClient() {
  const space = makeTestSpace({
    id: asSpaceId("spc_1"),
    workspaceId: asWorkspaceId("ws_1"),
    name: "Notes",
    slug: "notes",
    color: "slate",
    defaultKind: "article",
  });
  const qc = createTestQueryClient();
  qc.setDefaultOptions({
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
  });
  qc.setQueryData(inkadeQueryKeys.whoami(), {
    principalId: "usr_1",
    effectiveSummary: { permission: "admin", denyHardDelete: false },
  });
  qc.setQueryData(inkadeQueryKeys.spaces(true), [space]);
  return qc;
}

describe("TrashPage server trashedOnly pagination and row-level loading isolation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("queries trashedOnly, isolates per-row restore loading, and preserves boundary rows after local restore", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeTrashedDoc("doc_trash_1", "Trashed Note One");
    const doc2 = makeTrashedDoc("doc_trash_2", "Trashed Note Two");
    const doc3 = makeTrashedDoc("doc_trash_3", "Trashed Note Three");

    let resolveRestore!: (doc: DocumentRecord) => void;
    const { client, serverDocs, requestedUrls } = createStatefulTrashClient({
      initialDocs: [doc1, doc2, doc3],
      pageSize: 2,
      onRestore: (id) =>
        new Promise<DocumentRecord>((resolve) => {
          resolveRestore = (restored) => {
            const idx = serverDocs.findIndex((d) => d.id === id);
            if (idx >= 0) serverDocs.splice(idx, 1);
            resolve(restored);
          };
        }),
    });

    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("Trashed Note One"), {
        label: "initial trash page render",
      });

      const docRequests = requestedUrls.filter((u) => u.includes("/api/v1/documents"));
      expect(docRequests.some((u) => u.includes("trashedOnly=true"))).toBe(true);
      expect(docRequests.some((u) => u.includes("includeTrashed=true"))).toBe(false);
      expect(container.textContent).toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("3");

      // Click Restore on the first row only
      const restoreButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(restoreButtons.length).toBe(2);

      act(() => {
        restoreButtons[0]!.click();
      });
      await waitForCondition(() => container.querySelector("[data-loading]") !== null, {
        label: "row 1 restore loading state",
      });

      // Only row 1 restore button becomes loading/disabled; row 2 stays enabled!
      const updatedRestoreButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(updatedRestoreButtons[0]?.hasAttribute("data-loading")).toBe(true);
      expect(updatedRestoreButtons[0]?.hasAttribute("disabled")).toBe(true);
      expect(updatedRestoreButtons[1]?.hasAttribute("data-loading")).toBe(false);
      expect(updatedRestoreButtons[1]?.hasAttribute("disabled")).toBe(false);

      await act(async () => {
        resolveRestore({
          ...doc1,
          trashedAt: null,
          contentMarkdown: "",
          contentText: "",
        });
        await Promise.resolve();
      });
      await waitForCondition(
        () => !(container.textContent ?? "").includes("Trashed Note One"),
        { label: "doc1 removed after restore" },
      );

      // If Load more is still shown (e.g. cache-only update), click it; either way doc2 + doc3 must both be visible
      const loadMoreBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      if (loadMoreBtn) {
        act(() => {
          loadMoreBtn.click();
        });
      }
      await waitForCondition(() => (container.textContent ?? "").includes("Trashed Note Three"), {
        label: "doc3 visible after restore/load more",
      });

      expect(container.textContent).not.toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("Trashed Note Three");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("does not skip boundary item doc3 after restoring doc1 in a 4-item trash list and clicking Load More", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeTrashedDoc("doc_trash_1", "Trashed Note One");
    const doc2 = makeTrashedDoc("doc_trash_2", "Trashed Note Two");
    const doc3 = makeTrashedDoc("doc_trash_3", "Trashed Note Three");
    const doc4 = makeTrashedDoc("doc_trash_4", "Trashed Note Four");

    const { client } = createStatefulTrashClient({
      initialDocs: [doc1, doc2, doc3, doc4],
      pageSize: 2,
    });
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("Trashed Note One"), {
        label: "4-item trash initial render",
      });

      const restoreDoc1Btn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(restoreDoc1Btn).toBeDefined();
      act(() => {
        restoreDoc1Btn!.click();
      });
      await waitForCondition(
        () => !(container.textContent ?? "").includes("Trashed Note One"),
        { label: "doc1 restored" },
      );

      const loadMoreAfterRestore = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      expect(loadMoreAfterRestore).toBeDefined();
      act(() => {
        loadMoreAfterRestore!.click();
      });
      await waitForCondition(() => (container.textContent ?? "").includes("Trashed Note Four"), {
        label: "doc4 loaded without skipping doc3",
      });

      expect(container.textContent).not.toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("Trashed Note Three");
      expect(container.textContent).toContain("Trashed Note Four");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("rewinds pagination when external concurrent deletion shrinks total before Load More", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeTrashedDoc("doc_ext_1", "External One");
    const doc2 = makeTrashedDoc("doc_ext_2", "External Two");
    const doc3 = makeTrashedDoc("doc_ext_3", "External Three");
    const doc4 = makeTrashedDoc("doc_ext_4", "External Four");

    const { client, serverDocs, requestedUrls } = createStatefulTrashClient({
      initialDocs: [doc1, doc2, doc3, doc4],
      pageSize: 2,
    });
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("External One"), {
        label: "concurrent deletion initial render",
      });
      expect(container.textContent).toContain("External One");
      expect(container.textContent).toContain("External Two");
      expect(container.textContent).toContain("4");

      // Another tab/agent quietly deletes/restores doc1 without notifying this client
      serverDocs.splice(0, 1);
      expect(serverDocs.map((d) => d.id)).toEqual([doc2.id, doc3.id, doc4.id]);

      const loadMoreBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      expect(loadMoreBtn).toBeDefined();

      act(() => {
        loadMoreBtn!.click();
      });
      await waitForCondition(() => (container.textContent ?? "").includes("External Four"), {
        label: "pagination rewind loads External Four",
      });

      // Keyset cursor loads External Three & External Four with zero skipped rows even after external delete
      expect(requestedUrls.some((u) => u.includes(`cursor=${doc2.id}`))).toBe(true);
      expect(requestedUrls.some((u) => u.includes("offset="))).toBe(false);
      expect(container.textContent).toContain("External Three");
      expect(container.textContent).toContain("External Four");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("opens unified right-click EntityContextMenu on trash rows with Restore and Hard Delete danger tone", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = {
      ...makeTrashedDoc("doc_ctx_trash_1", "Trash Menu Target"),
      trashGeneration: "9a3f9490-0eb4-4085-aa26-bcfa77b25116",
    };
    let restoredId: string | null = null;
    const { client } = createStatefulTrashClient({
      initialDocs: [doc1],
      pageSize: 10,
      onRestore: (id) => {
        restoredId = id;
        return Promise.resolve({ ...doc1, trashedAt: null, contentMarkdown: "", contentText: "" });
      },
    });
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const titleEl = await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll("span")).find((el) =>
            el.textContent?.includes("Trash Menu Target"),
          ) ?? null,
        { label: "trash row rendered" },
      );
      act(() => {
        titleEl.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      });
      const menu = await waitForCondition(
        () => harness!.document.querySelector('[role="menu"]'),
        { label: "trash context menu opened" },
      );
      expect(menu.querySelector('[data-tone="danger"]')?.textContent).toContain("Delete permanently");
      const restoreItem = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) =>
        el.textContent?.includes("Restore"),
      );
      expect(restoreItem).toBeDefined();
      act(() => {
        restoreItem?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await waitForCondition(() => restoredId, { label: "restored via context menu" });
      expect(restoredId as string | null).toBe(doc1.id);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
  it("pending restore clears the trash row and selection despite a stale remote page", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const first = { ...makeTrashedDoc("doc_restore_pending_1", "Restore pending"),
      trashGeneration: "10a3f949-0eb4-4085-aa26-bcfa77b25116" };
    const other = { ...makeTrashedDoc("doc_restore_pending_2", "Keep this row"),
      trashGeneration: "388d37dc-927e-42fa-9b6a-b1d136b64252" };
    const { client, serverDocs } = createStatefulTrashClient({ initialDocs: [first, other], pageSize: 10 });
    const namespace = "ns_trash_pending";
    const outboxStore = new MemoryOutboxStore(namespace);
    const replicaStore = new MemoryReplicaStore(namespace);
    // Online reads, no push worker: the server still returns the old generation after enqueue.
    const engine = new SyncEngine({
      namespace, replicaStore, outboxStore, initialOnline: true, transport: createSdkSyncTransport(client),
    });
    const queryClient = makeTrashQueryClient();
    const { container } = harness;
    const page = (key: string) => (
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <TrashPage key={key} />
      </SyncEngineProvider>
    );
    const handle = await renderWithApp(page("initial"), { container, client, queryClient });
    const row = () => container.querySelector(`[data-testid="trash-row-${first.id}"]`);
    const selected = () => container.textContent?.includes("Restore selected") === true;
    try {
      await waitForCondition(() => row() !== null, { label: "pending restore fixture" });
      const checkbox = row()?.querySelector<HTMLElement>('[role="checkbox"]');
      if (!checkbox) throw new Error("Missing row checkbox");
      act(() => checkbox.click());
      await waitForCondition(selected, { label: "restore target selected" });
      const restore = [...(row()?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.trim() === t("common.restore"));
      if (!restore) throw new Error("Missing row restore");
      expect(queryClient.getQueryData(inkadeQueryKeys.document(first.id))).toBeUndefined();
      expect(await replicaStore.getEntity("document", first.id)).toBeNull();
      await act(async () => {
        restore.click();
        await Promise.resolve();
      });
      await waitForCondition(() => queryClient.isMutating() === 0, { label: "local restore settled" });
      const queued = await outboxStore.listMutations();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.op).toMatchObject({
        op: "object.lifecycle", entityType: "document", entityId: first.id, transition: "restore",
      });
      await waitForCondition(() => !row() && !selected(), { label: "restore clears row and selection" });
      serverDocs[1] = { ...other, title: "Still visible after refetch" };
      await handle.rerender(page("remount"));
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: TRASH_QUERY_KEY });
      });
      await waitForCondition(() => container.textContent?.includes("Still visible after refetch") === true,
        { label: "stale page reached the UI" });
      expect(serverDocs[0]).toEqual(first);
      expect(row()).toBeNull();
      expect(selected()).toBe(false);
      expect(await outboxStore.listMutations()).toHaveLength(1);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
      await engine.stop();
    }
  });

  it("bulk-selects trashed documents and restores them through the local-first path", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeTrashedDoc("doc_bulk_1", "Bulk One");
    const doc2 = makeTrashedDoc("doc_bulk_2", "Bulk Two");
    const restoredIds: string[] = [];
    const { client } = createStatefulTrashClient({
      initialDocs: [doc1, doc2],
      pageSize: 10,
      onRestore: (id) => {
        restoredIds.push(id);
        return Promise.resolve({ ...doc1, id: id as typeof doc1.id, trashedAt: null, contentMarkdown: "", contentText: "" });
      },
    });
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("Bulk One"), {
        label: "bulk trash initial render",
      });
      const selectAll = container.querySelector<HTMLElement>(
        '[aria-label="Select all trashed items"]',
      );
      expect(selectAll).not.toBeNull();
      act(() => {
        selectAll!.click();
      });
      await waitForCondition(
        () => [...container.querySelectorAll("button")].some((btn) => btn.textContent?.includes("Restore selected")),
        { label: "bulk restore action visible" },
      );
      const restoreSelected = [...container.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Restore selected"),
      );
      act(() => {
        restoreSelected!.click();
      });
      await waitForCondition(
        () => !(container.textContent ?? "").includes("Bulk One") && !(container.textContent ?? "").includes("Bulk Two"),
        { label: "bulk restore removes both rows" },
      );
      expect(restoredIds.sort()).toEqual([doc1.id, doc2.id].sort());
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("bulk restore uses bounded batches, removes each success immediately, and reports partial failures", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docs = Array.from({ length: 12 }, (_, index) =>
      makeTrashedDoc(`doc_partial_${index + 1}`, `Partial-${index + 1}-end`),
    );
    const restoredIds: string[] = [];
    const failedId = docs[10]!.id;
    const { client } = createStatefulTrashClient({
      initialDocs: docs,
      pageSize: 20,
      onRestore: (id) => {
        restoredIds.push(id);
        if (id === failedId) return Promise.reject(new Error("restore exploded"));
        return Promise.resolve({
          ...docs.find((doc) => doc.id === id)!,
          trashedAt: null,
          contentMarkdown: "",
          contentText: "",
        });
      },
    });
    const queryClient = makeTrashQueryClient();
    const errorSpy = spyOn(inkadeNotifier, "error");
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("Partial-1-end"), {
        label: "partial failure trash render",
      });
      const selectAll = container.querySelector<HTMLElement>('[aria-label="Select all trashed items"]');
      act(() => {
        selectAll!.click();
      });
      const restoreSelected = await waitForCondition(
        () =>
          [...container.querySelectorAll("button")].find((btn) =>
            btn.textContent?.includes("Restore selected"),
          ),
        { label: "bulk restore action available" },
      );
      act(() => {
        restoreSelected.click();
      });
      await waitForCondition(
        () => !(container.textContent ?? "").includes("Partial-1-end") &&
          errorSpy.mock.calls.length > 0,
        { label: "partial restore settled" },
      );
      expect(restoredIds).toHaveLength(12);
      expect(container.textContent).toContain("Partial-11-end");
      expect(container.textContent).toContain("1 selected");
      const errorTitle = String(errorSpy.mock.calls[0]?.[0] ?? "");
      expect(errorTitle).toContain("Restored 11 documents; 1 failed to restore");
      // Successful rows were cleared from cache; the failed row remains in trash.
      expect(container.textContent).not.toContain("Partial-10-end");
      expect(container.textContent).toContain("Partial-11-end");
    } finally {
      errorSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("hides bulk and empty-trash hard delete when denyHardDelete is enforced", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeTrashedDoc("doc_policy_1", "Policy One");
    const { client } = createStatefulTrashClient({ initialDocs: [doc1], pageSize: 10 });
    const queryClient = makeTrashQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      effectiveSummary: { permission: "admin", denyHardDelete: true },
    });
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(() => (container.textContent ?? "").includes("Policy One"), {
        label: "deny-hard-delete trash render",
      });
      expect(container.textContent).not.toContain("Empty trash");
      expect(container.textContent).not.toContain(t("agentControl.scopeNoHardDelete"));
      const rowCheckbox = container.querySelector<HTMLElement>(
        '[aria-label="Select Policy One"]',
      );
      act(() => {
        rowCheckbox!.click();
      });
      await waitForCondition(
        () => (container.textContent ?? "").includes("1 selected"),
        { label: "bulk selection count" },
      );
      expect(container.textContent).not.toContain("Delete selected permanently");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("sets localized tabs.trash route tab metadata and provides Open action in restore toast navigating to restored doc", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/trash", locale: "en-US" });
    harness.window.scrollTo = () => {};
    initInkadeI18n("en-US");
    const doc1 = makeTrashedDoc("doc_trash_open_w2", "Restorable Spec");
    const tab = buildWorkspaceTabFromMatches(
      [{ pathname: "/trash", staticData: { tabTitleKey: "tabs.trash", tabKind: "other" } }],
      "/trash",
      "",
      t,
      new Map(),
    );
    expect(tab).toEqual({
      path: "/trash",
      routeKind: "other",
      title: "Trash",
    });

    const { client } = createStatefulTrashClient({ initialDocs: [doc1], pageSize: 20 });
    const queryClient = makeTrashQueryClient();
    const withActionSpy = spyOn(inkadeNotifier, "withAction");

    const rootRoute = createRootRoute();
    const trashRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/trash",
      component: TrashPage,
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <div data-testid="restored-doc-route" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([trashRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: ["/trash"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const restoreBtn = await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
            btn.textContent?.includes("Restore"),
          ) ?? null,
        { label: "trash restore button rendered" },
      );
      act(() => {
        restoreBtn.click();
      });

      await waitForCondition(() => (withActionSpy.mock.calls.length > 0 ? true : null), {
        label: "restore toast with Open action triggered",
      });
      const toastCall = withActionSpy.mock.calls[0]?.[0];
      expect(toastCall?.actionLabel).toBe("Open");
      act(() => {
        toastCall?.onAction();
      });
      await waitForCondition(
        () => (router.state.location.pathname === `/docs/${doc1.id}` ? true : null),
        { label: "restore toast Open action navigated to restored doc" },
      );
    } finally {
      withActionSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("distinguishes select-all-loaded from empty-trash when hasNextPage is true and shows nested space path (W43)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const parentSpace = makeTestSpace({
      id: asSpaceId("spc_parent"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Work",
      slug: "work",
      color: "slate",
      defaultKind: "article",
    });
    const childSpace = makeTestSpace({
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      parentId: asSpaceId("spc_parent"),
      name: "Specs",
      slug: "specs",
      color: "slate",
      defaultKind: "article",
    });
    const docs = [
      makeTrashedDoc("doc_p_1", "First Page Note"),
      makeTrashedDoc("doc_p_2", "Second Page Note"),
      makeTrashedDoc("doc_p_3", "Third Page Note"),
    ];
    const { client } = createStatefulTrashClient({ initialDocs: docs, pageSize: 2 });
    const queryClient = makeTrashQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.spaces(true), [parentSpace, childSpace]);

    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await waitForCondition(
        () => (harness!.container.textContent ?? "").includes("First Page Note"),
        { label: "paginated trash rendered" },
      );
      expect(harness.container.textContent).toContain("Work / Specs");
      const selectAllLoaded = harness.container.querySelector<HTMLElement>(
        '[aria-label="Select all loaded (2)"]',
      );
      expect(selectAllLoaded).not.toBeNull();
      act(() => {
        selectAllLoaded!.click();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-loaded-only-hint"]'),
        { label: "loaded-only hint visible" },
      );
      expect(harness.container.textContent).toContain("Only the 2 loaded items are selected; 1 unloaded items are excluded");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("shows offline unavailable state instead of empty trash when sync engine is offline with no rows (W43)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const namespace = "ns_trash_offline_w43";
    const replicaStore = new MemoryReplicaStore(namespace);
    const outboxStore = new MemoryOutboxStore(namespace);
    const { client } = createStatefulTrashClient({ initialDocs: [], pageSize: 10 });
    const transport = createSdkSyncTransport(client);
    const engine = new SyncEngine({
      namespace,
      transport,
      replicaStore,
      outboxStore,
      initialOnline: false,
    });

    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <TrashPage />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-offline-state"]'),
        { label: "trash offline state rendered" },
      );
      expect(harness.container.querySelector('[data-testid="trash-offline-banner"]')).toBeNull();
      expect(harness.container.textContent).not.toContain("Trash is empty");
      expect(harness.container.textContent).toContain("Trash unavailable while offline");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
      await engine.stop();
    }
  });

  it("F-P2-11 Tasks tab lists soft-deleted tasks with single restore and hard delete", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const trashedTaskA = makeTestTask({
      id: asTaskId("tsk_trash_a"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      title: "Trashed Task Alpha",
      trashedAt: "2026-12-04T00:00:00.000Z",
    });
    const trashedTaskB = makeTestTask({
      id: asTaskId("tsk_trash_b"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      title: "Trashed Task Beta",
      trashedAt: "2026-12-04T01:00:00.000Z",
    });
    const taskRequests: string[] = [];
    const restored: string[] = [];
    const hardDeleted: string[] = [];

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0, hasMore: false, nextCursor: null }), { status: 200 }));
      }
      if (url.includes("/api/v1/tasks")) {
        taskRequests.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({ tasks: [trashedTaskA, trashedTaskB], total: 2, hasMore: false, nextCursor: null }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    client.tasks.restore = (id) => {
      restored.push(id);
      return Promise.resolve({ ...trashedTaskA, id, trashedAt: null });
    };
    client.tasks.delete = (id, opts) => {
      if (opts?.hard) hardDeleted.push(id);
      return Promise.resolve({ deleted: true, id });
    };

    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const tasksTab = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="trash-tab-tasks"]'),
        { label: "tasks tab button" },
      );
      act(() => tasksTab.click());
      await waitForCondition(
        () => harness!.container.querySelector(`[data-testid="trash-task-row-${trashedTaskA.id}"]`),
        { label: "trashed task alpha row rendered" },
      );
      expect(taskRequests.some((u) => u.includes("trashedOnly=true"))).toBe(true);

      const restoreBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="trash-task-restore-${trashedTaskA.id}"]`,
      )!;
      act(() => restoreBtn.click());
      await waitForCondition(() => restored.length === 1, { label: "task restore called" });
      expect(restored).toEqual([trashedTaskA.id]);
      await waitForCondition(
        () => harness!.container.querySelector(`[data-testid="trash-task-row-${trashedTaskA.id}"]`) === null,
        { label: "restored task row removed" },
      );

      const hardDelBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="trash-task-hard-delete-${trashedTaskB.id}"]`,
      )!;
      act(() => hardDelBtn.click());
      const confirmDialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-task-hard-delete-confirm"]'),
        { label: "task hard delete confirmation dialog" },
      );
      const confirmBtn = [...confirmDialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(t("trash.taskHardDelete")),
      );
      act(() => confirmBtn?.click());
      await waitForCondition(() => hardDeleted.length === 1, { label: "task hard delete called" });
      expect(hardDeleted).toEqual([trashedTaskB.id]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
