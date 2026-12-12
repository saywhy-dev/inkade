import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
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
    triage: { archived: false, snoozedUntil: null, markedUnread: unread },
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
      const replyCard = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="inbox-comment-reply-cmr_1"]'),
        { label: "comment_reply card rendered" },
      );
      expect(replyCard.textContent).toContain("Sync Spec");
      expect(replyCard.textContent).toContain("Must validate cursor monotonicity");
      expect(replyCard.textContent).toContain("Auditor Bot");
      expect(replyCard.textContent).toContain("Confirmed edge case handled");
      expect(requestedUrls.some((u) => u.includes("/api/v1/inbox/feed"))).toBe(true);
      expect(requestedUrls.filter((u) => u.includes("/api/v1/documents"))).toHaveLength(0);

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
});
