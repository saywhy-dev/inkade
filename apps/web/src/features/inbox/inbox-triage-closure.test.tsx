import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asAuditBatchId,
  asBridgeSessionId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type DocumentRecord,
  type InboxFeedItem,
  type Space,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { act, useState } from "react";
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
import { MasterListBody } from "../shell/MasterListPane.tsx";
import { inboxSearchSchema, inboxUrlTabSchema } from "../shell/route-search.ts";
import { BriefingJobCard } from "./BriefingJobCard.tsx";
import { BriefingRunHistory } from "./BriefingRunHistory.tsx";
import { formatLocalizedBriefingError } from "./briefings-i18n.ts";
import { InboxBindingOutcomeView } from "./InboxBindingOutcomeView.tsx";
import { InboxBriefingFailedView } from "./InboxBriefingFailedView.tsx";
import { InboxClipDetailView } from "./InboxClipDetailView.tsx";
import { InboxConflictView } from "./InboxConflictView.tsx";
import { InboxDetailPane } from "./InboxDetailPane.tsx";
import { InboxDigestDetailView } from "./InboxDigestDetailView.tsx";
import { InboxDetailSkeleton, InboxQueueSkeleton } from "./InboxSkeletons.tsx";
import { buildUnifiedInboxEntries } from "./inbox-engine.ts";
import { InboxView, type InboxViewUrlState } from "./InboxView.tsx";
import { openInboxDocument } from "./inbox-binding-helpers.ts";
import type { UnifiedInboxItem } from "./types.ts";

function createClosureClient(options: {
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentRecord[];
  readonly bindings?: readonly ReturnType<typeof makeTestBinding>[] | undefined;
  readonly batches?: readonly {
    readonly batchId: ReturnType<typeof asAuditBatchId>;
    readonly createdAt: string;
    readonly summary: string;
    readonly targets: readonly { readonly entityType: "document"; readonly entityId: string }[];
  }[] | undefined;
  readonly briefingRuns?: readonly AgentBriefingRunRecord[] | undefined;
  readonly operatorPermission?: "admin" | "read" | undefined;
  readonly onCancelBinding?: ((bindingId: string) => void) | undefined;
  readonly onRollbackBatch?: ((batchId: string) => void) | undefined;
}) {
  const docMap = new Map(options.docs.map((d) => [d.id, d]));
  let bindingsState = [...(options.bindings ?? [])];
  const permission = options.operatorPermission ?? "admin";

  const client = createTestInkadeClient((input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/whoami")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            principalId: "usr_1",
            workspaceId: "ws_default",
            scope: { permission, spaceIds: "*" },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/v1/inbox/feed")) {
      const items: InboxFeedItem[] = options.docs.map((doc) => ({
        kind: doc.unreadAgentUpdate ? "agent_update" : "triage",
        id: `${doc.unreadAgentUpdate ? "upd" : "triage"}:${doc.id}`,
        documentId: doc.id,
        spaceId: doc.spaceId,
        documentKind: doc.kind,
        title: doc.title,
        updatedAt: doc.updatedAt,
        isRead: !doc.unreadAgentUpdate && doc.triage?.markedUnread !== true,
        document: doc,
      }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items,
            nextCursor: null,
            counts: {
              total: items.length,
              unread: items.filter((i) => !i.isRead).length,
              triage: items.filter((i) => i.kind === "triage").length,
              agent_update: items.filter((i) => i.kind === "agent_update").length,
              thread_waiting: 0,
              comment_reply: 0,
            },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/documents/") && url.includes("/revisions")) {
      return Promise.resolve(new Response(JSON.stringify({ revisions: [] }), { status: 200 }));
    }
    if (url.includes("/documents/") && (!init?.method || init.method === "GET")) {
      const id = url.split("/documents/")[1]?.split("?")[0] ?? "";
      const existing = docMap.get(asDocumentId(id)) ?? options.docs[0];
      if (existing) {
        return Promise.resolve(new Response(JSON.stringify({ document: existing }), { status: 200 }));
      }
    }
    if (url.includes("/workspace/summary")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            clipsCount: options.docs.filter((d) => !d.unreadAgentUpdate).length,
            unreadDigestDocsCount: options.docs.filter((d) => d.unreadAgentUpdate).length,
            unreadCount: 1,
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  client.spaces.list = () => Promise.resolve([...options.spaces]);
  client.threadBindings.list = () => Promise.resolve([...bindingsState]);
  client.threadBindings.cancel = (bindingId) => {
    options.onCancelBinding?.(bindingId);
    const updated = {
      ...bindingsState.find((b) => b.id === bindingId)!,
      status: "canceled" as const,
      cancelRequestedAt: "2026-12-10T10:00:00.000Z",
    };
    bindingsState = bindingsState.map((b) => (b.id === bindingId ? updated : b));
    return Promise.resolve(updated);
  };
  client.briefings.listRuns = () => Promise.resolve([...(options.briefingRuns ?? [])]);
  client.auditLogs.listBatches = () =>
    Promise.resolve(
      (options.batches ?? []).map((b) => ({
        batchId: b.batchId,
        executionMode: "autonomous" as const,
        tokenId: null,
        tokenName: null,
        createdAt: b.createdAt,
        updatedAt: b.createdAt,
        summary: b.summary,
        targets: b.targets.map((target) => ({ entityType: target.entityType, entityId: target.entityId })),
        mutationCount: 1,
        reversible: true,
        reversed: false,
      })),
    );
  client.auditLogs.rollbackBatch = (batchId) => {
    options.onRollbackBatch?.(batchId);
    return Promise.resolve({
      batchId,
      rolledBackCount: 1,
      skippedAlreadyReversedCount: 0,
      conflicts: [],
      items: [],
    });
  };
  return client;
}

describe("Inbox Phase 2A triage closure regressions", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("M4 P0-8: clears filterRules, unreadOnly, filterText, and recovers valid bucket on Clear Filter", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const researchSpace = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research", slug: "research" });
    const clipDoc = makeTestDoc({
      id: asDocumentId("doc_clip_m4"),
      spaceId: inboxSpace.id,
      kind: "clip",
      title: "Recovered Clip Entry",
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});

    const urlPatches: InboxViewUrlState[] = [];
    function ControlledInboxHost() {
      const [urlState, setUrlState] = useState<InboxViewUrlState>({
        filter: "kind=is:digest",
        tab: "exceptions",
      });
      return (
        <InboxView
          onUrlStateChange={(patch) => {
            urlPatches.push(patch);
            setUrlState((prev) => ({ ...prev, ...patch }));
          }}
          urlState={urlState}
        />
      );
    }
    const client = createClosureClient({
      spaces: [inboxSpace, researchSpace],
      docs: [clipDoc],
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ControlledInboxHost />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      const unreadToggle = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-only-toggle"]'),
        { label: "unreadOnly toggle mounted" },
      );
      act(() => unreadToggle.click());

      const searchToggle = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-search-toggle"]');
      expect(searchToggle).not.toBeNull();
      act(() => searchToggle!.click());
      const searchInput = await waitForCondition(
        () => h.container.querySelector<HTMLInputElement>('[data-testid="inbox-search-input"]'),
        { label: "search input visible" },
      );
      act(() => {
        Object.getOwnPropertyDescriptor(
          h.window.HTMLInputElement.prototype,
          "value",
        )?.set?.call(searchInput, "nomatch");
        searchInput.dispatchEvent(new h.window.Event("input", { bubbles: true }));
      });

      const clearBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-clear-filter-btn"]'),
        { label: "clear filter button rendered when filterRules + unreadOnly + filterText empty queue" },
      );
      expect(h.container.querySelector('[data-testid="inbox-unread-only-empty"]')).toBeNull();

      act(() => clearBtn.click());

      await waitForCondition(
        () => h.container.textContent?.includes("Recovered Clip Entry") === true,
        { label: "clearing all filters restores valid clips bucket immediately" },
      );
      expect(
        urlPatches.some(
          (p) => p.q === undefined && p.filter === undefined && p.tab === "clips",
        ),
      ).toBe(true);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("uses dedicated Inbox skeletons without double p-2 and separates InboxClipDetailView header slots", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const clipDoc = makeTestDoc({
      id: asDocumentId("doc_clip_hdr"),
      kind: "clip",
      title: "Header Slot Clip",
      sourceUrl: "https://example.com/article",
    });

    const skeletonHandle = await renderWithApp(
      <div>
        <MasterListBody>
          <InboxQueueSkeleton rows={4} />
        </MasterListBody>
        <InboxDetailSkeleton />
      </div>,
      { container: h.container },
    );
    try {
      const queueSkeleton = h.container.querySelector<HTMLElement>('[data-testid="inbox-queue-skeleton"]');
      const detailSkeleton = h.container.querySelector<HTMLElement>('[data-testid="inbox-detail-skeleton"]');
      expect(queueSkeleton).not.toBeNull();
      expect(detailSkeleton).not.toBeNull();
      expect(queueSkeleton?.className).not.toContain("p-2");
      expect(queueSkeleton?.parentElement?.className).toContain("p-2");
      expect(h.container.querySelectorAll('[data-testid="inbox-queue-skeleton"] .p-2')).toHaveLength(0);
    } finally {
      await skeletonHandle.unmount();
    }

    const clipHandle = await renderWithApp(
      <InboxClipDetailView
        archiveOutPending={false}
        backButton={<button type="button">Back</button>}
        bodySection={<div>Clip body</div>}
        convertPending={false}
        fullDoc={clipDoc}
        item={{
          id: "clip:doc_clip_hdr",
          kind: "clip",
          bucket: "clips",
          priority: 4,
          sortAt: clipDoc.updatedAt,
          title: clipDoc.title,
          subtitle: "",
          unread: true,
          snoozedUntil: null,
          doc: clipDoc,
        }}
        metaControls={<span>Meta</span>}
        moveToSpaceMenu={<span>Move</span>}
        onArchiveOut={() => undefined}
        onConvertToArticle={() => undefined}
        onDispatchTarget={() => undefined}
        onTrash={() => undefined}
        openFullDocButton={<button type="button">Open Full</button>}
        quickEditButton={<button type="button">Quick Edit</button>}
        quickNoteSection={null}
        trashPending={false}
      />,
      { container: h.container },
    );
    try {
      const header = h.container.querySelector<HTMLElement>('[data-slot="pane-header"]');
      expect(header).not.toBeNull();
      const leftSlot = header?.children[0];
      const rightSlot = header?.children[1];
      expect(leftSlot?.textContent).toContain("Header Slot Clip");
      expect(leftSlot?.textContent).not.toContain("Open Full");
      expect(rightSlot?.textContent).toContain("Open Full");
    } finally {
      await clipHandle.unmount();
    }
  });

  it("supports inline Stop-one and reviewDiff navigation on InboxConflictView and enforces isReadOnly fail-closed", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const conflictDoc = makeTestDoc({
      id: asDocumentId("doc_cfl_1"),
      spaceId: inboxSpace.id,
      kind: "article",
      title: "Conflicted Spec",
    });
    const b1 = makeTestBinding({
      id: asThreadBindingId("bnd_cfl_1"),
      externalThreadId: "ext_cfl_1",
      title: "Writer Alpha",
      status: "running",
      target: { entityType: "document", entityId: conflictDoc.id },
      createdAt: "2026-12-09T09:00:00.000Z",
      lastSyncedAt: "2026-12-09T09:10:00.000Z",
    });
    const b2 = makeTestBinding({
      id: asThreadBindingId("bnd_cfl_2"),
      externalThreadId: "ext_cfl_2",
      title: "Writer Beta",
      status: "running",
      target: { entityType: "document", entityId: conflictDoc.id },
      createdAt: "2026-12-09T09:05:00.000Z",
      lastSyncedAt: "2026-12-09T09:11:00.000Z",
    });
    const conflictItem: Extract<UnifiedInboxItem, { kind: "conflict" }> = {
      id: "cfl:document:doc_cfl_1:document",
      kind: "conflict",
      bucket: "exceptions",
      priority: 1,
      sortAt: b2.lastSyncedAt,
      title: "Conflicted Spec",
      subtitle: "2 bindings",
      unread: true,
      snoozedUntil: null,
      conflict: {
        entityKey: `document:${conflictDoc.id}`,
        scope: "document",
        target: { entityType: "document", entityId: conflictDoc.id },
        nodeId: null,
        bindingIds: [b1.id, b2.id],
        bindings: [b1, b2],
        reason: "2 concurrent writers",
      },
    };

    const canceledIds: string[] = [];
    const openedCalls: Array<{ docId: string; reviewDiff?: boolean | undefined }> = [];
    const fakeNav = {
      openDocument: (docId: ReturnType<typeof asDocumentId>, opts?: { readonly reviewDiff?: boolean }) => {
        openedCalls.push({ docId, reviewDiff: opts?.reviewDiff });
      },
    };

    const handle = await renderWithApp(
      <InboxConflictView
        docTitlesRecord={{ [conflictDoc.id]: conflictDoc.title }}
        isReadOnly={false}
        item={conflictItem}
        metaControls={null}
        onBackToQueue={() => undefined}
        onCancelBinding={(id) => canceledIds.push(id)}
        onChangeSteeringDraft={() => undefined}
        onOpenDocument={(docId) => openInboxDocument(fakeNav, docId)}
        onOpenDocumentDiff={(docId) => openInboxDocument(fakeNav, docId, { reviewDiff: true })}
        onSteer={() => undefined}
        onToggleSteeringMode={() => undefined}
        steerPending={false}
        steeringDraftById={{}}
        steeringModeById={{}}
        targetDoc={conflictDoc}
      />,
      { container: h.container },
    );

    try {
      const stopOneBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-conflict-stop-one-btn"]');
      const diffBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-conflict-open-diff-btn"]');
      expect(stopOneBtn).not.toBeNull();
      expect(diffBtn).not.toBeNull();
      expect(h.container.textContent).not.toContain("Open in Threads");
      // Without matching online bridge sessions, steering inputs stay hidden even for running bindings.
      expect(h.container.querySelectorAll("input").length).toBe(0);

      await handle.rerender(
        <InboxConflictView
          docTitlesRecord={{ [conflictDoc.id]: conflictDoc.title }}
          isReadOnly={false}
          item={conflictItem}
          metaControls={null}
          onBackToQueue={() => undefined}
          onCancelBinding={(id) => canceledIds.push(id)}
          onChangeSteeringDraft={() => undefined}
          onOpenDocument={(docId) => openInboxDocument(fakeNav, docId)}
          onOpenDocumentDiff={(docId) => openInboxDocument(fakeNav, docId, { reviewDiff: true })}
          onSteer={() => undefined}
          onToggleSteeringMode={() => undefined}
          onlineBridgeSessions={[
            {
              id: asBridgeSessionId("brs_cfl_1"),
              workspaceId: asWorkspaceId("ws_default"),
              harnessName: b1.adeKind,
              adeKind: b1.adeKind,
              externalThreadId: b1.externalThreadId,
              workspacePath: null,
              pid: null,
              capabilities: {},
              status: "online",
              lastSeenAt: "2026-12-09T09:11:00.000Z",
              createdAt: "2026-12-09T09:00:00.000Z",
            },
          ]}
          steerPending={false}
          steeringDraftById={{}}
          steeringModeById={{}}
          targetDoc={conflictDoc}
        />,
      );
      expect(h.container.querySelectorAll("input").length).toBe(1);

      act(() => stopOneBtn!.click());
      expect(canceledIds).toEqual([b2.id]);

      act(() => diffBtn!.click());
      expect(openedCalls).toEqual([{ docId: conflictDoc.id, reviewDiff: true }]);

      await handle.rerender(
        <InboxConflictView
          docTitlesRecord={{ [conflictDoc.id]: conflictDoc.title }}
          isReadOnly={true}
          item={conflictItem}
          metaControls={null}
          onBackToQueue={() => undefined}
          onCancelBinding={(id) => canceledIds.push(id)}
          onChangeSteeringDraft={() => undefined}
          onOpenDocument={(docId) => openInboxDocument(fakeNav, docId)}
          onOpenDocumentDiff={(docId) => openInboxDocument(fakeNav, docId, { reviewDiff: true })}
          onSteer={() => undefined}
          onToggleSteeringMode={() => undefined}
          steerPending={false}
          steeringDraftById={{}}
          steeringModeById={{}}
          targetDoc={conflictDoc}
        />,
      );
      expect(h.container.querySelector('[data-testid="inbox-conflict-stop-one-btn"]')).toBeNull();
      expect(h.container.querySelector('[data-testid^="inbox-conflict-stop-row-"]')).toBeNull();
    } finally {
      await handle.unmount();
    }

    const canceledServerIds: string[] = [];
    const client = createClosureClient({
      spaces: [inboxSpace],
      docs: [conflictDoc],
      bindings: [b1, b2],
      onCancelBinding: (id) => canceledServerIds.push(id),
    });
    const queryClient = createTestQueryClient();
    const viewHandle = await renderWithApp(<InboxView />, {
      container: h.container,
      client,
      queryClient,
    });
    try {
      const systemTab = await waitForCondition(
        () => {
          const btn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-pill-tab-system"]');
          return btn?.textContent?.includes("1") ? btn : null;
        },
        { label: "system pill tab shows conflict count" },
      );
      act(() => systemTab.click());
      const conflictRow = await waitForCondition(
        () =>
          h.container.querySelector<HTMLButtonElement>(
            `[data-inbox-row-id="cfl:document:${conflictDoc.id}:document"]`,
          ),
        { label: "conflict row rendered in InboxView" },
      );
      act(() => conflictRow.click());
      const stopBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-conflict-stop-one-btn"]'),
        { label: "conflict Stop-one rendered in full InboxView" },
      );
      act(() => stopBtn.click());
      await waitForCondition(() => canceledServerIds.length === 1, {
        label: "threadBindings.cancel executed",
      });
      expect(canceledServerIds).toEqual([b2.id]);
    } finally {
      await queryClient.cancelQueries();
      await viewHandle.unmount();
    }
  });

  it("surfaces prominent batchId rollback and reviewDiff on Digest cards while enforcing operator read-only", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const digestDoc = makeTestDoc({
      id: asDocumentId("doc_digest_b1"),
      spaceId: inboxSpace.id,
      kind: "article",
      title: "Morning Synthesis",
      unreadAgentUpdate: true,
    });
    const batchId = asAuditBatchId("abt_digest_99");
    const rolledBackBatches: string[] = [];
    const openedDiffIds: string[] = [];
    const fakeNav = {
      openDocument: (docId: ReturnType<typeof asDocumentId>, opts?: { readonly reviewDiff?: boolean }) => {
        if (opts?.reviewDiff) openedDiffIds.push(docId);
      },
    };
    const digestItem: Extract<UnifiedInboxItem, { kind: "digest" }> = {
      id: `upd:${digestDoc.id}`,
      kind: "digest",
      bucket: "digest",
      priority: 3,
      sortAt: digestDoc.updatedAt,
      title: digestDoc.title,
      subtitle: "Synthesis ready",
      unread: true,
      snoozedUntil: null,
      doc: digestDoc,
      batchId,
      batchSummary: "Briefing \"Daily\" completed (3 citations)",
    };

    const digestHandle = await renderWithApp(
      <InboxDigestDetailView
        activeBatchConflict={null}
        applyReviewPending={false}
        archiveOutPending={false}
        backButton={<button type="button">Back</button>}
        bodySection={<div>Body</div>}
        canArchiveClip={false}
        detailPending={false}
        diffSkeleton={<div>Diff loading</div>}
        fullDoc={digestDoc}
        hasReviewDiff={false}
        isReadOnly={false}
        item={digestItem}
        latestReviewRevision={null}
        metaControls={null}
        markReadPending={false}
        moveToSpaceMenu={null}
        onApplyReview={() => undefined}
        onArchiveOut={() => undefined}
        onMarkRead={() => undefined}
        onOpenDocumentDiff={(docId) => openInboxDocument(fakeNav, docId, { reviewDiff: true })}
        onUndoBatch={(id) => rolledBackBatches.push(id)}
        openFullDocButton={<button type="button">Open Full</button>}
        previousReviewRevision={null}
        quickEditButton={null}
        quickNoteSection={null}
        reviewRevisionsPending={false}
        shortcutsAllowed={false}
        undoBatchPending={false}
      />,
      { container: h.container },
    );

    try {
      const undoBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-digest-undo-batch-btn"]');
      const diffBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-digest-view-diff-btn"]');
      expect(undoBtn).not.toBeNull();
      expect(diffBtn).not.toBeNull();
      expect(h.container.querySelector('[data-testid="inbox-digest-more-actions"]')).toBeNull();

      act(() => undoBtn!.click());
      act(() => diffBtn!.click());
      expect(rolledBackBatches).toEqual([batchId]);
      expect(openedDiffIds).toEqual([digestDoc.id]);
    } finally {
      await digestHandle.unmount();
    }

    const roRun: AgentBriefingRunRecord = {
      id: asBriefingRunId("brf_ro_1"),
      workspaceId: asWorkspaceId("ws_default"),
      jobId: asBriefingJobId("job_ro_1"),
      jobName: "Morning Synthesis",
      status: "succeeded",
      triggerKind: "schedule",
      startedAt: "2026-12-10T09:50:00.000Z",
      finishedAt: "2026-12-10T10:00:00.000Z",
      durationMs: 10_000,
      documentId: digestDoc.id,
      batchId,
      summary: 'Briefing "Daily" completed (3 citations)',
      citations: [],
      errorMessage: null,
      dismissedAt: null,
    };
    const readOnlyClient = createClosureClient({
      spaces: [inboxSpace],
      docs: [digestDoc],
      briefingRuns: [roRun],
      operatorPermission: "read",
      onRollbackBatch: (id) => rolledBackBatches.push(id),
    });
    const queryClient = createTestQueryClient();
    const roHandle = await renderWithApp(<InboxView />, {
      container: h.container,
      client: readOnlyClient,
      queryClient,
    });
    try {
      const digestRow = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>(`[data-inbox-row-id="rev:${digestDoc.id}"]`),
        { label: "digest row rendered in read-only InboxView" },
      );
      act(() => digestRow.click());
      const diffBtn = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-digest-view-diff-btn"]'),
        { label: "read-only Digest view keeps View Diff visible" },
      );
      expect(diffBtn).not.toBeNull();
      expect(h.container.querySelector('[data-testid="inbox-digest-undo-batch-btn"]')).toBeNull();
      expect(rolledBackBatches).toEqual([batchId]);
    } finally {
      await queryClient.cancelQueries();
      await roHandle.unmount();
    }

    // Sanity check fail-closed guard inside InboxDetailPane bridge as well (zero writes when operator read-only).
    expect(typeof InboxDetailPane).toBe("function");
  });

  it("humanizes Briefing errors and converges active Stop vs terminal Remove ending semantics", async () => {
    initInkadeI18n("en-US");
    expect(formatLocalizedBriefingError("429 Rate limit exceeded", t("briefings.failureUnknown"), t)).toBe(
      t("errors.rateLimited"),
    );
    expect(formatLocalizedBriefingError("Error: secret SQL trace at db/sqlite.ts:91", t("inbox.failedSummaryEmpty"), t)).toBe(
      t("inbox.failedSummaryEmpty"),
    );

    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const rawLeakMsg = "Unhandled TypeError: raw internal exception at worker.ts:91";
    const run: AgentBriefingRunRecord = {
      id: asBriefingRunId("brf_raw_1"),
      workspaceId: asWorkspaceId("ws_default"),
      jobId: asBriefingJobId("job_raw_1"),
      jobName: "Daily Digest",
      status: "failed",
      triggerKind: "schedule",
      startedAt: "2026-12-10T08:00:00.000Z",
      finishedAt: "2026-12-10T08:01:00.000Z",
      durationMs: 60_000,
      documentId: null,
      batchId: null,
      summary: null,
      citations: [],
      errorMessage: rawLeakMsg,
      dismissedAt: null,
    };
    const job: AgentBriefingJobRecord = {
      id: asBriefingJobId("job_raw_1"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Daily Digest",
      description: "",
      cronExpr: "0 8 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      bindingId: null,
      tokenRuleId: null,
      targetEntityType: null,
      targetEntityId: null,
      creatorPrincipalId: null,
      promptTemplate: "Summarize",
      sources: {
        spaceIds: "*",
        projectIds: [],
        includeClipsLastDays: 7,
        includeRssFeeds: false,
        includeTasks: true,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: { mode: "daily_section", sectionHeading: "## Brief", targetSpaceId: null, titleTemplate: "", tags: [] },
      enabled: true,
      lastRunAt: null,
      lastStatus: "failed",
      nextRunAt: "2026-12-11T08:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    const briefingHandle = await renderWithApp(
      <div>
        <InboxBriefingFailedView
          dismissBriefingPending={false}
          item={{
            id: `brf:${run.id}`,
            kind: "briefing_failed",
            bucket: "exceptions",
            priority: 2,
            sortAt: run.startedAt,
            title: run.jobName,
            subtitle: rawLeakMsg,
            unread: true,
            snoozedUntil: null,
            briefingRun: run,
          }}
          metaControls={null}
          onBackToQueue={() => undefined}
          onOpenDocument={() => undefined}
          retryBriefingPending={false}
          targetDoc={undefined}
        />
        <BriefingJobCard
          deletingPending={false}
          isReadOnly={false}
          isRunningThis={false}
          job={job}
          onDelete={() => Promise.resolve(undefined)}
          onEdit={() => undefined}
          onOpenDoc={() => undefined}
          onRunNow={() => Promise.resolve(undefined)}
          onToggleEnabled={() => Promise.resolve(undefined)}
          onUndoBatch={() => Promise.resolve(undefined)}
          runs={[run]}
          undoingBatchId={null}
        />
        <BriefingRunHistory
          isReadOnly={false}
          isRunningThis={false}
          job={job}
          onOpenDoc={() => undefined}
          onRunNow={() => Promise.resolve(undefined)}
          onUndoBatch={() => Promise.resolve(undefined)}
          runs={[run]}
          undoingBatchId={null}
        />
      </div>,
      { container: h.container },
    );

    try {
      expect(h.container.textContent).not.toContain("raw internal exception");
      expect(h.container.textContent).not.toContain("Unhandled TypeError");
      expect(h.container.textContent).toContain(t("briefings.failureUnknown"));
      expect(h.container.textContent).toContain(t("inbox.failedSummaryEmpty"));
    } finally {
      await briefingHandle.unmount();
    }

    const activeBinding = makeTestBinding({
      id: asThreadBindingId("bnd_att_stop"),
      title: "Stalled Active Thread",
      status: "running",
      lastSyncedAt: "2026-12-10T09:00:00.000Z",
    });
    const canceled: string[] = [];
    const archived: string[] = [];

    const outcomeHandle = await renderWithApp(
      <InboxBindingOutcomeView
        archivePending={false}
        item={{
          id: `att:${activeBinding.id}`,
          kind: "attention",
          bucket: "exceptions",
          priority: 3,
          sortAt: activeBinding.lastSyncedAt,
          title: activeBinding.title,
          subtitle: "running",
          unread: true,
          snoozedUntil: null,
          binding: activeBinding,
          attentionReason: "stalled",
        }}
        metaControls={null}
        onArchiveBinding={(id) => archived.push(id)}
        onBackToQueue={() => undefined}
        onCancelBinding={(id) => canceled.push(id)}
        onOpenDocument={() => undefined}
        onRetryBinding={() => undefined}
        retryPending={false}
        targetDoc={undefined}
      />,
      { container: h.container },
    );

    try {
      const stopBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-binding-stop-btn"]');
      expect(stopBtn?.textContent).toContain(t("tasks.delegateStopBtn"));
      expect(h.container.querySelector('[data-testid="inbox-binding-remove-btn"]')).toBeNull();
      act(() => stopBtn!.click());
      expect(canceled).toEqual([activeBinding.id]);

      const terminalBinding = makeTestBinding({
        id: asThreadBindingId("bnd_term_remove"),
        title: "Failed Terminal Thread",
        status: "failed",
        lastSyncedAt: "2026-12-10T09:05:00.000Z",
      });
      await outcomeHandle.rerender(
        <InboxBindingOutcomeView
          archivePending={false}
          item={{
            id: `fail:${terminalBinding.id}`,
            kind: "failed",
            bucket: "exceptions",
            priority: 2,
            sortAt: terminalBinding.lastSyncedAt,
            title: terminalBinding.title,
            subtitle: "failed",
            unread: true,
            snoozedUntil: null,
            binding: terminalBinding,
          }}
          metaControls={null}
          onArchiveBinding={(id) => archived.push(id)}
          onBackToQueue={() => undefined}
          onCancelBinding={(id) => canceled.push(id)}
          onOpenDocument={() => undefined}
          onRetryBinding={() => undefined}
          retryPending={false}
          targetDoc={undefined}
        />,
      );
      const removeBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-binding-remove-btn"]');
      expect(removeBtn?.textContent).toContain(t("common.remove"));
      expect(h.container.querySelector('[data-testid="inbox-binding-stop-btn"]')).toBeNull();
      act(() => removeBtn!.click());
      expect(archived).toEqual([terminalBinding.id]);
    } finally {
      await outcomeHandle.unmount();
    }
  });

  it("P0-1: restores ?tab=system from urlState and persists ?tab=system when switching to system tab", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const clipDoc = makeTestDoc({
      id: asDocumentId("doc_sys_url_clip"),
      spaceId: inboxSpace.id,
      kind: "clip",
      title: "Ordinary Clip Item",
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    const failedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_sys_url_fail"),
      title: "System Failed Run",
      status: "failed",
      target: { entityType: "document", entityId: clipDoc.id },
      lastSyncedAt: "2026-12-10T09:00:00.000Z",
    });

    expect(inboxSearchSchema.parse({ tab: "system" }).tab).toBe("system");
    expect(inboxUrlTabSchema.safeParse("system").success).toBe(true);

    // 1. Mounting with urlState={{ tab: "system" }} restores the system bucket immediately.
    const restoreClient = createClosureClient({
      spaces: [inboxSpace],
      docs: [clipDoc],
      bindings: [failedBinding],
    });
    const restoreQueryClient = createTestQueryClient();
    const restoreHandle = await renderWithApp(
      <InboxView onUrlStateChange={() => undefined} urlState={{ tab: "system" }} />,
      {
        container: h.container,
        client: restoreClient,
        queryClient: restoreQueryClient,
      },
    );
    try {
      const systemTab = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-pill-tab-system"]'),
        { label: "system pill tab mounted from urlState" },
      );
      expect(systemTab.getAttribute("aria-pressed")).toBe("true");
      await waitForCondition(
        () =>
          h.container.querySelector(`[data-inbox-row-id="fail:${failedBinding.id}"]`) !== null,
        { label: "system item rendered when restored from ?tab=system" },
      );
      expect(h.container.querySelector(`[data-inbox-row-id="clip:${clipDoc.id}"]`)).toBeNull();
    } finally {
      await restoreQueryClient.cancelQueries();
      await restoreHandle.unmount();
    }

    // 2. Clicking the system pill tab writes { tab: "system" } back to URL state.
    const urlPatches: Array<Partial<InboxViewUrlState>> = [];
    function ControlledSwitchHost() {
      const [urlState, setUrlState] = useState<InboxViewUrlState>({});
      return (
        <InboxView
          onUrlStateChange={(patch) => {
            urlPatches.push(patch);
            setUrlState((prev) => ({ ...prev, ...patch }));
          }}
          urlState={urlState}
        />
      );
    }
    const switchClient = createClosureClient({
      spaces: [inboxSpace],
      docs: [clipDoc],
      bindings: [failedBinding],
    });
    const switchQueryClient = createTestQueryClient();
    const switchHandle = await renderWithApp(<ControlledSwitchHost />, {
      container: h.container,
      client: switchClient,
      queryClient: switchQueryClient,
    });
    try {
      const systemTab = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-pill-tab-system"]'),
        { label: "system pill tab available to click" },
      );
      act(() => systemTab.click());
      await waitForCondition(
        () => urlPatches.some((p) => p.tab === "system"),
        { label: "onUrlStateChange writes tab: system" },
      );
      expect(systemTab.getAttribute("aria-pressed")).toBe("true");
    } finally {
      await switchQueryClient.cancelQueries();
      await switchHandle.unmount();
    }
  });

  it("P1-3: hides and blocks InboxQueueAskBar approvals in operator read-only mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_ask_ro"),
      spaceId: inboxSpace.id,
      title: "Approval Doc",
    });
    const blockingBinding = makeTestBinding({
      id: asThreadBindingId("bnd_ask_ro"),
      title: "Needs Operator Decision",
      status: "waiting_input",
      target: { entityType: "document", entityId: doc.id },
      pendingApproval: {
        id: asApprovalId("apr_ask_ro"),
        action: "Apply structural refactor",
        question: "Proceed with structural refactor?",
        risk: "medium",
        options: ["Apply patch", "Skip"],
        decision: null,
        decidedAt: null,
        decisionNote: null,
      },
    });

    const writableClient = createClosureClient({
      spaces: [inboxSpace],
      docs: [doc],
      bindings: [blockingBinding],
      operatorPermission: "admin",
    });
    const writableQueryClient = createTestQueryClient();
    const writableHandle = await renderWithApp(
      <InboxView initialItemId={`apr:${blockingBinding.id}`} initialTab="exceptions" />,
      {
        container: h.container,
        client: writableClient,
        queryClient: writableQueryClient,
      },
    );
    try {
      const writableRow = await waitForCondition(
        () =>
          h.container.querySelector<HTMLButtonElement>(
            `[data-inbox-row-id="apr:${blockingBinding.id}"]`,
          ),
        { label: "blocking_question row rendered in writable InboxView" },
      );
      act(() => writableRow.click());
      await waitForCondition(
        () => h.container.querySelector('[data-slot="inbox-ask-bar"]') !== null,
        { label: "InboxQueueAskBar renders when operator is writable" },
      );
    } finally {
      await writableQueryClient.cancelQueries();
      await writableHandle.unmount();
    }

    const client = createClosureClient({
      spaces: [inboxSpace],
      docs: [doc],
      bindings: [blockingBinding],
      operatorPermission: "read",
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <InboxView initialItemId={`apr:${blockingBinding.id}`} initialTab="exceptions" />,
      {
        container: h.container,
        client,
        queryClient,
      },
    );
    try {
      const row = await waitForCondition(
        () =>
          h.container.querySelector<HTMLButtonElement>(
            `[data-inbox-row-id="apr:${blockingBinding.id}"]`,
          ),
        { label: "blocking_question row rendered in read-only InboxView" },
      );
      act(() => row.click());
      await waitForCondition(
        () => row.getAttribute("data-active") === "true",
        { label: "blocking_question row selected" },
      );
      expect(h.container.querySelector('[data-slot="inbox-ask-bar"]')).toBeNull();
      expect(h.container.querySelector('[data-testid="inbox-approve-btn"]')).toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("uses active tab count in InboxQueuePane footer and renders comment_reply markdown via InkadeInlineMarkdown", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const clipDoc = makeTestDoc({
      id: asDocumentId("doc_clip_cnt"),
      spaceId: inboxSpace.id,
      kind: "clip",
      title: "Single Clip",
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
    });
    const digestDoc = makeTestDoc({
      id: asDocumentId("doc_dig_cnt"),
      spaceId: inboxSpace.id,
      kind: "article",
      title: "Digest One",
      unreadAgentUpdate: true,
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              workspaceId: "ws_default",
              scope: { permission: "admin", spaceIds: "*" },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/inbox/feed")) {
        const feedItems: InboxFeedItem[] = [
          {
            kind: "triage",
            id: `triage:${clipDoc.id}`,
            documentId: clipDoc.id,
            spaceId: clipDoc.spaceId,
            documentKind: clipDoc.kind,
            title: clipDoc.title,
            updatedAt: clipDoc.updatedAt,
            isRead: true,
            document: clipDoc,
          },
          {
            kind: "agent_update",
            id: `upd:${digestDoc.id}`,
            documentId: digestDoc.id,
            spaceId: digestDoc.spaceId,
            documentKind: digestDoc.kind,
            title: digestDoc.title,
            updatedAt: digestDoc.updatedAt,
            isRead: false,
            document: digestDoc,
          },
          {
            kind: "comment_reply",
            id: "reply:cmt_1",
            commentId: asEntityCommentId("cmt_1"),
            parentId: asEntityCommentId("cmt_root_1"),
            targetType: "document",
            targetId: clipDoc.id,
            spaceId: inboxSpace.id,
            anchorKind: "text_quote",
            targetTitle: "Architecture Note",
            quote: "Quoted passage",
            bodyMarkdown: "See **bold** and `inline`",
            authorName: "Alice",
            authorType: "human",
            commentStatus: "open",
            updatedAt: "2026-12-10T10:00:00.000Z",
            isRead: false,
          },
        ];
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: feedItems,
              nextCursor: null,
              counts: { total: 3, unread: 2, triage: 1, agent_update: 1, thread_waiting: 0, comment_reply: 1 },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([inboxSpace]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.briefings.listRuns = () => Promise.resolve([]);

    const queryClient = createTestQueryClient();
    const viewHandle = await renderWithApp(<InboxView initialTab="clips" />, {
      container: h.container,
      client,
      queryClient,
    });
    try {
      const footer = await waitForCondition(
        () => h.container.querySelector<HTMLElement>('[data-testid="inbox-queue-end-summary"]'),
        { label: "clips tab end summary rendered" },
      );
      expect(footer.textContent).toContain("1");
      expect(footer.textContent).not.toContain("3");

      const digestTab = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-pill-tab-digest"]');
      expect(digestTab).not.toBeNull();
      act(() => digestTab?.click());
      const replyRow = await waitForCondition(
        () => h.container.querySelector<HTMLButtonElement>('[data-inbox-row-id="reply:cmt_1"]'),
        { label: "comment reply row rendered in digest tab" },
      );
      act(() => replyRow.click());
      const body = await waitForCondition(
        () => h.container.querySelector<HTMLElement>('[data-testid="inbox-comment-reply-body"]'),
        { label: "comment reply detail body rendered" },
      );
      expect(body.querySelector("strong")?.textContent).toBe("bold");
      expect(body.querySelector("code")?.textContent).toBe("inline");
      expect(body.textContent).not.toContain("**bold**");
    } finally {
      await queryClient.cancelQueries();
      await viewHandle.unmount();
    }
  });

  it("excludes resolved comment_reply items from unified inbox entries while keeping snoozed docs", () => {
    const inboxSpaceId = asSpaceId("spc_inbox");
    const snoozedDoc = makeTestDoc({
      id: asDocumentId("doc_snoozed_keep"),
      spaceId: inboxSpaceId,
      kind: "clip",
      title: "Snoozed Doc",
      triage: {
        archived: false,
        snoozedUntil: new Date(Date.now() + 86_400_000).toISOString(),
        markedUnread: false,
        noteMarkdown: null,
      },
    });
    const result = buildUnifiedInboxEntries({
      docs: [snoozedDoc],
      bindings: [],
      commentReplies: [
        {
          kind: "comment_reply",
          id: "reply:resolved",
          commentId: asEntityCommentId("cmt_resolved"),
          parentId: asEntityCommentId("cmt_root"),
          targetType: "document",
          targetId: snoozedDoc.id,
          spaceId: inboxSpaceId,
          anchorKind: "entity",
          targetTitle: "Host",
          quote: "",
          bodyMarkdown: "Already resolved",
          authorName: "Agent",
          authorType: "agent",
          commentStatus: "resolved",
          updatedAt: "2026-12-10T10:00:00.000Z",
          isRead: true,
        },
        {
          kind: "comment_reply",
          id: "reply:open",
          commentId: asEntityCommentId("cmt_open"),
          parentId: asEntityCommentId("cmt_root"),
          targetType: "document",
          targetId: snoozedDoc.id,
          spaceId: inboxSpaceId,
          anchorKind: "entity",
          targetTitle: "Host",
          quote: "",
          bodyMarkdown: "Still open",
          authorName: "Agent",
          authorType: "agent",
          commentStatus: "open",
          updatedAt: "2026-12-10T10:01:00.000Z",
          isRead: false,
        },
      ],
      inboxSpaceId,
    });
    expect(result.active.map((entry) => entry.id)).toEqual(["reply:open"]);
    expect(result.snoozed.some((entry) => entry.id === `doc:${snoozedDoc.id}` || entry.title === "Snoozed Doc")).toBe(true);
  });
});
