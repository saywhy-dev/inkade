import "../../test-utils/bootstrap-dom.ts";
import { act } from "react";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asApprovalId,
  asDocumentId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  type AdeThreadBinding,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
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
import { resolveThreadTokenScopeShield } from "./thread-projections.ts";
import { useThreadsWorkspace } from "./useThreadsWorkspace.ts";

const READ_ONLY_SCOPE_SUMMARY: ThreadTokenScopeSummary = {
  permission: "read",
  readOnly: true,
  allSpaces: true,
  spaceCount: null,
  includeDescendants: true,
  tagAllowlistCount: null,
  allowedEntityTypes: null,
  allowedTrustTiers: null,
  denyHardDelete: true,
  allowGovernanceMutation: false,
};

const WRITABLE_TWO_SPACES_SUMMARY: ThreadTokenScopeSummary = {
  permission: "write",
  readOnly: false,
  allSpaces: false,
  spaceCount: 2,
  includeDescendants: true,
  tagAllowlistCount: null,
  allowedEntityTypes: ["document"],
  allowedTrustTiers: null,
  denyHardDelete: false,
  allowGovernanceMutation: false,
};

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
              docVersion={1}
              onChangeActivityFilter={() => {}}
              onDispatchAde={() => {}}
              onMarkRead={() => {}}
              onOpenInAde={() => {}}
              onOpenInCanvas={() => {}}
              onRetryBindings={() => {}}
              onRetryTimeline={() => {}}
              onUnbind={() => {}}
              revisions={[]}
              revisionsError={false}
              revisionsPending={false}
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

  it("renders Read-Only vs Writable scope shield from binding tokenScopeSummary and softens completed thread title contrast", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const waitingBinding = makeTestBinding({
      id: asThreadBindingId("bnd_wait"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_wait",
      title: "Waiting Approval Thread",
      status: "waiting_input",
      unreadResult: false,
      tokenScopeSummary: READ_ONLY_SCOPE_SUMMARY,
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
      tokenScopeSummary: READ_ONLY_SCOPE_SUMMARY,
      lastSyncedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_readonly"),
      workspaceRole: "viewer",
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
      tokenScopeSummary: WRITABLE_TWO_SPACES_SUMMARY,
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
      tokenScopeSummary: WRITABLE_TWO_SPACES_SUMMARY,
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });
    const unattributedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_no_summary"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_plain",
      title: "Legacy Thread Without Token Summary",
      status: "running",
      tokenScopeSummary: null,
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });

    expect(
      resolveThreadTokenScopeShield({ ...pendingBinding, tokenScopeSummary: READ_ONLY_SCOPE_SUMMARY })?.posture,
    ).toBe("read_only");
    expect(resolveThreadTokenScopeShield(pendingBinding)).toEqual({
      posture: "approval_gated",
      allSpaces: false,
      spaceCount: 2,
      denyHardDelete: false,
    });
    expect(resolveThreadTokenScopeShield(runningBinding)).toEqual({
      posture: "writable",
      allSpaces: false,
      spaceCount: 2,
      denyHardDelete: false,
    });
    expect(resolveThreadTokenScopeShield(unattributedBinding)).toBeNull();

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

  it("dispatches inline rename via PATCH title and lifecycle actions via dedicated POST endpoints", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<{ method: string; path: string; body: string }> = [];
    const failedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_failed_actions"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_failed_1",
      title: "Original Thread Title",
      status: "failed",
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [failedBinding]);

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url).pathname;
      const method = init?.method ?? "GET";
      if (method === "GET") {
        if (path.endsWith("/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [] }), { status: 200 }));
        if (path.endsWith("/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
        if (path.endsWith("/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
        if (path.endsWith("/workflows/states")) return Promise.resolve(new Response(JSON.stringify({ states: [] }), { status: 200 }));
        if (path.endsWith("/thread-bindings")) return Promise.resolve(new Response(JSON.stringify({ bindings: [failedBinding] }), { status: 200 }));
        if (path.endsWith("/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [] }), { status: 200 }));
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ method, path, body });
      return Promise.resolve(
        new Response(
          JSON.stringify({ binding: { ...failedBinding, title: "Updated Title", status: "queued" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });

    function ActionsHarness() {
      const state = useThreadsWorkspace();
      return <ThreadBindingCard binding={failedBinding} state={state} />;
    }

    const handle = await renderWithApp(<ActionsHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const moreButton = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="More actions"]',
      );
      expect(moreButton).toBeTruthy();
      await act(async () => {
        moreButton?.click();
        await Promise.resolve();
      });

      const menuRenameBtn = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
        (el) => el.textContent?.includes("Rename"),
      );
      expect(menuRenameBtn).toBeTruthy();
      await act(async () => {
        menuRenameBtn?.click();
        await Promise.resolve();
      });

      const renameForm = harness.container.querySelector('[data-testid="thread-rename-form"]');
      expect(renameForm).not.toBeNull();
      const input = renameForm?.querySelector("input") as HTMLInputElement | null;
      expect(input).not.toBeNull();
      await act(async () => {
        if (input) {
          const descriptor = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          ) as { readonly set?: (this: void, value: string) => void } | undefined;
          if (descriptor?.set) {
            Reflect.apply(descriptor.set, input, ["Updated Title"]);
          }
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        await Promise.resolve();
      });
      const saveBtn = Array.from(renameForm?.querySelectorAll("button") ?? []).find((b) =>
        b.textContent?.includes("Save"),
      );
      await act(async () => {
        saveBtn?.click();
        await Promise.resolve();
      });
      expect(
        requests.some((r) => {
          if (r.method !== "PATCH" || r.path !== `/api/v1/thread-bindings/${failedBinding.id}`) {
            return false;
          }
          const parsedBody = JSON.parse(r.body) as { readonly title?: string };
          return parsedBody.title === "Updated Title";
        }),
      ).toBe(true);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("never projects Workspace Owner whoami as a fake writable shield for read-only or unattributed bindings", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const readOnlyTokenBinding = makeTestBinding({
      id: asThreadBindingId("bnd_ro_ext"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_ro_ext",
      title: "External Read-Only Token Session",
      status: "waiting_input",
      tokenScopeSummary: READ_ONLY_SCOPE_SUMMARY,
      pendingApproval: {
        id: asApprovalId("apr_ro_ext"),
        action: "Review notes",
        risk: "low",
        decision: null,
        decisionNote: null,
        decidedAt: null,
      },
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });
    const unattributedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_null_ext"),
      workspaceId: asWorkspaceId("ws_1"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      externalThreadId: "thr_null_ext",
      title: "External Session Without Token Summary",
      status: "running",
      tokenScopeSummary: null,
      lastSyncedAt: "2026-12-08T00:00:00.000Z",
      createdAt: "2026-12-08T00:00:00.000Z",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_owner"),
      workspaceId: asWorkspaceId("ws_1"),
      workspaceRole: "owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [readOnlyTokenBinding, unattributedBinding]);

    const client = createTestInkadeClient();
    let capturedIsReadOnly: boolean | undefined;

    function OwnerHarness() {
      const state = useThreadsWorkspace();
      capturedIsReadOnly = state.isReadOnly;
      return (
        <div>
          <div data-testid="card-ro">
            <ThreadBindingCard binding={readOnlyTokenBinding} state={state} />
          </div>
          <div data-testid="card-null">
            <ThreadBindingCard binding={unattributedBinding} state={state} />
          </div>
        </div>
      );
    }

    const handle = await renderWithApp(<OwnerHarness />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      expect(capturedIsReadOnly).toBe(false);
      const roShield = harness.container.querySelector<HTMLElement>(
        '[data-testid="card-ro"] [data-testid="thread-scope-shield"]',
      );
      expect(roShield).not.toBeNull();
      expect(roShield?.getAttribute("data-scope-mode")).toBe("read_only");
      expect(roShield?.textContent).not.toContain("Writable");

      // Binding without tokenScopeSummary must omit shield completely rather than spoofing owner's admin whoami
      const nullShield = harness.container.querySelector(
        '[data-testid="card-null"] [data-testid="thread-scope-shield"]',
      );
      expect(nullShield).toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("keeps isOperatorReadOnly === true and disables approval, steering, and action buttons for viewer/read/append", async () => {
    const principals: ReadonlyArray<Record<string, unknown>> = [
      {
        principalKind: "user",
        userId: asUserId("usr_viewer"),
        workspaceId: asWorkspaceId("ws_1"),
        workspaceRole: "viewer",
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
      {
        principalKind: "token",
        userId: null,
        tokenId: asApiTokenId("tok_read"),
        workspaceId: asWorkspaceId("ws_1"),
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
      {
        principalKind: "token",
        userId: null,
        tokenId: asApiTokenId("tok_append"),
        workspaceId: asWorkspaceId("ws_1"),
        scope: { permission: "append", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
    ];

    for (const whoamiPayload of principals) {
      harness = installWebDomHarness({ locale: "en-US" });
      const pendingWritableBinding = makeTestBinding({
        id: asThreadBindingId("bnd_gate_pending"),
        workspaceId: asWorkspaceId("ws_1"),
        target: { entityType: "document", entityId: asDocumentId("doc_1") },
        externalThreadId: "thr_gate_pending",
        title: "Pending Approval Under Writable Token",
        status: "waiting_input",
        tokenScopeSummary: WRITABLE_TWO_SPACES_SUMMARY,
        pendingApproval: {
          id: asApprovalId("apr_gate"),
          action: "Write patch",
          risk: "medium",
          decision: null,
          decisionNote: null,
          decidedAt: null,
        },
        lastSyncedAt: "2026-12-08T00:00:00.000Z",
        createdAt: "2026-12-08T00:00:00.000Z",
      });
      const runningWritableBinding = makeTestBinding({
        id: asThreadBindingId("bnd_gate_run"),
        workspaceId: asWorkspaceId("ws_1"),
        target: { entityType: "document", entityId: asDocumentId("doc_1") },
        externalThreadId: "thr_gate_run",
        title: "Running Thread Under Writable Token",
        status: "running",
        unreadResult: true,
        tokenScopeSummary: WRITABLE_TWO_SPACES_SUMMARY,
        lastSyncedAt: "2026-12-08T00:00:00.000Z",
        createdAt: "2026-12-08T00:00:00.000Z",
      });

      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), whoamiPayload);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [
        pendingWritableBinding,
        runningWritableBinding,
      ]);

      const client = createTestInkadeClient();
      let capturedState!: ReturnType<typeof useThreadsWorkspace>;

      function ReadOnlyHarness() {
        capturedState = useThreadsWorkspace();
        return (
          <div>
            <ThreadBindingCard binding={pendingWritableBinding} state={capturedState} />
            <ThreadBindingCard binding={runningWritableBinding} state={capturedState} />
          </div>
        );
      }

      const handle = await renderWithApp(<ReadOnlyHarness />, {
        container: harness.container,
        client,
        queryClient,
      });
      try {
        expect(capturedState.isReadOnly).toBe(true);
        const buttons = Array.from(harness.container.querySelectorAll<HTMLButtonElement>("button"));
        const approveBtn = buttons.find((b) => b.textContent?.includes(enUS.agentControl.approveAction));
        const adjustBtn = buttons.find((b) => b.textContent?.includes(enUS.agentControl.adjustAction));
        const denyBtn = buttons.find((b) => b.textContent?.includes(enUS.agentControl.denyAction));
        const moreBtns = buttons.filter((b) => b.getAttribute("aria-label") === enUS.common.moreActions);
        const markReadBtn = buttons.find((b) => b.textContent?.includes(enUS.threads.markRead));
        const sendBtn = buttons.find((b) => b.textContent?.includes(enUS.agentControl.steeringSend));
        const steerInput = harness.container.querySelector<HTMLInputElement>(
          `input[placeholder="${enUS.agentControl.steeringPlaceholder}"]`,
        );

        expect(approveBtn).toBeDefined();
        expect(adjustBtn).toBeDefined();
        expect(denyBtn).toBeDefined();
        expect(moreBtns.length).toBeGreaterThan(0);
        expect(markReadBtn).toBeDefined();
        expect(sendBtn).toBeDefined();
        expect(steerInput).not.toBeNull();
        expect(approveBtn?.disabled).toBe(true);
        expect(adjustBtn?.disabled).toBe(true);
        expect(denyBtn?.disabled).toBe(true);
        expect(moreBtns.every((btn) => btn.disabled)).toBe(true);
        expect(markReadBtn?.disabled).toBe(true);
        expect(sendBtn?.disabled).toBe(true);
        expect(steerInput?.disabled).toBe(true);
      } finally {
        await queryClient.cancelQueries();
        await handle.unmount();
        harness.cleanup();
        harness = null;
      }
    }
  });
});
