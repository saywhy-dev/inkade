import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asThreadBindingId, asWorkspaceId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { useSidePanelAdeActions } from "./useSidePanelAdeActions.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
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

describe("@inkade/clipper useSidePanelAdeActions quick clip guards", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_sidepanel",
        defaultSpaceId: asSpaceId("spc_inbox"),
      },
    });
    useSidePanelStore.setState({
      activeTab: { id: 1, url: "https://example.com/article", title: "Sample" },
      extracted: makeSampleArticle(),
      spaceId: asSpaceId("spc_inbox"),
      clipping: false,
      status: null,
      lookup: null,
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
    restoreDom?.();
    restoreDom = null;
    initInkadeI18n("zh-CN");
  });

  test("re-entrancy lock skips handleQuickClip while state.clipping is true and skips refreshContext when res.queued is true", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    let refreshCount = 0;

    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({ ok: true, queued: true, message: "Queued offline", snapshot: [] }),
    });

    let actions!: ReturnType<typeof useSidePanelAdeActions>;
    function Harness() {
      actions = useSidePanelAdeActions({
        isConfigured: true,
        refreshContext: () => {
          refreshCount += 1;
          return Promise.resolve();
        },
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // While clipping=true, handleQuickClip must bail without dispatching a duplicate clip message.
    act(() => {
      useSidePanelStore.setState({ clipping: true });
    });
    await act(async () => {
      await actions.handleQuickClip();
    });
    expect(webExt.sentMessages).toHaveLength(0);

    // When unlocked and res.queued=true, quick clip succeeds without calling network refreshContext.
    act(() => {
      useSidePanelStore.setState({ clipping: false });
    });
    await act(async () => {
      await actions.handleQuickClip();
    });
    expect(
      webExt.sentMessages.filter(
        (m) => (m as { readonly type?: unknown }).type === CLIPPER_MESSAGES.bgClipPage,
      ),
    ).toHaveLength(1);
    expect(refreshCount).toBe(0);
    expect(useSidePanelStore.getState().clipping).toBe(false);
    expect(useSidePanelStore.getState().status?.kind).toBe("success");
  });

  test("ADE polling interval prevents concurrent overlaps, survives errors, and ignores stale responses after unmount or doc change", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const origFetch = globalThis.fetch;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    const origWarn = console.warn;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    const intervalCallbacks: Array<() => void> = [];
    let clearedIntervals = 0;
    globalThis.setInterval = ((fn: TimerHandler) => {
      intervalCallbacks.push(fn as () => void);
      return intervalCallbacks.length as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = () => {
      clearedIntervals += 1;
    };

    const pendingResolvers: Array<(res: Response) => void> = [];
    const pendingRejectors: Array<(err: unknown) => void> = [];
    let fetchCount = 0;
    globalThis.fetch = (() => {
      fetchCount += 1;
      return new Promise<Response>((resolve, reject) => {
        pendingResolvers.push(resolve);
        pendingRejectors.push(reject);
      });
    }) as unknown as typeof fetch;

    const docId1 = asDocumentId("doc_poll_1");
    const docId2 = asDocumentId("doc_poll_2");
    const makeBinding = (status: "queued" | "completed", docId = docId1) => ({
      id: asThreadBindingId("bnd_poll_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_inbox"),
      target: { entityType: "document" as const, entityId: docId },
      targetTitle: null,
      anchor: null,
      adeKind: "bb",
      externalWorkspaceId: null,
      externalThreadId: "thr_poll_1",
      deepLink: null,
      title: "Poll Binding",
      status,
      lastSummary: "",
      unreadResult: false,
      lastSyncedAt: "2026-12-21T00:00:00.000Z",
      createdAt: "2026-12-21T00:00:00.000Z",
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      activities: [],
      pendingApproval: null,
      steeringQueue: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
    });
    const makeLookup = (docId: typeof docId1, status: "queued" | "completed" = "queued") => ({
      found: true,
      normalizedUrl: "https://example.com/article",
      document: {
        id: docId,
        workspaceId: asWorkspaceId("ws_1"),
        spaceId: asSpaceId("spc_inbox"),
        kind: "clip" as const,
        title: "Sample",
        slug: "sample",
        dailyDate: null,
        contentMarkdown: "",
        contentText: "",
        excerpt: "",
        tags: [],
        sourceUrl: "https://example.com/article",
        sourceMeta: null,
        properties: null,
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human" as const,
        trashedAt: null,
        createdAt: "2026-12-21T00:00:00.000Z",
        updatedAt: "2026-12-21T00:00:00.000Z",
        visibility: "user" as const,
        trustTier: "owner_authored" as const,
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        trashGeneration: null,
      },
      comments: [],
      threadBindings: [makeBinding(status, docId)],
    });

    try {
      act(() => {
        useSidePanelStore.setState({
          sectionTab: "ade",
          lookup: makeLookup(docId1, "queued"),
        });
      });

      function Harness() {
        useSidePanelAdeActions({
          isConfigured: true,
          refreshContext: () => Promise.resolve(),
        });
        return null;
      }

      root = createRoot(env.rootEl);
      act(() => {
        root?.render(<Harness />);
      });
      expect(intervalCallbacks).toHaveLength(1);

      // 1. Slow first tick blocks overlapping second tick (inFlight mutex).
      act(() => {
        intervalCallbacks[0]?.();
        intervalCallbacks[0]?.();
      });
      expect(fetchCount).toBe(1);

      // 2. Transient error does not produce unhandled rejection and unlocks next tick.
      await act(async () => {
        pendingRejectors[0]?.(new Error("transient network error"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(warnings).toHaveLength(1);

      // 3. Unmount while in-flight prevents stale response from writing store and silences abort warning.
      act(() => {
        intervalCallbacks[0]?.();
      });
      expect(fetchCount).toBe(2);
      act(() => {
        root?.unmount();
      });
      root = null;
      expect(clearedIntervals).toBeGreaterThanOrEqual(1);

      await act(async () => {
        pendingResolvers[1]?.(
          new Response(JSON.stringify({ bindings: [makeBinding("completed", docId1)] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(useSidePanelStore.getState().lookup?.threadBindings[0]?.status).toBe("queued");

      // 4. Switching document before response resolves discards stale binding response.
      root = createRoot(env.rootEl);
      act(() => {
        root?.render(<Harness />);
      });
      act(() => {
        intervalCallbacks.at(-1)?.();
      });
      expect(fetchCount).toBe(3);
      act(() => {
        useSidePanelStore.setState({ lookup: makeLookup(docId2, "queued") });
      });
      await act(async () => {
        pendingResolvers[2]?.(
          new Response(JSON.stringify({ bindings: [makeBinding("completed", docId1)] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(useSidePanelStore.getState().lookup?.document?.id).toBe(docId2);
      expect(useSidePanelStore.getState().lookup?.threadBindings[0]?.status).toBe("queued");
    } finally {
      globalThis.fetch = origFetch;
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      console.warn = origWarn;
    }
  });
});
