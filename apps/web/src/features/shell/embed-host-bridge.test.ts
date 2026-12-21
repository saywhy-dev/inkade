import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asThreadBindingId, asWorkspaceId, type AdeThreadBinding } from "@inkade/core";
import {
  openBindingInHostOrTab,
  openExternalUrlWithHostFallback,
  registerEmbedHostBridge,
  registerEmbedRouteNavigator,
} from "./embed-host-bridge.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";

function makeBinding(deepLink: string | null): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_test"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    target: { entityType: "document", entityId: asDocumentId("doc_1") },
    anchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId: "thr_ext_1",
    deepLink,
    title: "Test Thread",
    status: "running",
    lastSummary: null,
    unreadResult: false,
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    lastSyncedAt: "2026-12-04T00:00:00.000Z",
    createdAt: "2026-12-04T00:00:00.000Z",
    targetTitle: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
  };
}

describe("embed-host-bridge deepLink safety guard", () => {
  let originalWindowDescriptor: PropertyDescriptor | undefined;
  let initialShellSnapshot: {
    readonly activeRightRail: ReturnType<typeof useWorkspaceShellStore.getState>["activeRightRail"];
    readonly inspectorTab: ReturnType<typeof useWorkspaceShellStore.getState>["inspectorTab"];
    readonly inspectorFocusSubTarget: ReturnType<
      typeof useWorkspaceShellStore.getState
    >["inspectorFocusSubTarget"];
  };

  beforeEach(() => {
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    const state = useWorkspaceShellStore.getState();
    initialShellSnapshot = {
      activeRightRail: state.activeRightRail,
      inspectorTab: state.inspectorTab,
      inspectorFocusSubTarget: state.inspectorFocusSubTarget,
    };
    registerEmbedHostBridge(null);
  });

  afterEach(() => {
    registerEmbedHostBridge(null);
    useWorkspaceShellStore.setState(initialShellSnapshot);
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, "window", originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("blocks javascript:, data:, and protocol-relative // URLs in openExternalUrlWithHostFallback", () => {
    const requestedUrls: string[] = [];
    const windowOpenedUrls: string[] = [];

    (globalThis as Record<string, unknown>)["window"] = {
      open: (url: string) => {
        windowOpenedUrls.push(url);
        return null;
      },
    };

    registerEmbedHostBridge({
      connected: true,
      hostId: "test",
      canSpawnThread: false,
      canOpenThread: false,
      canCopyClipboard: false,
      canOpenExternalUrl: true,
      requestSpawnThread: () => Promise.resolve(undefined),
      requestOpenThread: () => Promise.resolve(undefined),
      requestCopy: () => Promise.resolve(false),
      requestOpenUrl: (url) => {
        requestedUrls.push(url);
        return Promise.resolve();
      },
    });

    openExternalUrlWithHostFallback("javascript:alert(1)");
    openExternalUrlWithHostFallback("//evil.com/phish");
    openExternalUrlWithHostFallback("data:text/html,<script>alert(1)</script>");
    expect(requestedUrls).toEqual([]);
    expect(windowOpenedUrls).toEqual([]);

    openExternalUrlWithHostFallback("https://example.com/threads/1");
    openExternalUrlWithHostFallback("inkade://thread/1");
    openExternalUrlWithHostFallback("/threads/1");
    expect(requestedUrls).toEqual([
      "https://example.com/threads/1",
      "inkade://thread/1",
      "/threads/1",
    ]);

    // Also verify window.open fallback blocks dangerous schemes and allows safe ones
    registerEmbedHostBridge(null);
    openExternalUrlWithHostFallback("javascript:alert(1)");
    openExternalUrlWithHostFallback("//evil.com");
    openExternalUrlWithHostFallback("https://example.com/safe");
    expect(windowOpenedUrls).toEqual(["https://example.com/safe"]);
  });

  it("falls back to opening inspector threads tab when binding.deepLink is unsafe", () => {
    const openedUrls: string[] = [];
    (globalThis as Record<string, unknown>)["window"] = {
      open: (url: string) => {
        openedUrls.push(url);
        return null;
      },
    };

    useWorkspaceShellStore.setState({ activeRightRail: null, inspectorFocusSubTarget: null });
    openBindingInHostOrTab(makeBinding("javascript:alert(1)"));
    expect(openedUrls).toEqual([]);
    expect(useWorkspaceShellStore.getState().activeRightRail).toBe("inspector");
    expect(useWorkspaceShellStore.getState().inspectorTab).toBe("activity");
    expect(useWorkspaceShellStore.getState().inspectorFocusSubTarget).toBe("threads");

    useWorkspaceShellStore.setState({ activeRightRail: null, inspectorFocusSubTarget: null });
    openBindingInHostOrTab(makeBinding("//evil.com/steal"));
    expect(openedUrls).toEqual([]);
    expect(useWorkspaceShellStore.getState().activeRightRail).toBe("inspector");
    expect(useWorkspaceShellStore.getState().inspectorTab).toBe("activity");
    expect(useWorkspaceShellStore.getState().inspectorFocusSubTarget).toBe("threads");

    openBindingInHostOrTab(makeBinding("inkade://thread/abc"));
    expect(openedUrls).toEqual(["inkade://thread/abc"]);
  });

  it("navigates to the bound document before focusing inspector threads in the fallback branch", () => {
    const openedUrls: string[] = [];
    (globalThis as Record<string, unknown>)["window"] = {
      open: (url: string) => {
        openedUrls.push(url);
        return null;
      },
    };
    const navigated: string[] = [];
    let inspectorWasClosedDuringNavigate = false;
    registerEmbedRouteNavigator({
      openDocument: (documentId) => {
        navigated.push(documentId);
        inspectorWasClosedDuringNavigate = useWorkspaceShellStore.getState().activeRightRail !== "inspector";
      },
    });
    useWorkspaceShellStore.setState({ activeRightRail: null, inspectorFocusSubTarget: null });
    try {
      openBindingInHostOrTab(makeBinding(null));
      expect(navigated).toEqual(["doc_1"]);
      expect(inspectorWasClosedDuringNavigate).toBe(true);
      expect(openedUrls).toEqual([]);
      const state = useWorkspaceShellStore.getState();
      expect(state.activeRightRail).toBe("inspector");
      expect(state.inspectorTab).toBe("activity");
      expect(state.inspectorFocusSubTarget).toBe("threads");
    } finally {
      registerEmbedRouteNavigator(null);
    }
  });
});
