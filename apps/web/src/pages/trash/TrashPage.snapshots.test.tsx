import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
  type PaginatedTaskListResponse,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { readPendingDocumentLifecycleIds, SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { act } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  makeTestTask,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TrashPage } from "../TrashPage.tsx";
import { collectEmptyTrashSnapshot, TRASH_QUERY_KEY } from "./trash-pagination.ts";
import { collectEmptyTrashedTasksSnapshot } from "./useTrashedTasksData.ts";

function makeTrashedDoc(id: string, title: string, trashGeneration: string): DocumentSummary {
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
    trashGeneration,
    properties: null,
  };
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

describe("TrashPage generation snapshots and scoped pending restores", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("collectEmptyTrashSnapshot paginates all rows, excludes pending restores, and fails closed", async () => {
    const gen1 = "11111111-1111-4111-8111-111111111111";
    const gen2 = "22222222-2222-4222-8222-222222222222";
    const gen3 = "33333333-3333-4333-8333-333333333333";
    const doc1 = makeTrashedDoc("doc_s1", "One", gen1);
    const doc2 = makeTrashedDoc("doc_s2", "Two", gen2);
    const doc3 = makeTrashedDoc("doc_s3", "Three", gen3);

    const pages: PaginatedDocumentListResponse[] = [
      { documents: [doc1, doc2], total: 3, hasMore: true, nextCursor: "cur_2" },
      { documents: [doc3], total: 3, hasMore: false, nextCursor: null },
    ];
    let calls = 0;
    const snapshot = await collectEmptyTrashSnapshot({
      listPage: () => Promise.resolve(pages[calls++]!),
      pendingRestoreIds: new Set([doc2.id]),
    });
    expect(snapshot).toEqual([
      { id: doc1.id, trashGeneration: gen1, title: "One" },
      { id: doc3.id, trashGeneration: gen3, title: "Three" },
    ]);

    // Missing generation fails closed.
    const missingGenErr = await collectEmptyTrashSnapshot({
      listPage: () => Promise.resolve({ documents: [{ ...doc1, trashGeneration: null }], total: 1, hasMore: false, nextCursor: null }),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(missingGenErr).toBeInstanceOf(Error);

    // Total drift across pages fails closed.
    let driftCall = 0;
    const driftErr = await collectEmptyTrashSnapshot({
      listPage: () =>
        Promise.resolve(
          driftCall++ === 0
            ? { documents: [doc1], total: 2, hasMore: true, nextCursor: "cur_drift_1" }
            : { documents: [doc2], total: 3, hasMore: false, nextCursor: null },
        ),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(driftErr).toBeInstanceOf(Error);

    // Duplicate ID with rotated generation fails closed.
    let dupCall = 0;
    const dupErr = await collectEmptyTrashSnapshot({
      listPage: () =>
        Promise.resolve(
          dupCall++ === 0
            ? { documents: [doc1], total: 2, hasMore: true, nextCursor: "cur_dup_1" }
            : { documents: [makeTrashedDoc("doc_s1", "One", gen2)], total: 2, hasMore: false, nextCursor: null },
        ),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(dupErr).toBeInstanceOf(Error);

    // Incomplete pagination fails closed.
    const emptyHasMoreErr = await collectEmptyTrashSnapshot({
      listPage: () => Promise.resolve({ documents: [], total: 1, hasMore: true, nextCursor: null }),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(emptyHasMoreErr).toBeInstanceOf(Error);
    const shortTotalErr = await collectEmptyTrashSnapshot({
      listPage: () => Promise.resolve({ documents: [doc1], total: 2, hasMore: false, nextCursor: null }),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(shortTotalErr).toBeInstanceOf(Error);
  });

  it("a pending restore followed by a pending re-trash cannot revive the previous remote generation", async () => {
    const outboxStore = new MemoryOutboxStore("ns_retrash");
    const id = asDocumentId("doc_pending_retrash");
    for (const transition of ["restore", "trash"] as const) {
      await outboxStore.enqueue({
        mutationId: `mut_${transition}`, clientId: "client_retrash", clientSeq: transition === "restore" ? 1 : 2,
        partitionKey: `doc:${id}`, dependsOn: [], status: "pending", retryCount: 0, nextRetryAt: 0,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        op: { op: "object.lifecycle", entityType: "document", entityId: id, transition },
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
    }
    expect(await outboxStore.listMutations()).toHaveLength(2);
    const pending = await readPendingDocumentLifecycleIds(outboxStore);
    expect(pending.pendingRestoreIds.has(id)).toBe(true);
  });

  it("empty-trash stops at a repeated page even if the server later returns the remaining IDs", async () => {
    const one = makeTrashedDoc("doc_repeat", "Repeat", crypto.randomUUID());
    const two = makeTrashedDoc("doc_end", "Last", crypto.randomUUID());
    let calls = 0;
    const outcome = await collectEmptyTrashSnapshot({
      listPage: () => {
        calls += 1;
        return Promise.resolve({
          documents: [calls < 3 ? one : two],
          total: 2,
          hasMore: calls < 3,
          nextCursor: calls < 3 ? `cur_repeat_${calls}` : null,
        });
      },
      pendingRestoreIds: new Set(),
    }).then(() => null, (error: unknown) => error);
    expect(outcome).toBeInstanceOf(Error);
    expect(calls).toBe(2);
  });

  it("single-row confirmation submits the opening-time generation even after list rotation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const oldGen = "44444444-4444-4444-8444-444444444444";
    const newGen = "55555555-5555-4555-8555-555555555555";
    let serverDocs = [makeTrashedDoc("doc_snap_1", "Original Target", oldGen)];
    const deleteCalls: Array<{ readonly id: string; readonly opts: unknown }> = [];

    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.listPage = () =>
      Promise.resolve({ documents: serverDocs, total: serverDocs.length, hasMore: false , nextCursor: null });
    client.documents.delete = (id, opts) => {
      deleteCalls.push({ id, opts });
      return Promise.resolve({ deleted: true, id });
    };

    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const row = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-row-doc_snap_1"]'),
        { label: "snapshot row visible" },
      );
      const checkbox = row.querySelector<HTMLElement>('[role="checkbox"]');
      act(() => checkbox?.click());
      await waitForCondition(() => harness!.container.textContent?.includes("1 selected") === true, {
        label: "incarnation selected",
      });
      const hardDelBtn = [...row.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.hardDelete")),
      );
      act(() => hardDelBtn?.click());
      const dialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-hard-delete-confirm"]'),
        { label: "single confirm opened" },
      );

      // Rotate generation AND insert a brand new document while dialog is open.
      serverDocs = [
        makeTrashedDoc("doc_snap_1", "Rotated Target", newGen),
        makeTrashedDoc("doc_snap_new", "Late Arrival", "66666666-6666-4666-8666-666666666666"),
      ];
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: TRASH_QUERY_KEY });
      });
      // Selection must not carry over to the new incarnation.
      await waitForCondition(() => harness!.container.textContent?.includes("1 selected") === false, {
        label: "selection dropped across generation rotation",
      });

      const confirmBtn = [...dialog.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.hardDelete")),
      );
      act(() => confirmBtn?.click());
      await waitForCondition(() => deleteCalls.length === 1, { label: "delete called" });
      expect(deleteCalls).toEqual([
        { id: "doc_snap_1", opts: { hard: true, expectedTrashGeneration: oldGen } },
      ]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("bulk partial failure emits no success toast and empty trash never refetches targets on confirm", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const genA = "77777777-7777-4777-8777-777777777777";
    const genB = "88888888-8888-4888-8888-888888888888";
    const genNew = "99999999-9999-4999-8999-999999999999";
    let serverDocs = [
      makeTrashedDoc("doc_bulk_a", "Bulk A", genA),
      makeTrashedDoc("doc_bulk_b", "Bulk B", genB),
    ];
    let listPageCalls = 0;
    const deleteCalls: Array<{ readonly id: string; readonly opts: unknown }> = [];
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.listPage = () => {
      listPageCalls += 1;
      return Promise.resolve({ documents: serverDocs, total: serverDocs.length, hasMore: false, nextCursor: null });
    };
    client.documents.delete = (id, opts) => {
      deleteCalls.push({ id, opts });
      if (id === "doc_bulk_b") {
        return Promise.reject(new Error("409 conflict"));
      }
      return Promise.resolve({ deleted: true, id });
    };

    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await waitForCondition(() => harness!.container.textContent?.includes("Bulk A") === true, {
        label: "bulk rows rendered",
      });
      const selectAll = harness.container.querySelector<HTMLElement>(
        `[aria-label="${t("trash.selectAll")}"]`,
      );
      act(() => selectAll?.click());
      const bulkBtn = await waitForCondition(
        () =>
          [...harness!.container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes(t("trash.hardDeleteSelected")),
          ) ?? null,
        { label: "bulk delete button visible" },
      );
      act(() => bulkBtn.click());
      const bulkDialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-bulk-hard-delete-confirm"]'),
        { label: "bulk confirm opened" },
      );
      const bulkConfirmBtn = [...bulkDialog.querySelectorAll("button")].find((b) =>
        b.textContent?.trim() === t("trash.hardDelete"),
      );
      act(() => bulkConfirmBtn?.click());
      await waitForCondition(() => errorSpy.mock.calls.length > 0, {
        label: "partial failure surfaced",
      });
      expect(successSpy).not.toHaveBeenCalled();
      expect(harness.container.querySelector('[data-testid="trash-row-doc_bulk_a"]')).toBeNull();
      expect(harness.container.querySelector('[data-testid="trash-row-doc_bulk_b"]')).not.toBeNull();

      // Dismiss bulk dialog before opening empty-trash dialog.
      const cancelBtn = [...bulkDialog.querySelectorAll("button")].find((b) =>
        b.textContent?.trim() === t("common.cancel"),
      );
      act(() => cancelBtn?.click());
      await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-bulk-hard-delete-confirm"]') === null,
        { label: "bulk confirm closed" },
      );

      // Empty trash captures snapshot BEFORE dialog opens, then NEVER re-queries on confirm.
      deleteCalls.length = 0;
      const listBeforeEmpty = listPageCalls;
      const emptyBtn = [...harness.container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrash")),
      );
      act(() => emptyBtn?.click());
      const emptyDialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-empty-confirm"]'),
        { label: "empty trash confirm opened" },
      );
      expect(listPageCalls).toBe(listBeforeEmpty + 1);
      expect(emptyDialog.textContent).toContain("2");

      // Add a new trashed doc AFTER snapshot was taken.
      serverDocs = [...serverDocs, makeTrashedDoc("doc_late", "Late Doc", genNew)];
      const listAtOpen = listPageCalls;
      const emptyConfirmBtn = [...emptyDialog.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrashAction")),
      );
      act(() => emptyConfirmBtn?.click());
      await waitForCondition(() => deleteCalls.length === 2, {
        label: "empty trash submitted snapshot",
      });
      expect(listPageCalls).toBe(listAtOpen);
      expect(deleteCalls.map((c) => c.id).sort()).toEqual(["doc_bulk_a", "doc_bulk_b"]);
    } finally {
      successSpy.mockRestore();
      errorSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("pending restore clears once removed from outbox without permanent masking", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTrashedDoc("doc_unmask_1", "Unmask Me", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.listPage = () =>
      Promise.resolve({ documents: [doc], total: 1, hasMore: false , nextCursor: null });
    const outboxStore = new MemoryOutboxStore("ns_unmask");
    const replicaStore = new MemoryReplicaStore("ns_unmask");
    const engine = new SyncEngine({
      namespace: "ns_unmask",
      replicaStore,
      outboxStore,
      initialOnline: true,
      transport: createSdkSyncTransport(client),
    });
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <TrashPage />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );
    try {
      const row = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-row-doc_unmask_1"]'),
        { label: "initial row shown" },
      );
      const restoreBtn = [...row.querySelectorAll("button")].find((b) =>
        b.textContent?.trim() === t("common.restore"),
      );
      await act(async () => {
        restoreBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-row-doc_unmask_1"]') === null,
        { label: "hidden while pending" },
      );

      // Simulate restore leaving the active outbox (e.g. dead-lettered / failed), then refetch.
      await outboxStore.clearAll();
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: TRASH_QUERY_KEY });
      });
      await engine.stop();
      await handle.rerender(
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <TrashPage key="after-clear" />
        </SyncEngineProvider>,
      );
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-row-doc_unmask_1"]') !== null,
        { label: "row reappears after outbox cleared" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
      await engine.stop();
    }
  });

  it("empty trash over 50 pages deletes across chunks and displays remaining items on partial failure without success toast", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const totalCount = 52;
    const allDocs = Array.from({ length: totalCount }, (_, i) =>
      makeTrashedDoc(
        `doc_over50_${i + 1}`,
        `Item ${i + 1}`,
        `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      ),
    );
    const failId = asDocumentId("doc_over50_5");
    const deletedIds = new Set<string>();
    const deleteAttempts: string[] = [];
    let listCalls = 0;

    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    // Cap each response to 1 row so empty-trash must traverse 52 separate HTTP pages (>50 pages).
    client.documents.listPage = (input) => {
      listCalls += 1;
      const start = input?.cursor ? Number.parseInt(input.cursor.replace("cur_", ""), 10) : 0;
      const remaining = allDocs.filter((d) => !deletedIds.has(d.id));
      const slice = remaining.slice(start, start + 1);
      const next = start + slice.length;
      const hasMore = next < remaining.length;
      return Promise.resolve({
        documents: slice,
        total: remaining.length,
        hasMore,
        nextCursor: hasMore ? `cur_${next}` : null,
      });
    };
    client.documents.delete = (id) => {
      deleteAttempts.push(id);
      if (id === failId) {
        return Promise.reject(new Error("generation rotated"));
      }
      deletedIds.add(id);
      return Promise.resolve({ deleted: true, id });
    };

    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(<TrashPage />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await waitForCondition(() => harness!.container.textContent?.includes("Item 1") === true, {
        label: "initial trash page rendered",
      });
      const emptyBtn = [...harness.container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrash")),
      );
      act(() => emptyBtn?.click());
      const dialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-empty-confirm"]'),
        { label: "empty trash confirm dialog opened after 52 pages" },
      );
      expect(listCalls).toBeGreaterThanOrEqual(53);
      expect(dialog.textContent).toContain("52");

      const confirmBtn = [...dialog.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrashAction")),
      );
      act(() => confirmBtn?.click());

      const banner = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-partial-failure-banner"]'),
        { label: "partial failure banner rendered with remaining count" },
      );
      expect(successSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
      expect(deleteAttempts.length).toBe(52);
      expect(deletedIds.size).toBe(51);
      expect(deletedIds.has(failId)).toBe(false);
      expect(banner.textContent).toContain("51");
      expect(banner.textContent).toContain("1");
      expect(banner.textContent).toContain("Item 5");
    } finally {
      successSpy.mockRestore();
      errorSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("F-P2-11 empty trashed tasks paginates snapshot, handles partial failure without success toast, and fails closed on drift", async () => {
    const task1 = makeTestTask({ id: asTaskId("tsk_snap_1"), title: "Snap Task 1", trashedAt: "2026-12-04T00:00:00.000Z" });
    const task2 = makeTestTask({ id: asTaskId("tsk_snap_2"), title: "Snap Task 2", trashedAt: "2026-12-04T00:01:00.000Z" });
    const pages: PaginatedTaskListResponse[] = [
      { tasks: [task1], total: 2, hasMore: true, nextCursor: "tcur_1" },
      { tasks: [task2], total: 2, hasMore: false, nextCursor: null },
    ];
    let idx = 0;
    const snap = await collectEmptyTrashedTasksSnapshot({
      listPage: () => Promise.resolve(pages[idx++]!),
    });
    expect(snap).toEqual([
      { id: task1.id, title: "Snap Task 1" },
      { id: task2.id, title: "Snap Task 2" },
    ]);

    let driftIdx = 0;
    const driftErr = await collectEmptyTrashedTasksSnapshot({
      listPage: () =>
        Promise.resolve(
          driftIdx++ === 0
            ? { tasks: [task1], total: 2, hasMore: true, nextCursor: "d_1" }
            : { tasks: [task2], total: 3, hasMore: false, nextCursor: null },
        ),
    }).then(() => null, (err: unknown) => err);
    expect(driftErr).toBeInstanceOf(Error);

    harness = installWebDomHarness({ locale: "en-US" });
    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const deleted: string[] = [];
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.listPage = () =>
      Promise.resolve({ documents: [], total: 0, hasMore: false, nextCursor: null });
    client.tasks.listPage = () =>
      Promise.resolve({ tasks: [task1, task2], total: 2, hasMore: false, nextCursor: null });
    client.tasks.delete = (id) => {
      if (id === task2.id) return Promise.reject(new Error("delete blocked"));
      deleted.push(id);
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
        { label: "tasks tab" },
      );
      act(() => tasksTab.click());
      await waitForCondition(
        () => harness!.container.querySelector(`[data-testid="trash-task-row-${task1.id}"]`),
        { label: "trashed task rows loaded" },
      );
      const emptyBtn = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrash")),
      );
      act(() => emptyBtn?.click());
      const dialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-empty-tasks-confirm"]'),
        { label: "empty tasks confirm dialog" },
      );
      const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(t("trash.emptyTrashAction")),
      );
      act(() => confirmBtn?.click());
      const banner = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="trash-partial-failure-banner"]'),
        { label: "tasks partial failure banner" },
      );
      expect(successSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
      expect(deleted).toEqual([task1.id]);
      expect(banner.textContent).toContain("Snap Task 2");
    } finally {
      successSpy.mockRestore();
      errorSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("C-P1-14/47/48: online SyncEngineProvider with empty task replica fetches remote soft-deleted tasks and handles hard-delete 403 without unhandledrejection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const trashedTask = makeTestTask({
      id: asTaskId("tsk_online_trash_1"),
      title: "Online Soft Deleted Task",
      trashedAt: "2026-12-05T00:00:00.000Z",
    });
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.listPage = () =>
      Promise.resolve({ documents: [], total: 0, hasMore: false, nextCursor: null });
    client.tasks.listPage = () =>
      Promise.resolve({ tasks: [trashedTask], total: 1, hasMore: false, nextCursor: null });
    client.tasks.delete = () =>
      Promise.reject(new InkadeApiError(403, "HARD_DELETE_BLOCKED", "Hard delete forbidden"));

    const outboxStore = new MemoryOutboxStore("ns_trash_tasks_online");
    const replicaStore = new MemoryReplicaStore("ns_trash_tasks_online");
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "epoch_1",
      lastSeq: 1,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "idle",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
      protocolVersion: 4,
      workspaceSchemaVersion: 1,
      entityTypeManifestHash: null,
      lastError: null,
      schemaDigest: null,
      pendingRebootstrapReason: null,
    } as never);
    const engine = new SyncEngine({
      namespace: "ns_trash_tasks_online",
      replicaStore,
      outboxStore,
      initialOnline: true,
      transport: createSdkSyncTransport(client),
    });

    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const queryClient = makeTrashQueryClient();
    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <TrashPage />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );
    try {
      const tasksTab = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="trash-tab-tasks"]'),
        { label: "tasks tab online" },
      );
      act(() => tasksTab.click());
      const row = await waitForCondition(
        () => harness!.container.querySelector(`[data-testid="trash-task-row-${trashedTask.id}"]`),
        { label: "online soft-deleted task fetched via forceRemote" },
      );
      expect(row.textContent).toContain("Online Soft Deleted Task");

      const hardDeleteBtn = row.querySelector<HTMLButtonElement>(
        `[data-testid="trash-task-hard-delete-${trashedTask.id}"]`,
      );
      act(() => hardDeleteBtn?.click());
      const dialog = await waitForCondition(
        () => harness!.document.querySelector('[data-testid="trash-task-hard-delete-confirm"]'),
        { label: "single task hard delete confirm dialog" },
      );
      const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(t("trash.taskHardDelete")),
      );
      await act(async () => {
        confirmBtn?.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(rejections).toHaveLength(0);
      expect(
        harness.document.querySelector('[data-testid="trash-task-hard-delete-confirm"]'),
      ).not.toBeNull();
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await engine.stop();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
