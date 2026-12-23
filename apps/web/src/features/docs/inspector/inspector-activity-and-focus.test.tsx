import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asAgentStepId,
  asApiTokenId,
  asApprovalId,
  asAuditLogId,
  asDocumentId,
  asRevisionId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  type AdeThreadBinding,
  type AuditLogRecord,
  type DocumentRevision,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { Tabs } from "@inkade/ui";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestBinding } from "../../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { InspectorActivityThreadsTab } from "./InspectorActivityThreadsTab.tsx";
import {
  InspectorActivityTimelineSection,
  type InspectorActivityFilter,
} from "./InspectorActivityTimelineSection.tsx";
import { useInspectorTabAndFocusState } from "./useInspectorTabAndFocusState.ts";

function FocusProbe({
  onShare,
  onState,
}: {
  readonly onShare: () => void;
  readonly onState: (state: ReturnType<typeof useInspectorTabAndFocusState>) => void;
}): null {
  const focusSubTarget = useWorkspaceShellStore((s) => s.inspectorFocusSubTarget);
  const focusSeq = useWorkspaceShellStore((s) => s.inspectorFocusSeq);
  const state = useInspectorTabAndFocusState({
    documentId: null,
    focusSubTarget,
    focusSeq,
    onOpenShare: onShare,
  });
  onState(state);
  return null;
}

const REVISION: DocumentRevision = {
  id: asRevisionId("rev_activity_2"),
  documentId: asDocumentId("doc_activity_1"),
  version: 2,
  contentMarkdown: "# Title\n\nReadable revision change.",
  changeSummary: "Polish the readable outline wording",
  actorType: "human",
  actorId: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  batchId: null,
};

const AUDIT_ROW: AuditLogRecord = {
  id: asAuditLogId("aud_activity_1"),
  workspaceId: asWorkspaceId("ws_default"),
  principalKind: "user",
  tokenId: null,
  tokenName: null,
  transport: "rest",
  action: "outline.batch_mutate",
  resource: "document:doc_activity_1",
  spaceId: null,
  documentId: asDocumentId("doc_activity_1"),
  entityType: "document",
  entityId: "doc_activity_1",
  decision: "allowed",
  reason: null,
  summary: "Raw audit: doc_activity_1 nod_activity_child updated",
  createdAt: "2026-12-02T11:00:00.000Z",
};

function ActivityProbe(): React.ReactElement {
  const [filter, setFilter] = useState<InspectorActivityFilter>("all");
  return (
    <InspectorActivityTimelineSection
      activityFilter={filter}
      actorLabels={{ human: "Human", agent: "Agent", system: "System" }}
      auditLogs={[AUDIT_ROW]}
      auditPending={false}
      bindings={[]}
      docVersion={2}
      isReadOnly={false}
      onChangeActivityFilter={setFilter}
      onOpenInCanvas={() => {}}
      onRetryTimeline={() => {}}
      revisions={[REVISION]}
      revisionsError={false}
      revisionsPending={false}
    />
  );
}

describe("Inspector focus consumption and readable activity layering", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    useWorkspaceShellStore.setState({
      activeRightRail: null,
      inspectorTab: "outline",
      inspectorFocusSubTarget: null,
      inspectorFocusSeq: 0,
    });
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("consumes share/revisions focus once so closing and reopening does not replay the old target", async () => {
    let shareCount = 0;
    const latest: { current: ReturnType<typeof useInspectorTabAndFocusState> | null } = { current: null };
    const mountProbe = () =>
      renderWithApp(
        <FocusProbe
          onShare={() => {
            shareCount += 1;
          }}
          onState={(state) => {
            latest.current = state;
          }}
        />,
        { container: harness?.container },
      );

    act(() => {
      useWorkspaceShellStore.getState().openInspectorTab("share");
    });
    let handle = await mountProbe();
    try {
      await waitForCondition(() => shareCount === 1, { label: "share focus consumed" });
      expect(latest.current?.activeTab).toBe("activity");
      expect(useWorkspaceShellStore.getState().inspectorFocusSubTarget).toBeNull();
    } finally {
      await handle.unmount();
    }

    // Close and reopen the inspector: the old share sub-target is gone and must not replay.
    act(() => {
      useWorkspaceShellStore.getState().setActiveRightRail(null);
      useWorkspaceShellStore.getState().toggleInspector();
    });
    handle = await mountProbe();
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(shareCount).toBe(1);
      expect(latest.current?.activityFilter).toBe("all");
    } finally {
      await handle.unmount();
    }

    // Revisions deep-link sets the filter once, then clears; a fresh mount resets to All.
    act(() => {
      useWorkspaceShellStore.getState().openInspectorTab("revisions");
    });
    handle = await mountProbe();
    try {
      await waitForCondition(() => latest.current?.activityFilter === "revisions", {
        label: "revisions filter applied",
      });
      expect(useWorkspaceShellStore.getState().inspectorFocusSubTarget).toBeNull();
    } finally {
      await handle.unmount();
    }
    act(() => {
      useWorkspaceShellStore.getState().setActiveRightRail(null);
      useWorkspaceShellStore.getState().toggleInspector();
    });
    handle = await mountProbe();
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(latest.current?.activityFilter).toBe("all");
    } finally {
      await handle.unmount();
    }
  });

  it("consumes threads focus and opens the activity tab", async () => {
    const latest: { current: ReturnType<typeof useInspectorTabAndFocusState> | null } = { current: null };
    act(() => {
      useWorkspaceShellStore.getState().openInspectorTab("threads");
    });
    const handle = await renderWithApp(
      <FocusProbe
        onShare={() => {}}
        onState={(state) => {
          latest.current = state;
        }}
      />,
      { container: harness?.container },
    );
    try {
      await waitForCondition(() => useWorkspaceShellStore.getState().inspectorFocusSubTarget === null, {
        label: "threads focus consumed",
      });
      expect(latest.current?.activeTab).toBe("activity");
      expect(latest.current?.activityFilter).toBe("all");
    } finally {
      await handle.unmount();
    }
  });

  it("keeps raw machine-ID audit rows in the Audit tab instead of mixing them into the default timeline", async () => {
    const handle = await renderWithApp(<ActivityProbe />, { container: harness?.container });
    try {
      await waitForCondition(
        () => harness?.container.textContent?.includes("Polish the readable outline wording") ?? false,
        { label: "readable revision shown in default timeline" },
      );
      expect(harness!.container.textContent).not.toContain("Raw audit: doc_activity_1");
      expect(harness!.container.querySelector('[data-inspector-section="activity-timeline"]')).not.toBeNull();

      const auditTab = harness!.container.querySelector<HTMLButtonElement>(
        '[data-activity-filter="audit"]',
      );
      expect(auditTab).not.toBeNull();
      act(() => {
        auditTab?.click();
      });
      await waitForCondition(
        () => harness?.container.textContent?.includes("Raw audit: doc_activity_1") ?? false,
        { label: "audit row shown in Audit tab" },
      );
      expect(harness!.container.textContent).not.toContain("Polish the readable outline wording");
    } finally {
      await handle.unmount();
    }
  });

  it("M3 P0-5: shows revisions skeleton and error retry when default activityFilter is 'all'", async () => {
    let retries = 0;
    const baseProps = {
      activityFilter: "all" as const,
      actorLabels: { human: "Human", agent: "Agent", system: "System" },
      auditLogs: [],
      auditPending: false,
      bindings: [],
      docVersion: 2,
      isReadOnly: false,
      onChangeActivityFilter: () => {},
      onOpenInCanvas: () => {},
      onRetryTimeline: () => {
        retries += 1;
      },
      revisions: [],
    };

    const handle = await renderWithApp(
      <InspectorActivityTimelineSection {...baseProps} revisionsError={false} revisionsPending />,
      { container: harness?.container },
    );
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[aria-busy="true"]') !== null,
        { label: "all-filter pending skeleton rendered" },
      );
      expect(harness!.container.textContent).not.toContain("No revisions or activity yet");

      await handle.rerender(
        <InspectorActivityTimelineSection {...baseProps} revisionsError revisionsPending={false} />,
      );
      const alert = await waitForCondition(
        () => harness!.container.querySelector('[role="alert"]'),
        { label: "all-filter error alert rendered" },
      );
      const retryBtn = [...alert.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Retry"),
      );
      expect(retryBtn).toBeDefined();
      act(() => {
        retryBtn?.click();
      });
      expect(retries).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("renders interactive live session capsules in InspectorActivityThreadsTab without /threads buttons and respects isOperatorReadOnly", async () => {
    const docId = asDocumentId("doc_capsule_1");
    const activeBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_live_1"),
      target: { entityType: "document", entityId: docId },
      status: "running",
      title: "Live Agent Runner",
      progressSteps: [
        { id: asAgentStepId("stp_1"), label: "Scan outline", status: "completed", durationMs: 120 },
        { id: asAgentStepId("stp_2"), label: "Draft section", status: "running" },
      ],
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Apply structural edit",
        context: "Rewrite heading structure",
        risk: "medium",
        expiresAt: "2099-01-01T00:00:00.000Z",
        decision: null,
        decidedAt: null,
        decisionNote: null,
      },
    });
    const completedBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_done_1"),
      target: { entityType: "document", entityId: docId },
      status: "completed",
      title: "Finished Agent Runner",
    });

    const calledUrls: string[] = [];
    const unboundIds: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      if (
        url.includes("/cancel") ||
        url.includes("/release") ||
        url.includes("/approve") ||
        url.includes("/steer")
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ binding: activeBinding }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_owner"),
      workspaceId: asWorkspaceId("ws_default"),
      workspaceRole: "owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    });

    const tabProps = {
      activityFilter: "all" as const,
      actorLabels: { human: "Human", agent: "Agent", system: "System" },
      auditLogs: [],
      auditPending: false,
      bindings: [activeBinding, completedBinding],
      bindingsError: false,
      bindingsPending: false,
      docVersion: 2,
      onChangeActivityFilter: () => {},
      onMarkRead: () => {},
      onOpenInCanvas: () => {},
      onRetryBindings: () => {},
      onRetryTimeline: () => {},
      onUnbind: (id: ReturnType<typeof asThreadBindingId>) => {
        unboundIds.push(id);
      },
      revisions: [],
      revisionsError: false,
      revisionsPending: false,
    };

    const handle = await renderWithApp(
      <Tabs value="activity">
        <InspectorActivityThreadsTab {...tabProps} />
      </Tabs>,
      {
        container: harness?.container,
        client,
        queryClient,
      },
    );
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="live-session-capsule-bnd_live_1"]') !== null,
        { label: "live session capsule mounted" },
      );

      // No /threads jump button and no context-free fallback Inbox button; capsule carries min-w-0
      expect(harness!.container.textContent).not.toContain("Open in Threads");
      expect(harness!.container.querySelector('[data-testid="thread-capsule-fallback-bnd_live_1"]')).toBeNull();
      const capsuleEl = harness!.container.querySelector<HTMLElement>(
        '[data-testid="live-session-capsule-bnd_live_1"]',
      );
      expect(capsuleEl?.className).toContain("min-w-0");
      // Without a matching online bridge consumer, steering bar stays hidden
      expect(harness!.container.querySelector('input[placeholder*="steering"]')).toBeNull();

      // Steps + Approval + Steering + Stop on active; Remove on terminal
      expect(harness!.container.querySelector('[data-slot="agent-steps-list"]')).not.toBeNull();
      expect(harness!.container.querySelector('[data-slot="approval-card"]')).not.toBeNull();

      const stopBtn = harness!.container.querySelector<HTMLButtonElement>(
        '[data-testid="thread-capsule-stop-bnd_live_1"]',
      );
      const removeBtn = harness!.container.querySelector<HTMLButtonElement>(
        '[data-testid="thread-capsule-remove-bnd_done_1"]',
      );
      expect(stopBtn).not.toBeNull();
      expect(removeBtn).not.toBeNull();

      await act(async () => {
        stopBtn?.click();
        removeBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => calledUrls.some((u) => u.includes("/cancel")) && unboundIds.includes("bnd_done_1"),
        { label: "stop cancel & remove record dispatched" },
      );

      // Viewer/read/append scope locks mutations via isOperatorReadOnly
      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), {
          principalKind: "token",
          userId: null,
          tokenId: asApiTokenId("tok_viewer"),
          workspaceId: asWorkspaceId("ws_default"),
          scope: { permission: "append", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
        });
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="thread-capsule-stop-bnd_live_1"]') === null,
        { label: "read-only operator hides stop/remove/steering controls" },
      );
      expect(harness!.container.querySelector('[data-testid="thread-capsule-remove-bnd_done_1"]')).toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("enforces strict Stop vs Cancel-Requested Release vs Remove exclusivity on InspectorLiveThreadCapsule", async () => {
    initInkadeI18n("en-US");
    const docId = asDocumentId("doc_capsule_exclusivity");
    const activeBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_exc_active"),
      target: { entityType: "document", entityId: docId },
      status: "running",
      cancelRequestedAt: null,
      title: "Active Running Session",
    });
    const cancelRequestedBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_exc_canceling"),
      target: { entityType: "document", entityId: docId },
      status: "running",
      cancelRequestedAt: "2026-12-10T10:00:00.000Z",
      title: "Canceling Session",
    });
    const terminalBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_exc_done"),
      target: { entityType: "document", entityId: docId },
      status: "completed",
      cancelRequestedAt: null,
      title: "Completed Session",
    });

    const calledUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      if (url.includes("/release")) {
        return Promise.resolve(
          new Response(JSON.stringify({ binding: { ...cancelRequestedBinding, status: "canceled" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_owner"),
      workspaceId: asWorkspaceId("ws_default"),
      workspaceRole: "owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    });

    const handle = await renderWithApp(
      <Tabs value="activity">
        <InspectorActivityThreadsTab
          activityFilter="all"
          actorLabels={{ human: "Human", agent: "Agent", system: "System" }}
          auditLogs={[]}
          auditPending={false}
          bindings={[activeBinding, cancelRequestedBinding, terminalBinding]}
          bindingsError={false}
          bindingsPending={false}
          docVersion={1}
          onChangeActivityFilter={() => {}}
          onMarkRead={() => {}}
          onOpenInCanvas={() => {}}
          onRetryBindings={() => {}}
          onRetryTimeline={() => {}}
          onUnbind={() => {}}
          revisions={[]}
          revisionsError={false}
          revisionsPending={false}
        />
      </Tabs>,
      { container: harness?.container, client, queryClient },
    );

    try {
      const cancelingCapsule = await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLElement>(
            '[data-testid="live-session-capsule-bnd_exc_canceling"]',
          ),
        { label: "cancelRequested capsule mounted" },
      );

      // Active & !cancelRequestedAt -> Stop only
      const activeCapsule = harness!.container.querySelector<HTMLElement>(
        '[data-testid="live-session-capsule-bnd_exc_active"]',
      );
      expect(activeCapsule?.querySelector('[data-testid="thread-capsule-stop-bnd_exc_active"]')).not.toBeNull();
      expect(activeCapsule?.querySelector('[data-testid="thread-capsule-release-bnd_exc_active"]')).toBeNull();
      expect(activeCapsule?.querySelector('[data-testid="thread-capsule-remove-bnd_exc_active"]')).toBeNull();
      expect(activeCapsule?.textContent).not.toContain(t("threads.cancelRequested"));

      // Active & cancelRequestedAt !== null -> badge + Force Release only (no disabled Stop button)
      expect(cancelingCapsule.textContent).toContain(t("threads.cancelRequested"));
      const releaseBtn = cancelingCapsule.querySelector<HTMLButtonElement>(
        '[data-testid="thread-capsule-release-bnd_exc_canceling"]',
      );
      expect(releaseBtn).not.toBeNull();
      expect(cancelingCapsule.querySelector('[data-testid="thread-capsule-stop-bnd_exc_canceling"]')).toBeNull();
      expect(cancelingCapsule.querySelector('[data-testid="thread-capsule-remove-bnd_exc_canceling"]')).toBeNull();

      // Terminal -> Remove only
      const terminalCapsule = harness!.container.querySelector<HTMLElement>(
        '[data-testid="live-session-capsule-bnd_exc_done"]',
      );
      expect(terminalCapsule?.querySelector('[data-testid="thread-capsule-remove-bnd_exc_done"]')).not.toBeNull();
      expect(terminalCapsule?.querySelector('[data-testid="thread-capsule-stop-bnd_exc_done"]')).toBeNull();
      expect(terminalCapsule?.querySelector('[data-testid="thread-capsule-release-bnd_exc_done"]')).toBeNull();

      await act(async () => {
        releaseBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => calledUrls.some((u) => u.includes("/bnd_exc_canceling/release")),
        { label: "force release mutation dispatched" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
