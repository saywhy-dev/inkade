import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asAuditLogId,
  asDocumentId,
  asRevisionId,
  asWorkspaceId,
  type AuditLogRecord,
  type DocumentRevision,
} from "@inkade/core";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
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
});
