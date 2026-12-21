import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import { initInkadeI18n, setInkadeLocale } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../../test-helpers/seed-connection.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { usePopupBootAndDraft } from "./usePopupBootAndDraft.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "chrome-extension://test-ext/popup.html",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("@inkade/clipper usePopupBootAndDraft boot stability", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    initInkadeI18n("en-US");
    useClipperSettingsStore.setState({ settingsLoaded: false });
    usePopupStore.setState({
      spaces: [],
      tagSuggestions: [],
      connection: { status: "idle" },
      activeTab: null,
      extraction: { status: "extracting" },
      existingLookup: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    webExt?.restore();
    webExt = null;
    globalThis.fetch = origFetch;
    restoreDom?.();
    restoreDom = null;
    initInkadeI18n("zh-CN");
  });

  test("connects, looks up the active URL, and fetches workspace summary exactly once even across locale change", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const article = makeSampleArticle({ url: "https://example.com/once" });
    webExt = installWebExtMock({
      tabsQuery: () => Promise.resolve([{ id: 42, url: article.url, title: article.title }]),
      tabsSendMessage: () =>
        Promise.resolve({ article, selection: null, selectionMarkdown: "" }),
      runtimeSendMessage: () => Promise.resolve({ ok: true }),
    });
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "tok_boot_once",
      locale: "zh-CN",
    });

    const counts = { whoami: 0, lookup: 0, summary: 0 };
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/whoami")) {
        counts.whoami += 1;
        return Promise.resolve(
          jsonResponse({
            workspaceId: asWorkspaceId("ws_boot"),
            principalKind: "token",
            tokenId: "tok_1",
            tokenName: "Clipper",
            userId: null,
            scope: {
              permission: "write",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: false,
            },
            visibleSpaces: [
              {
                id: asSpaceId("spc_inbox"),
                name: "Inbox",
                slug: "inbox",
                parentId: null,
                sortOrder: 0,
                icon: "inbox",
                description: null,
                guidanceDocId: null,
                archivedAt: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            effectiveSummary: {
              permission: "write",
              allowedSpaceIds: "*",
              includeDescendants: true,
              tagAllowlist: null,
              allowedEntityTypes: null,
              denyHardDelete: false,
            },
          }),
        );
      }
      if (url.includes("/api/v1/clips/lookup")) {
        counts.lookup += 1;
        return Promise.resolve(
          jsonResponse({
            found: false,
            normalizedUrl: article.url,
            document: null,
            comments: [],
            threadBindings: [],
          }),
        );
      }
      if (url.includes("/api/v1/workspace/summary")) {
        counts.summary += 1;
        return Promise.resolve(jsonResponse({ tags: [] }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as typeof fetch;

    function Harness() {
      usePopupBootAndDraft();
      return null;
    }

    root = createRoot(env.rootEl);
    await act(async () => {
      root?.render(<Harness />);
      await new Promise((r) => setTimeout(r, 80));
    });

    // Trigger another locale switch after boot to prove boot effect never loops on `t`.
    await act(async () => {
      setInkadeLocale("en-US");
      await new Promise((r) => setTimeout(r, 80));
    });

    expect(counts).toEqual({ whoami: 1, lookup: 1, summary: 1 });
  });
});
