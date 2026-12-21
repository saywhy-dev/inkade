import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type InboxFeedItem,
  type Space,
  type ThreadConflictItem,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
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
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import {
  clearRouteContextSnapshots,
  recordRouteContextSnapshot,
} from "../shell/useWorkspaceListReturnRestore.ts";
import type { InboxDocumentOpenOptions } from "./inbox-binding-helpers.ts";
import { useInboxSelectionSync } from "./inbox-triage-actions.ts";
import { InboxBindingOutcomeView } from "./InboxBindingOutcomeView.tsx";
import { InboxBlockingQuestionView } from "./InboxBlockingQuestionView.tsx";
import { InboxConflictView } from "./InboxConflictView.tsx";
import { InboxView, type InboxViewUrlState } from "./InboxView.tsx";
import { useInboxUrlState } from "./useInboxUrlState.ts";

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeClipDoc(id: string, title: string, unread: boolean): DocumentRecord {
  return makeTestDoc({
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_inbox_w2"),
    kind: "clip",
    title,
    slug: id,
    contentMarkdown: title,
    contentText: title,
    excerpt: title,
    triage: { archived: false, snoozedUntil: null, markedUnread: unread , noteMarkdown: null },
});
}

function createInboxClient(
  spaces: readonly Space[],
  docs: readonly DocumentRecord[],
  feedItems: readonly InboxFeedItem[],
) {
  const docMap = new Map(docs.map((d) => [d.id, d]));
  const client = createTestInkadeClient((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/whoami")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            principalId: "usr_w2_inbox",
            workspaceId: "ws_default",
            scope: { permission: "admin", spaceIds: "*" },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/v1/inbox/feed")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: feedItems,
            nextCursor: null,
            counts: {
              total: feedItems.length,
              unread: feedItems.filter((i) => !i.isRead).length,
              triage: feedItems.length,
              agent_update: 0,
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
      const existing = docMap.get(asDocumentId(id)) ?? docs[0];
      if (existing) {
        return Promise.resolve(new Response(JSON.stringify({ document: existing }), { status: 200 }));
      }
    }
    if (url.includes("/audit")) {
      return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
    }
    if (url.includes("/workspace/summary")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ clipsCount: feedItems.length, unreadDigestDocsCount: 0, unreadCount: feedItems.length }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });
  client.spaces.list = () => Promise.resolve([...spaces]);
  client.threadBindings.list = () => Promise.resolve([]);
  client.briefings.listRuns = () => Promise.resolve([]);
  return client;
}

describe("Wave 2 Inbox URL sync, virtual scroll restore, and binding anchor nodeId forwarding", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    clearRouteContextSnapshots();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("syncs item on auto/keyboard selection, persists unreadOnly, and restores virtual scroll snapshot", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/inbox?tab=clips", locale: "en-US" });
    harness.window.scrollTo = () => {};
    clearRouteContextSnapshots();

    const space = makeTestSpace({ id: asSpaceId("spc_inbox_w2"), name: "Inbox", slug: "inbox" });
    const docs = [
      makeClipDoc("doc_in_w2_1", "Unread Clip One", true),
      makeClipDoc("doc_in_w2_2", "Unread Clip Two", true),
    ];
    const feedItems: InboxFeedItem[] = docs.map((doc) => ({
      kind: "triage",
      id: `triage:${doc.id}`,
      documentId: doc.id,
      spaceId: doc.spaceId,
      documentKind: doc.kind,
      title: doc.title,
      updatedAt: doc.updatedAt,
      isRead: false,
      document: doc,
    }));

    // Verify auto-selection with useInboxSelectionSync + useInboxUrlState syncs item even when urlState.item starts undefined.
    const autoPatches: Array<Partial<InboxViewUrlState>> = [];
    function AutoSelectUrlProbe() {
      const [urlState, setUrlState] = useState<InboxViewUrlState>({ tab: "clips" });
      const url = useInboxUrlState({
        urlState,
        onUrlStateChange: (patch) => {
          autoPatches.push(patch);
          setUrlState((prev) => ({ ...prev, ...patch }));
        },
      });
      useInboxSelectionSync({
        isLoading: false,
        filteredItems: [
          {
            id: `clip:${docs[0]!.id}`,
            kind: "clip",
            bucket: "clips",
            priority: 4,
            sortAt: docs[0]!.updatedAt,
            title: docs[0]!.title,
            subtitle: docs[0]!.excerpt,
            unread: true,
            snoozedUntil: null,
            doc: docs[0]!,
          },
        ],
        selectedItemId: url.selectedItemId,
        effectiveUrlItemId: url.effectiveUrlItemId,
        isMdUp: true,
        setSelectedItemId: url.setSelectedItemId,
        setLocalSelectedItemId: url.setLocalSelectedItemId,
      });
      return <div data-testid="auto-sync-probe">{url.selectedItemId ?? ""}</div>;
    }

    const queryClient = createTestQueryClient();
    const client = createInboxClient([space], docs, feedItems);
    rendered = await renderWithApp(<AutoSelectUrlProbe />, {
      container: harness.container,
      client,
      queryClient,
    });
    await waitForCondition(
      () => autoPatches.some((p) => p.item === `clip:${docs[0]!.id}`) || null,
      { label: "auto-selection synced initial item even when urlState.item started undefined" },
    );
    await rendered.unmount();
    rendered = null;

    recordRouteContextSnapshot("/inbox?tab=clips", {
      kind: "list",
      scrollTop: 140,
      anchorId: null,
      itemIndex: 1,
    });

    const patches: Partial<InboxViewUrlState>[] = [];
    function ControlledInboxHost() {
      const [urlState, setUrlState] = useState<InboxViewUrlState>({
        tab: "clips",
        unreadOnly: true,
      });
      return (
        <InboxView
          urlState={urlState}
          onUrlStateChange={(patch) => {
            patches.push(patch);
            setUrlState((prev) => ({ ...prev, ...patch }));
          }}
        />
      );
    }
    const rootRoute = createRootRoute();
    const inboxRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/inbox",
      component: ControlledInboxHost,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([inboxRoute]),
      history: createMemoryHistory({ initialEntries: ["/inbox?tab=clips&unreadOnly=true"] }),
    });

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector(`[data-inbox-row-id="clip:${docs[0]!.id}"]`),
        { label: "clips row rendered under unreadOnly" },
      );

      // Virtual list pane restores scrollTop from RouteContextSnapshotStore.
      await waitForCondition(
        () => {
          const listPane = harness!.container.querySelector('[data-testid="inbox-list-pane"]');
          return Array.from(listPane?.querySelectorAll("div") ?? []).some((div) => div.scrollTop === 140)
            ? true
            : null;
        },
        { label: "inbox queue scroll snapshot restored" },
      );

      // Pressing j selects first item then advances selection and syncs both item transitions to URL.
      patches.length = 0;
      act(() => {
        harness!.document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
      });
      await waitForCondition(
        () => patches.some((p) => p.item === `clip:${docs[0]!.id}`) || null,
        { label: "keyboard j synced first item into URL" },
      );
      act(() => {
        harness!.document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
      });
      await waitForCondition(
        () => patches.some((p) => p.item === `clip:${docs[1]!.id}`) || null,
        { label: "keyboard j synced second item into URL" },
      );

      // Toggling Unread only persists unreadOnly changes to URL state.
      const unreadBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-unread-only-toggle"]',
      );
      expect(unreadBtn?.getAttribute("aria-pressed")).toBe("true");
      clickEl(unreadBtn);
      await waitForCondition(
        () => patches.some((p) => Object.prototype.hasOwnProperty.call(p, "unreadOnly") && p.unreadOnly === undefined) || null,
        { label: "unreadOnly toggle synced undefined on unpress" },
      );
    } finally {
      await queryClient.cancelQueries();
    }
  });

  it("forwards binding anchor nodeId from approval card, outcome view, conflict diff, and context list", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/inbox", locale: "en-US" });
    const targetDoc = makeTestDoc({
      id: asDocumentId("doc_anchored_w2"),
      spaceId: asSpaceId("spc_inbox_w2"),
      title: "Anchored Spec",
    });
    const anchorNodeId = asOutlineNodeId("nod_anchor_w2");
    const anchoredBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_anchor_w2"),
      status: "waiting_input",
      target: { entityType: "document", entityId: targetDoc.id },
      anchor: { nodeId: anchorNodeId, headingSlug: "scope-section" },
      pendingApproval: {
        id: asApprovalId("apr_w2_1"),
        action: "outline.patch",
        risk: "low",
        question: "Confirm section edit",
      },
    });

    const openedCalls: Array<{ readonly docId: string; readonly opts: InboxDocumentOpenOptions | undefined }> = [];
    const onOpenDocument = (docId: DocumentRecord["id"], opts?: InboxDocumentOpenOptions) => {
      openedCalls.push({ docId, opts });
    };

    const queryClient = createTestQueryClient();
    const client = createTestInkadeClient();

    // 1) InboxBlockingQuestionView context list click -> forwards { nodeId, heading }.
    rendered = await renderWithApp(
      <InboxBlockingQuestionView
        approvePending={false}
        item={{
          id: `binding:${anchoredBinding.id}`,
          kind: "blocking_question",
          bucket: "exceptions",
          priority: 0,
          sortAt: WEB_TEST_ISO,
          title: "Confirm edit",
          subtitle: "Agent waiting",
          unread: true,
          snoozedUntil: null,
          binding: anchoredBinding,
        }}
        metaControls={null}
        onApprove={async () => {}}
        onBackToQueue={() => {}}
        onOpenDocument={onOpenDocument}
        onUndoApproval={async () => {}}
        targetDoc={targetDoc}
      />,
      { container: harness.container, client, queryClient },
    );

    const ctxBtn1 = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-context-open-target"]'),
      { label: "blocking question context open target button" },
    );
    clickEl(ctxBtn1);
    expect(openedCalls).toEqual([
      { docId: targetDoc.id, opts: { nodeId: anchorNodeId } },
    ]);

    // 2) InboxBindingOutcomeView context open-target click -> forwards { nodeId }.
    openedCalls.length = 0;
    const failedBinding = makeTestBinding({
      ...anchoredBinding,
      status: "failed",
      pendingApproval: null,
    });
    await rendered.unmount();
    rendered = await renderWithApp(
      <InboxBindingOutcomeView
        archivePending={false}
        item={{
          id: `binding:${failedBinding.id}`,
          kind: "failed",
          bucket: "exceptions",
          priority: 2,
          sortAt: WEB_TEST_ISO,
          title: "Thread failed",
          subtitle: "Retry available",
          unread: true,
          snoozedUntil: null,
          binding: failedBinding,
        }}
        metaControls={null}
        onArchiveBinding={() => {}}
        onBackToQueue={() => {}}
        onOpenDocument={onOpenDocument}
        onRetryBinding={() => {}}
        releasePending={false}
        retryPending={false}
        targetDoc={targetDoc}
      />,
      { container: harness.container, client, queryClient },
    );
    const ctxBtn2 = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-context-open-target"]'),
      { label: "outcome context open target button" },
    );
    clickEl(ctxBtn2);
    expect(openedCalls).toEqual([
      { docId: targetDoc.id, opts: { nodeId: anchorNodeId } },
    ]);

    // 3) InboxConflictView open diff button -> forwards { reviewDiff: true, nodeId }.
    openedCalls.length = 0;
    const conflict: ThreadConflictItem = {
      entityKey: `document:${targetDoc.id}`,
      target: { entityType: "document", entityId: targetDoc.id },
      scope: "node",
      nodeId: anchorNodeId,
      bindingIds: [anchoredBinding.id],
      bindings: [anchoredBinding],
      reason: "Overlapping edits",
    };
    await rendered.unmount();
    rendered = await renderWithApp(
      <InboxConflictView
        docTitlesRecord={{ [targetDoc.id]: targetDoc.title }}
        item={{
          id: `conflict:${conflict.entityKey}`,
          kind: "conflict",
          bucket: "exceptions",
          priority: 1,
          sortAt: WEB_TEST_ISO,
          title: "Conflict on node",
          subtitle: "Two active threads",
          unread: true,
          snoozedUntil: null,
          conflict,
        }}
        metaControls={null}
        onBackToQueue={() => {}}
        onChangeSteeringDraft={() => {}}
        onOpenDocument={onOpenDocument}
        onOpenDocumentDiff={onOpenDocument}
        onSteer={() => {}}
        onToggleSteeringMode={() => {}}
        steerPending={false}
        steeringDraftById={{}}
        steeringModeById={{}}
        targetDoc={targetDoc}
      />,
      { container: harness.container, client, queryClient },
    );
    const diffBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-conflict-open-diff-btn"]'),
      { label: "conflict open diff button" },
    );
    clickEl(diffBtn);
    expect(openedCalls).toEqual([
      {
        docId: targetDoc.id,
        opts: { reviewDiff: true, nodeId: anchorNodeId },
      },
    ]);
    await queryClient.cancelQueries();
  });
});
