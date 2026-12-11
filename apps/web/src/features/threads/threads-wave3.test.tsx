import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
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
import { canResetEmptyKind } from "../shell/empty-state-resolver.ts";
import { formatBoundTargetDisplay, ThreadBindingProperties } from "./ThreadBindingProperties.tsx";
import { resolveThreadsEmptyState } from "./thread-projections.ts";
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
            workspaceId: asWorkspaceId("ws_default"),
            scope: { permission: "write", spaceIds: null },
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

  it("distinguishes empty-data vs empty-filter cleanly in resolveThreadsEmptyState", () => {
    const emptyNoBindingsWithTab = resolveThreadsEmptyState({
      totalBindingsCount: 0,
      visibleBindingsCount: 0,
      kindFilter: "all",
      askView: "needs_me",
      searchText: "",
    });
    expect(emptyNoBindingsWithTab).toBe("empty-data");
    expect(canResetEmptyKind(emptyNoBindingsWithTab)).toBe(false);

    const emptyFiltered = resolveThreadsEmptyState({
      totalBindingsCount: 2,
      visibleBindingsCount: 0,
      kindFilter: "all",
      askView: "needs_me",
      searchText: "",
    });
    expect(emptyFiltered).toBe("empty-filter");
    expect(canResetEmptyKind(emptyFiltered)).toBe(true);

    const emptyQuery = resolveThreadsEmptyState({
      totalBindingsCount: 1,
      visibleBindingsCount: 0,
      kindFilter: "all",
      askView: "all",
      searchText: "missing",
    });
    expect(emptyQuery).toBe("empty-filter");
    expect(canResetEmptyKind(emptyQuery)).toBe(true);

    const nonEmpty = resolveThreadsEmptyState({
      totalBindingsCount: 2,
      visibleBindingsCount: 1,
      kindFilter: "all",
      askView: "needs_me",
      searchText: "",
    });
    expect(nonEmpty).toBe("none");
    expect(canResetEmptyKind(nonEmpty)).toBe(false);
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
        { label: "master stays on empty-data state when total bindings is zero" },
      );
      expect(h.container.textContent).not.toContain("Reset filters");
      expect(h.container.textContent).not.toContain("No matching linked threads");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("replaces contradictory empty-data detail card with filtered-empty + working Reset filters when bindings exist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const doc = makeTestDoc({
      id: asDocumentId("doc_arch_1"),
      title: "Architecture Design",
    });
    const completedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_done_1"),
      target: { entityType: "document", entityId: doc.id },
      targetTitle: doc.title,
      title: "Completed Sync Thread",
      status: "completed",
      pendingApproval: null,
    });
    const client = createThreadsTestClient({
      bindings: [completedBinding],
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
        () => Boolean(h.container.textContent?.includes("Completed Sync Thread")),
        { label: "existing binding rendered" },
      );

      const waitingBtn = Array.from(h.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Waiting on me"),
      );
      expect(waitingBtn).toBeDefined();
      act(() => {
        waitingBtn?.click();
      });

      const resetBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="threads-detail-reset-filters-btn"]'),
        { label: "detail pane switches to filtered-empty with reset button" },
      );
      expect(h.container.textContent).toContain("No matching linked threads");
      expect(h.container.textContent).not.toContain("No linked AI threads yet");
      expect(h.container.textContent).not.toContain("Connect AI tools");

      act(() => {
        resetBtn.click();
      });
      await waitForCondition(
        () =>
          h.container.querySelector('[data-testid="threads-detail-reset-filters-btn"]') === null &&
          Boolean(h.container.textContent?.includes("Completed Sync Thread")),
        { label: "reset filters restores visible binding" },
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
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
