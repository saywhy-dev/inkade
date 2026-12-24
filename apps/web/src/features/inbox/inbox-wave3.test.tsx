import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asApprovalId,
  asBriefingJobId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  BRIEFING_PRESET_TEMPLATES,
  type AgentBriefingJobRecord,
  type DocumentRecord,
  type InboxFeedItem,
  type Space,
} from "@inkade/core";
import { t } from "@inkade/i18n";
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
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { BriefingJobCard } from "./BriefingJobCard.tsx";
import { BriefingsDialog } from "./BriefingsDialog.tsx";
import { BriefingsPanel } from "./BriefingsPanel.tsx";
import { formatCronHumanReadable } from "./cron-format.ts";
import { InboxBindingOutcomeView } from "./InboxBindingOutcomeView.tsx";
import { InboxCustomSnoozeDialog } from "./InboxCustomSnoozeDialog.tsx";
import { InboxDocumentDetail } from "./InboxDocumentDetail.tsx";
import { InboxQueueRowItem } from "./InboxQueueRowItem.tsx";
import { InboxTriageMetaControls } from "./InboxTriageMetaControls.tsx";
import { InboxView } from "./InboxView.tsx";

function makeClipDoc(id: string, title: string, unread = true): DocumentRecord {
  return makeTestDoc({
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title,
    slug: id,
    contentMarkdown: title,
    contentText: title,
    excerpt: title,
    triage: { archived: false, snoozedUntil: null, markedUnread: unread , noteMarkdown: null },
});
}

function makeBriefingJob(cronExpr = "0 17 * * 5"): AgentBriefingJobRecord {
  return {
    id: asBriefingJobId("job_weekly_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Weekly Synthesis",
    description: "Weekly synthesis summary",
    cronExpr,
    timezone: "UTC",
    executionPath: "builtin_rag",
    bindingId: null,
    tokenRuleId: null,
    targetEntityType: null,
    targetEntityId: null,
    creatorPrincipalId: null,
    promptTemplate: "Summarize week.",
    sources: {
      spaceIds: "*",
      projectIds: [],
      includeClipsLastDays: 7,
      includeRssFeeds: true,
      includeTasks: true,
      contextPackIds: [],
      maxItemsPerSource: 10,
    },
    target: {
      mode: "daily_section",
      sectionHeading: "## Weekly Briefing",
      targetSpaceId: null,
      titleTemplate: "Weekly {{date}}",
      tags: ["weekly"],
    },
    enabled: true,
    lastRunAt: null,
    lastStatus: null,
    nextRunAt: "2026-12-18T17:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function createInboxWave3Client(options: {
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentRecord[];
  readonly bindings?: readonly ReturnType<typeof makeTestBinding>[] | undefined;
  readonly feedError?: boolean | undefined;
  readonly onUpdateDoc?: (docId: string, body: Record<string, unknown>) => void;
}) {
  const docMap = new Map(options.docs.map((d) => [d.id, d]));
  const client = createTestInkadeClient((input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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
      if (options.feedError) {
        return Promise.resolve(new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
      }
      const items: InboxFeedItem[] = options.docs.map((doc) => ({
        kind: "triage",
        id: `triage:${doc.id}`,
        documentId: doc.id,
        spaceId: doc.spaceId,
        documentKind: doc.kind,
        title: doc.title,
        updatedAt: doc.updatedAt,
        isRead: doc.triage?.markedUnread !== true,
        document: doc,
      }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items,
            nextCursor: null,
            counts: {
              total: items.length,
              unread: items.length,
              triage: items.length,
              agent_update: 0,
              thread_waiting: 0,
              comment_reply: 0,
            },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/documents/") && init?.method === "PATCH") {
      const id = url.split("/documents/")[1]?.split("?")[0] ?? "";
      const body =
        typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      options.onUpdateDoc?.(id, body);
      const existing = docMap.get(asDocumentId(id)) ?? options.docs[0];
      if (!existing) {
        return Promise.resolve(new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
      }
      const triageBody = (body["triage"] as Record<string, unknown> | undefined) ?? {};
      const nextDoc: DocumentRecord = {
        ...existing,
        triage: {
          archived: Boolean(triageBody["archived"] ?? existing.triage?.archived ?? false),
          snoozedUntil:
            "snoozedUntil" in triageBody
              ? (triageBody["snoozedUntil"] as string | null)
              : (existing.triage?.snoozedUntil ?? null),
          markedUnread: Boolean(triageBody["markedUnread"] ?? existing.triage?.markedUnread ?? false),
          noteMarkdown: null,
        },
      };
      docMap.set(asDocumentId(id), nextDoc);
      return Promise.resolve(new Response(JSON.stringify({ document: nextDoc }), { status: 200 }));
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
    if (url.includes("/audit-logs/batches")) {
      return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
    }
    if (url.includes("/workspace/summary")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ clipsCount: options.docs.length, unreadDigestDocsCount: 0, unreadCount: 1 }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/briefings/jobs")) {
      return Promise.resolve(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
    }
    if (url.includes("/briefings/runs")) {
      return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
    }
    if (url.includes("/context-packs")) {
      return Promise.resolve(new Response(JSON.stringify({ packs: [] }), { status: 200 }));
    }
    if (url.includes("/tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });
  client.spaces.list = () => Promise.resolve([...options.spaces]);
  client.threadBindings.list = () => Promise.resolve([...(options.bindings ?? [])]);
  client.briefings.listRuns = () => Promise.resolve([]);
  client.auditLogs.listBatches = () => Promise.resolve([]);
  return client;
}

describe("Inbox & Briefings Wave 3.3 remediation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("humanizes Cron schedules without exposing raw cron text and cleans empty BriefingsPanel clutter", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;

    expect(formatCronHumanReadable("30 7 * * *", t, "en-US")).toBe("Daily 07:30");
    expect(formatCronHumanReadable("0 17 * * 5", t, "en-US")).toBe("Weekly · Fri 17:00");
    expect(formatCronHumanReadable("0 9 * * 1-5", t, "en-US")).toBe("Weekdays 09:00");

    const client = createInboxWave3Client({ spaces: [], docs: [] });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<BriefingsPanel />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => Boolean(h.container.querySelector('[data-testid="briefings-panel"]')),
        { label: "briefings panel mounted" },
      );

      const headingRow = h.container.querySelector("h2")?.parentElement;
      expect(headingRow?.textContent?.trim()).toBe("Scheduled Agent Briefings");
      expect(h.container.textContent).not.toContain("30 7 * * *");
      expect(h.container.textContent).not.toContain("0 17 * * 5");
      expect(h.container.textContent).toContain("Daily 07:30");
      expect(h.container.textContent).toContain("Weekly · Fri 17:00");
      expect(h.container.querySelector('[title="30 7 * * *"]')).not.toBeNull();
      expect(h.container.textContent).not.toContain("Use a preset above to launch");
      await waitForCondition(
        () =>
          h.container.textContent?.includes(
            "Create a scheduled briefing job to collect clips and tasks automatically.",
          ) === true,
        { label: "briefings empty state description rendered" },
      );
      const emptyStateNewBtns = Array.from(
        h.container.querySelectorAll<HTMLButtonElement>("button"),
      ).filter((btn) => btn.textContent?.includes("New Briefing Job"));
      expect(emptyStateNewBtns).toHaveLength(1);

      await handle.unmount();

      // Embedded empty state also exposes exactly one New Briefing Job CTA.
      const embeddedEmptyClient = createInboxWave3Client({ spaces: [], docs: [] });
      const embeddedEmptyQueryClient = createTestQueryClient();
      const embeddedEmptyHandle = await renderWithApp(<BriefingsPanel embedded />, {
        container: h.container,
        client: embeddedEmptyClient,
        queryClient: embeddedEmptyQueryClient,
      });
      try {
        await waitForCondition(
          () =>
            h.container.textContent?.includes(
              "Create a scheduled briefing job to collect clips and tasks automatically.",
            ) === true,
          { label: "embedded briefings empty state rendered" },
        );
        const embeddedEmptyBtns = Array.from(
          h.container.querySelectorAll<HTMLButtonElement>("button"),
        ).filter((btn) => btn.textContent?.includes("New Briefing Job"));
        expect(embeddedEmptyBtns).toHaveLength(1);
      } finally {
        await embeddedEmptyHandle.unmount();
        await embeddedEmptyQueryClient.cancelQueries();
      }

      // Custom job sharing cronExpr "30 7 * * *" with unrelated metadata must NOT flag morning_clips_rss as duplicate.
      const customSameCronJob: AgentBriefingJobRecord = {
        ...makeBriefingJob("30 7 * * *"),
        id: asBriefingJobId("job_custom_morning"),
        name: "Engineering Release Watch",
        promptTemplate: "Track CI status and release notes.",
        target: {
          mode: "space_article",
          sectionHeading: "## Release Watch",
          targetSpaceId: null,
          titleTemplate: "Release Watch {{date}}",
          tags: ["release"],
        },
      };
      const dedupeClient = createInboxWave3Client({ spaces: [], docs: [] });
      dedupeClient.briefings.listJobs = () =>
        Promise.resolve({ jobs: [customSameCronJob], presets: [...BRIEFING_PRESET_TEMPLATES] });
      const dedupeQueryClient = createTestQueryClient();
      const dedupeHandle = await renderWithApp(<BriefingsPanel embedded />, {
        container: h.container,
        client: dedupeClient,
        queryClient: dedupeQueryClient,
      });
      try {
        await waitForCondition(
          () => h.container.textContent?.includes("Engineering Release Watch") === true,
          { label: "embedded briefings panel with custom job loaded" },
        );
        expect(h.container.textContent).toContain("Morning 07:30 Clips & RSS Briefing");
        expect(h.container.querySelector('[data-testid="briefing-duplicate-preset-morning_clips_rss"]')).toBeNull();
        const embeddedNewBtns = Array.from(h.container.querySelectorAll<HTMLButtonElement>("button")).filter(
          (btn) => btn.textContent?.includes("New Briefing Job"),
        );
        expect(embeddedNewBtns).toHaveLength(1);
        expect(embeddedNewBtns[0]?.getAttribute("data-inkade-size")).toBe("xs");
      } finally {
        await dedupeHandle.unmount();
        await dedupeQueryClient.cancelQueries();
      }

      const cardHandle = await renderWithApp(
        <BriefingJobCard
          deletingPending={false}
          isReadOnly={false}
          isRunningThis={false}
          job={makeBriefingJob("0 17 * * 5")}
          onDelete={async () => {}}
          onEdit={() => {}}
          onOpenDoc={() => {}}
          onRunNow={async () => {}}
          onToggleEnabled={async () => {}}
          onUndoBatch={async () => {}}
          runs={[]}
          undoingBatchId={null}
        />,
        { container: h.container, client, queryClient },
      );
      try {
        expect(h.container.textContent).toContain("Weekly · Fri 17:00");
        expect(h.container.textContent).not.toContain("0 17 * * 5");
        expect(h.container.querySelector('[title="0 17 * * 5"]')).not.toBeNull();
      } finally {
        await cardHandle.unmount();
      }
    } finally {
      await queryClient.cancelQueries();
    }
  });

  it("keeps Inbox header total, tab pills, and footer summary consistent and leaves Snooze date blank + Undo toast works", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const researchSpace = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research", slug: "res" });
    const docs = [makeClipDoc("doc_c1", "Clip One"), makeClipDoc("doc_c2", "Clip Two")];
    const firstDoc = docs[0];
    if (!firstDoc) throw new Error("missing clip fixture");
    const failedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_failed_1"),
      target: { entityType: "document", entityId: firstDoc.id },
      status: "failed",
      title: "Failing Worker Thread",
      lastSummary: "Build failed with timeout",
      anchor: { nodeId: "nod_oK7MnGowO4RC" },
    });
    const updatePayloads: Array<Record<string, unknown>> = [];
    const undoCalls: Array<{ readonly title: string; readonly onUndo: () => Promise<void> | void }> = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
      undoCalls.push({ title: opts.title, onUndo: opts.onUndo });
    });

    const client = createInboxWave3Client({
      spaces: [inboxSpace, researchSpace],
      docs,
      bindings: [failedBinding],
      onUpdateDoc: (_id, body) => updatePayloads.push(body),
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView />, {
      container: h.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => h.container.querySelector('[data-testid="inbox-pill-tab-clips"]')?.textContent?.includes("2") === true,
        { label: "inbox clips & exceptions loaded" },
      );

      // Header counts only human actionable items (Clips 2); system noise stays in its secondary tab.
      const header = h.container.querySelector('[data-testid="inbox-header"]');
      expect(header?.textContent).toContain("2");
      expect(h.container.querySelector('[data-testid="inbox-pill-tab-exceptions"]')?.textContent).not.toContain("1");
      expect(h.container.querySelector('[data-testid="inbox-pill-tab-system"]')?.textContent).toContain("1");
      expect(h.container.querySelector('[data-testid="inbox-pill-tab-clips"]')?.textContent).toContain("2");
      expect(h.container.textContent).not.toContain("1 system alerts");
      expect(h.container.textContent).toContain("All 2 inbox items loaded");

      // Switch to Clips tab and verify header stays 2 and Snooze picker defaults blank (not today)
      const clipsTab = h.container.querySelector<HTMLButtonElement>('[data-testid="inbox-pill-tab-clips"]');
      expect(clipsTab).not.toBeNull();
      act(() => {
        clipsTab?.click();
      });

      await waitForCondition(
        () => Boolean(h.container.textContent?.includes("Clip One")),
        { label: "switched to Clips tab" },
      );
      expect(header?.textContent).toContain("2");

      const clipRowBtn = Array.from(h.container.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.getAttribute("data-inbox-kind") === "clip" && btn.textContent?.includes("Clip One"),
      );
      expect(clipRowBtn).toBeDefined();
      act(() => {
        clipRowBtn?.click();
      });

      const snoozeBtn = await waitForCondition(
        () =>
          Array.from(h.container.querySelectorAll<HTMLButtonElement>("button")).find(
            (btn) => btn.getAttribute("title") === "Snooze",
          ) ?? null,
        { label: "detail snooze trigger rendered" },
      );
      act(() => {
        snoozeBtn.click();
      });

      const dateTrigger = await waitForCondition(
        () => document.body.querySelector<HTMLElement>('[data-slot="inkade-date-picker-trigger"]'),
        { label: "snooze custom date trigger rendered" },
      );
      expect(dateTrigger.textContent).toContain("Pick date");
      expect(dateTrigger.textContent).not.toMatch(/202\d-\d{2}-\d{2}/);

      const tomorrowBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.includes("Tomorrow 09:00"),
      );
      expect(tomorrowBtn).toBeDefined();
      act(() => {
        tomorrowBtn?.click();
      });

      await waitForCondition(() => undoCalls.length === 1, {
        label: "snooze emits Undo toast notification",
      });
      expect(undoCalls[0]?.title).toContain("Snoozed until");

      // Trigger Undo and verify snoozedUntil restores to null
      await act(async () => {
        await undoCalls[0]?.onUndo();
      });
      expect(updatePayloads.some((p) => (p["triage"] as Record<string, unknown> | undefined)?.["snoozedUntil"] === null)).toBe(true);
    } finally {
      undoSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("disables today and past days in InboxCustomSnoozeDialog and structures InboxBindingOutcomeView with ViewLoadErrorCard", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const todayStr = "2026-12-11";
    const clip = makeClipDoc("doc_custom_1", "Custom Snooze Clip");
    const docEntry = {
      kind: "clip" as const,
      id: `clip:${clip.id}`,
      bucket: "clips" as const,
      priority: 4 as const,
      doc: clip,
      title: clip.title,
      subtitle: clip.excerpt,
      unread: true,
      snoozedUntil: null,
      sortAt: clip.updatedAt,
    };
    const queryClient = createTestQueryClient();
    const client = createInboxWave3Client({
      spaces: [makeTestSpace()],
      docs: [],
      feedError: true,
    });

    // 1) Calendar disables todayStr in InboxCustomSnoozeDialog
    let confirmedIso: string | null = null;
    const dialogHandle = await renderWithApp(
      <InboxCustomSnoozeDialog
        item={docEntry}
        onClose={() => {}}
        onConfirmSnooze={(_item, untilIso) => {
          confirmedIso = untilIso;
        }}
        todayStr={todayStr}
      />,
      { container: h.container, client, queryClient },
    );
    try {
      await waitForCondition(
        () => Boolean(document.body.querySelector('[data-testid="inbox-custom-snooze-dialog"]')),
        { label: "custom snooze dialog mounted" },
      );
      const dayButtons = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-custom-snooze-dialog"] table button'),
      );
      const todayCell = dayButtons.find((btn) => btn.textContent?.trim() === "11");
      expect(todayCell?.disabled).toBe(true);
      const tomorrowCell = dayButtons.find((btn) => btn.textContent?.trim() === "12");
      expect(tomorrowCell?.disabled).toBe(false);
      expect(computeDeferTargetDate(todayStr, "tomorrow")).toBe("2026-12-12");
      void confirmedIso;
    } finally {
      await dialogHandle.unmount();
    }

    // 2) ViewLoadErrorCard used for InboxView error state and InboxDocumentDetail error state
    const errorViewHandle = await renderWithApp(<InboxView />, {
      container: h.container,
      client,
      queryClient,
    });
    try {
      const errorCard = await waitForCondition(
        () => h.container.querySelector('[data-testid="inbox-queue-error-state"]'),
        { label: "InboxView uses ViewLoadErrorCard on error" },
      );
      expect(errorCard.getAttribute("role")).toBe("alert");
      expect(errorCard.textContent).toContain("Failed to load Inbox");
    } finally {
      await errorViewHandle.unmount();
    }

    const docDetailErrorHandle = await renderWithApp(
      <InboxDocumentDetail
        allDocs={[clip]}
        applyReviewPending={false}
        archiveOutPending={false}
        convertPending={false}
        detailError
        detailPending={false}
        effectiveTheme="light"
        fullDoc={null}
        hasReviewDiff={false}
        inboxSpaceId={asSpaceId("spc_inbox")}
        item={docEntry}
        latestReviewRevision={null}
        markReadPending={false}
        metaControls={null}
        moveMenuOpen={false}
        onApplyReview={() => {}}
        onArchiveOut={() => {}}
        onBackToQueue={() => {}}
        onConvertToArticle={() => {}}
        onDispatchTarget={() => {}}
        onMarkRead={() => {}}
        onMoveMenuOpenChange={() => {}}
        onMoveToSpace={() => {}}
        onOpenDocument={() => {}}
        onOpenWikilink={() => {}}
        onRetryDetail={() => {}}
        onTrash={() => {}}
        previousReviewRevision={null}
        reviewRevisionsPending={false}
        shortcutsAllowed
        spaces={[makeTestSpace()]}
        targetSpaces={[makeTestSpace()]}
        trashPending={false}
      />,
      { container: h.container, client, queryClient },
    );
    try {
      const detailErr = h.container.querySelector('[data-testid="inbox-detail-error-state"]');
      expect(detailErr?.getAttribute("role")).toBe("alert");
      expect(detailErr?.textContent).toContain("Unable to load document");
    } finally {
      await docDetailErrorHandle.unmount();
    }

    // 3) InboxBindingOutcomeView structured sections, Retry title, and nod_* masking
    const failedBinding = makeTestBinding({
      id: asThreadBindingId("bnd_err_42"),
      target: { entityType: "document", entityId: clip.id },
      targetTitle: "Deployment Plan",
      anchor: { nodeId: "nod_oK7MnGowO4RC" },
      status: "failed",
      title: "Deploy Checker",
      lastSummary: "Process exited with code 1",
    });
    const outcomeHandle = await renderWithApp(
      <InboxBindingOutcomeView
        archivePending={false}
        item={{
          kind: "failed",
          id: `binding:${failedBinding.id}`,
          bucket: "exceptions",
          priority: 2,
          binding: failedBinding,
          title: failedBinding.title,
          subtitle: failedBinding.lastSummary ?? "",
          unread: true,
          snoozedUntil: null,
          sortAt: failedBinding.lastSyncedAt,
        }}
        metaControls={
          <InboxTriageMetaControls
            customSnoozeDate=""
            item={docEntry}
            onCustomSnoozeDateChange={() => {}}
            onResetCustomSnoozeDate={() => {}}
            onSnooze={() => {}}
            onSnoozePopoverOpenChange={() => {}}
            onToggleUnread={() => {}}
            snoozePending={false}
            snoozePopoverOpen={false}
            todayStr={todayStr}
            unreadPending={false}
          />
        }
        onArchiveBinding={() => {}}
        onBackToQueue={() => {}}
        onOpenDocument={() => {}}
        onRetryBinding={() => {}}
        retryPending={false}
        targetDoc={clip}
      />,
      { container: h.container, client, queryClient },
    );
    try {
      expect(h.container.querySelector('[data-slot="inbox-binding-status-callout"]')).not.toBeNull();
      expect(h.container.querySelector('[data-slot="inbox-binding-summary-card"]')).not.toBeNull();
      expect(h.container.querySelector('[data-slot="inbox-binding-actions-bar"]')).not.toBeNull();
      const retryBtns = Array.from(h.container.querySelectorAll<HTMLButtonElement>('button[title="Retry"]'));
      expect(retryBtns.length).toBeGreaterThanOrEqual(2);
      expect(h.container.textContent).not.toContain("nod_oK7MnGowO4RC");
    } finally {
      await queryClient.cancelQueries();
      await outcomeHandle.unmount();
    }
  });

  it("removes nested panel Card in BriefingsDialog, locks Switch while toggling, hides dead Dismiss on blocking_question, and keeps row menu in flow", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const job = makeBriefingJob("30 7 * * *");
    const client = createInboxWave3Client({ spaces: [], docs: [] });
    client.briefings.listJobs = () =>
      Promise.resolve({ jobs: [job], presets: [] });
    const queryClient = createTestQueryClient();

    const dialogHandle = await renderWithApp(
      <BriefingsDialog onOpenChange={() => {}} open />,
      { container: h.container, client, queryClient },
    );
    try {
      const panel = await waitForCondition(
        () => h.window.document.body.querySelector<HTMLElement>('[data-testid="briefings-panel"]'),
        { label: "briefings dialog panel" },
      );
      expect(panel.getAttribute("data-slot")).not.toBe("card");
      await waitForCondition(
        () => Boolean(panel.querySelector('[data-briefing-job-id]')),
        { label: "briefing job card inside dialog" },
      );
    } finally {
      await queryClient.cancelQueries();
      await dialogHandle.unmount();
    }

    const togglingHandle = await renderWithApp(
      <BriefingJobCard
        deletingPending={false}
        isReadOnly={false}
        isRunningThis={false}
        isTogglingThis={true}
        job={job}
        onDelete={async () => {}}
        onEdit={() => {}}
        onOpenDoc={() => {}}
        onRunNow={async () => {}}
        onToggleEnabled={async () => {}}
        onUndoBatch={async () => {}}
        runs={[]}
        undoingBatchId={null}
      />,
      { container: h.container, client, queryClient },
    );
    try {
      const toggle = h.container.querySelector<HTMLElement>('[role="switch"]');
      expect(toggle?.getAttribute("aria-disabled") === "true" || toggle?.hasAttribute("data-disabled")).toBe(true);
    } finally {
      await togglingHandle.unmount();
    }

    const qBinding = makeTestBinding({
      id: asThreadBindingId("bnd_q_menu"),
      target: { entityType: "document", entityId: "doc_q" },
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_menu"),
        action: "Proceed",
        risk: "medium",
        requestKind: "blocking_question",
        question: "Proceed with cleanup?",
      },
    });
    const rowHandle = await renderWithApp(
      <InboxQueueRowItem
        index={0}
        isExiting={false}
        isSelected={false}
        item={{
          kind: "blocking_question",
          id: `apr:${qBinding.id}`,
          bucket: "exceptions",
          priority: 0,
          sortAt: qBinding.lastSyncedAt,
          title: "Proceed with cleanup?",
          subtitle: "Doc Q",
          unread: true,
          snoozedUntil: null,
          binding: qBinding,
        }}
        measureElement={() => {}}
        onDismiss={() => {}}
        onOpenDocument={() => {}}
        onSelectItem={() => {}}
        start={0}
      />,
      { container: h.container, client, queryClient },
    );
    try {
      const moreTrigger = h.container.querySelector<HTMLButtonElement>(
        `[data-testid="inbox-row-more-apr:${qBinding.id}"]`,
      );
      expect(moreTrigger).not.toBeNull();
      expect(moreTrigger?.parentElement?.className).toContain("absolute");
      expect(moreTrigger?.parentElement?.className).not.toContain("bg-gradient-to-l");
      expect(moreTrigger?.parentElement?.className).toContain("pointer-events-none");
      expect(moreTrigger?.parentElement?.className).toContain("opacity-0");
      expect(moreTrigger?.parentElement?.className).toContain("group-hover/row:opacity-100");
      expect(moreTrigger?.parentElement?.className).toContain("group-focus-within/row:opacity-100");
      expect(moreTrigger?.parentElement?.className).toContain("[@media(hover:none)]:opacity-100");
      act(() => {
        moreTrigger!.click();
      });
      const menuPopup = await waitForCondition(
        () => h.window.document.body.querySelector<HTMLElement>('[role="menu"]'),
        { label: "row actions menu opened" },
      );
      expect(menuPopup.textContent).not.toContain("Dismiss");
      expect(menuPopup.textContent).not.toContain("Open in Threads");
      expect(menuPopup.textContent).toContain("Open");
    } finally {
      await rowHandle.unmount();
    }
  });
});
