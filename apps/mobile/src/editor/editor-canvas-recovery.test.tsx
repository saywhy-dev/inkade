import {
  asApiTokenId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentRecord,
} from "@inkade/core";
import { MOBILE_BRIDGE_PROTOCOL_VERSION, type MobileCanvasToHostMessage } from "@inkade/core/pure";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  createSdkSyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import {
  emitMockAppStateChange,
  ensureRnModuleMocks,
  getRecordedWebViewScripts,
} from "../test-utils/rn-module-mocks.ts";
import { clearRecordedWebViewScripts } from "../test-utils/rn-mock-primitives.ts";
import { renderMobileScreen, type RenderedMobileScreen } from "../test-utils/rn-screen-harness.tsx";
import {
  buildMobileCrashDraftKvKey,
  createMobileDraftSafetyController,
  getMobileDraftSafetyController,
  setMobileDraftSafetyControllerForTesting,
  type MobileDraftKvDriver,
} from "../storage/draft-safety-store.ts";
import { readKvString, removeKvKey } from "../storage/kv.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { resolveMobileCrashDraftOwnerKey, saveCrashDraft } from "./crash-drafts.ts";
import type { MobileSharedSyncStores } from "../storage/sync-sqlite-store.ts";

function findSavedDraftByDocId(
  map: Map<string, string>,
  docId: string,
): { readonly key: string; readonly raw: string } | null {
  for (const [key, raw] of map.entries()) {
    if (key.startsWith("inkade.mobile.crashDraft:") && key.endsWith(`:${docId}`)) {
      return { key, raw };
    }
  }
  return null;
}

function hasSavedDraftForDocId(map: Map<string, string>, docId: string): boolean {
  return findSavedDraftByDocId(map, docId) !== null;
}
import { CANVAS_FLUSH_ACK_TIMEOUT_MS } from "./editor-canvas-flush.ts";
import {
  consumeRecoveryRebuildSlot,
  DIRTY_LIVENESS_PROBE_DELAY_MS,
  DIRTY_LIVENESS_PROBE_REASON,
  isForegroundMountedRecoveryEligible,
  persistRecoveryDraftSnapshot,
  resolveRecoveryTimeoutAction,
} from "./editor-canvas-recovery.ts";
import { dispatchMobileCanvasToHostMessage } from "./editor-canvas-url.ts";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";

let EditorCanvasWebView: typeof import("./EditorCanvasWebView.tsx").EditorCanvasWebView;
let EditorCanvasSessionFenceProvider: typeof import("./EditorCanvasSessionFence.tsx").EditorCanvasSessionFenceProvider;
let resetEditorCanvasSessionFenceForTesting: typeof import("./EditorCanvasSessionFence.tsx").resetEditorCanvasSessionFenceForTesting;
let useDocumentSaveLifecycle: typeof import("./useDocumentSaveLifecycle.ts").useDocumentSaveLifecycle;
let createMobilePlatformSessionAdapter: typeof import("../api/mobile-session-adapter.ts").createMobilePlatformSessionAdapter;
let createOfflineSyncController: typeof import("../api/offline-sync-controller.ts").createOfflineSyncController;

let activeScreen: RenderedMobileScreen | null = null;

function createMemoryKv(): MobileDraftKvDriver & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    read: (key) => map.get(key) ?? null,
    write: (key, value) => {
      map.set(key, value);
    },
    remove: (key) => {
      map.delete(key);
    },
    listKeys: () => [...map.keys()],
  };
}

function makeDoc(id: string, title: string, markdown: string, version = 1): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    visibility: "user",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: markdown,
    contentText: markdown,
    excerpt: markdown,
    tags: [],
    version,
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
  };
}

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

async function unmountActive(): Promise<void> {
  if (!activeScreen) return;
  await activeScreen.unmount();
  activeScreen = null;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ EditorCanvasWebView } = await import("./EditorCanvasWebView.tsx"));
  ({
    EditorCanvasSessionFenceProvider,
    resetEditorCanvasSessionFenceForTesting,
  } = await import("./EditorCanvasSessionFence.tsx"));
  ({ useDocumentSaveLifecycle } = await import("./useDocumentSaveLifecycle.ts"));
  ({ createMobilePlatformSessionAdapter } = await import("../api/mobile-session-adapter.ts"));
  ({ createOfflineSyncController } = await import("../api/offline-sync-controller.ts"));
});

afterEach(async () => {
  await unmountActive();
  resetEditorCanvasSessionFenceForTesting();
  setMobileDraftSafetyControllerForTesting(null);
  clearRecordedWebViewScripts();
});

describe("editor-canvas-recovery policy", () => {
  test("classifies foreground-eligible reasons strictly and excludes exit/background/teardown", () => {
    for (const reason of [
      "done_edit",
      "doc_switch",
      "session_fence_doc_switch",
      "appstate_resume_retry",
      DIRTY_LIVENESS_PROBE_REASON,
    ]) {
      expect(isForegroundMountedRecoveryEligible(reason)).toBe(true);
      expect(
        resolveRecoveryTimeoutAction({
          reason,
          appState: "active",
          unmounted: false,
          canvasReady: true,
        }),
      ).toBe("persist_and_recover");
      expect(
        resolveRecoveryTimeoutAction({
          reason,
          appState: "background",
          unmounted: false,
          canvasReady: true,
        }),
      ).toBe("persist_only");
    }

    for (const reason of [
      "navigate_back",
      "appstate_background",
      "crash_draft_background",
      "unmount",
      undefined,
      "",
      "unknown_reason",
    ]) {
      expect(isForegroundMountedRecoveryEligible(reason)).toBe(false);
      expect(
        resolveRecoveryTimeoutAction({
          reason,
          appState: "active",
          unmounted: false,
          canvasReady: true,
        }),
      ).toBe("persist_only");
    }
  });

  test("bounds automatic rebuilds strictly at 1 per mount", () => {
    expect(consumeRecoveryRebuildSlot(0)).toEqual({ allowed: true, nextAttempts: 1 });
    expect(consumeRecoveryRebuildSlot(1)).toEqual({ allowed: false, nextAttempts: 1 });
    expect(consumeRecoveryRebuildSlot(2)).toEqual({ allowed: false, nextAttempts: 2 });
  });

  test("dispatches bridge_auth_mismatch and draft_snapshot events", () => {
    const mismatches: Extract<MobileCanvasToHostMessage, { kind: "bridge_auth_mismatch" }>[] = [];
    const snapshots: Array<{ documentId: string; markdown: string; expectedVersion: number }> = [];

    dispatchMobileCanvasToHostMessage(
      {
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
      },
      { onBridgeAuthMismatch: (event) => mismatches.push(event) },
    );
    dispatchMobileCanvasToHostMessage(
      {
        kind: "draft_snapshot",
        documentId: "doc_1",
        markdown: "# Draft",
        expectedVersion: 3,
      },
      { onDraftSnapshot: (payload) => snapshots.push(payload) },
    );

    expect(mismatches).toEqual([
      {
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
      },
    ]);
    expect(snapshots).toEqual([{ documentId: "doc_1", markdown: "# Draft", expectedVersion: 3 }]);
  });
});

describe("EditorCanvasWebView bounded auth-mismatch and flush-timeout recovery", () => {
  test("bridge_auth_mismatch persists latest draft snapshot, rebuilds once with fresh token, and shows banner on second failure", async () => {
    const kv = createMemoryKv();
    const controller = createMobileDraftSafetyController({
      storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
      debounceMs: 5000,
    });
    setMobileDraftSafetyControllerForTesting(controller);

    const doc = makeDoc("doc_rec_1", "Recovery Note", "# Initial", 2);
    activeScreen = await renderMobileScreen(
      React.createElement(
        EditorCanvasSessionFenceProvider,
        null,
        React.createElement(EditorCanvasWebView, {
          testID: "rec-canvas",
          document: doc,
          mode: "edit",
          isDirty: true,
        }),
      ),
      { isOnline: true },
    );
    const screen = activeScreen;
    const firstWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
    const firstUri = firstWebView.getAttribute("data-uri") ?? "";
    const firstToken = new URL(firstUri).searchParams.get("bridgeToken") ?? "";
    const firstOnMessage = readMockWebViewOnMessage(firstWebView);

    act(() => {
      firstOnMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "ready",
            documentId: doc.id,
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
          }),
        },
      });
      firstOnMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "draft_snapshot",
            documentId: doc.id,
            markdown: "# Unsaved edit before mismatch",
            expectedVersion: 2,
          }),
        },
      });
      firstOnMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "bridge_auth_mismatch",
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            reason: "token_mismatch",
          }),
        },
      });
    });

    await screen.waitFor(() => {
      const wv = screen.queryByTestId("rn-webview");
      return wv && wv.getAttribute("data-uri") !== firstUri ? wv : null;
    });
    const secondWebView = screen.getByTestId("rn-webview");
    const secondUri = secondWebView.getAttribute("data-uri") ?? "";
    const secondToken = new URL(secondUri).searchParams.get("bridgeToken") ?? "";
    expect(secondToken).not.toBe(firstToken);
    expect(screen.queryByTestId("editor-canvas-recovery-warning")).toBeNull();

    await screen.waitFor(() => (hasSavedDraftForDocId(kv.map, doc.id) ? true : null));
    const savedDraft = JSON.parse(findSavedDraftByDocId(kv.map, doc.id)?.raw ?? "{}") as {
      markdown?: string;
      ownerKey?: string;
    };
    expect(savedDraft.markdown).toBe("# Unsaved edit before mismatch");
    expect(savedDraft.ownerKey).toBeTruthy();
    expect(findSavedDraftByDocId(kv.map, doc.id)?.key).toBe(
      buildMobileCrashDraftKvKey(doc.id, savedDraft.ownerKey ?? ""),
    );

    // Second mismatch must NOT rebuild a third WebView; it must surface the unsaved-state warning banner.
    const secondOnMessage = readMockWebViewOnMessage(secondWebView);
    act(() => {
      secondOnMessage?.({
        nativeEvent: {
          data: JSON.stringify({
            kind: "bridge_auth_mismatch",
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            reason: "token_mismatch",
          }),
        },
      });
    });

    await screen.waitFor(() => screen.queryByTestId("editor-canvas-recovery-warning"));
    expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(secondUri);
  });

  test("eligible foreground flush timeout rebuilds once; exit/background timeouts persist draft without rebuilding", async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let fakeTimerId = 900_000;
    const flushTimers = new Map<number, () => void>();
    Reflect.set(
      globalThis,
      "setTimeout",
      ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === CANVAS_FLUSH_ACK_TIMEOUT_MS && typeof fn === "function") {
          const id = fakeTimerId++;
          flushTimers.set(id, () => fn(...args));
          return id;
        }
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout,
    );
    Reflect.set(
      globalThis,
      "clearTimeout",
      ((id?: ReturnType<typeof setTimeout>) => {
        if (typeof id === "number" && flushTimers.delete(id)) return;
        origClearTimeout(id);
      }) as typeof clearTimeout,
    );
    const fireNextFlushTimer = (): void => {
      const next = flushTimers.entries().next().value;
      if (!next) return;
      flushTimers.delete(next[0]);
      next[1]();
    };

    try {
      const kv = createMemoryKv();
      const controller = createMobileDraftSafetyController({
        storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
        debounceMs: 5000,
      });
      setMobileDraftSafetyControllerForTesting(controller);

      const handleRef: { current: EditorCanvasWebViewHandle | null } = { current: null };
      const doc = makeDoc("doc_flush_1", "Flush Note", "# Original", 1);

      activeScreen = await renderMobileScreen(
        React.createElement(
          EditorCanvasSessionFenceProvider,
          null,
          React.createElement(EditorCanvasWebView, {
            ref: handleRef,
            testID: "flush-canvas",
            document: doc,
            mode: "edit",
            isDirty: true,
          }),
        ),
        { isOnline: true },
      );
      const screen = activeScreen;
      const firstWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      const firstUri = firstWebView.getAttribute("data-uri") ?? "";
      const onMessage = readMockWebViewOnMessage(firstWebView);
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: doc.id,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "draft_snapshot",
              documentId: doc.id,
              markdown: "# Exit draft",
              expectedVersion: 1,
            }),
          },
        });
      });

      // 1. Excluded exit reason (`navigate_back`): persist draft only, NEVER rebuild
      let navAck: Promise<boolean> | undefined;
      act(() => {
        navAck = handleRef.current?.flushNow("navigate_back");
      });
      expect(flushTimers.size).toBe(1);
      act(() => {
        fireNextFlushTimer();
      });
      expect(await navAck).toBe(false);
      await screen.waitFor(() => (hasSavedDraftForDocId(kv.map, doc.id) ? true : null));
      expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(firstUri);
      expect(screen.queryByTestId("editor-canvas-recovery-warning")).toBeNull();

      // 2. Excluded background reason (`crash_draft_background`): persist draft only, NEVER rebuild
      let bgAck: Promise<boolean> | undefined;
      act(() => {
        bgAck = handleRef.current?.flushNow("crash_draft_background");
      });
      expect(flushTimers.size).toBe(1);
      act(() => {
        fireNextFlushTimer();
      });
      expect(await bgAck).toBe(false);
      expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(firstUri);

      // 3. Eligible foreground reason (`done_edit`): persist + bounded 1x rebuild with fresh token
      let doneAck: Promise<boolean> | undefined;
      act(() => {
        doneAck = handleRef.current?.flushNow("done_edit");
      });
      expect(flushTimers.size).toBe(1);
      act(() => {
        fireNextFlushTimer();
      });
      expect(await doneAck).toBe(false);
      await screen.waitFor(() => {
        const wv = screen.queryByTestId("rn-webview");
        return wv && wv.getAttribute("data-uri") !== firstUri ? wv : null;
      });
      const rebuiltUri = screen.getByTestId("rn-webview").getAttribute("data-uri") ?? "";
      expect(rebuiltUri).not.toBe(firstUri);
      expect(screen.queryByTestId("editor-canvas-recovery-warning")).toBeNull();

      // Ready again, then second eligible foreground timeout (`appstate_resume_retry`) -> banner, NO second rebuild
      const rebuiltOnMessage = readMockWebViewOnMessage(screen.getByTestId("rn-webview"));
      act(() => {
        rebuiltOnMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: doc.id,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
      });
      let secondAck: Promise<boolean> | undefined;
      act(() => {
        secondAck = handleRef.current?.flushNow("appstate_resume_retry");
      });
      act(() => {
        fireNextFlushTimer();
      });
      expect(await secondAck).toBe(false);
      await screen.waitFor(() => screen.queryByTestId("editor-canvas-recovery-warning"));
      expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(rebuiltUri);

      // Background change triggers unmount/fence invalidation without triggering warning or rebuild loop
      act(() => {
        emitMockAppStateChange("background");
      });
      await screen.waitFor(() => screen.queryByTestId("rn-webview") === null);
    } finally {
      Reflect.set(globalThis, "setTimeout", origSetTimeout);
      Reflect.set(globalThis, "clearTimeout", origClearTimeout);
    }
  });

  test("dirty_probe arms once in foreground and triggers recovery on ack timeout; session_fence_doc_switch persists outgoing doc draft", async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let fakeTimerId = 950_000;
    const probeTimers = new Map<number, () => void>();
    const flushTimers = new Map<number, () => void>();
    Reflect.set(
      globalThis,
      "setTimeout",
      ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === DIRTY_LIVENESS_PROBE_DELAY_MS && typeof fn === "function") {
          const id = fakeTimerId++;
          probeTimers.set(id, () => fn(...args));
          return id;
        }
        if (ms === CANVAS_FLUSH_ACK_TIMEOUT_MS && typeof fn === "function") {
          const id = fakeTimerId++;
          flushTimers.set(id, () => fn(...args));
          return id;
        }
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout,
    );
    Reflect.set(
      globalThis,
      "clearTimeout",
      ((id?: ReturnType<typeof setTimeout>) => {
        if (typeof id === "number" && (probeTimers.delete(id) || flushTimers.delete(id))) return;
        origClearTimeout(id);
      }) as typeof clearTimeout,
    );
    const fireNext = (map: Map<number, () => void>): void => {
      const next = map.entries().next().value;
      if (!next) return;
      map.delete(next[0]);
      next[1]();
    };

    try {
      const kv = createMemoryKv();
      const controller = createMobileDraftSafetyController({
        storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
        debounceMs: 5000,
      });
      setMobileDraftSafetyControllerForTesting(controller);

      const docA = makeDoc("doc_out_a", "Doc A", "# Base A", 4);
      const docB = makeDoc("doc_in_b", "Doc B", "# Base B", 1);
      let switchToB: (() => void) | null = null;

      function SwitchHarness(): React.ReactElement {
        const [doc, setDoc] = React.useState(docA);
        const [dirty, setDirty] = React.useState(true);
        switchToB = () => {
          setDoc(docB);
          setDirty(false);
        };
        return React.createElement(EditorCanvasWebView, {
          testID: "probe-canvas",
          document: doc,
          mode: "edit",
          isDirty: dirty,
        });
      }

      activeScreen = await renderMobileScreen(
        React.createElement(
          EditorCanvasSessionFenceProvider,
          null,
          React.createElement(SwitchHarness),
        ),
        { isOnline: true },
      );
      const screen = activeScreen;
      const firstWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      const firstUri = firstWebView.getAttribute("data-uri") ?? "";
      const onMessage = readMockWebViewOnMessage(firstWebView);
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: docA.id,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "draft_snapshot",
              documentId: docA.id,
              markdown: "# Outgoing A unsaved",
              expectedVersion: 4,
            }),
          },
        });
      });

      // Dirty probe armed once after ready
      await screen.waitFor(() => (probeTimers.size >= 1 ? true : null));
      act(() => {
        fireNext(probeTimers);
      });
      expect(
        getRecordedWebViewScripts().some((s) => s.includes(`"requestId":"${DIRTY_LIVENESS_PROBE_REASON}_`)),
      ).toBe(true);
      // Healthy probe ack cancels timeout without rebuild
      const probeScript =
        getRecordedWebViewScripts().find((s) => s.includes(`"${DIRTY_LIVENESS_PROBE_REASON}_`)) ?? "";
      const probeReq = /"requestId":"([^"]+)"/.exec(probeScript)?.[1] ?? "";
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "flush_ack",
              requestId: probeReq,
              ok: true,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
      });
      expect(screen.getByTestId("rn-webview").getAttribute("data-uri")).toBe(firstUri);

      // Now switch docA -> docB while dirty and let `session_fence_doc_switch` time out:
      // outgoing docA draft must be saved under docA's key (NOT docB's), and 1x rebuild must occur.
      act(() => {
        switchToB?.();
      });
      await screen.waitFor(() => (flushTimers.size >= 1 ? true : null));
      act(() => {
        fireNext(flushTimers);
      });
      await screen.waitFor(() => (hasSavedDraftForDocId(kv.map, docA.id) ? true : null));
      expect(hasSavedDraftForDocId(kv.map, docB.id)).toBe(false);
      const savedA = JSON.parse(findSavedDraftByDocId(kv.map, docA.id)?.raw ?? "{}") as {
        markdown?: string;
      };
      expect(savedA.markdown).toBe("# Outgoing A unsaved");
      await screen.waitFor(() => {
        const wv = screen.queryByTestId("rn-webview");
        return wv && wv.getAttribute("data-uri") !== firstUri ? wv : null;
      });
    } finally {
      Reflect.set(globalThis, "setTimeout", origSetTimeout);
      Reflect.set(globalThis, "clearTimeout", origClearTimeout);
    }
  });

  test("persistRecoveryDraftSnapshot skips clean snapshots", () => {
    const doc = makeDoc("doc_clean", "Clean", "# Same", 1);
    expect(
      persistRecoveryDraftSnapshot({
        document: doc,
        latestMarkdown: "# Same",
        isDirty: false,
      }),
    ).toBe(false);
  });

  test("EXT-25: persistRecoveryDraftSnapshot isolates local_only drafts under local::<vaultId>", async () => {
    const kv = createMemoryKv();
    const controller = createMobileDraftSafetyController({
      storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
      debounceMs: 5000,
    });
    setMobileDraftSafetyControllerForTesting(controller);
    const prevConn = useAppStore.getState().connection;
    const prevMode = useAppStore.getState().sessionMode;
    const prevVault = useAppStore.getState().activeLocalVaultId;
    const vaultId = (await import("../storage/local-vault-id.ts")).createLocalVaultId();
    useAppStore.getState().setLocalVaultSession(vaultId);
    try {
      const doc = makeDoc("doc_local_ext25", "Local Note", "# Base", 1);
      expect(
        persistRecoveryDraftSnapshot({
          document: doc,
          latestMarkdown: "# Local Dirty Draft",
          isDirty: true,
          controller,
        }),
      ).toBe(true);
      await controller.flushNow("manual");
      const expectedOwnerKey = `local::${vaultId}`;
      const expectedKey = buildMobileCrashDraftKvKey(doc.id, expectedOwnerKey);
      const stored = kv.map.get(expectedKey);
      expect(stored).toBeDefined();
      const parsed = JSON.parse(stored ?? "{}") as { ownerKey?: string; markdown?: string };
      expect(parsed.ownerKey).toBe(expectedOwnerKey);
      expect(parsed.markdown).toBe("# Local Dirty Draft");
    } finally {
      useAppStore.setState({
        connection: prevConn,
        sessionMode: prevMode,
        activeLocalVaultId: prevVault,
      });
    }
  });

  test("rapid docA(dirty) -> docB(clean) -> docC(clean) switch keeps docA draft across flush timeout", async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let fakeTimerId = 960_000;
    const flushTimers = new Map<number, () => void>();
    Reflect.set(
      globalThis,
      "setTimeout",
      ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === CANVAS_FLUSH_ACK_TIMEOUT_MS && typeof fn === "function") {
          const id = fakeTimerId++;
          flushTimers.set(id, () => fn(...args));
          return id;
        }
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout,
    );
    Reflect.set(
      globalThis,
      "clearTimeout",
      ((id?: ReturnType<typeof setTimeout>) => {
        if (typeof id === "number" && flushTimers.delete(id)) return;
        origClearTimeout(id);
      }) as typeof clearTimeout,
    );

    try {
      const kv = createMemoryKv();
      const controller = createMobileDraftSafetyController({
        storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
        debounceMs: 5000,
      });
      setMobileDraftSafetyControllerForTesting(controller);

      const docA = makeDoc("doc_rapid_a", "Doc A", "# Base A", 3);
      const docB = makeDoc("doc_rapid_b", "Doc B", "# Base B", 1);
      const docC = makeDoc("doc_rapid_c", "Doc C", "# Base C", 1);
      let switchDoc: ((next: DocumentRecord, nextDirty: boolean) => void) | null = null;

      function RapidSwitchHarness(): React.ReactElement {
        const [doc, setDoc] = React.useState(docA);
        const [dirty, setDirty] = React.useState(true);
        switchDoc = (next, nextDirty) => {
          setDoc(next);
          setDirty(nextDirty);
        };
        return React.createElement(EditorCanvasWebView, {
          testID: "rapid-canvas",
          document: doc,
          mode: "edit",
          isDirty: dirty,
        });
      }

      activeScreen = await renderMobileScreen(
        React.createElement(
          EditorCanvasSessionFenceProvider,
          null,
          React.createElement(RapidSwitchHarness),
        ),
        { isOnline: true },
      );
      const screen = activeScreen;
      const firstWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      const onMessage = readMockWebViewOnMessage(firstWebView);
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: docA.id,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "draft_snapshot",
              documentId: docA.id,
              markdown: "# Rapid A unsaved",
              expectedVersion: 3,
            }),
          },
        });
      });

      act(() => {
        switchDoc?.(docB, false);
      });
      await screen.waitFor(() => (flushTimers.size >= 1 ? true : null));

      // Clean switch B -> C while docA flush is still pending must NOT wipe docA's pending snapshot.
      act(() => {
        switchDoc?.(docC, false);
      });
      await new Promise((resolve) => origSetTimeout(resolve, 15));

      const nextTimer = flushTimers.entries().next().value;
      expect(nextTimer).toBeDefined();
      if (nextTimer) {
        flushTimers.delete(nextTimer[0]);
        act(() => {
          nextTimer[1]();
        });
      }

      await screen.waitFor(() => (hasSavedDraftForDocId(kv.map, docA.id) ? true : null));
      expect(hasSavedDraftForDocId(kv.map, docB.id)).toBe(false);
      expect(hasSavedDraftForDocId(kv.map, docC.id)).toBe(false);
      const savedA = JSON.parse(findSavedDraftByDocId(kv.map, docA.id)?.raw ?? "{}") as {
        markdown?: string;
      };
      expect(savedA.markdown).toBe("# Rapid A unsaved");
    } finally {
      Reflect.set(globalThis, "setTimeout", origSetTimeout);
      Reflect.set(globalThis, "clearTimeout", origClearTimeout);
    }
  });

  test("bridge_auth_mismatch during a switch window persists pending outgoing docA draft", async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let fakeTimerId = 970_000;
    const flushTimers = new Map<number, () => void>();
    Reflect.set(
      globalThis,
      "setTimeout",
      ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === CANVAS_FLUSH_ACK_TIMEOUT_MS && typeof fn === "function") {
          const id = fakeTimerId++;
          flushTimers.set(id, () => fn(...args));
          return id;
        }
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout,
    );
    Reflect.set(
      globalThis,
      "clearTimeout",
      ((id?: ReturnType<typeof setTimeout>) => {
        if (typeof id === "number" && flushTimers.delete(id)) return;
        origClearTimeout(id);
      }) as typeof clearTimeout,
    );

    try {
      const kv = createMemoryKv();
      const controller = createMobileDraftSafetyController({
        storage: (await import("../storage/draft-safety-store.ts")).createMobileCrashDraftStorageAdapter(kv),
        debounceMs: 5000,
      });
      setMobileDraftSafetyControllerForTesting(controller);

      const docA = makeDoc("doc_mismatch_a", "Doc A", "# Base A", 5);
      const docB = makeDoc("doc_mismatch_b", "Doc B", "# Base B", 1);
      let switchToB: (() => void) | null = null;

      function MismatchSwitchHarness(): React.ReactElement {
        const [doc, setDoc] = React.useState(docA);
        const [dirty, setDirty] = React.useState(true);
        switchToB = () => {
          setDoc(docB);
          setDirty(false);
        };
        return React.createElement(EditorCanvasWebView, {
          testID: "mismatch-switch-canvas",
          document: doc,
          mode: "edit",
          isDirty: dirty,
        });
      }

      activeScreen = await renderMobileScreen(
        React.createElement(
          EditorCanvasSessionFenceProvider,
          null,
          React.createElement(MismatchSwitchHarness),
        ),
        { isOnline: true },
      );
      const screen = activeScreen;
      const firstWebView = await screen.waitFor(() => screen.queryByTestId("rn-webview"));
      const firstUri = firstWebView.getAttribute("data-uri") ?? "";
      const onMessage = readMockWebViewOnMessage(firstWebView);
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "ready",
              documentId: docA.id,
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            }),
          },
        });
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "draft_snapshot",
              documentId: docA.id,
              markdown: "# Outgoing A before mismatch",
              expectedVersion: 5,
            }),
          },
        });
      });

      act(() => {
        switchToB?.();
      });
      await screen.waitFor(() => (flushTimers.size >= 1 ? true : null));

      // Mismatch arrives while docA's switch flush has neither acked nor timed out yet.
      act(() => {
        onMessage?.({
          nativeEvent: {
            data: JSON.stringify({
              kind: "bridge_auth_mismatch",
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
              reason: "token_mismatch",
            }),
          },
        });
      });

      await screen.waitFor(() => (hasSavedDraftForDocId(kv.map, docA.id) ? true : null));
      expect(hasSavedDraftForDocId(kv.map, docB.id)).toBe(false);
      const savedA = JSON.parse(findSavedDraftByDocId(kv.map, docA.id)?.raw ?? "{}") as {
        markdown?: string;
      };
      expect(savedA.markdown).toBe("# Outgoing A before mismatch");
      await screen.waitFor(() => {
        const wv = screen.queryByTestId("rn-webview");
        return wv && wv.getAttribute("data-uri") !== firstUri ? wv : null;
      });
    } finally {
      Reflect.set(globalThis, "setTimeout", origSetTimeout);
      Reflect.set(globalThis, "clearTimeout", origClearTimeout);
    }
  });
});

describe("mobile crash draft settlement cleanup (in-page + off-page)", () => {
  const makeTestSyncEngine = async (doc: DocumentRecord, ns: string, mode: "apply" | "reject") => {
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${doc.id}`,
          entityType: "document",
          entityId: doc.id,
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          syncSeq: 2,
          version: doc.version,
          updatedAt: doc.updatedAt,
          data: doc,
        },
      ],
      [],
      {
        lastSeq: 2,
        syncEpoch: "ep_mob_settle",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
      },
    );
    const baseClient = {
      getConnectionConfig: () => ({ baseUrl: "https://mob.inkade.test", authMode: "token" as const, token: "tok_s" }),
      sync: {},
      attachments: {},
    } as unknown as Parameters<typeof createSdkSyncTransport>[0];
    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });
    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      initialOnline: true,
      localDebounceMs: 60_000,
      transport: {
        ...createSdkSyncTransport(baseClient),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            serverInstanceId: "srv_mob_settle",
            syncEpoch: "ep_mob_settle",
            serverCurrentSeq: 2,
            bootstrapStartSeq: null,
            scopeHash: "scope_mob_settle",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 2,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: async (req) => {
          await pushGate;
          return {
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            syncEpoch: "ep_mob_settle",
            serverCurrentSeq: 3,
            results: req.mutations.map((m) => {
              if (mode === "reject") {
                return {
                  mutationId: m.mutationId,
                  status: "rejected" as const,
                  entityType: "document" as const,
                  entityId: doc.id,
                  errorCode: "FORBIDDEN",
                  errorMessage: "rejected",
                  retryable: false,
                };
              }
              const nextContent =
                m.op.op === "prose.patch" ? (m.op.contentMarkdown ?? doc.contentMarkdown) : doc.contentMarkdown;
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                entityType: "document" as const,
                entityId: doc.id,
                newVersion: doc.version + 1,
                syncSeq: 3,
                entity: { ...doc, contentMarkdown: nextContent, version: doc.version + 1 },
              };
            }),
          };
        },
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_mob_settle",
            serverCurrentSeq: 2,
            stale: false,
            buckets: [],
          }),
      },
    });
    return { engine, replicaStore, outboxStore, releasePush };
  };

  afterEach(() => {
    useAppStore.getState().clearConnection();
    setMobileDraftSafetyControllerForTesting(null);
  });

  test("(a) clears crash draft after saved_locally transitions to applied in-page and unblocks sign-out inspection", async () => {
    const doc = makeDoc("doc_inpage_settle", "InPage", "# Original", 1);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mob.inkade.test",
      authMode: "token",
      token: "tok_inpage",
      whoami: createOfflineFallbackWhoami("token", "ws_main"),
    });
    const ownerKey = resolveMobileCrashDraftOwnerKey()!;
    const draftKey = buildMobileCrashDraftKvKey(doc.id, ownerKey);
    removeKvKey(draftKey);

    const { engine, replicaStore, outboxStore, releasePush } = await makeTestSyncEngine(
      doc,
      "ns_mob_inpage_settle",
      "apply",
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const canvasRef: React.RefObject<EditorCanvasWebViewHandle | null> = { current: null };
    const latestDraftRef: React.MutableRefObject<string | null> = { current: "# Original" };
    let lifecycle!: ReturnType<typeof useDocumentSaveLifecycle>;

    function Harness() {
      lifecycle = useDocumentSaveLifecycle({
        documentId: doc.id,
        document: doc,
        canvasRef,
        latestDraftMarkdownRef: latestDraftRef,
        isOnline: true,
        syncState: engine.getState(),
      });
      return null;
    }

    const screen = await renderMobileScreen(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <Harness />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    activeScreen = screen;
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mob.inkade.test",
      authMode: "token",
      token: "tok_inpage",
      whoami: createOfflineFallbackWhoami("token", "ws_main"),
    });

    try {
      await act(async () => {
        lifecycle.handleSaveMarkdown({
          documentId: doc.id,
          markdown: "# Saved V2",
          expectedVersion: doc.version,
        });
        await getMobileDraftSafetyController().flushNow("manual");
        await new Promise((r) => setTimeout(r, 25));
      });
      // Immediately after enqueueMutationWithProjection, status is saved_locally -> draft MUST stay!
      expect(readKvString(draftKey)).not.toBeNull();
      const adapter = createMobilePlatformSessionAdapter(() => 1);
      expect((await adapter.inspectSupplementalDraftsAndCreateQueues?.())?.localDrafts).toBeGreaterThanOrEqual(1);

      // Now let async push settle to applied -> in-page watcher clears draft and unblocks sign-out.
      await act(async () => {
        releasePush();
        await engine.syncNow();
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(readKvString(draftKey)).toBeNull();
      expect((await adapter.inspectSupplementalDraftsAndCreateQueues?.())?.localDrafts).toBe(0);
    } finally {
      removeKvKey(draftKey);
    }
  });

  test("(c) preserves newer concurrent edit crash draft when an earlier saved_locally mutation settles applied", async () => {
    const doc = makeDoc("doc_concurrent_edit", "Concurrent", "# Base", 1);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mob.inkade.test",
      authMode: "token",
      token: "tok_conc",
      whoami: createOfflineFallbackWhoami("token", "ws_main"),
    });
    const ownerKey = resolveMobileCrashDraftOwnerKey()!;
    const draftKey = buildMobileCrashDraftKvKey(doc.id, ownerKey);
    removeKvKey(draftKey);

    const { engine, replicaStore, outboxStore, releasePush } = await makeTestSyncEngine(
      doc,
      "ns_mob_conc_settle",
      "apply",
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const canvasRef: React.RefObject<EditorCanvasWebViewHandle | null> = { current: null };
    const latestDraftRef: React.MutableRefObject<string | null> = { current: "# Base" };
    let lifecycle!: ReturnType<typeof useDocumentSaveLifecycle>;

    function Harness() {
      lifecycle = useDocumentSaveLifecycle({
        documentId: doc.id,
        document: doc,
        canvasRef,
        latestDraftMarkdownRef: latestDraftRef,
        isOnline: true,
        syncState: engine.getState(),
      });
      return null;
    }

    const screen = await renderMobileScreen(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <Harness />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    activeScreen = screen;
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mob.inkade.test",
      authMode: "token",
      token: "tok_conc",
      whoami: createOfflineFallbackWhoami("token", "ws_main"),
    });

    try {
      await act(async () => {
        lifecycle.handleSaveMarkdown({
          documentId: doc.id,
          markdown: "# First Save V2",
          expectedVersion: doc.version,
        });
        await new Promise((r) => setTimeout(r, 25));
      });
      // User keeps typing V3 before V2 settles.
      latestDraftRef.current = "# Newer Edit V3";
      saveCrashDraft({
        docId: doc.id,
        baseVersion: doc.version,
        markdown: "# Newer Edit V3",
        updatedAt: Date.now(),
        ownerKey,
      });

      await act(async () => {
        releasePush();
        await engine.syncNow();
        await new Promise((r) => setTimeout(r, 40));
      });
      const surviving = readKvString(draftKey);
      expect(surviving).not.toBeNull();
      expect(JSON.parse(surviving ?? "{}")).toMatchObject({ markdown: "# Newer Edit V3" });
    } finally {
      removeKvKey(draftKey);
    }
  });

  test("(b) clears matching crash draft after unmount/restart when offline sync controller finishes pushing", async () => {
    const doc = makeDoc("doc_offpage_settle", "OffPage", "# OffPage Original", 1);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://mob.inkade.test",
      authMode: "token",
      token: "tok_offpage",
      whoami: { ...createOfflineFallbackWhoami("token", "ws_main"), tokenId: asApiTokenId("tok_offpage") },
    });
    const ownerKey = resolveMobileCrashDraftOwnerKey()!;
    const draftKey = buildMobileCrashDraftKvKey(doc.id, ownerKey);
    removeKvKey(draftKey);

    const replicaStore = new MemoryReplicaStore("ns_mob_offpage");
    const outboxStore = new MemoryOutboxStore("ns_mob_offpage");
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${doc.id}`,
          entityType: "document",
          entityId: doc.id,
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          syncSeq: 5,
          version: 2,
          updatedAt: doc.updatedAt,
          data: { ...doc, contentMarkdown: "# OffPage Confirmed V2", version: 2 },
        },
      ],
      [],
      {
        lastSeq: 5,
        syncEpoch: "ep_mob_offpage",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
      },
    );
    saveCrashDraft({
      docId: doc.id,
      baseVersion: 1,
      markdown: "# OffPage Confirmed V2",
      updatedAt: Date.now(),
      ownerKey,
    });
    expect(readKvString(draftKey)).not.toBeNull();

    const controller = createOfflineSyncController({
      getStores: () =>
        Promise.resolve({
          namespace: "ns_mob_offpage",
          executor: {},
          replicaStore,
          outboxStore,
          searchIndex: {
            upsertDocuments: () => Promise.resolve(),
            deleteDocuments: () => Promise.resolve(),
            clear: () => Promise.resolve(),
            search: () => Promise.resolve([]),
          },
          close: () => Promise.resolve(),
        } as unknown as MobileSharedSyncStores),
      getConnection: () => useAppStore.getState().connection,
      getIsOnline: () => true,
      createTransport: () => ({
        ...createSdkSyncTransport({
          getConnectionConfig: () => ({
            baseUrl: "https://mob.inkade.test",
            authMode: "token" as const,
            token: "tok_offpage",
          }),
          sync: {},
          attachments: {},
        } as unknown as Parameters<typeof createSdkSyncTransport>[0]),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            serverInstanceId: "srv_offpage",
            syncEpoch: "ep_mob_offpage",
            serverCurrentSeq: 5,
            bootstrapStartSeq: null,
            scopeHash: "scope_offpage",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 5,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            syncEpoch: "ep_mob_offpage",
            serverCurrentSeq: 5,
            results: [],
          }),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_mob_offpage",
            serverCurrentSeq: 5,
            stale: false,
            buckets: [],
          }),
      }),
      setSyncState: () => undefined,
    });

    try {
      await controller.flushOfflineQueueNow(true);
      await new Promise((r) => setTimeout(r, 25));
      expect(readKvString(draftKey)).toBeNull();
    } finally {
      await controller.disposeSession();
      removeKvKey(draftKey);
    }
  });
});
