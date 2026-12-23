import { beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { asDocumentId, asSpaceId, asWorkspaceId, sha256Hex, type DocumentRecord } from "@inkade/core";
import { DraftSafetyController, InkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { createSdkSyncTransport, type ActiveEditorRebaseBridge } from "@inkade/sync-engine";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getSharedMobileSyncStores } from "../storage/sync-sqlite-store.ts";
import type { MobileSafetyDraftPayload } from "../storage/draft-safety-store.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { resolveMobileCrashDraftOwnerKey } from "./crash-drafts.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineSyncController } from "../api/offline-sync-controller.ts";
import { MobileSdkSyncProvider } from "../providers/index.ts";
import { useDocumentQueriesAndSync } from "./useDocumentQueriesAndSync.ts";
import { emitMockAppStateChange, ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let DocumentEditHeader: React.ComponentType<{
  readonly title: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly syncLabel: string;
  readonly onDone: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onOpenMore: () => void;
}>;

let activeScreen: RenderedMobileScreen | null = null;

let useCrashDraftPersistenceHook: typeof import("./useCrashDraftPersistence.ts").useCrashDraftPersistence;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DocumentEditHeader = (await import("./DocumentEditChrome.tsx")).DocumentEditHeader;
  useCrashDraftPersistenceHook = (await import("./useCrashDraftPersistence.ts")).useCrashDraftPersistence;
});

function buildHeader(options: {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}): React.ReactElement {
  return (
    <DocumentEditHeader
      canRedo={options.canRedo}
      canUndo={options.canUndo}
      onDone={() => undefined}
      onOpenMore={() => undefined}
      onRedo={options.onRedo}
      onUndo={options.onUndo}
      syncLabel="Synced"
      title="Outline"
    />
  );
}

async function renderHeader(
  options: Parameters<typeof buildHeader>[0],
): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(buildHeader(options));
  return activeScreen;
}

async function unmountActiveScreen(): Promise<void> {
  if (!activeScreen) return;
  const screen = activeScreen;
  activeScreen = null;
  await screen.unmount();
}

describe("native document edit chrome owns the only outline history commands", () => {
  test("renders exactly one undo and one redo control and forwards one command per press", async () => {
    let undoCalls = 0;
    let redoCalls = 0;
    const screen = await renderHeader({
      canRedo: true,
      canUndo: true,
      onRedo: () => {
        redoCalls += 1;
      },
      onUndo: () => {
        undoCalls += 1;
      },
    });

    try {
      const undoButtons = screen.container.querySelectorAll('[data-testid="doc-edit-undo-btn"]');
      const redoButtons = screen.container.querySelectorAll('[data-testid="doc-edit-redo-btn"]');
      expect(undoButtons.length).toBe(1);
      expect(redoButtons.length).toBe(1);

      const undoButton = screen.getByTestId("doc-edit-undo-btn") as HTMLButtonElement;
      const redoButton = screen.getByTestId("doc-edit-redo-btn") as HTMLButtonElement;
      expect(undoButton.disabled).toBe(false);
      expect(redoButton.disabled).toBe(false);

      await screen.press(undoButton);
      // One press is exactly one history command: no double dispatch from the native chrome.
      expect(undoCalls).toBe(1);
      await screen.press(redoButton);
      expect(redoCalls).toBe(1);
      expect(undoCalls).toBe(1);
    } finally {
      await unmountActiveScreen();
    }
  });

  test("disables the host undo/redo pair while the canvas reports an empty history", async () => {
    let undoCalls = 0;
    let redoCalls = 0;
    const screen = await renderHeader({
      canRedo: false,
      canUndo: false,
      onRedo: () => {
        redoCalls += 1;
      },
      onUndo: () => {
        undoCalls += 1;
      },
    });

    try {
      const undoButton = screen.getByTestId("doc-edit-undo-btn") as HTMLButtonElement;
      const redoButton = screen.getByTestId("doc-edit-redo-btn") as HTMLButtonElement;
      expect(undoButton.disabled).toBe(true);
      expect(redoButton.disabled).toBe(true);
      expect(undoButton.getAttribute("aria-disabled")).toBe("true");
      expect(redoButton.getAttribute("aria-disabled")).toBe("true");

      await screen.press(undoButton);
      await screen.press(redoButton);
      expect(undoCalls).toBe(0);
      expect(redoCalls).toBe(0);
    } finally {
      await unmountActiveScreen();
    }
  });

  test("useCrashDraftPersistence flushes via DraftSafetyController on AppState background and retains dirty state on write failure", async () => {
    const kvBacking = new Map<string, string>();
    const flushErrors: string[] = [];
    let shouldFailSave = false;
    const safetyController = new DraftSafetyController<{
      readonly docId: string;
      readonly baseVersion: number;
      readonly markdown: string;
      readonly updatedAt: number;
    }>({
      debounceMs: 10_000,
      storage: {
        saveDraft: async (record) => {
          await Promise.resolve();
          if (shouldFailSave) {
            throw new Error("Simulated KV failure");
          }
          kvBacking.set(record.entityId, JSON.stringify(record));
        },
        loadDraft: () => null,
        deleteDraft: () => undefined,
        listDrafts: () => [],
      },
      onFlushError: (event) => {
        flushErrors.push(event.message);
      },
    });

    const isDirtyRef = { current: true };
    const latestMarkdownRef = { current: "# Unsaved mobile note" };
    const latestBaseVersionRef = { current: 1 };
    const canvasRef = { current: null };
    const scheduleRef: {
      current: ((snapshot: { readonly docId: string; readonly baseVersion: number; readonly markdown: string }) => void) | null;
    } = { current: null };

    function HookHarness(): React.ReactElement | null {
      const { scheduleCrashDraftSave } = useCrashDraftPersistenceHook(
        undefined,
        isDirtyRef,
        latestMarkdownRef,
        latestBaseVersionRef,
        canvasRef,
        safetyController,
      );
      scheduleRef.current = scheduleCrashDraftSave;
      return null;
    }

    activeScreen = await renderMobileScreen(<HookHarness />);
    try {
      scheduleRef.current?.({ docId: "doc_appstate_1", baseVersion: 1, markdown: "# Unsaved mobile note" });
      expect(kvBacking.size).toBe(0);

      emitMockAppStateChange("background");
      await new Promise((r) => setTimeout(r, 15));
      expect(kvBacking.has("doc_appstate_1")).toBe(true);
      const savedEntity = Object.values(safetyController.getSnapshot().entities)[0];
      expect(savedEntity?.entityId).toBe("doc_appstate_1");
      expect(savedEntity?.dirty).toBe(false);

      shouldFailSave = true;
      scheduleRef.current?.({ docId: "doc_appstate_1", baseVersion: 2, markdown: "# Edited after failure" });
      emitMockAppStateChange("background");
      await new Promise((r) => setTimeout(r, 15));

      expect(flushErrors).toEqual(["Simulated KV failure"]);
      const entityState = Object.values(safetyController.getSnapshot().entities)[0];
      expect(entityState?.status).toBe("failed");
      expect(entityState?.dirty).toBe(true);
    } finally {
      await unmountActiveScreen();
      safetyController.dispose();
    }
  });

  test("local_only crash drafts use local::<vaultId> owner key and mark payload as local_standalone", async () => {
    const vaultId = createLocalVaultId();
    const saved: {
      ownerKey: string | undefined;
      origin: string | undefined;
      derivedFromServerReplica: boolean | undefined;
      serverEntityId: string | null | undefined;
      payloadOwnerKey: string | undefined;
    } = {
      ownerKey: undefined,
      origin: undefined,
      derivedFromServerReplica: undefined,
      serverEntityId: undefined,
      payloadOwnerKey: undefined,
    };
    const safetyController = new DraftSafetyController<MobileSafetyDraftPayload>({
      debounceMs: 10_000,
      storage: {
        saveDraft: async (record) => {
          await Promise.resolve();
          saved.ownerKey = record.ownerKey;
          saved.origin = record.payload.origin;
          saved.derivedFromServerReplica = record.payload.derivedFromServerReplica;
          saved.serverEntityId = record.payload.serverEntityId;
          saved.payloadOwnerKey = record.payload.ownerKey;
        },
        loadDraft: () => null,
        deleteDraft: () => undefined,
        listDrafts: () => [],
      },
    });
    const doc: DocumentRecord = {
      id: asDocumentId("doc_local_owner_1"),
      workspaceId: asWorkspaceId("ws_local"),
      spaceId: asSpaceId("spc_local"),
      kind: "article",
      title: "Local Draft Doc",
      slug: "local-draft-doc",
      dailyDate: null,
      contentMarkdown: "# Local",
      contentText: "Local",
      excerpt: "Local",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
      visibility: "user",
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
    const isDirtyRef = { current: true };
    const latestMarkdownRef = { current: "# Local unsaved" };
    const latestBaseVersionRef = { current: 1 };
    const canvasRef = { current: null };
    const scheduleRef: {
      current:
        | ((snapshot: { readonly docId: string; readonly baseVersion: number; readonly markdown: string }) => void)
        | null;
    } = { current: null };

    function LocalHookHarness(): React.ReactElement | null {
      const { scheduleCrashDraftSave } = useCrashDraftPersistenceHook(
        doc,
        isDirtyRef,
        latestMarkdownRef,
        latestBaseVersionRef,
        canvasRef,
        safetyController,
      );
      scheduleRef.current = scheduleCrashDraftSave;
      return null;
    }

    activeScreen = await renderMobileScreen(<LocalHookHarness />);
    try {
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      expect(resolveMobileCrashDraftOwnerKey()).toBe(`local::${vaultId}`);
      scheduleRef.current?.({
        docId: doc.id,
        baseVersion: 1,
        markdown: "# Local unsaved",
      });
      await act(async () => {
        emitMockAppStateChange("background");
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
      expect(saved.ownerKey).toBe(`local::${vaultId}`);
      expect(saved.payloadOwnerKey).toBe(`local::${vaultId}`);
      expect(saved.origin).toBe("local_standalone");
      expect(saved.derivedFromServerReplica).toBe(false);
      expect(saved.serverEntityId).toBeNull();

      useAppStore.setState({ sessionMode: "local_only", activeLocalVaultId: null });
      expect(resolveMobileCrashDraftOwnerKey()).toBeUndefined();
    } finally {
      await unmountActiveScreen();
      safetyController.dispose();
      emitMockAppStateChange("active");
      useAppStore.getState().clearConnection();
    }
  });

  test("[P0-4] renders useDocumentQueriesAndSync inside active MobileSdkSyncProvider session without useSyncExternalStore render loop", async () => {
    const syncController = createOfflineSyncController({
      getStores: () => getSharedMobileSyncStores("ns_mobile_p04_render"),
      getConnection: () => useAppStore.getState().connection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createSdkSyncTransport(new InkadeClient({ baseUrl, ...(token ? { token } : {}) })),
      setSyncState: () => undefined,
    });
    const connection = {
      status: "connected" as const,
      baseUrl: "https://mock.inkade.test",
      authMode: "token" as const,
      token: "tok_mobile_test",
      whoami: {
        ...createOfflineFallbackWhoami("token"),
        workspaceId: asWorkspaceId("ws_default"),
      },
    };

    let renderCount = 0;
    const canvasRef = { current: null };
    const latestDraftMarkdownRef = { current: null };

    function QueryProbe() {
      renderCount += 1;
      const result = useDocumentQueriesAndSync({
        documentId: asDocumentId("doc_p04_stable"),
        isConnected: true,
        isOnline: false,
        canvasRef,
        latestDraftMarkdownRef,
        onRebaseApplied: () => undefined,
      });
      return <span data-testid="p04-title">{result.displayTitle}</span>;
    }

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider
        controller={syncController}
        createClient={(baseUrl, _mode, token) => new InkadeClient({ baseUrl, ...(token ? { token } : {}) })}
      >
        <QueryProbe />
      </MobileSdkSyncProvider>,
    );

    try {
      useAppStore.getState().setConnectionReady(connection);
      const session = await syncController.ensureActiveSession();
      expect(session?.replicaController).not.toBeNull();

      await new Promise((r) => setTimeout(r, 30));
      expect(renderCount).toBeLessThan(30);
      expect(activeScreen.getByTestId("p04-title").textContent).toBeTruthy();
    } finally {
      await syncController.disposeSession();
      useAppStore.getState().clearConnection();
      await unmountActiveScreen();
    }
  });

  test("MobileSdkSyncProvider drives replica hydration once via inner SyncEngineProvider without duplicate mount hydration", async () => {
    let spaceReadCount = 0;
    let wrappedReplicaStore = false;

    const syncController = createOfflineSyncController({
      getStores: async () => {
        const stores = await getSharedMobileSyncStores("ns_mobile_single_hydration");
        if (!wrappedReplicaStore) {
          wrappedReplicaStore = true;
          const origListEntities = stores.replicaStore.listEntities.bind(stores.replicaStore);
          Object.defineProperty(stores.replicaStore, "listEntities", {
            configurable: true,
            value: (...args: Parameters<typeof stores.replicaStore.listEntities>) => {
              if (args[0] === "space") {
                spaceReadCount += 1;
              }
              return origListEntities(...args);
            },
          });
          if (typeof stores.replicaStore.queryEntitiesByAst === "function") {
            const origQueryByAst = stores.replicaStore.queryEntitiesByAst.bind(stores.replicaStore);
            Object.defineProperty(stores.replicaStore, "queryEntitiesByAst", {
              configurable: true,
              value: (
                ...args: Parameters<NonNullable<typeof stores.replicaStore.queryEntitiesByAst>>
              ) => {
                if (args[0].entityTypes?.includes("space")) {
                  spaceReadCount += 1;
                }
                return origQueryByAst(...args);
              },
            });
          }
        }
        return stores;
      },
      getConnection: () => useAppStore.getState().connection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createSdkSyncTransport(new InkadeClient({ baseUrl, ...(token ? { token } : {}) })),
      setSyncState: () => undefined,
    });
    const connection = {
      status: "connected" as const,
      baseUrl: "https://mock.inkade.test",
      authMode: "token" as const,
      token: "tok_mobile_single_hydrate",
      whoami: {
        ...createOfflineFallbackWhoami("token"),
        workspaceId: asWorkspaceId("ws_default"),
      },
    };

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider
        controller={syncController}
        createClient={(baseUrl, _mode, token) => new InkadeClient({ baseUrl, ...(token ? { token } : {}) })}
      >
        <span>single-hydration</span>
      </MobileSdkSyncProvider>,
      { connected: false, isOnline: false },
    );

    try {
      useAppStore.getState().setConnectionReady(connection);
      await syncController.ensureActiveSession();
      await new Promise((r) => setTimeout(r, 120));
      // Inner SyncEngineProvider drives exactly one coalesced offline hydration pass
      // (reading active + archived space collections once each = 2, vs 4 if outer mount duplicated).
      expect(spaceReadCount).toBe(2);
    } finally {
      await syncController.disposeSession();
      useAppStore.getState().clearConnection();
      await unmountActiveScreen();
    }
  });

  test("useDocumentQueriesAndSync rebase updateDocumentCache trusts mergedVersion without Math.max clamp", async () => {
    const docId = asDocumentId("doc_rebase_exact_ver");
    const syncController = createOfflineSyncController({
      getStores: () => getSharedMobileSyncStores("ns_mobile_rebase_exact_ver"),
      getConnection: () => useAppStore.getState().connection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createSdkSyncTransport(new InkadeClient({ baseUrl, ...(token ? { token } : {}) })),
      setSyncState: () => undefined,
    });
    const connection = {
      status: "connected" as const,
      baseUrl: "https://mock.inkade.test",
      authMode: "token" as const,
      token: "tok_mobile_rebase_ver",
      whoami: {
        ...createOfflineFallbackWhoami("token"),
        workspaceId: asWorkspaceId("ws_default"),
      },
    };
    const initialDoc: DocumentRecord = {
      id: docId,
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: "spc_inbox" as DocumentRecord["spaceId"],
      kind: "article",
      title: "Rebase Version",
      slug: "rebase-version",
      dailyDate: null,
      contentMarkdown: "base body",
      contentText: "base body",
      excerpt: "base body",
      version: 5,
      trashedAt: null,
      properties: null,
      tags: [],
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      updatedAt: "2026-12-21T00:00:00.000Z",
      createdAt: "2026-12-21T00:00:00.000Z",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
    };
    const canvasRef = { current: null };
    const latestDraftMarkdownRef = { current: initialDoc.contentMarkdown };
    let capturedRebase: ActiveEditorRebaseBridge["applyNonDestructiveRebase"] | null = null;
    let capturedQc: QueryClient | null = null;

    function RebaseProbe() {
      const qc = useQueryClient();
      const syncCtx = useOptionalSyncEngine();
      const registry = syncCtx?.rebaseRegistry ?? null;
      capturedQc = qc;
      capturedRebase = registry
        ? (ev) => Promise.resolve(registry.bridge.applyNonDestructiveRebase(ev))
        : null;
      useDocumentQueriesAndSync({
        documentId: docId,
        isConnected: true,
        isOnline: false,
        canvasRef,
        latestDraftMarkdownRef,
        onRebaseApplied: () => undefined,
      });
      return null;
    }

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider
        controller={syncController}
        createClient={(baseUrl, _mode, token) => new InkadeClient({ baseUrl, ...(token ? { token } : {}) })}
      >
        <RebaseProbe />
      </MobileSdkSyncProvider>,
    );

    try {
      useAppStore.getState().setConnectionReady(connection);
      await syncController.ensureActiveSession();
      await new Promise((r) => setTimeout(r, 30));
      const qc = capturedQc as QueryClient | null;
      const runRebase = capturedRebase as ActiveEditorRebaseBridge["applyNonDestructiveRebase"] | null;
      expect(qc).not.toBeNull();
      expect(runRebase).not.toBeNull();
      if (!qc || !runRebase) return;
      qc.setQueryData(inkadeQueryKeys.document(docId), initialDoc);
      await new Promise((r) => setTimeout(r, 20));
      const outcome = await runRebase({
        documentId: docId,
        expectedBaseSha256: sha256Hex(initialDoc.contentMarkdown),
        mergedContentMarkdown: "rebased body",
        mergedVersion: 3,
        orphanedCommentIds: [],
      });
      expect(outcome.applied).toBe(true);
      expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.version).toBe(3);
    } finally {
      await syncController.disposeSession();
      useAppStore.getState().clearConnection();
      await unmountActiveScreen();
    }
  });
});
