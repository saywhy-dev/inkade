import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { Tabs } from "@inkade/ui";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestBinding } from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { InspectorActivityThreadsTab } from "../docs/inspector/InspectorActivityThreadsTab.tsx";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import { resolveThreadScopePosture } from "./thread-projections.ts";
import { useThreadsWorkspace } from "./useThreadsWorkspace.ts";

function makeBinding(
  id: string,
  externalThreadId: string,
  deepLink: string | null,
): AdeThreadBinding {
  return makeTestBinding({
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_1"),
    target: { entityType: "document", entityId: asDocumentId("doc_1") },
    externalThreadId,
    deepLink,
    title: `Thread ${externalThreadId}`,
    lastSyncedAt: "2026-12-04T00:00:00.000Z",
    createdAt: "2026-12-04T00:00:00.000Z",
  });
}

describe("ThreadBindingCard & InspectorActivityThreadsTab deepLink sanitization", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("refuses javascript:, //evil.com, and data: deepLinks while rendering safe https/inkade/relative hrefs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const bindings: AdeThreadBinding[] = [
      makeBinding("bnd_js", "thr_js", "javascript:alert(1)"),
      makeBinding("bnd_proto", "thr_proto", "//evil.com/payload"),
      makeBinding("bnd_data", "thr_data", "data:text/html,<script>alert(1)</script>"),
      makeBinding("bnd_https", "thr_https", "https://example.com/threads/1"),
      makeBinding("bnd_inkade", "thr_inkade", "inkade://thread/42"),
      makeBinding("bnd_rel", "thr_rel", "/threads/1"),
    ];

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        allowedEntityTypes: ["document"],
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 500 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), bindings);

    const client = createTestInkadeClient();

    function Harness() {
      const state = useThreadsWorkspace();
      return (
        <div>
          <div data-testid="cards">
            {bindings.map((b) => (
              <ThreadBindingCard binding={b} key={b.id} state={state} />
            ))}
          </div>
          <Tabs value="activity">
            <InspectorActivityThreadsTab
              activityFilter="all"
              actorLabels={{ human: "Human", agent: "Agent", system: "System" }}
              auditLogs={[]}
              auditPending={false}
              bindings={bindings}
              bindingsError={false}
              bindingsPending={false}
              diffData={undefined}
              diffPending={false}
              docVersion={1}
              onChangeActivityFilter={() => {}}
              onDispatchAde={() => {}}
              onMarkRead={() => {}}
              onOpenInAde={() => {}}
              onRestoreRevision={() => {}}
              onRetryBindings={() => {}}
              onRetryTimeline={() => {}}
              onSelectRevision={() => {}}
              onUnbind={() => {}}
              restoring={false}
              revisions={[]}
              revisionsError={false}
              revisionsPending={false}
              selectedRevision={null}
            />
          </Tabs>
        </div>
      );
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      const anchors = Array.from(container.querySelectorAll("a"));
      const hrefs = anchors.map((a) => a.getAttribute("href"));

      expect(hrefs).not.toContain("javascript:alert(1)");
      expect(hrefs).not.toContain("//evil.com/payload");
      expect(hrefs).not.toContain("data:text/html,<script>alert(1)</script>");

      // Each safe deepLink appears twice: once in ThreadBindingCard, once in InspectorActivityThreadsTab
      expect(hrefs.filter((h) => h === "https://example.com/threads/1")).toHaveLength(2);
      expect(hrefs.filter((h) => h === "inkade://thread/42")).toHaveLength(2);
      expect(hrefs.filter((h) => h === "/threads/1")).toHaveLength(2);

      // Unsafe cards fall back to rendering externalThreadId text
      const cardsText = container.querySelector('[data-testid="cards"]')?.textContent ?? "";
      expect(cardsText).toContain("thr_js");
      expect(cardsText).toContain("thr_proto");
      expect(cardsText).toContain("thr_data");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders Read-Only vs Writable scope shield and softens completed thread title contrast vs waiting/running threads", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const waitingBinding = makeTestBinding({
      id: asThreadBindingId("bnd_wait"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_wait",
      title: "Waiting Approval Thread",
      status: "waiting_input",
      unreadResult: false,
      lastSyncedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z",
    });
    const completedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_done"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_done",
      title: "Completed Quiet Thread",
      status: "completed",
      unreadResult: false,
      lastSyncedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_readonly",
      scope: {
        permission: "read",
        spaceIds: "*",
        tagAllowlist: "*",
        allowedEntityTypes: ["document"],
        denyHardDelete: true,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [waitingBinding, completedBinding]);

    const client = createTestInkadeClient();

    function ScopeHarness() {
      const state = useThreadsWorkspace();
      return (
        <div>
          <ThreadBindingCard binding={waitingBinding} state={state} />
          <ThreadBindingCard binding={completedBinding} state={state} />
        </div>
      );
    }

    const handle = await renderWithApp(<ScopeHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const shields = harness.container.querySelectorAll<HTMLElement>('[data-testid="thread-scope-shield"]');
      expect(shields.length).toBe(2);
      expect(shields[0]?.getAttribute("data-scope-mode")).toBe("read_only");
      expect(shields[0]?.textContent).toContain("Read-only");

      const headings = Array.from(harness.container.querySelectorAll<HTMLElement>("h3"));
      const waitH3 = headings.find((h) => h.textContent?.includes("Waiting Approval Thread"));
      const doneH3 = headings.find((h) => h.textContent?.includes("Completed Quiet Thread"));
      expect(waitH3?.getAttribute("data-thread-title-tone")).toBe("active");
      expect(doneH3?.getAttribute("data-thread-title-tone")).toBe("calm");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders approval_gated amber shield for writable threads awaiting approval and writable shield for active/completed threads", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const pendingBinding = makeTestBinding({
      id: asThreadBindingId("bnd_approval_gated"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_gated",
      title: "Pending Patch Approval",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Apply architecture diff",
        risk: "medium",
        decision: null,
        decisionNote: null,
        decidedAt: null,
      },
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });
    const runningBinding = makeTestBinding({
      id: asThreadBindingId("bnd_writable_run"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_run",
      title: "Active Writable Thread",
      status: "running",
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });

    expect(
      resolveThreadScopePosture({ scopePermission: "read", binding: pendingBinding }),
    ).toBe("read_only");
    expect(
      resolveThreadScopePosture({ scopePermission: "write", binding: pendingBinding }),
    ).toBe("approval_gated");
    expect(
      resolveThreadScopePosture({ scopePermission: "write", binding: runningBinding }),
    ).toBe("writable");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_writer",
      scope: {
        permission: "write",
        spaceIds: "*",
        tagAllowlist: "*",
        allowedEntityTypes: ["document"],
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [pendingBinding, runningBinding]);

    const client = createTestInkadeClient();

    function WritableScopeHarness() {
      const state = useThreadsWorkspace();
      return (
        <div>
          <ThreadBindingCard binding={pendingBinding} state={state} />
          <ThreadBindingCard binding={runningBinding} state={state} />
        </div>
      );
    }

    const handle = await renderWithApp(<WritableScopeHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const shields = harness.container.querySelectorAll<HTMLElement>('[data-testid="thread-scope-shield"]');
      expect(shields.length).toBe(2);
      expect(shields[0]?.getAttribute("data-scope-mode")).toBe("approval_gated");
      expect(shields[0]?.textContent).toContain("Approval-Gated Write");
      expect(shields[1]?.getAttribute("data-scope-mode")).toBe("writable");
      expect(shields[1]?.textContent).toContain("Writable");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
