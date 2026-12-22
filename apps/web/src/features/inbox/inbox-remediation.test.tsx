import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type InboxFeedItem,
  type Space,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { buildInboxContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { inboxSearchSchema } from "../shell/route-search.ts";
import { InboxView, type InboxViewUrlState } from "./InboxView.tsx";
import { useInboxTriage } from "./useInboxTriage.ts";

function makeClipDoc(id: string, title: string, unread: boolean): DocumentRecord {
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

function createInboxFeedClient(params: {
  readonly spaces: readonly Space[];
  readonly onFeedUrl?: (url: string) => void;
  readonly getFeedResponse: (url: string) => Record<string, unknown>;
}) {
  const client = createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    params.onFeedUrl?.(url);
    if (url.includes("/whoami")) {
      return Promise.resolve(new Response(JSON.stringify({ principalId: "usr_1", workspaceId: "ws_default", scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
    }
    if (url.includes("/api/v1/inbox/feed")) {
      return Promise.resolve(new Response(JSON.stringify(params.getFeedResponse(url)), { status: 200 }));
    }
    if (url.includes("/audit-logs/batches")) {
      return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
    }
    if (url.includes("/workspace/summary")) {
      return Promise.resolve(new Response(JSON.stringify({ clipsCount: 3, unreadDigestDocsCount: 0, unreadCount: 2 }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });
  client.spaces.list = () => Promise.resolve([...params.spaces]);
  client.threadBindings.list = () => Promise.resolve([]);
  client.briefings.listRuns = () => Promise.resolve([]);
  return client;
}

describe("Inbox D8 remediation (dynamic tabCounts, header consolidation & rich context menu)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("includes dynamic time previews, Custom date, Convert to Article, Move to Space, and Trash in Inbox context menu", () => {
    initInkadeI18n("zh-CN");
    const spaces: Space[] = [
      makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering", slug: "eng" }),
    ];
    let triggered = "";

    const entries = buildInboxContextMenuEntries(
      {
        targetSpaces: spaces,
        onToggleUnread: () => {
          triggered = "unread";
        },
        onSnooze: (preset) => {
          triggered = `snooze:${preset}`;
        },
        onCustomSnooze: () => {
          triggered = "custom-snooze";
        },
        onMoveToSpace: (spaceId) => {
          triggered = `move:${spaceId}`;
        },
        onConvertToArticle: () => {
          triggered = "convert";
        },
        onDismiss: () => {
          triggered = "dismiss";
        },
        onOpenDocument: () => {
          triggered = "open";
        },
        onTrash: () => {
          triggered = "trash";
        },
      },
      t,
    );

    const snoozeSub = entries.find((e) => e.id === "snooze-sub");
    expect(snoozeSub?.kind).toBe("sub");
    if (snoozeSub?.kind === "sub") {
      expect(snoozeSub.items.some((item) => item.kind === "item" && item.label.includes("·"))).toBe(true);
      expect(snoozeSub.items.some((item) => item.id === "snooze-custom")).toBe(true);
    }
    const moveSub = entries.find((e) => e.id === "move-space-sub");
    expect(moveSub?.kind).toBe("sub");
    expect(entries.some((e) => e.id === "convert-article")).toBe(true);
    expect(entries.some((e) => e.id === "dismiss")).toBe(true);
    expect(entries.some((e) => e.id === "trash")).toBe(true);

    const convertItem = entries.find((e) => e.id === "convert-article");
    if (convertItem?.kind === "item") convertItem.onSelect?.();
    expect(triggered).toBe("convert");
  });

  it("renders the inbox source-link button without a Base UI nativeButton warning", async () => {
    initInkadeI18n("en-US");
    const messages: string[] = [];
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = (...args: unknown[]) => {
      messages.push(args.map((arg) => String(arg)).join(" "));
    };
    console.warn = (...args: unknown[]) => {
      messages.push(args.map((arg) => String(arg)).join(" "));
    };

    try {
      harness = installWebDomHarness({ locale: "en-US" });
      const inboxSpace = makeTestSpace({
        id: asSpaceId("spc_inbox"),
        name: "Inbox",
        slug: "inbox",
      });
      const readDoc: DocumentRecord = {
        ...makeClipDoc("doc_read_native_button", "Read Clip", false),
        sourceUrl: "https://example.test/inbox-source",
      };
      const feedItems: InboxFeedItem[] = [
        {
          kind: "triage",
          id: `triage:${readDoc.id}`,
          documentId: readDoc.id,
          spaceId: readDoc.spaceId,
          documentKind: readDoc.kind,
          title: readDoc.title,
          updatedAt: readDoc.updatedAt,
          isRead: true,
          document: readDoc,
        },
      ];
      const client = createInboxFeedClient({
        spaces: [inboxSpace],
        getFeedResponse: () => ({
          items: feedItems,
          nextCursor: null,
          counts: { total: 1, unread: 0, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
        }),
      });
      const queryClient = createTestQueryClient();
      const handle = await renderWithApp(
        <InboxView initialItemId={`triage:${readDoc.id}`} initialTab="clips" />,
        {
          container: harness.container,
          client,
          queryClient,
        },
      );

      try {
        await waitForCondition(
          () => harness!.container.querySelector('button[data-inbox-kind="clip"]') !== null,
          { label: "inbox clip row" },
        );
        act(() => {
          harness!.container.querySelector<HTMLElement>('button[data-inbox-kind="clip"]')!.click();
        });
        await waitForCondition(
          () => harness!.container.querySelector('[data-testid="inbox-pill-tab-clips"]') !== null,
          { label: "inbox loaded for nativeButton audit" },
        );
        const sourceLink = await waitForCondition(
          () => harness!.container.querySelector<HTMLAnchorElement>(
            'a[data-control-ui="button"][aria-label="Source"]',
          ),
          { label: "inbox source link button" },
        );
        expect(sourceLink.getAttribute("role")).toBe("button");
        expect(sourceLink.hasAttribute("type")).toBe(false);
        expect(messages.some((msg) => msg.includes("nativeButton"))).toBe(false);

        const paneHeaders = harness.container.querySelectorAll(
          '[data-pane-header="true"][data-pane-seam-group="inbox"]',
        );
        expect(paneHeaders.length).toBeGreaterThanOrEqual(2);
        expect(
          harness.container.querySelector('[data-testid="inbox-open-full-doc-btn"]'),
        ).not.toBeNull();
        expect(
          harness.container.querySelector('[data-testid="inbox-pill-tab-clips"]'),
        ).not.toBeNull();
      } finally {
        await queryClient.cancelQueries();
        await handle.unmount();
      }
    } finally {
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  it("recalculates pill tab counts dynamically under unreadOnly and mounts controls in InboxQueuePane header", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({
      id: asSpaceId("spc_inbox"),
      name: "Inbox",
      slug: "inbox",
    });
    const docs = [
      makeClipDoc("doc_unread_1", "Unread One", true),
      makeClipDoc("doc_read_1", "Read Two", false),
      makeClipDoc("doc_read_2", "Read Three", false),
    ];

    const feedItems: InboxFeedItem[] = docs.map((doc) => ({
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

    const client = createInboxFeedClient({
      spaces: [inboxSpace],
      getFeedResponse: () => ({
        items: feedItems,
        nextCursor: null,
        counts: { total: feedItems.length, unread: 1, triage: feedItems.length, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      }),
    });

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="inbox-pill-tab-clips"]')?.textContent?.includes("3") === true,
        { label: "initial 3 clips loaded" },
      );

      const filterTabs = harness.container.querySelector<HTMLElement>('[data-testid="inbox-filter-tabs"]');
      expect(filterTabs?.className).toContain("inkade-scroll-fade-x");
      expect(filterTabs?.className).toContain("overflow-x-auto");
      const primaryGroup = filterTabs?.querySelector<HTMLElement>("[data-slot='segmented-control']");
      expect(primaryGroup?.className).toContain("justify-start");
      const filterTabItems = Array.from(filterTabs?.querySelectorAll<HTMLElement>("[data-slot='segmented-control-item']") ?? []);
      expect(filterTabItems).toHaveLength(3);
      for (const item of filterTabItems) {
        const tokens = item.className.split(/\s+/);
        expect(tokens).toContain("shrink-0");
        expect(tokens).not.toContain("flex-1");
        expect(tokens).not.toContain("min-w-fit");
      }
      expect(filterTabs?.querySelector('[data-testid="inbox-pill-tab-snoozed"]')).not.toBeNull();
      expect(filterTabs?.querySelector('[data-testid="inbox-pill-tab-system"]')).not.toBeNull();

      // Controls live inside left/middle queue pane header, NOT view top bar
      const listPane = harness.container.querySelector('[data-testid="inbox-list-pane"]');
      const unreadToggle = listPane?.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-unread-only-toggle"]',
      );
      expect(listPane?.querySelector('[data-testid="inbox-filter-trigger"]')).not.toBeNull();
      expect(unreadToggle).not.toBeNull();
      expect(listPane?.querySelector('[data-testid="inbox-search-toggle"]')).not.toBeNull();

      act(() => unreadToggle!.click());

      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="inbox-pill-tab-clips"]')?.textContent?.includes("1") === true,
        { label: "dynamic clips tab badge updated to 1 under unreadOnly" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("consumes single GET /api/v1/inbox/feed without 4x documents fan-out, renders comment_reply, and syncs ?filter= via useInboxFilterController", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const researchSpace = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research", slug: "research" });
    const feedDoc = makeClipDoc("doc_feed_clip", "Feed Clip", true);
    const requestedUrls: string[] = [];

    const feedItems: InboxFeedItem[] = [
      {
        kind: "triage",
        id: "triage:doc_feed_clip",
        documentId: feedDoc.id,
        spaceId: inboxSpace.id,
        documentKind: "clip",
        title: feedDoc.title,
        updatedAt: feedDoc.updatedAt,
        isRead: false,
        document: feedDoc,
      },
      {
        kind: "comment_reply",
        id: "cmr_1",
        commentId: asEntityCommentId("cmt_1"),
        parentId: null,
        targetType: "document",
        targetId: "doc_article_9",
        targetTitle: "Sync Spec",
        spaceId: researchSpace.id,
        anchorKind: "text_quote",
        quote: "Must validate cursor monotonicity",
        authorType: "agent",
        authorName: "Auditor Bot",
        bodyMarkdown: "Confirmed edge case handled",
        commentStatus: "open",
        updatedAt: "2026-12-10T10:00:00.000Z",
        isRead: false,
      },
    ];

    const client = createInboxFeedClient({
      spaces: [inboxSpace, researchSpace],
      onFeedUrl: (url) => requestedUrls.push(url),
      getFeedResponse: () => ({
        items: feedItems,
        nextCursor: null,
        counts: { total: 2, unread: 2, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 1 },
      }),
    });

    const urlPatches: Array<Partial<InboxViewUrlState>> = [];
    const origReplaceState = window.history.replaceState.bind(window.history);
    let replaceStateCalls = 0;
    window.history.replaceState = () => {
      replaceStateCalls += 1;
    };

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function ControlledInboxHarness() {
      const ref = useRef<((idx: number) => void) | null>(null);
      const [urlState, setUrlState] = useState<InboxViewUrlState>({ tab: "clips" });
      const handleUrlChange = (patch: Partial<InboxViewUrlState>) => {
        urlPatches.push(patch);
        setUrlState((prev) => ({ ...prev, ...patch }));
      };
      latestTriage = useInboxTriage({ scrollToIndexRef: ref, urlState, onUrlStateChange: handleUrlChange });
      return <InboxView onUrlStateChange={handleUrlChange} urlState={urlState} />;
    }

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ControlledInboxHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => latestTriage.filteredCommentReplies.length === 1,
        { label: "comment_reply loaded from single feed" },
      );
      expect(harness.container.querySelector('[data-testid="inbox-comment-replies"]')).toBeNull();
      expect(latestTriage.tabCounts.digest).toBeGreaterThanOrEqual(1);
      expect(latestTriage.unifiedItems.some((item) => item.kind === "comment_reply")).toBe(true);
      expect(requestedUrls.some((u) => u.includes("/api/v1/inbox/feed"))).toBe(true);
      expect(requestedUrls.filter((u) => u.includes("/api/v1/documents"))).toHaveLength(0);

      // Switching to the digest (Activity) tab renders the comment_reply row and its detail pane.
      const digestTab = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-pill-tab-digest"]',
      );
      expect(digestTab).not.toBeNull();
      act(() => {
        digestTab?.click();
      });
      await waitForCondition(
        () => harness?.container.querySelector('[data-inbox-kind="comment_reply"]') !== null,
        { label: "comment_reply row rendered in digest queue" },
      );
      const commentRow = harness.container.querySelector<HTMLButtonElement>(
        '[data-inbox-kind="comment_reply"]',
      );
      act(() => {
        commentRow?.click();
      });
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="inbox-comment-reply-open-btn"]') !== null,
        { label: "comment_reply detail pane rendered" },
      );
      const clipsTab = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-pill-tab-clips"]',
      );
      act(() => {
        clipsTab?.click();
      });

      act(() => {
        latestTriage.setFilterRules([{ dimensionId: "space", operator: "is", values: [inboxSpace.id] }]);
      });
      await waitForCondition(
        () => urlPatches.some((p) => typeof p.filter === "string" && p.filter.length > 0),
        { label: "router onUrlStateChange({ filter }) called when applying rule" },
      );
      expect(latestTriage.filteredCommentReplies).toHaveLength(0);

      act(() => {
        latestTriage.clearFilterRules();
      });
      await waitForCondition(
        () => urlPatches.some((p) => "filter" in p && p.filter === undefined),
        { label: "router onUrlStateChange({ filter: undefined }) called when clearing rules" },
      );
      expect(latestTriage.filteredCommentReplies).toHaveLength(1);
      expect(replaceStateCalls).toBe(0);
      expect(inboxSearchSchema.parse({ filter: "  space=is:spc_inbox  " }).filter).toBe("space=is:spc_inbox");
      expect(inboxSearchSchema.parse({ filter: "   " }).filter).toBeUndefined();
    } finally {
      window.history.replaceState = origReplaceState;
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders Load More when nextCursor is returned and appends page 2 items", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const page1Doc = makeClipDoc("doc_page_1", "Page One Clip", true);
    const page2Doc = makeClipDoc("doc_page_2", "Page Two Clip", true);
    const feedCalls: string[] = [];

    const toTriageItem = (doc: DocumentRecord): InboxFeedItem => ({
      kind: "triage",
      id: `triage:${doc.id}`,
      documentId: doc.id,
      spaceId: doc.spaceId,
      documentKind: doc.kind,
      title: doc.title,
      updatedAt: doc.updatedAt,
      isRead: false,
      document: doc,
    });

    const client = createInboxFeedClient({
      spaces: [inboxSpace],
      onFeedUrl: (url) => {
        if (url.includes("/api/v1/inbox/feed")) feedCalls.push(url);
      },
      getFeedResponse: (url) => {
        const isPage2 = url.includes("cursor=cur_page_2");
        return {
          items: [toTriageItem(isPage2 ? page2Doc : page1Doc)],
          nextCursor: isPage2 ? null : "cur_page_2",
          counts: { total: 2, unread: 2, triage: 2, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
        };
      },
    });

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView />, { container: harness.container, client, queryClient });

    try {
      const loadMoreBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-feed-load-more"]'),
        { label: "Load More button rendered for nextCursor" },
      );
      expect(harness.container.textContent).toContain("Page One Clip");
      expect(harness.container.textContent).not.toContain("Page Two Clip");

      act(() => loadMoreBtn.click());

      await waitForCondition(
        () => harness!.container.textContent?.includes("Page Two Clip") === true,
        { label: "Page Two Clip appended after clicking Load More" },
      );
      expect(feedCalls.some((u) => u.includes("cursor=cur_page_2"))).toBe(true);
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="inbox-feed-load-more"]') === null,
        { label: "Load More button hidden once nextCursor is null" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("scopes 14-day stale filter and batch-archive preview strictly to loaded filtered items and submits single batch-triage", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const otherSpace = makeTestSpace({ id: asSpaceId("spc_other"), name: "Other", slug: "other" });
    const staleDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    const freshDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

    const staleInboxClip: DocumentRecord = {
      ...makeClipDoc("doc_stale_p1", "Stale Inbox Clip", false),
      spaceId: inboxSpace.id,
      updatedAt: staleDate,
    };
    const freshInboxClip: DocumentRecord = {
      ...makeClipDoc("doc_fresh_p1", "Fresh Inbox Clip", false),
      spaceId: inboxSpace.id,
      updatedAt: freshDate,
    };
    const staleOtherArticle: DocumentRecord = {
      ...makeClipDoc("doc_stale_other", "Stale Other Clip", false),
      spaceId: otherSpace.id,
      updatedAt: staleDate,
    };
    const page2StaleClip: DocumentRecord = {
      ...makeClipDoc("doc_stale_p2", "Unloaded Page 2 Clip", false),
      spaceId: inboxSpace.id,
      updatedAt: staleDate,
    };

    const toTriageItem = (doc: DocumentRecord): InboxFeedItem => ({
      kind: "triage",
      id: `triage:${doc.id}`,
      documentId: doc.id,
      spaceId: doc.spaceId,
      documentKind: doc.kind,
      title: doc.title,
      updatedAt: doc.updatedAt,
      isRead: true,
      document: doc,
    });

    const batchCalls: Array<unknown> = [];
    const client = createInboxFeedClient({
      spaces: [inboxSpace, otherSpace],
      getFeedResponse: (url) => {
        if (url.includes("cursor=cur_p2")) {
          return {
            items: [toTriageItem(page2StaleClip)],
            nextCursor: null,
            counts: { total: 4, unread: 0, triage: 4, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
          };
        }
        return {
          items: [
            toTriageItem(staleInboxClip),
            toTriageItem(freshInboxClip),
            toTriageItem(staleOtherArticle),
          ],
          nextCursor: "cur_p2",
          counts: { total: 4, unread: 0, triage: 4, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
        };
      },
    });
    client.documents.batchTriage = (input) => {
      batchCalls.push(input);
      return Promise.resolve({
        documents: [staleInboxClip, staleOtherArticle]
          .filter((doc) => input.documentIds.includes(doc.id))
          .map((doc) => ({ ...doc, triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null } })),
        updatedCount: input.documentIds.length,
      });
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView initialTab="clips" />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const staleToggle = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-stale-14d-toggle"]'),
        { label: "14-day stale filter toggle rendered" },
      );
      expect(batchCalls).toHaveLength(0);

      // Toggling 14-day stale is purely a reversible filter — zero writes!
      act(() => staleToggle.click());
      expect(batchCalls).toHaveLength(0);

      const previewBtn = await waitForCondition(
        () => {
          const btn = harness!.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-batch-archive-preview-btn"]',
          );
          return btn && btn.textContent?.includes("(2)") ? btn : null;
        },
        { label: "batch preview button scoped to 2 loaded stale clips" },
      );

      act(() => previewBtn.click());
      const dialog = await waitForCondition(
        () => harness!.window.document.querySelector('[data-testid="inbox-batch-preview-dialog"]'),
        { label: "batch preview dialog opened" },
      );
      expect(
        dialog.querySelector('[data-testid="inbox-batch-preview-pagination-warning"]'),
      ).not.toBeNull();
      expect(dialog.querySelector('[data-testid="inbox-batch-preview-kinds"]')?.textContent).toContain("2");
      expect(dialog.querySelector('[data-testid="inbox-batch-preview-spaces"]')?.textContent).toContain("Inbox");
      expect(dialog.querySelector('[data-testid="inbox-batch-preview-spaces"]')?.textContent).toContain("Other");

      const confirmBtn = dialog.querySelector<HTMLButtonElement>('[data-testid="inbox-batch-preview-confirm"]')!;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      // Single batch-triage call excluding freshInboxClip and unloaded page2StaleClip
      expect(batchCalls).toHaveLength(1);
      const firstBatch = batchCalls[0] as { documentIds: string[]; triage: Record<string, unknown> };
      expect([...firstBatch.documentIds].sort()).toEqual(
        [staleInboxClip.id, staleOtherArticle.id].sort(),
      );
      expect(firstBatch.triage).toEqual({ archived: true });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("omits desktop keyboard shortcut and sidebar hints from the inbox queue footer on narrow touch viewports", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origMatchMedia = harness.window.matchMedia;
    harness.window.matchMedia = (query: string): MediaQueryList => {
      const matches = query.includes("pointer: coarse");
      return {
        matches,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      } as MediaQueryList;
    };

    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const doc = makeClipDoc("doc_mobile_end_1", "Mobile Clip", false);
    const client = createInboxFeedClient({
      spaces: [inboxSpace],
      getFeedResponse: () => ({
        items: [
          {
            kind: "triage",
            id: `triage:${doc.id}`,
            documentId: doc.id,
            spaceId: doc.spaceId,
            documentKind: doc.kind,
            title: doc.title,
            updatedAt: doc.updatedAt,
            isRead: true,
            document: doc,
          },
        ],
        nextCursor: null,
        counts: { total: 1, unread: 0, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      }),
    });

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView initialTab="clips" />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const footer = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="inbox-queue-end-summary"]'),
        { label: "inbox queue end summary rendered" },
      );
      expect(footer.textContent).toContain("End of queue");
      expect(footer.textContent).not.toContain("Press C");
      expect(footer.textContent).not.toContain("sidebar");
    } finally {
      harness.window.matchMedia = origMatchMedia;
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("does not emit batchPreviewInvalidated warning while confirming batch archive, while still invalidating on idle filter changes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    const clipA: DocumentRecord = {
      ...makeClipDoc("doc_confirm_a", "Confirm Clip A", false),
      updatedAt: oldDate,
    };
    const clipB: DocumentRecord = {
      ...makeClipDoc("doc_confirm_b", "Confirm Clip B", false),
      updatedAt: oldDate,
    };
    let docsState: DocumentRecord[] = [clipA, clipB];

    const warningMessages: string[] = [];
    const warningSpy = spyOn(inkadeNotifier, "warning").mockImplementation((message) => {
      warningMessages.push(message);
    });

    const client = createInboxFeedClient({
      spaces: [inboxSpace],
      getFeedResponse: () => ({
        items: docsState
          .filter((doc) => !doc.triage?.archived)
          .map((doc) => ({
            kind: "triage" as const,
            id: `triage:${doc.id}`,
            documentId: doc.id,
            spaceId: doc.spaceId,
            documentKind: doc.kind,
            title: doc.title,
            updatedAt: doc.updatedAt,
            isRead: true,
            document: doc,
          })),
        nextCursor: null,
        counts: {
          total: docsState.filter((doc) => !doc.triage?.archived).length,
          unread: 0,
          triage: docsState.filter((doc) => !doc.triage?.archived).length,
          agent_update: 0,
          thread_waiting: 0,
          comment_reply: 0,
        },
      }),
    });
    client.documents.batchTriage = (input) => {
      docsState = docsState.map((doc) =>
        input.documentIds.includes(doc.id)
          ? { ...doc, triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null } }
          : doc,
      );
      return Promise.resolve({
        documents: docsState.filter((doc) => input.documentIds.includes(doc.id)),
        updatedCount: input.documentIds.length,
      });
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<InboxView initialTab="clips" />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Case 1: changing filter while preview is open (before confirming) still invalidates + warns
      const previewBtn = await waitForCondition(
        () => {
          const btn = harness!.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-batch-archive-preview-btn"]',
          );
          return btn && !btn.disabled && btn.textContent?.includes("(2)") ? btn : null;
        },
        { label: "initial batch preview button rendered" },
      );
      act(() => previewBtn.click());
      await waitForCondition(
        () => harness!.window.document.querySelector('[data-testid="inbox-batch-preview-dialog"]'),
        { label: "preview opened before filter mutation" },
      );

      const staleToggle = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-stale-14d-toggle"]',
      )!;
      act(() => staleToggle.click());
      await waitForCondition(
        () =>
          harness!.window.document.querySelector('[data-testid="inbox-batch-preview-dialog"]') === null
            ? true
            : null,
        { label: "preview closed by idle filter change" },
      );
      expect(warningMessages).toEqual([t("inbox.batchPreviewInvalidated")]);

      // Case 2: confirming batch archive updates caches without falsely triggering batchPreviewInvalidated
      warningMessages.length = 0;
      const previewBtnAfterToggle = await waitForCondition(
        () => {
          const btn = harness!.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-batch-archive-preview-btn"]',
          );
          return btn && !btn.disabled && btn.textContent?.includes("(2)") ? btn : null;
        },
        { label: "batch preview button ready for confirm" },
      );
      act(() => previewBtnAfterToggle.click());
      const dialog = await waitForCondition(
        () => harness!.window.document.querySelector('[data-testid="inbox-batch-preview-dialog"]'),
        { label: "preview opened for confirmation" },
      );
      const confirmBtn = dialog.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-batch-preview-confirm"]',
      )!;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          harness!.window.document.querySelector('[data-testid="inbox-batch-preview-dialog"]') === null
            ? true
            : null,
        { label: "preview closed after batch archive confirm" },
      );
      expect(warningMessages).toEqual([]);
    } finally {
      warningSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("opens unified row ··· EntityMoreActionsMenu and clip overflow menu matching registry shortcuts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({
      id: asSpaceId("spc_inbox"),
      name: "Inbox",
      slug: "inbox",
    });
    const clipDoc = makeClipDoc("doc_clip_menu", "Menu Synced Clip", true);
    const feedItems: InboxFeedItem[] = [
      {
        kind: "triage",
        id: `triage:${clipDoc.id}`,
        documentId: clipDoc.id,
        spaceId: clipDoc.spaceId,
        documentKind: clipDoc.kind,
        title: clipDoc.title,
        updatedAt: clipDoc.updatedAt,
        isRead: false,
        document: clipDoc,
      },
    ];
    const client = createInboxFeedClient({
      spaces: [inboxSpace],
      getFeedResponse: () => ({
        items: feedItems,
        nextCursor: null,
        counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      }),
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <InboxView initialItemId={`triage:${clipDoc.id}`} initialTab="clips" />,
      { container: harness.container, client, queryClient },
    );

    try {
      const rowMoreBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="inbox-row-more-clip:${clipDoc.id}"]`),
        { label: "inbox row more trigger rendered" },
      );
      act(() => rowMoreBtn.click());
      const rowMenu = await waitForCondition(
        () =>
          Array.from(harness!.document.querySelectorAll('[role="menu"]')).find((m) =>
            m.textContent?.includes("Convert to Article"),
          ) ?? null,
        { label: "inbox row more menu opened" },
      );
      expect(rowMenu.textContent).toContain("A");
      expect(rowMenu.textContent).toContain("D");
      expect(rowMenu.querySelector('[data-tone="danger"]')?.textContent).toContain("Move to Trash");
      expect(rowMenu.querySelector('[data-tone="danger"]')?.textContent).toContain("⌫");

      const clipRowBtn = harness.container.querySelector<HTMLElement>('button[data-inbox-kind="clip"]');
      expect(clipRowBtn).not.toBeNull();
      act(() => clipRowBtn?.click());
      const detailMoreBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-clip-more-actions"]'),
        { label: "clip detail overflow menu button rendered" },
      );
      act(() => detailMoreBtn.click());
      const detailMenu = await waitForCondition(
        () =>
          Array.from(harness!.document.querySelectorAll('[role="menu"]')).find(
            (m) => m !== rowMenu && m.textContent?.includes("Convert to Article"),
          ) ?? null,
        { label: "clip detail overflow menu opened" },
      );
      expect(detailMenu.querySelector('[data-tone="danger"]')?.textContent).toContain("Move to Trash");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
