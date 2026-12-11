import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type Space,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { act } from "react";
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
import { InboxView } from "./InboxView.tsx";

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
      if (url.includes("/audit-logs/batches")) {
        return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              clipsCount: 3,
              unreadDigestDocsCount: 0,
              unreadCount: 1,
              blockedThreadsCount: 0,
              staleThreadsCount: 0,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([inboxSpace]);
    client.documents.list = () => Promise.resolve(docs);
    client.threadBindings.list = () => Promise.resolve([]);
    client.briefings.listRuns = () => Promise.resolve([]);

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
});
