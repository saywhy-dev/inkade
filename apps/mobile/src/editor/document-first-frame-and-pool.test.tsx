import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  todayLocalDateString,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import {
  emitMockAppStateChange,
  ensureRnModuleMocks,
  getRecordedWebViewScripts,
} from "../test-utils/rn-module-mocks.ts";
import { clearRecordedWebViewScripts } from "../test-utils/rn-mock-primitives.ts";
import { CANVAS_HANDSHAKE_TIMEOUT_MS } from "./editor-canvas-handshake.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { useAppStore } from "../store/app-store.ts";

let NativeDocumentDetailScreen: typeof import("../../app/doc/[docId].tsx").default;
let EditorCanvasWebView: typeof import("./EditorCanvasWebView.tsx").EditorCanvasWebView;
let EditorCanvasSessionFenceProvider: typeof import("./EditorCanvasSessionFence.tsx").EditorCanvasSessionFenceProvider;
let useEditorCanvasSessionFence: typeof import("./EditorCanvasSessionFence.tsx").useEditorCanvasSessionFence;
let resetEditorCanvasSessionFenceForTesting: typeof import("./EditorCanvasSessionFence.tsx").resetEditorCanvasSessionFenceForTesting;
let invalidateEditorCanvasSessionFence: typeof import("./EditorCanvasSessionFence.tsx").invalidateEditorCanvasSessionFence;
let resolveEditorCanvasSessionFenceScopeKey: typeof import("./EditorCanvasSessionFence.tsx").resolveEditorCanvasSessionFenceScopeKey;
let buildOutlinePreviewRows: typeof import("./DocumentFirstFrameVeil.tsx").buildOutlinePreviewRows;
let handleMobileAuthLifecycleEvent: typeof import("../api/mobile-session-transitions.ts").handleMobileAuthLifecycleEvent;

let activeScreen: RenderedMobileScreen | null = null;

function readMockWebViewOnMessage(
  el: HTMLElement,
): ((evt: { readonly nativeEvent: { readonly data: string } }) => void) | null {
  const fiberKey = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  if (!fiberKey) return null;
  let fiber = (el as unknown as Record<string, unknown>)[fiberKey] as
    | { readonly memoizedProps?: Record<string, unknown>; readonly return?: unknown }
    | null
    | undefined;
  for (let i = 0; i < 6 && fiber; i += 1) {
    const onMessage = fiber.memoizedProps?.onMessage;
    if (typeof onMessage === "function") {
      return onMessage as (evt: { readonly nativeEvent: { readonly data: string } }) => void;
    }
    fiber = fiber.return as typeof fiber;
  }
  return null;
}

function makeDoc(overrides: Partial<DocumentRecord> & Pick<DocumentRecord, "id" | "title">): DocumentRecord {
  const { id, title, ...rest } = overrides;
  return {
    id,
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    visibility: "user",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: `# ${title}\n\nParagraph body for ${title}.`,
    contentText: `${title} Paragraph body for ${title}.`,
    excerpt: `Paragraph body for ${title}.`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T09:00:00.000Z",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
    ...rest,
  };
}

async function unmountActive(): Promise<void> {
  if (!activeScreen) return;
  await activeScreen.unmount();
  activeScreen = null;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
  ({ EditorCanvasWebView } = await import("./EditorCanvasWebView.tsx"));
  ({
    EditorCanvasSessionFenceProvider,
    useEditorCanvasSessionFence,
    resetEditorCanvasSessionFenceForTesting,
    invalidateEditorCanvasSessionFence,
    resolveEditorCanvasSessionFenceScopeKey,
  } = await import("./EditorCanvasSessionFence.tsx"));
  ({ buildOutlinePreviewRows } = await import("./DocumentFirstFrameVeil.tsx"));
  ({ handleMobileAuthLifecycleEvent } = await import("../api/mobile-session-transitions.ts"));
});

afterEach(async () => {
  await unmountActive();
  resetEditorCanvasSessionFenceForTesting();
});

describe("Task 4.3: 0ms native first-frame veil and controlled in-stack EditorCanvasSessionFence", () => {
  test("renders article first-frame natively via NativeRichTextFallbackBlock without blocking spinner, then hands off on ready", async () => {
    activeScreen = await renderMobileScreen(
      React.createElement(
        EditorCanvasSessionFenceProvider,
        null,
        React.createElement(NativeDocumentDetailScreen),
      ),
      {
        routeParams: { docId: "doc_article_1", mode: "read" },
        isOnline: true,
      },
    );
    const screen = activeScreen;
    const veil = await screen.waitFor(() => screen.queryByTestId("doc-native-first-frame"));

    expect(veil).toBeTruthy();
    expect(screen.getByTestId("doc-first-frame-title").textContent).toBe(
      "Mobile Architecture Blueprint",
    );
    expect(screen.getByTestId("doc-first-frame-article-body").textContent).toContain(
      "Offline-first sync notes.",
    );
    expect(screen.queryByTestId("doc-first-frame-transition-card")).toBeNull();
    expect(screen.container.querySelector('[role="progressbar"]')).toBeNull();

    // Hand off seamlessly to WebView once WebView emits ready
    const webViewEl = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
    const onMessage = readMockWebViewOnMessage(webViewEl);
    expect(onMessage).not.toBeNull();
    act(() => {
      onMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "ready",
            documentId: "doc_article_1",
            protocolVersion: 2,
          }),
        },
      });
    });

    await screen.waitFor(() => screen.queryByTestId("doc-native-first-frame") === null);
    expect(getRecordedWebViewScripts().some((s) => s.includes('"kind":"init"'))).toBe(true);
  });

  test("renders outline first-frame from outlineNodes with parent indentation and collapsed subtrees (never empty markdown)", async () => {
    const today = todayLocalDateString();
    const todayDoc = makeDoc({
      id: asDocumentId("doc_daily_today"),
      title: today,
      kind: "outline",
      spaceId: asSpaceId("spc_inbox"),
      dailyDate: today,
      contentMarkdown: "",
      contentText: "",
    });
    const nodes: OutlineNode[] = [
      {
        id: asOutlineNodeId("nod_root_1"),
        documentId: todayDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Ship offline-first [[Design Spec]]",
        contentText: "Ship offline-first Design Spec",
        noteMarkdown: "",
        noteText: "",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-12-08T09:00:00.000Z",
        updatedAt: "2026-12-08T09:00:00.000Z",
        deletedAt: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: asOutlineNodeId("nod_child_1"),
        documentId: todayDoc.id,
        parentNodeId: asOutlineNodeId("nod_root_1"),
        orderKey: "a0",
        contentMarkdown: "Indented checklist child",
        contentText: "Indented checklist child",
        noteMarkdown: "",
        noteText: "",
        checked: true,
        collapsed: true,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-12-08T09:00:00.000Z",
        updatedAt: "2026-12-08T09:00:00.000Z",
        deletedAt: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: asOutlineNodeId("nod_hidden_grandchild"),
        documentId: todayDoc.id,
        parentNodeId: asOutlineNodeId("nod_child_1"),
        orderKey: "a0",
        contentMarkdown: "Hidden inside collapsed parent",
        contentText: "Hidden inside collapsed parent",
        noteMarkdown: "",
        noteText: "",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-12-08T09:00:00.000Z",
        updatedAt: "2026-12-08T09:00:00.000Z",
        deletedAt: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
    ];

    expect(buildOutlinePreviewRows(nodes).map((r) => [r.node.id, r.depth])).toEqual([
      [asOutlineNodeId("nod_root_1"), 0],
      [asOutlineNodeId("nod_child_1"), 1],
    ]);

    activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
      routeParams: { docId: "doc_daily_today", mode: "read" },
      seedData: { documents: [todayDoc], dailyNodesByDate: { [today]: nodes } },
      isOnline: true,
    });
    const screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("doc-first-frame-outline-list"));

    const rootRow = screen.getByTestId("doc-first-frame-outline-row-nod_root_1");
    const childRow = screen.getByTestId("doc-first-frame-outline-row-nod_child_1");
    expect(rootRow.textContent).toContain("☐");
    expect(rootRow.textContent).toContain("Ship offline-first");
    expect(childRow.textContent).toContain("☑");
    expect(childRow.textContent).toContain("Indented checklist child");
    expect(screen.queryByTestId("doc-first-frame-outline-row-nod_hidden_grandchild")).toBeNull();
    expect(
      (JSON.parse(childRow.getAttribute("data-style") ?? "{}") as { readonly paddingLeft?: number })
        .paddingLeft,
    ).toBe(18);
  });

  test("renders lightweight transition card (skipping top prose) for deep-link anchors and direct edit entry", async () => {
    activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
      routeParams: { docId: "doc_article_1", mode: "read", nodeId: "nod_deep_9" },
      isOnline: true,
    });
    let screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("doc-first-frame-transition-card"));
    expect(screen.queryByTestId("doc-first-frame-article-body")).toBeNull();
    expect(screen.queryByTestId("doc-first-frame-outline-list")).toBeNull();
    expect(screen.container.querySelector('[role="progressbar"]')).toBeNull();
    await unmountActive();

    activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
      routeParams: { docId: "doc_article_1", mode: "edit" },
      isOnline: true,
    });
    screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("doc-first-frame-transition-card"));
    expect(screen.queryByTestId("doc-first-frame-article-body")).toBeNull();
  });

  test("controlled in-stack switch flushes dirty draft, rotates sessionToken, and reuses WebView before document_update", async () => {
    const docA = makeDoc({ id: asDocumentId("doc_a"), title: "Doc Alpha" });
    const docB = makeDoc({ id: asDocumentId("doc_b"), title: "Doc Beta" });
    const switchEvents: string[] = [];
    const fenceSnapshotRef: { current: ReturnType<typeof useEditorCanvasSessionFence> | null } = {
      current: null,
    };

    let switchToDocB: (() => void) | null = null;

    function SessionFenceSwitchProbe(): React.ReactElement {
      const [current, setCurrent] = React.useState<{
        readonly doc: DocumentRecord;
        readonly mode: "read" | "edit";
        readonly isDirty: boolean;
      }>({ doc: docA, mode: "edit", isDirty: true });
      switchToDocB = () => setCurrent({ doc: docB, mode: "read", isDirty: false });
      fenceSnapshotRef.current = useEditorCanvasSessionFence();
      return React.createElement(EditorCanvasWebView, {
        testID: "session-fence-canvas-wrap",
        document: current.doc,
        mode: current.mode,
        isDirty: current.isDirty,
        onBeforeDocumentSwitch: (fromId, toId) => {
          switchEvents.push(`hook:${fromId}->${toId}`);
        },
      });
    }

    activeScreen = await renderMobileScreen(
      React.createElement(
        EditorCanvasSessionFenceProvider,
        null,
        React.createElement(SessionFenceSwitchProbe),
      ),
      { isOnline: true },
    );
    const screen = activeScreen;
    const webViewEl = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
    const initialUri = webViewEl.getAttribute("data-uri") ?? "";
    const initialToken = new URL(initialUri).searchParams.get("bridgeToken") ?? "";
    expect(initialToken.length).toBeGreaterThanOrEqual(16);

    const onMessage = readMockWebViewOnMessage(webViewEl);
    act(() => {
      onMessage?.({
        nativeEvent: {
          data: JSON.stringify({ kind: "ready", documentId: "doc_a", protocolVersion: 2 }),
        },
      });
    });

    act(() => {
      switchToDocB?.();
    });

    await screen.waitFor(() =>
      getRecordedWebViewScripts().some((s) => s.includes('"kind":"flush_now"')),
    );
    const flushScript =
      getRecordedWebViewScripts().find((s) => s.includes('"kind":"flush_now"')) ?? "";
    expect(flushScript).toContain(initialToken);
    const flushMatch = /"kind":"flush_now","requestId":"([^"]+)"/.exec(flushScript);
    expect(flushMatch?.[1]).toBeTruthy();

    act(() => {
      onMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "flush_ack",
            requestId: flushMatch![1]!,
            ok: true,
            protocolVersion: 2,
          }),
        },
      });
    });

    await screen.waitFor(() =>
      getRecordedWebViewScripts().some((s) => s.includes('"kind":"rotate_session_token"')),
    );

    const scripts = getRecordedWebViewScripts();
    const rotateScript = scripts.find((s) => s.includes('"kind":"rotate_session_token"')) ?? "";
    expect(rotateScript).toContain(initialToken);
    expect(switchEvents).toEqual(["hook:doc_a->doc_b"]);

    // Extract requestId & nextToken from injected rotate_session_token envelope
    const tokenMatch = /"kind":"rotate_session_token","sessionToken":"([^"]+)","requestId":"([^"]+)"/.exec(
      rotateScript,
    );
    expect(tokenMatch?.[1]).toBeTruthy();
    expect(tokenMatch?.[2]).toBeTruthy();
    const rotatedToken = tokenMatch![1]!;
    const rotateRequestId = tokenMatch![2]!;
    expect(rotatedToken).not.toBe(initialToken);

    // Must not send docB document_update before WebView acks rotation
    expect(scripts.some((s) => s.includes('"documentId":"doc_b"'))).toBe(false);

    act(() => {
      onMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "session_token_rotated",
            requestId: rotateRequestId,
            ok: true,
            protocolVersion: 2,
          }),
        },
      });
    });

    await screen.waitFor(() =>
      getRecordedWebViewScripts().some(
        (s) => s.includes('"kind":"document_update"') && s.includes('"documentId":"doc_b"'),
      ),
    );
    const updateScript =
      getRecordedWebViewScripts().find(
        (s) => s.includes('"kind":"document_update"') && s.includes('"documentId":"doc_b"'),
      ) ?? "";
    expect(updateScript).toContain(rotatedToken);
    expect(updateScript).toContain('"mode":"read"');
    expect(updateScript).not.toContain(initialToken);

    // Same mounted WebView element reused without reload (same initial URI, incremented reuse count)
    expect(screen.getByTestId("rn-webview")).toBe(webViewEl);
    expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(initialUri);
    expect(fenceSnapshotRef.current?.reusedSwitchCount).toBe(1);
    expect(fenceSnapshotRef.current?.activeDocId).toBe("doc_b");
  });

  test("immediately destroys session fence & unmounts WebView on background, workspace switch, sign-out, and 401 TOKEN_REVOKED", async () => {
    const docA = makeDoc({ id: asDocumentId("doc_sec"), title: "Secret Doc" });
    const fenceSnapRef: { current: ReturnType<typeof useEditorCanvasSessionFence> | null } = {
      current: null,
    };

    function SecProbe(): React.ReactElement {
      fenceSnapRef.current = useEditorCanvasSessionFence();
      return React.createElement(EditorCanvasWebView, {
        testID: "sec-canvas",
        document: docA,
        mode: "read",
        isDirty: false,
      });
    }

    activeScreen = await renderMobileScreen(
      React.createElement(
        EditorCanvasSessionFenceProvider,
        null,
        React.createElement(SecProbe),
      ),
      { isOnline: true },
    );
    const screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("rn-webview"));
    expect(fenceSnapRef.current?.isReusableInStack).toBe(true);
    expect(resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState())).not.toBeNull();
    const epoch1 = fenceSnapRef.current?.fenceEpoch ?? 0;

    // 1. Background transition immediately tears down & invalidates session fence
    act(() => {
      emitMockAppStateChange("background");
    });
    await screen.waitFor(() => screen.queryByTestId("rn-webview") === null);
    expect(fenceSnapRef.current?.isReusableInStack).toBe(false);
    expect(fenceSnapRef.current?.lastDestroyReason).toBe("background");
    expect(fenceSnapRef.current?.fenceEpoch).toBeGreaterThan(epoch1);

    // Return foreground
    act(() => {
      emitMockAppStateChange("active");
    });
    await screen.waitFor(() => screen.queryByTestId("rn-webview"));
    const epochBgReturn = fenceSnapRef.current?.fenceEpoch ?? 0;

    // 2. Workspace switch immediately bumps epoch & invalidates previous workspace WebView
    act(() => {
      useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_team"));
    });
    await screen.waitFor(() => (fenceSnapRef.current?.fenceEpoch ?? 0) > epochBgReturn);
    expect(fenceSnapRef.current?.lastDestroyReason).toBe("workspace_switch");

    // 3. Sign-out (clearConnection) immediately destroys WebView (zero residual)
    act(() => {
      useAppStore.getState().clearConnection();
    });
    await screen.waitFor(() => screen.queryByTestId("rn-webview") === null);
    expect(fenceSnapRef.current?.isReusableInStack).toBe(false);
    expect(fenceSnapRef.current?.lastDestroyReason).toBe("sign_out");

    // Reconnect and verify 401 TOKEN_REVOKED also immediately destroys session fence & WebView
    act(() => {
      useAppStore.getState().setConnectionReady({
        baseUrl: "https://mock.inkade.test",
        authMode: "token",
        token: "tok_reconnected",
        whoami: screen.seedState.whoami,
      });
      useAppStore.getState().setFetchStatus("idle");
    });
    await screen.waitFor(() => screen.queryByTestId("rn-webview"));

    await act(async () => {
      useAppStore.getState().setFetchStatus("revoked");
      await handleMobileAuthLifecycleEvent({
        kind: "token_revoked",
        code: "TOKEN_REVOKED",
        message: "Token revoked",
      });
    });
    await screen.waitFor(() => screen.queryByTestId("rn-webview") === null);
    expect(fenceSnapRef.current?.isReusableInStack).toBe(false);
    expect(fenceSnapRef.current?.lastDestroyReason).toBe("token_revoked");

    // Manual invalidateEditorCanvasSessionFence helper works cleanly
    act(() => {
      invalidateEditorCanvasSessionFence("manual");
    });
    expect(fenceSnapRef.current?.lastDestroyReason).toBe("manual");
  });

  test("dismisses DocumentFirstFrameVeil on handshake timeout so retry button is visible and recovers on press", async () => {
    const origSetTimeout = globalThis.setTimeout;
    const capturedTimeouts: Array<() => void> = [];
    Reflect.set(
      globalThis,
      "setTimeout",
      ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === CANVAS_HANDSHAKE_TIMEOUT_MS && typeof fn === "function") {
          capturedTimeouts.push(() => fn(...args));
        }
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout,
    );

    try {
      activeScreen = await renderMobileScreen(
        React.createElement(
          EditorCanvasSessionFenceProvider,
          null,
          React.createElement(NativeDocumentDetailScreen),
        ),
        {
          routeParams: { docId: "doc_article_1", mode: "read" },
          isOnline: true,
        },
      );
      const screen = activeScreen;
      await screen.waitFor(() => screen.queryByTestId("doc-native-first-frame"));
      await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      await screen.waitFor(() => (capturedTimeouts.length >= 1 ? true : null));
      expect(screen.queryByTestId("editor-canvas-init-error")).toBeNull();

      // Simulate handshake timeout before WebView emits ready
      const fireTimeout = capturedTimeouts.shift();
      expect(fireTimeout).toBeDefined();
      act(() => {
        fireTimeout?.();
      });

      await screen.waitFor(() => screen.queryByTestId("editor-canvas-init-error"));
      expect(screen.queryByTestId("doc-native-first-frame")).toBeNull();
      const retryBtn = screen.getByTestId("editor-canvas-retry");
      expect(retryBtn).toBeTruthy();

      // Clicking retry clears error state, re-arms handshake, and recovers when ready arrives
      clearRecordedWebViewScripts();
      await screen.press(retryBtn);
      await screen.waitFor(() => (screen.queryByTestId("editor-canvas-init-error") === null ? true : null));
      await screen.waitFor(() => (capturedTimeouts.length >= 1 ? true : null));

      const reloadedWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      const onMessage = readMockWebViewOnMessage(reloadedWebView);
      expect(onMessage).not.toBeNull();
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: "doc_article_1",
              protocolVersion: 2,
            }),
          },
        });
      });

      await screen.waitFor(() => screen.queryByTestId("doc-native-first-frame") === null);
      expect(screen.queryByTestId("editor-canvas-init-error")).toBeNull();
      expect(getRecordedWebViewScripts().some((s) => s.includes('"kind":"init"'))).toBe(true);
    } finally {
      Reflect.set(globalThis, "setTimeout", origSetTimeout);
    }
  });
});
