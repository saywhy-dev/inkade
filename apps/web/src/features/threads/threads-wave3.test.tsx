import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type TaskId,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { resetPreferencesStoreForTests } from "../shell/preferences-store.test-support.ts";
import { formatBoundTargetDisplay, ThreadBindingProperties } from "./ThreadBindingProperties.tsx";
import {
  openBindingTarget,
  openConflictTarget,
  resolveThreadsEmptyState,
} from "./thread-projections.ts";
import { ThreadsView } from "./ThreadsView.tsx";

function createThreadsTestClient(options: {
  readonly bindings: readonly AdeThreadBinding[];
  readonly docs?: readonly DocumentRecord[] | undefined;
}) {
  const client = createTestInkadeClient((input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/whoami")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            principalId: "usr_1",
            principalKind: "user",
            workspaceRole: "editor",
            workspaceId: asWorkspaceId("ws_default"),
            scope: { permission: "write", spaceIds: "*" },
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });
  client.spaces.list = () =>
    Promise.resolve([makeTestSpace({ id: asSpaceId("spc_res"), name: "Research" })]);
  client.documents.list = () => Promise.resolve([...(options.docs ?? [])]);
  client.threadBindings.list = () => Promise.resolve([...options.bindings]);
  return client;
}

describe("Threads Wave 3.3 remediation (empty states & nod_* masking)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("resets process-global preferences store on harness install, reset, and cleanup", () => {
    resetPreferencesStoreForTests();
    usePreferencesStore.getState().updatePreferences({ threads: { viewMode: "conflicts" } });
    expect(usePreferencesStore.getState().preferences.threads.viewMode).toBe("conflicts");

    const localHarness = installWebDomHarness({ locale: "en-US" });
    try {
      expect(usePreferencesStore.getState().preferences.threads.viewMode).toBe("status");

      usePreferencesStore.getState().updatePreferences({ threads: { viewMode: "conflicts" } });
      localHarness.reset();
      expect(usePreferencesStore.getState().preferences.threads.viewMode).toBe("status");

      usePreferencesStore.getState().updatePreferences({ threads: { viewMode: "conflicts" } });
    } finally {
      localHarness.cleanup();
    }

    expect(usePreferencesStore.getState().preferences.threads.viewMode).toBe("status");
  });

  it("distinguishes loading, error, no_threads_yet, queue_clear, and filtered_empty in resolveThreadsEmptyState", () => {
    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 0,
        visibleBindingsCount: 0,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "",
        isPending: true,
      }),
    ).toBe("loading");

    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 0,
        visibleBindingsCount: 0,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "",
        isError: true,
      }),
    ).toBe("error");

    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 0,
        visibleBindingsCount: 0,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "",
      }),
    ).toBe("no_threads_yet");

    // Switching to "needs_me" with running/completed bindings is queue_clear, NOT filtered_empty!
    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 2,
        visibleBindingsCount: 0,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "",
      }),
    ).toBe("queue_clear");

    // Adding a search query or host kind filter produces filtered_empty.
    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 1,
        visibleBindingsCount: 0,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "missing",
      }),
    ).toBe("filtered_empty");

    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 1,
        visibleBindingsCount: 0,
        kindFilter: "codex",
        askView: "needs_me",
        searchText: "",
      }),
    ).toBe("filtered_empty");

    expect(
      resolveThreadsEmptyState({
        totalBindingsCount: 2,
        visibleBindingsCount: 1,
        kindFilter: "all",
        askView: "needs_me",
        searchText: "",
      }),
    ).toBe("none");
  });

  it("never renders a dead Reset filters button when database has zero threads even if Waiting on me tab is selected", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const client = createThreadsTestClient({ bindings: [] });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ThreadsView />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => h.container.querySelector('[data-testid="threads-detail-clean-empty"]') !== null,
        { label: "threads zero-bindings clean empty state" },
      );

      const waitingBtn = Array.from(h.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Waiting on me"),
      );
      expect(waitingBtn).toBeDefined();
      act(() => {
        waitingBtn?.click();
      });

      await waitForCondition(
        () => h.container.querySelector('[data-testid="threads-master-clean-empty"]') !== null,
        { label: "master stays on no_threads_yet when total bindings is zero" },
      );
      expect(h.container.textContent).not.toContain("Reset filters");
      expect(h.container.textContent).not.toContain("No matching linked threads");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("shows queue_clear with shortcut to running threads when needs_me has zero pending asks, and only resets search/kind without leaving needs_me on filtered_empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const doc = makeTestDoc({
      id: asDocumentId("doc_arch_1"),
      title: "Architecture Design",
    });
    const runningBinding = makeTestBinding({
      id: asThreadBindingId("bnd_run_1"),
      target: { entityType: "document", entityId: doc.id },
      targetTitle: doc.title,
      title: "Background Sync Thread",
      status: "running",
      pendingApproval: null,
    });
    const client = createThreadsTestClient({
      bindings: [runningBinding],
      docs: [doc],
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ThreadsView />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => Boolean(h.container.textContent?.includes("Background Sync Thread")),
        { label: "existing running binding rendered" },
      );

      const waitingBtn = Array.from(h.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Waiting on me"),
      );
      expect(waitingBtn).toBeDefined();
      act(() => {
        waitingBtn?.click();
      });

      // Must show queue_clear (NOT filtered_empty!) with a shortcut to running threads.
      const viewRunningBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="threads-detail-view-running-btn"]'),
        { label: "detail pane shows queue_clear with View running shortcut" },
      );
      expect(h.container.textContent).toContain("Nothing waiting on you");
      expect(h.container.textContent).not.toContain("No matching linked threads");
      expect(h.container.querySelector('[data-testid="threads-detail-reset-filters-btn"]')).toBeNull();

      // Overlay a search query while staying in needs_me -> switches to filtered_empty.
      const searchInput = h.container.querySelector<HTMLInputElement>('input[type="text"], input:not([type])');
      expect(searchInput).not.toBeNull();
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(searchInput, "nonexistent");
        searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const resetBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="threads-detail-reset-filters-btn"]'),
        { label: "filtered_empty rendered when search overlaid on needs_me" },
      );

      // Clicking Reset filters clears ONLY search/kind and stays on needs_me (back to queue_clear).
      act(() => {
        resetBtn.click();
      });
      await waitForCondition(
        () => h.container.querySelector('[data-testid="threads-detail-queue-clear"]') !== null,
        { label: "reset returns to needs_me queue_clear instead of jumping to All" },
      );
      expect(waitingBtn?.getAttribute("aria-pressed")).toBe("true");

      // Clicking View running jumps straight to the running thread.
      act(() => {
        h.container.querySelector<HTMLButtonElement>('[data-testid="threads-detail-view-running-btn"]')?.click();
      });
      await waitForCondition(
        () => Boolean(h.container.textContent?.includes("Background Sync Thread")),
        { label: "View running shortcut reveals running thread" },
      );
      void viewRunningBtn;
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders an error state with retry action when thread list fails instead of claiming queue clear", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    let shouldFail = true;
    const runningBinding = makeTestBinding({
      id: asThreadBindingId("bnd_recover_1"),
      title: "Recovered Thread",
      status: "running",
    });
    const client = createThreadsTestClient({ bindings: [runningBinding] });
    client.threadBindings.list = () =>
      shouldFail ? Promise.reject(new Error("network down")) : Promise.resolve([runningBinding]);

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ThreadsView />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      const retryBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="threads-detail-retry-btn"]'),
        { label: "error state with retry button" },
      );
      expect(h.container.textContent).not.toContain("Nothing waiting on you");
      expect(h.container.textContent).not.toContain("No linked AI threads yet");

      shouldFail = false;
      act(() => {
        retryBtn.click();
      });
      await waitForCondition(
        () => Boolean(h.container.textContent?.includes("Recovered Thread")),
        { label: "retry recovers thread list" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("masks opaque nod_* IDs and prioritizes human-readable bound target titles", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const binding = makeTestBinding({
      target: { entityType: "document", entityId: asDocumentId("doc_sync_spec") },
      targetTitle: "Sync Spec",
      anchor: { nodeId: asOutlineNodeId("nod_oK7MnGowO4RC"), quote: "Monotonic cursor invariants", headingSlug: "cursor-model" },
    });

    expect(formatBoundTargetDisplay(binding, "Sync Spec")).toBe("Sync Spec · #cursor-model");
    expect(
      formatBoundTargetDisplay({
        target: { entityType: "outline_node", entityId: asOutlineNodeId("nod_oK7MnGowO4RC") },
        anchor: null,
        targetTitle: null,
      }),
    ).toBe("••••O4RC");

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <ThreadBindingProperties binding={binding} documentTitle="Sync Spec" />,
      { container: h.container, queryClient },
    );

    try {
      await waitForCondition(
        () => Boolean(h.container.textContent?.includes("Sync Spec · #cursor-model")),
        { label: "properties panel renders human-readable target" },
      );
      expect(h.container.textContent).not.toContain("nod_oK7MnGowO4RC");
      const runtimeDetails = h.container.querySelector<HTMLDetailsElement>(
        'details[data-slot="thread-binding-properties"]',
      );
      expect(runtimeDetails).not.toBeNull();
      expect(runtimeDetails?.open).toBe(false);
      expect(runtimeDetails?.querySelector("summary")?.textContent).toContain("Runtime details");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("forwards taskId when opening bound or conflicted task targets", () => {
    const openedTasks: Array<{ readonly taskId?: TaskId | undefined }> = [];
    const nav = {
      openTasks: (opts?: { readonly taskId?: TaskId | undefined }) => {
        openedTasks.push(opts ?? {});
      },
      openDocument: () => undefined,
      openDaily: () => undefined,
      openProject: () => undefined,
      openSpace: () => undefined,
      openLibrary: () => undefined,
    } as unknown as AppNavigationAdapter;

    openBindingTarget(
      { target: { entityType: "task", entityId: asTaskId("tsk_bind_42") }, anchor: null },
      nav,
    );
    openConflictTarget({ entityType: "task", entityId: asTaskId("tsk_conf_99") }, null, nav);

    expect(openedTasks).toEqual([
      { taskId: asTaskId("tsk_bind_42") },
      { taskId: asTaskId("tsk_conf_99") },
    ]);
  });
});
