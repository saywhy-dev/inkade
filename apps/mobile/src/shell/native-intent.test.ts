import { describe, expect, test } from "bun:test";
import { redirectSystemPath } from "../../app/+native-intent.tsx";
import {
  computeFloatingDockBottomOffset,
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
  getActiveLibraryView,
  resolveActiveMobileTab,
  resolveTabsFloatingFabContext,
  setActiveLibraryView,
  shouldShowTabsFloatingFab,
  subscribeActiveLibraryView,
} from "./tab-fab-visibility.ts";
import {
  clearPendingDeepLink,
  consumePendingDeepLink,
  peekPendingDeepLink,
  PENDING_DEEP_LINK_TTL_MS,
} from "./pending-deep-link.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import {
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  mapDeepLinkToShellAction,
} from "./web-shell-bridge.ts";
import {
  clearAllWidgetSnapshots,
  computeWidgetActionProof,
  getOrCreateWidgetActionSecret,
} from "./widget-snapshot.ts";

describe("Native intent auth-gate routing & deep-link query preservation", () => {
  test("routes bare launcher and empty scheme URLs to '/' so index.tsx enforces auth gate", () => {
    const bareInputs = ["", "   ", "/", "inkade://", "inkade:///", "inkade://?"] as const;
    for (const input of bareInputs) {
      expect(redirectSystemPath({ path: input, initial: true })).toBe("/");
    }
  });

  test("preserves query parameters across search, library, daily, settings, doc, and threads deep links", () => {
    const prevConnection = useAppStore.getState().connection;
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_native_intent",
      whoami: createOfflineFallbackWhoami("token"),
    });
    try {
      expect(redirectSystemPath({ path: "inkade://search?q=%23mobile", initial: false })).toBe(
        "/search?q=%23mobile",
      );
    expect(redirectSystemPath({ path: "inkade://library?view=trash", initial: false })).toBe(
      "/(tabs)/library?view=trash",
    );
    expect(
      redirectSystemPath({
        path: "inkade://library?view=highlights&spaceId=spc_work",
        initial: false,
      }),
    ).toBe("/(tabs)/library?view=highlights&spaceId=spc_work");
    expect(redirectSystemPath({ path: "inkade://trash", initial: false })).toBe(
      "/(tabs)/library?view=trash",
    );
    expect(
      redirectSystemPath({
        path: "inkade://daily?date=2026-12-07&nodeId=nod_7",
        initial: false,
      }),
    ).toBe("/(tabs)/daily?date=2026-12-07&nodeId=nod_7");
    expect(
      redirectSystemPath({
        path: "inkade://daily?date=2026-02-31&nodeId=nod_7",
        initial: false,
      }),
    ).toBe("/(tabs)/daily?nodeId=nod_7");
    expect(
      redirectSystemPath({ path: "inkade://settings?section=conflicts", initial: false }),
    ).toBe("/settings/conflicts");
    expect(
      redirectSystemPath({ path: "inkade://settings/appearance", initial: false }),
    ).toBe("/settings/appearance");
    expect(
      redirectSystemPath({ path: "inkade://settings/create-workspace", initial: false }),
    ).toBe("/settings/create-workspace");
    expect(
      redirectSystemPath({ path: "inkade://settings?section=deadletter", initial: false }),
    ).toBe("/settings/sync");
    expect(
      redirectSystemPath({ path: "inkade://doc/doc_42?nodeId=nod_8&mode=edit", initial: false }),
    ).toBe("/doc/doc_42?nodeId=nod_8&mode=edit");
      expect(
        redirectSystemPath({
          path: "inkade://threads?ade=codex&threadId=thr_99",
          initial: false,
        }),
      ).toBe("/(tabs)/inbox?threadId=thr_99");
    } finally {
      useAppStore.setState({ connection: prevConnection });
      clearPendingDeepLink();
    }
    expect(mapDeepLinkToShellAction("inkade://ask?q=sync")).toEqual({
      kind: "native_route",
      path: "/search?q=sync",
    });
    expect(mapDeepLinkToShellAction("inkade://settings?section=appearance")).toEqual({
      kind: "native_route",
      path: "/settings/appearance",
    });
    expect(mapDeepLinkToShellAction("inkade://settings?section=reading")).toEqual({
      kind: "native_route",
      path: "/settings/reading",
    });
    expect(mapDeepLinkToShellAction("inkade://settings?section=workspace")).toEqual({
      kind: "native_route",
      path: "/settings/workspace",
    });
    expect(mapDeepLinkToShellAction("inkade://settings?section=sync")).toEqual({
      kind: "native_route",
      path: "/settings/sync",
    });
    expect(mapDeepLinkToShellAction("inkade://shell")).toEqual({
      kind: "native_route",
      path: "/settings/sync",
    });
  });

  test("registers canonical Space Hub and Project Detail deep-link routes with encoded ids", () => {
    expect(buildMobileSpaceRoutePath("spc_work")).toBe("/space/spc_work");
    expect(buildMobileSpaceRoutePath("spc/a b")).toBe("/space/spc%2Fa%20b");
    expect(buildMobileProjectRoutePath("prj_42")).toBe("/project/prj_42");
    expect(buildMobileProjectRoutePath("prj/a b")).toBe("/project/prj%2Fa%20b");

    expect(mapDeepLinkToShellAction("inkade://project/prj_42")).toEqual({
      kind: "native_route",
      path: "/project/prj_42",
    });
    expect(mapDeepLinkToShellAction("inkade://projects/prj_42")).toEqual({
      kind: "native_route",
      path: "/project/prj_42",
    });
    expect(mapDeepLinkToShellAction("inkade://entity/project/prj_42")).toEqual({
      kind: "native_route",
      path: "/project/prj_42",
    });
    expect(mapDeepLinkToShellAction("inkade://entity/space/spc_work")).toEqual({
      kind: "native_route",
      path: "/space/spc_work",
    });
    expect(mapDeepLinkToShellAction("inkade://space/spc_work")).toEqual({
      kind: "native_route",
      path: "/space/spc_work",
    });
    expect(mapDeepLinkToShellAction("inkade://spaces/spc_work")).toEqual({
      kind: "native_route",
      path: "/space/spc_work",
    });
  });

  test("resolves one contextual FAB action per eligible tab", () => {
    expect(
      resolveTabsFloatingFabContext({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: false,
      }),
    ).toBe("daily_quick_append");
    expect(
      resolveTabsFloatingFabContext({
        segments: ["(tabs)", "tasks"],
        pathname: "/tasks",
        keyboardVisible: false,
      }),
    ).toBe("capture");
    expect(
      resolveTabsFloatingFabContext({
        segments: ["(tabs)", "library"],
        pathname: "/library",
        keyboardVisible: false,
        libraryView: "trash",
      }),
    ).toBeNull();
    expect(
      resolveTabsFloatingFabContext({
        segments: ["search"],
        pathname: "/search",
        keyboardVisible: false,
      }),
    ).toBeNull();
  });

  test("shows the global + FAB on Daily, hides it on non-tab routes, Library trash, and whenever the soft keyboard is visible", () => {
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: false,
      }),
    ).toBe(true);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/(tabs)/daily",
        keyboardVisible: false,
      }),
    ).toBe(true);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)"],
        pathname: "/",
        keyboardVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["search"],
        pathname: "/search",
        keyboardVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["doc", "[docId]"],
        pathname: "/doc/doc_1",
        keyboardVisible: false,
      }),
    ).toBe(false);

    // Library hides global + FAB when showing Trash view, while keeping it visible on
    // Documents, Projects, and Highlights for 0px dock symmetry across sibling views.
    for (const hiddenView of ["trash", "TRASH"] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", "library"],
          pathname: "/library",
          keyboardVisible: false,
          libraryView: hiddenView,
        }),
      ).toBe(false);
    }
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "library"],
        pathname: "/library",
        keyboardVisible: false,
        libraryView: ["TRASH"],
      }),
    ).toBe(false);
    for (const view of ["documents", "projects", "highlights", undefined] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", "library"],
          pathname: "/library",
          keyboardVisible: false,
          libraryView: view,
        }),
      ).toBe(true);
    }

    // Active library view store notifies listeners and resets cleanly.
    let notifyCount = 0;
    const unsub = subscribeActiveLibraryView(() => {
      notifyCount += 1;
    });
    try {
      setActiveLibraryView("trash");
      expect(getActiveLibraryView()).toBe("trash");
      expect(notifyCount).toBe(1);
      setActiveLibraryView("documents");
      expect(getActiveLibraryView()).toBe("documents");
      expect(notifyCount).toBe(2);
    } finally {
      unsub();
      setActiveLibraryView(null);
    }

    for (const tab of ["tasks", "inbox", "library"] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", tab],
          pathname: `/${tab}`,
          keyboardVisible: false,
        }),
      ).toBe(true);
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", tab],
          pathname: `/${tab}`,
          keyboardVisible: true,
        }),
      ).toBe(false);
    }
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "tasks"],
        pathname: "/(tabs)/tasks",
        keyboardVisible: false,
      }),
    ).toBe(true);
  });

  test("computes floating split-capsule dock geometry and resolves active mobile tabs", () => {
    expect(FLOATING_DOCK_HEIGHT).toBe(58);
    expect(computeFloatingDockBottomOffset(0)).toBe(18);
    expect(computeFloatingDockBottomOffset(24)).toBe(32);
    expect(computeFloatingDockClearance(0)).toBe(94);
    expect(computeFloatingDockClearance(10)).toBe(94);
    expect(computeFloatingDockClearance(34)).toBe(118);

    expect(resolveActiveMobileTab(["(tabs)", "daily"], "/daily")).toBe("daily");
    expect(resolveActiveMobileTab(["(tabs)"], "/")).toBe("daily");
    expect(resolveActiveMobileTab(["(tabs)", "inbox"], "/(tabs)/inbox/")).toBe("inbox");
    expect(resolveActiveMobileTab(["(tabs)", "library"], "/library")).toBe("library");
    expect(resolveActiveMobileTab(["(tabs)", "tasks"], "/(tabs)/tasks")).toBe("tasks");
    expect(resolveActiveMobileTab(["(tabs)", "tasks"], "/tasks")).toBe("tasks");
    expect(resolveActiveMobileTab(["search"], "/search")).toBe("daily");
  });

  test("M-P1-05 & MA1-13: captures unauthenticated deep links & shares into TTL-bounded pendingDeepLink, replays once, and preserves PDF #page", () => {
    clearPendingDeepLink();
    useAppStore.getState().clearConnection();

    // Unauthenticated deep link with PDF #page= is captured and redirected to /connect
    expect(
      redirectSystemPath({ path: "inkade://pdf/doc_pdf_7#page=4", initial: true }),
    ).toBe("/connect");
    expect(peekPendingDeepLink()).toBe("/doc/doc_pdf_7?page=4");

    // Unauthenticated Android share intent overwrites with the newest captured intent and redirects to /connect
    expect(
      redirectSystemPath({
        path: "inkade://share?url=https%3A%2F%2Finkade.app%2Fguide&title=Guide",
        initial: false,
      }),
    ).toBe("/connect");
    expect(consumePendingDeepLink()).toBe(
      "/capture?url=https%3A%2F%2Finkade.app%2Fguide&title=Guide",
    );
    // One-shot replay guarantees second consume returns null
    expect(consumePendingDeepLink()).toBeNull();

    // Re-authenticated runtime expiration (`sessionExpired: true`) also captures rather than dropping
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_expired",
      whoami: createOfflineFallbackWhoami("token"),
    });
    useAppStore.getState().setSessionExpired(true, "Session expired");
    expect(
      redirectSystemPath({
        path: "inkade://doc/doc_pdf_8?page=12",
        initial: false,
      }),
    ).toBe("/connect?mode=reauth");
    expect(peekPendingDeepLink()).toBe("/doc/doc_pdf_8?page=12");

    // Expired TTL entries are rejected and cleared on consume
    expect(
      consumePendingDeepLink(Date.now() + PENDING_DEEP_LINK_TTL_MS + 1),
    ).toBeNull();
    expect(peekPendingDeepLink()).toBeNull();

    // Authenticated PDF & entity routes preserve #page= / ?page=
    useAppStore.getState().setSessionExpired(false, null);
    expect(redirectSystemPath({ path: "inkade://pdf/doc_pdf_9#page=7", initial: false })).toBe(
      "/doc/doc_pdf_9?page=7",
    );
    expect(
      redirectSystemPath({
        path: "inkade://entity/document/doc_pdf_10#page=5",
        initial: false,
      }),
    ).toBe("/doc/doc_pdf_10?page=5");

    // Connecting state MUST capture pendingDeepLink and route to '/' rather than returning targetPath directly
    useAppStore.getState().setConnectionConnecting("https://notes.example.com", "token");
    expect(
      redirectSystemPath({ path: "inkade://doc/doc_connecting_1?mode=edit", initial: true }),
    ).toBe("/");
    expect(consumePendingDeepLink()).toBe("/doc/doc_connecting_1?mode=edit");

    useAppStore.getState().clearConnection();
    clearPendingDeepLink();
  });

  test("unrecognized inkade:// deep links route to /+not-found and strip secret query parameters", () => {
    clearPendingDeepLink();
    useAppStore.getState().clearConnection();
    expect(redirectSystemPath({ path: "inkade://unknown-surface/xyz", initial: false })).toBe(
      "/+not-found",
    );
    expect(
      redirectSystemPath({
        path: "inkade://doc/doc_safe_1?token=secret_tok&apiKey=sk_123&code=oauth_1&sig=deadbeef&mode=edit#access_token=hash_secret&page=3",
        initial: false,
      }),
    ).toBe("/connect");
    expect(consumePendingDeepLink()).toBe("/doc/doc_safe_1?mode=edit&page=3");
    expect(
      redirectSystemPath({
        path: "/doc/doc_safe_2?auth=bad&mode=edit#access_token=hash_secret",
        initial: false,
      }),
    ).toBe("/connect");
    expect(consumePendingDeepLink()).toBe("/doc/doc_safe_2?mode=edit");
    expect(
      redirectSystemPath({
        path: "/custom/view?auth=bad&tab=1#access_token=hash_secret&section=intro",
        initial: false,
      }),
    ).toBe("/custom/view?tab=1#section=intro");
  });

  test("S6.1: staged shareHandle routes safely, rejects traversal/consumed handles, and preserves legacy links", async () => {
    const {
      consumeStagedShareIntentOnce,
      purgeStagedShareIntentsOnSessionChange,
    } = await import("../lib/staged-share-intent.ts");
    const { formatCaptureRoutePath } = await import("../lib/capture-intent.ts");
    const validHandle = "shr_0123456789abcdef0123456789abcdef";

    await purgeStagedShareIntentsOnSessionChange(null);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_share_s61",
      whoami: createOfflineFallbackWhoami("token"),
    });
    try {
      // Valid staged handle strips any redundant text/url query parameters.
      expect(
        redirectSystemPath({
          path: `inkade://capture?shareHandle=${validHandle}&text=leaked&token=secret`,
          initial: true,
        }),
      ).toBe(`/capture?shareHandle=${validHandle}`);
      expect(
        formatCaptureRoutePath({ shareHandle: validHandle, text: "should_not_appear", url: "https://evil.example" }),
      ).toBe(`/capture?shareHandle=${validHandle}`);

      // Traversal handle is rejected fail-closed.
      expect(
        redirectSystemPath({
          path: "inkade://capture?shareHandle=../../etc/passwd",
          initial: false,
        }),
      ).toBe("/+not-found");

      // Once consumed, warm/cold replay of the same handle redirects away from /capture.
      expect(await consumeStagedShareIntentOnce(validHandle, { nativeModuleOverride: null })).toBe(true);
      expect(
        redirectSystemPath({
          path: `inkade://capture?shareHandle=${validHandle}`,
          initial: false,
        }),
      ).toBe("/(tabs)/daily");

      // Legacy share deep link remains compatible.
      expect(
        redirectSystemPath({
          path: "inkade://capture?text=LegacyNote&url=https%3A%2F%2Finkade.app&token=stripme",
          initial: false,
        }),
      ).toBe("/capture?url=https%3A%2F%2Finkade.app&text=LegacyNote");
    } finally {
      await purgeStagedShareIntentsOnSessionChange(null);
      useAppStore.getState().clearConnection();
      clearPendingDeepLink();
    }
  });

  test("S6.1 / L5-P1-5: widget-action deep links enforce keyed proof before pendingDeepLink capture and reject cross-workspace mutations", async () => {
    const whoami = createOfflineFallbackWhoami("token");
    await clearAllWidgetSnapshots(null);
    const secret = getOrCreateWidgetActionSecret() ?? "";
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    const proofFor = (workspaceId: string, taskId: string, expectedCompleted: boolean) =>
      computeWidgetActionProof(secret, { workspaceId, taskId, expectedCompleted });
    const forgedProof = "0".repeat(32);

    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_widget_s61",
      whoami,
    });
    useAppStore.getState().setActiveWorkspaceId(whoami.workspaceId);
    try {
      const validProof = proofFor(whoami.workspaceId, "tsk_1", true);
      // Matching workspace + valid proof forwards proof to tasks tab.
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=${whoami.workspaceId}&proof=${validProof}`,
          initial: false,
        }),
      ).toBe(
        `/(tabs)/tasks?taskId=tsk_1&widgetAction=toggle-task&expectedCompleted=true&workspaceId=${whoami.workspaceId}&proof=${validProof}`,
      );

      // Missing proof fails closed without forwarding or capturing pendingDeepLink.
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=${whoami.workspaceId}`,
          initial: false,
        }),
      ).toBe("/+not-found");
      expect(peekPendingDeepLink()).toBeNull();

      // Forged 32-hex proof fails closed as unauthorized immediately (even when authenticated).
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=${whoami.workspaceId}&proof=${forgedProof}`,
          initial: false,
        }),
      ).toBe("/(tabs)/tasks?widgetError=unauthorized");
      expect(peekPendingDeepLink()).toBeNull();

      // Mismatched workspace with valid proof fails closed and never forwards task mutation params.
      const mismatchProof = proofFor("ws_other", "tsk_1", true);
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=ws_other&proof=${mismatchProof}`,
          initial: false,
        }),
      ).toBe("/(tabs)/tasks?widgetError=workspace_mismatch");

      // Unauthenticated forged proof MUST NOT enter pendingDeepLink.
      useAppStore.getState().clearConnection();
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_2&expectedCompleted=false&workspaceId=${whoami.workspaceId}&proof=${forgedProof}`,
          initial: true,
        }),
      ).toBe("/(tabs)/tasks?widgetError=unauthorized");
      expect(peekPendingDeepLink()).toBeNull();

      // Unauthenticated valid proof queues for /connect replay with proof preserved.
      const pendingProof = proofFor(whoami.workspaceId, "tsk_2", false);
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_2&expectedCompleted=false&workspaceId=${whoami.workspaceId}&proof=${pendingProof}`,
          initial: true,
        }),
      ).toBe("/connect");
      expect(consumePendingDeepLink()).toBe(
        `/(tabs)/tasks?taskId=tsk_2&widgetAction=toggle-task&expectedCompleted=false&workspaceId=${whoami.workspaceId}&proof=${pendingProof}`,
      );

      // local_only vault mode aligns connectedWsId with activeLocalVaultId so local widget toggle works.
      const localVaultId = createLocalVaultId();
      useAppStore.getState().setLocalVaultSession(localVaultId);
      const localProof = proofFor(localVaultId, "tsk_local_1", true);
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_local_1&expectedCompleted=true&workspaceId=${localVaultId}&proof=${localProof}`,
          initial: false,
        }),
      ).toBe(
        `/(tabs)/tasks?taskId=tsk_local_1&widgetAction=toggle-task&expectedCompleted=true&workspaceId=${localVaultId}&proof=${localProof}`,
      );
      const otherVaultProof = proofFor("lv_other", "tsk_local_1", true);
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_local_1&expectedCompleted=true&workspaceId=lv_other&proof=${otherVaultProof}`,
          initial: false,
        }),
      ).toBe("/(tabs)/tasks?widgetError=workspace_mismatch");

      // Rotating/clearing widget secret invalidates previously valid proofs immediately.
      await clearAllWidgetSnapshots(null);
      expect(
        redirectSystemPath({
          path: `inkade://widget-action?action=toggle-task&taskId=tsk_local_1&expectedCompleted=true&workspaceId=${localVaultId}&proof=${localProof}`,
          initial: false,
        }),
      ).toBe("/(tabs)/tasks?widgetError=unauthorized");
      expect(peekPendingDeepLink()).toBeNull();
    } finally {
      await clearAllWidgetSnapshots(null);
      useAppStore.getState().clearConnection();
      useAppStore.getState().setActiveWorkspaceId(null);
      clearPendingDeepLink();
    }
  });
});
