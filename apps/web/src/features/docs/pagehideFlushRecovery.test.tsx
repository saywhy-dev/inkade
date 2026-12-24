import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";

function makeStubArticleEditorHandle(
  flushMarkdown: () => string,
  hasPendingChanges: () => boolean,
): ArticleEditorHandle {
  return {
    focusStart: () => undefined,
    focusEnd: () => undefined,
    flushMarkdown,
    hasPendingChanges,
    getMode: () => "rich",
    setMode: () => undefined,
    toggleToolbar: () => undefined,
    replaceRangeWithWikilink: () => undefined,
    executeCommand: () => false,
    getSelectionState: (isDirty = false) => ({
      activeMarks: [],
      activeBlock: "paragraph",
      isOutline: false,
      canIndent: false,
      canOutdent: false,
      canMoveUp: false,
      canMoveDown: false,
      canUndo: false,
      canRedo: false,
      zoomBreadcrumb: [],
      isDirty,
    }),
    getSelectionRange: () => null,
    setSelectionRange: () => false,
    detectActiveTrigger: () => null,
    insertAtTrigger: () => false,
    setFindQuery: () => ({ current: 0, total: 0 }),
    stepFindMatch: () => ({ current: 0, total: 0 }),
    clearFind: () => undefined,
    setImeSuppressed: () => undefined,
    subscribeSelectionChange: () => () => undefined,
  };
}
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
  type ReaderTypographyPrefs,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { createActiveHeadingStore } from "./active-heading-store.ts";
import {
  clearStoredEmergencyArticleDraft,
  clearStoredEmergencyArticleDraftIfUnchanged,
  clearStoredEmergencyOutlineOps,
  readStoredEmergencyArticleDraft,
  readStoredEmergencyOutlineOps,
  reconcileEmergencyOutlineOps,
  recordEmergencyOutlineOps,
  useOutlineEmergencyRecovery,
  writeStoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import {
  clearConflictedEmergencyDraftMarker,
  readConflictedEmergencyDraftMarker,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import { useEmergencyDraftOutboxAckCleanup } from "./emergency-draft-replay.ts";
import {
  type DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";

const DEFAULT_TYPOGRAPHY: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

function createMemoryEngine(online: boolean): {
  readonly engine: SyncEngine;
  readonly replicaStore: MemoryReplicaStore;
  readonly outboxStore: MemoryOutboxStore;
} {
  const replicaStore = new MemoryReplicaStore("ns_pagehide_test");
  const outboxStore = new MemoryOutboxStore("ns_pagehide_test");
  const engine = new SyncEngine({
    namespace: "ns_pagehide_test",
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(createTestInkadeClient()),
    initialOnline: online,
    localDebounceMs: 250,
  });
  return { engine, replicaStore, outboxStore };
}

describe("pagehide 60ms debounce zero-loss persistence & recovery", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("flushes article body synchronously with keepalive=true on pagehide inside autosave debounce window", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const win = harness.window;
    const doc = makeTestDoc({
      id: asDocumentId("doc_pagehide_art_1"),
      version: 1,
      title: "PageHide Article",
      contentMarkdown: "initial",
      contentText: "initial",
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    const fetchCalls: Array<{
      url: string;
      method: string;
      keepalive: boolean | undefined;
      body: string;
    }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetchCalls.push({
        url,
        method: init?.method ?? "GET",
        keepalive: init?.keepalive,
        body: typeof init?.body === "string" ? init.body : "",
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: {
              ...doc,
              version: 2,
              contentMarkdown: "Typed in 60ms window",
              contentText: "Typed in 60ms window",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });
    const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyArticleDraft(workspaceScope, doc.id);

    let liveEditorMarkdown = "initial";

    function ArticleHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("initial");
      const latestDraftRef = useRef("initial");
      const [isDirty, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeStubArticleEditorHandle(
          () => liveEditorMarkdown,
          () => liveEditorMarkdown !== "initial",
        ),
      );

      const currentDoc =
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id)) ?? doc;

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc: currentDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: doc.id,
        doc: currentDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 60_000,
      });

      return <div />;
    }

    const handle = await renderWithApp(<ArticleHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Simulate editor typing inside TipTap's 260ms debounce without updating React state yet
      liveEditorMarkdown = "Typed in 60ms window";

      act(() => {
        win.dispatchEvent(new win.Event("pagehide"));
      });

      const patchCalls = fetchCalls.filter(
        (c) => c.method === "PATCH" && c.url.includes(`/api/v1/documents/${doc.id}`),
      );
      expect(patchCalls).toHaveLength(1);
      expect(patchCalls[0]?.keepalive).toBe(true);
      expect(JSON.parse(patchCalls[0]!.body)).toEqual({
        contentMarkdown: "Typed in 60ms window",
        expectedVersion: 1,
      });

      await waitForCondition(
        () => readStoredEmergencyArticleDraft(workspaceScope, doc.id) === null,
        { label: "emergency article draft cleared after keepalive resolution" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("does NOT emit spurious keepalive PATCH or emergency draft on pagehide when untouched even if editor strips trailing newline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const win = harness.window;
    const doc = makeTestDoc({
      id: asDocumentId("doc_pagehide_untouched"),
      version: 1,
      title: "Untouched Article",
      contentMarkdown: "Paragraph for embed verification.\n",
      contentText: "Paragraph for embed verification.",
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    let patchCalls = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "PATCH" && url.includes(`/api/v1/documents/${doc.id}`)) {
        patchCalls += 1;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ document: doc }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyArticleDraft(workspaceScope, doc.id);

    function UntouchedArticleHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState(doc.contentMarkdown);
      const latestDraftRef = useRef(doc.contentMarkdown);
      const [isDirty, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      // TipTap serialization drops trailing newline even when user never typed anything
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeStubArticleEditorHandle(() => "Paragraph for embed verification.", () => false),
      );

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: doc.id,
        doc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 60_000,
      });

      return <div />;
    }

    const handle = await renderWithApp(<UntouchedArticleHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      act(() => {
        win.dispatchEvent(new win.Event("beforeunload"));
        win.dispatchEvent(new win.Event("pagehide"));
      });
      expect(patchCalls).toBe(0);
      expect(readStoredEmergencyArticleDraft(workspaceScope, doc.id)).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("persists emergency article draft offline on pagehide, feeds SyncEngine, and recovers zero-loss on cold remount", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const win = harness.window;
    const baseDoc = makeTestDoc({
      id: asDocumentId("doc_pagehide_offline_art"),
      version: 1,
      title: "Offline PageHide Article",
      contentMarkdown: "server base",
      contentText: "server base",
    });

    const { engine, replicaStore, outboxStore } = createMemoryEngine(false);
    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${baseDoc.id}`,
        entityType: "document",
        entityId: baseDoc.id,
        spaceId: baseDoc.spaceId,
        scopeRootType: "document",
        scopeRootId: baseDoc.id,
        syncSeq: 1,
        version: baseDoc.version,
        updatedAt: baseDoc.updatedAt,
        data: baseDoc,
      },
    ]);

    const queryClient1 = createTestQueryClient();
    queryClient1.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient1.setQueryData(inkadeQueryKeys.document(baseDoc.id), baseDoc);

    const savedOnServer: Array<{ contentMarkdown?: string | undefined; expectedVersion?: number | undefined }> = [];
    const client = createTestInkadeClient((input, init) => {
      if (globalThis.navigator?.onLine === false) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "PATCH" && url.includes(`/api/v1/documents/${baseDoc.id}`)) {
        const parsed = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          contentMarkdown?: string;
          expectedVersion?: number;
        };
        savedOnServer.push(parsed);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: {
                ...baseDoc,
                version: 2,
                contentMarkdown: parsed.contentMarkdown ?? baseDoc.contentMarkdown,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ document: baseDoc }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyArticleDraft(workspaceScope, baseDoc.id);

    let liveMarkdown = "server base";
    let observedDraftOnMount = "";
    let observedDirtyOnMount = false;

    Object.defineProperty(win.navigator, "onLine", { value: false, configurable: true });
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });

    function OfflineArticleHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("server base");
      const latestDraftRef = useRef("server base");
      const [isDirty, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeStubArticleEditorHandle(() => liveMarkdown, () => liveMarkdown !== "server base"),
      );

      observedDraftOnMount = draftMarkdown;
      observedDirtyOnMount = isDirty;

      const mutations = useDocumentDetailMutations({
        t,
        documentId: baseDoc.id,
        doc: baseDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: baseDoc.id,
        doc: baseDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 60_000,
      });

      return <div />;
    }

    const handle1 = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <OfflineArticleHarness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient: queryClient1 },
    );

    try {
      liveMarkdown = "Offline edit preserved across close";
      act(() => {
        win.dispatchEvent(new win.Event("pagehide"));
      });

      // Synchronously stored even before async IDB finishes
      const emergency = readStoredEmergencyArticleDraft(workspaceScope, baseDoc.id);
      expect(emergency?.contentMarkdown).toBe("Offline edit preserved across close");
      expect(savedOnServer).toHaveLength(0);

      await waitForCondition(
        async () => (await outboxStore.listMutations()).length === 1,
        { label: "SyncEngine outbox recorded local draft on offline pagehide" },
      );
      const muts = await outboxStore.listMutations();
      expect(muts[0]?.op.op).toBe("prose.patch");
    } finally {
      await handle1.unmount();
    }

    // Reopen while STILL offline (using fresh IDB/stores simulating aborted IDB close): localStorage backup survives and recovers
    const {
      engine: offlineReloadEngine,
      replicaStore: offlineReloadReplica,
      outboxStore: offlineReloadOutbox,
    } = createMemoryEngine(false);
    const queryClientOffline = createTestQueryClient();
    queryClientOffline.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClientOffline.setQueryData(inkadeQueryKeys.document(baseDoc.id), baseDoc);

    const handleOfflineReload = await renderWithApp(
      <SyncEngineProvider
        engine={offlineReloadEngine}
        outboxStore={offlineReloadOutbox}
        replicaStore={offlineReloadReplica}
      >
        <OfflineArticleHarness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient: queryClientOffline },
    );

    try {
      await waitForCondition(
        async () => (await offlineReloadOutbox.listMutations()).length === 1,
        { label: `offlineReloadOutbox.listMutations length === 1 (draft=${observedDraftOnMount}, emergency=${String(readStoredEmergencyArticleDraft(workspaceScope, baseDoc.id)?.contentMarkdown)})` },
      );
      await waitForCondition(
        () => observedDraftOnMount === "Offline edit preserved across close",
        { label: `observedDraftOnMount === recovered (actual=${observedDraftOnMount})` },
      );
      await waitForCondition(
        () => readStoredEmergencyArticleDraft(workspaceScope, baseDoc.id) === null,
        { label: "offline emergency draft cleared once persisted into SyncEngine outbox" },
      );
      expect(savedOnServer).toHaveLength(0);
    } finally {
      await handleOfflineReload.unmount();
    }

    // Simulate closing again offline (where emergency snapshot stays un-acked) and reopening online
    const {
      engine: offline2Engine,
      replicaStore: offline2Replica,
      outboxStore: offline2Outbox,
    } = createMemoryEngine(false);
    const qcOffline2 = createTestQueryClient();
    qcOffline2.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    qcOffline2.setQueryData(inkadeQueryKeys.document(baseDoc.id), baseDoc);
    const hOffline2 = await renderWithApp(
      <SyncEngineProvider
        engine={offline2Engine}
        outboxStore={offline2Outbox}
        replicaStore={offline2Replica}
      >
        <OfflineArticleHarness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient: qcOffline2 },
    );
    try {
      liveMarkdown = "Offline edit preserved across close";
      act(() => {
        win.dispatchEvent(new win.Event("pagehide"));
      });
      expect(readStoredEmergencyArticleDraft(workspaceScope, baseDoc.id)?.contentMarkdown).toBe(
        "Offline edit preserved across close",
      );
    } finally {
      await hOffline2.unmount();
    }

    Object.defineProperty(win.navigator, "onLine", { value: true, configurable: true });
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });

    const { engine: onlineEngine, replicaStore: onlineReplica, outboxStore: onlineOutbox } =
      createMemoryEngine(true);
    const queryClient2 = createTestQueryClient();
    queryClient2.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient2.setQueryData(inkadeQueryKeys.document(baseDoc.id), baseDoc);

    const handle2 = await renderWithApp(
      <SyncEngineProvider engine={onlineEngine} outboxStore={onlineOutbox} replicaStore={onlineReplica}>
        <OfflineArticleHarness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient: queryClient2 },
    );

    try {
      await waitForCondition(
        () =>
          observedDraftOnMount === "Offline edit preserved across close" &&
          savedOnServer.length === 1 &&
          readStoredEmergencyArticleDraft(workspaceScope, baseDoc.id) === null,
        { label: "recovered emergency draft synced to server and cleared on online cold remount" },
      );
      expect(savedOnServer[0]).toEqual({
        contentMarkdown: "Offline edit preserved across close",
        expectedVersion: 1,
      });
      expect(observedDirtyOnMount).toBe(false);
    } finally {
      Object.defineProperty(win.navigator, "onLine", { value: true, configurable: true });
      Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
      await handle2.unmount();
    }
  });

  it("flushes outline node edits synchronously with keepalive=true on pagehide within 280ms debounce", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const win = harness.window;
    const doc = makeTestDoc({
      id: asDocumentId("doc_pagehide_out_1"),
      kind: "outline",
      title: "PageHide Outline",
      contentMarkdown: "",
      contentText: "",
      excerpt: "",
      properties: null,
    });
    const baseNode = makeTestNode({
      id: asOutlineNodeId("nod_pagehide_1"),
      documentId: doc.id,
      contentMarkdown: "Initial bullet",
      contentText: "Initial bullet",
      orderKey: "a0",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(doc.id), [baseNode]);

    const keepaliveRequests: Array<{
      url: string;
      keepalive: boolean | undefined;
      operations: readonly OutlineBatchOperation[];
    }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/outline-nodes/batch")) {
        const payload = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          operations: OutlineBatchOperation[];
        };
        keepaliveRequests.push({
          url,
          keepalive: init?.keepalive,
          operations: payload.operations,
        });
        const nextNode: OutlineNode = {
          ...baseNode,
          contentMarkdown: "Initial bullet 60ms",
          contentText: "Initial bullet 60ms",
        };
        const result: BatchOutlineNodesResult = {
          documentId: doc.id,
          tempIdMap: {},
          created: [],
          updated: [nextNode],
          moved: [],
          deletedIds: [],
          nodes: [nextNode],
        };
        return Promise.resolve(
          new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyOutlineOps(workspaceScope, doc.id);

    function OutlineHarness() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("");
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      return (
        <ProseMirrorOutlineEditor
          bindings={[]}
          documentId={doc.id}
          hideRootBreadcrumbTitle
          nodes={queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(doc.id)) ?? []}
          onBatchMutate={mutations.handlePrimaryOutlineBatch}
        />
      );
    }

    const handle = await renderWithApp(<OutlineHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const pmEl = harness.container.querySelector<HTMLElement>(".ProseMirror");
      const para = harness.container.querySelector<HTMLElement>(
        `[data-node-id="${baseNode.id}"] [data-outline-paragraph]`,
      );
      expect(pmEl).not.toBeNull();
      expect(para).not.toBeNull();

      const domSel = win.getSelection()!;
      const range = harness.document.createRange();
      const textNode = para!.firstChild!;
      range.setStart(textNode, (textNode.textContent ?? "").length);
      range.collapse(true);
      domSel.removeAllRanges();
      domSel.addRange(range);

      const pasteEv = new win.Event("paste", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
      Object.defineProperty(pasteEv, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? " 60ms" : "") },
      });

      await act(async () => {
        pmEl!.dispatchEvent(pasteEv);
        await Promise.resolve();
      });

      // Dispatch pagehide BEFORE the 280ms outline debounce expires
      expect(keepaliveRequests).toHaveLength(0);
      act(() => {
        win.dispatchEvent(new win.Event("pagehide"));
      });

      expect(keepaliveRequests).toHaveLength(1);
      expect(keepaliveRequests[0]?.keepalive).toBe(true);
      expect(keepaliveRequests[0]?.operations).toHaveLength(1);
      const firstOp = keepaliveRequests[0]?.operations[0];
      expect(firstOp?.op).toBe("update");
      if (firstOp?.op === "update") {
        expect(firstOp.nodeId).toBe(baseNode.id);
        expect(firstOp.contentMarkdown).toContain("60ms");
      }

      await waitForCondition(
        () => readStoredEmergencyOutlineOps(workspaceScope, doc.id) === null,
        { label: "emergency outline snapshot cleared after keepalive commit" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("reconciles emergency outline snapshots without duplicating committed creates and replays missing ops", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_out_reconcile_1");
    const existingNode = makeTestNode({
      id: asOutlineNodeId("nod_existing_1"),
      documentId: docId,
      contentMarkdown: "Base bullet",
      contentText: "Base bullet",
      orderKey: "a0",
    });

    const queryClient = createTestQueryClient();
    const batchReplays: Array<readonly OutlineBatchOperation[]> = [];
    let serverNodes: OutlineNode[] = [existingNode];

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/api/v1/documents/${docId}/nodes`)) {
        return Promise.resolve(
          new Response(JSON.stringify({ nodes: serverNodes }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/outline-nodes/batch") && init?.method === "POST") {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          operations: OutlineBatchOperation[];
        };
        batchReplays.push(body.operations);
        const added: OutlineNode = makeTestNode({
          id: asOutlineNodeId("nod_replayed_1"),
          documentId: docId,
          contentMarkdown: "Created before close",
          contentText: "Created before close",
          orderKey: "a1",
        });
        serverNodes = [existingNode, added];
        return Promise.resolve(
          new Response(
            JSON.stringify({
              documentId: docId,
              tempIdMap: { temp_pm_1: added.id },
              created: [added],
              updated: [],
              moved: [],
              deletedIds: [],
              nodes: serverNodes,
            } satisfies BatchOutlineNodesResult),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyOutlineOps(scope, docId);

    const ops: OutlineBatchOperation[] = [
      {
        op: "create",
        tempId: "temp_pm_1",
        parentNodeId: null,
        afterNodeId: existingNode.id,
        contentMarkdown: "Created before close",
      },
    ];
    recordEmergencyOutlineOps(scope, docId, ops, [existingNode]);
    const snap = readStoredEmergencyOutlineOps(scope, docId)!;

    // 1. If server ALREADY committed the created node (keepalive succeeded silently), zero duplicate ops
    const alreadyCommitted = reconcileEmergencyOutlineOps(docId, snap, [
      existingNode,
      makeTestNode({
        id: asOutlineNodeId("nod_server_2"),
        documentId: docId,
        contentMarkdown: "Created before close",
        orderKey: "a1",
      }),
    ]);
    expect(alreadyCommitted.pendingOps).toHaveLength(0);

    // 2. If server still lacks the node, useOutlineEmergencyRecovery replays once and clears storage
    const cachedNodes: OutlineNode[][] = [];
    function RecoveryHarness() {
      const [nodes, setNodes] = useState<OutlineNode[]>(serverNodes);
      useOutlineEmergencyRecovery({
        documentId: docId,
        loadedNodes: nodes,
        isFetching: false,
        applyNodesToCache: (next) => {
          cachedNodes.push([...next]);
          setNodes([...next]);
        },
      });
      return <div />;
    }

    const handle = await renderWithApp(<RecoveryHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () =>
          batchReplays.length === 1 &&
          readStoredEmergencyOutlineOps(scope, docId) === null,
        { label: "outline emergency snapshot replayed once and cleared" },
      );
      expect(batchReplays[0]).toHaveLength(1);
      expect(cachedNodes[0]?.some((n) => n.contentMarkdown === "Created before close")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("never falsely marks autosaveStatus saved when DraftSafetyController suspend flush fails to persist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const win = harness.window;
    const doc = makeTestDoc({
      id: asDocumentId("doc_pagehide_fail_1"),
      version: 1,
      title: "PageHide Persist Failure",
      contentMarkdown: "initial",
      contentText: "initial",
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    const client = createTestInkadeClient();
    const { engine, replicaStore, outboxStore } = createMemoryEngine(false);
    const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    clearStoredEmergencyArticleDraft(workspaceScope, doc.id);

    const statusSnapshotRef: {
      dirty: boolean;
      status: DocumentAutosaveStatus;
    } = { dirty: false, status: "idle" };
    const liveMarkdown = "Unsaved edit under failing localStorage";

    function FailedFlushHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("initial");
      const latestDraftRef = useRef(liveMarkdown);
      const [isDirty, setIsDirty] = useState(true);
      const [autosaveStatus, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      statusSnapshotRef.dirty = isDirty;
      statusSnapshotRef.status = autosaveStatus;
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeStubArticleEditorHandle(() => liveMarkdown, () => true),
      );

      const currentDoc =
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id)) ?? doc;

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc: currentDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: doc.id,
        doc: currentDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 60_000,
      });

      return (
        <div
          data-autosave={autosaveStatus}
          data-dirty={String(isDirty)}
          data-testid="fail-flush-probe"
        />
      );
    }

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <FailedFlushHarness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    const origDescriptor = Object.getOwnPropertyDescriptor(win.Storage.prototype, "setItem");
    try {
      Object.defineProperty(win.Storage.prototype, "setItem", {
        configurable: true,
        writable: true,
        value: () => {
          throw new Error("QuotaExceededError");
        },
      });
      await act(async () => {
        win.dispatchEvent(new win.PageTransitionEvent("pagehide", { persisted: false }));
        await Promise.resolve();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
      expect(readStoredEmergencyArticleDraft(workspaceScope, doc.id)).toBeNull();
      expect(statusSnapshotRef.dirty).toBe(true);
      expect(statusSnapshotRef.status).toBe("unsaved");
    } finally {
      if (origDescriptor) {
        Object.defineProperty(win.Storage.prototype, "setItem", origDescriptor);
      }
      await handle.unmount();
    }
  });

  it("never clears a newer emergency article draft when a stale replay clears an older snapshot", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_pagehide_snapshot_guard");
    const workspaceScope = "https://snapshot-guard.test";
    const fixedIso = "2026-12-17T15:00:00.000Z";
    clearStoredEmergencyArticleDraft(workspaceScope, docId);

    expect(
      writeStoredEmergencyArticleDraft(workspaceScope, {
        documentId: docId,
        baseVersion: 1,
        cleanMarkdown: "base",
        contentMarkdown: "older draft",
        updatedAt: fixedIso,
      }),
    ).toBe(true);
    const firstSnapshot = readStoredEmergencyArticleDraft(workspaceScope, docId);
    expect(firstSnapshot?.snapshotId).toBeTruthy();

    // Newer write within the exact same millisecond (even identical text) gets a distinct snapshotId
    expect(
      writeStoredEmergencyArticleDraft(workspaceScope, {
        documentId: docId,
        baseVersion: 1,
        cleanMarkdown: "base",
        contentMarkdown: "older draft",
        updatedAt: fixedIso,
      }),
    ).toBe(true);
    const secondSnapshot = readStoredEmergencyArticleDraft(workspaceScope, docId);
    expect(secondSnapshot?.snapshotId).not.toBe(firstSnapshot?.snapshotId);
    if (!firstSnapshot || !secondSnapshot) {
      throw new Error("Expected both emergency article draft snapshots to exist");
    }

    // Clearing the stale snapshot must leave the newer snapshot intact
    expect(
      clearStoredEmergencyArticleDraftIfUnchanged(workspaceScope, docId, firstSnapshot),
    ).toBe(false);
    expect(readStoredEmergencyArticleDraft(workspaceScope, docId)?.snapshotId).toBe(
      secondSnapshot.snapshotId,
    );

    // Clearing the matching current snapshot succeeds
    expect(
      clearStoredEmergencyArticleDraftIfUnchanged(workspaceScope, docId, secondSnapshot),
    ).toBe(true);
    expect(readStoredEmergencyArticleDraft(workspaceScope, docId)).toBeNull();
  });

  it("F-P2-18: clears emergency draft and conflict marker after outbox ack matches replica, keeps draft on mismatch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_pagehide_ack_cleanup");
    const workspaceScope = "https://ack-cleanup.test";
    const replicaStore = new MemoryReplicaStore("ns_ack_cleanup");
    const outboxStore = new MemoryOutboxStore("ns_ack_cleanup");
    const deltaListeners = new Set<(event: { readonly upserts: readonly { readonly entityType: string; readonly entityId: string }[] }) => void>();
    const stateListeners = new Set<(state: { readonly pendingCount: number; readonly inFlightCount: number }) => void>();
    const fakeEngine = {
      getState: () => ({ pendingCount: 1, inFlightCount: 0 }),
      subscribeReplicaDelta: (listener: (event: { readonly upserts: readonly { readonly entityType: string; readonly entityId: string }[] }) => void) => {
        deltaListeners.add(listener);
        return () => deltaListeners.delete(listener);
      },
      subscribe: (listener: (state: { readonly pendingCount: number; readonly inFlightCount: number }) => void) => {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
    } as unknown as SyncEngine;

    writeStoredEmergencyArticleDraft(workspaceScope, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "Synced body",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(workspaceScope, {
      documentId: docId,
      baseVersion: 1,
      serverDoc: makeTestDoc({ id: docId, version: 1, contentMarkdown: "base" }),
      updatedAt: "2026-12-20T00:00:00.000Z",
    });

    function AckProbe() {
      useEmergencyDraftOutboxAckCleanup({
        documentId: docId,
        workspaceScope,
        engine: fakeEngine,
        replicaStore,
        outboxStore,
      });
      return null;
    }

    const handle = await renderWithApp(<AckProbe />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      // Mismatched replica body must retain both draft and conflict marker
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: asDocumentId("spc_1") as never,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 2,
          version: 2,
          updatedAt: "2026-12-20T00:01:00.000Z",
          data: makeTestDoc({
            id: docId,
            title: "Doc",
            version: 2,
            contentMarkdown: "# Doc\n\nDifferent server body",
          }),
        },
      ]);
      for (const l of deltaListeners) l({ upserts: [{ entityType: "document", entityId: docId }] });
      for (const l of stateListeners) l({ pendingCount: 0, inFlightCount: 0 });
      await Bun.sleep(20);
      expect(readStoredEmergencyArticleDraft(workspaceScope, docId)?.contentMarkdown).toBe(
        "Synced body",
      );
      expect(readConflictedEmergencyDraftMarker(workspaceScope, docId)).not.toBeNull();

      // Matching replica body (with H1 stripped) clears both emergency draft and conflict marker
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: asDocumentId("spc_1") as never,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 3,
          version: 3,
          updatedAt: "2026-12-20T00:02:00.000Z",
          data: makeTestDoc({
            id: docId,
            title: "Doc",
            version: 3,
            contentMarkdown: "# Doc\n\nSynced body",
          }),
        },
      ]);
      for (const l of deltaListeners) l({ upserts: [{ entityType: "document", entityId: docId }] });
      await waitForCondition(
        () =>
          readStoredEmergencyArticleDraft(workspaceScope, docId) === null &&
          readConflictedEmergencyDraftMarker(workspaceScope, docId) === null,
        { label: "outbox ack cleanup cleared matched emergency draft and marker" },
      );
    } finally {
      clearConflictedEmergencyDraftMarker(workspaceScope, docId);
      await handle.unmount();
    }
  });
});
