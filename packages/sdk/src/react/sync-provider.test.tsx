import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkflowStateId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityCommentRecord,
  type InkadeEvent,
  type SavedView,
  type Space,
  type SyncEntityType,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type WorkflowStateRecord,
} from "@inkade/core";
import { PROTOCOL_LITE_MANIFEST_HASH } from "@inkade/core/protocol-lite";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ActiveEditorRebaseEvent,
  type AutoMergeReviewRecord,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncEngineState,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type React from "react";
import { act, Component, useEffect } from "react";
import { createInkadeClient, type ListDocumentsParams } from "../client.ts";
import { InkadeApiError, isInkadeApiError } from "../errors.ts";
import { inkadeQueryKeys } from "../query-keys.ts";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestEventBase,
  waitForCondition,
} from "../test-helpers.ts";
import { InkadeSdkProvider } from "./provider.tsx";
import {
  useInkadeDailyOutline,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeTemplates,
} from "./queries/index.ts";
import {
  applyInkadeEventToQueryCache,
  startInkadeRealtimeSyncSubscription,
  useInkadeRealtimeSync,
} from "./realtime.ts";
import {
  createActiveEditorRebaseRegistry,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstEntityCommentMutations,
  useLocalFirstOutlineBatch,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstSaveDocumentContent,
  useLocalFirstSpaceMutations,
  useLocalFirstTaskMutations,
  useLocalFirstTrashRestoreDocument,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncDiagnostics,
  useSyncMergeReviews,
  type ActiveEditorRebaseHandler,
  type UseLocalFirstEntityCommentMutationsResult,
  type UseLocalFirstSpaceMutationsResult,
  type UseLocalFirstTaskMutationsResult,
} from "./sync/index.ts";
import {
  isRealtimeReplicaFresh,
  SyncEngineContext,
  SyncEngineProvider,
  useOptionalSyncEngine,
  useRegisterActiveEditorRebase,
  useSyncEngine,
  useSyncEngineSelector,
  useSyncEngineState,
  useSyncProtocolMismatch,
  type SyncEngineContextValue,
} from "./sync-provider.tsx";
import {
  executeReplicaFirstQuery,
  isOfflineOrNetworkFailure,
} from "./replica/replica-fallback.ts";
import { hydrateQueryClientFromReplica } from "./replica/replica-hydrate.ts";
import {
  readReplicaDailyOutline,
  readReplicaDocument,
  readReplicaDocuments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaOutlineNodes,
} from "./replica/replica-readers.ts";
import { readReplicaTasks } from "./replica/replica-tasks.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}

type CreateRootFn = (container: unknown) => MinimalRoot;

interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: {
      appendChild(node: unknown): void;
    };
    createElement(tag: string): unknown;
  };
  close(): void;
}

interface JsdomInstance {
  readonly window: JsdomWindowLike;
}

type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const activeDomCleanups: Array<() => Promise<void>> = [];
const activeQueryClients: QueryClient[] = [];
let activeJsdom: JsdomInstance | null = null;
const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();

function ensureJsdomInstalled(): JsdomInstance {
  if (activeJsdom) {
    return activeJsdom;
  }
  savedDescriptors.clear();
  for (const key of DOM_GLOBAL_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://127.0.0.1:3456/",
  });

  const entries: ReadonlyArray<readonly [string, unknown]> = [
    ["window", dom.window],
    ["document", dom.window.document],
    ["navigator", dom.window.navigator],
    ["Element", dom.window.Element],
    ["HTMLElement", dom.window.HTMLElement],
    ["Node", dom.window.Node],
    ["MutationObserver", dom.window.MutationObserver],
    ["Event", dom.window.Event],
    ["CustomEvent", dom.window.CustomEvent],
    ["IS_REACT_ACT_ENVIRONMENT", true],
  ];

  for (const [key, value] of entries) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  activeJsdom = dom;
  return dom;
}

function teardownJsdom(): void {
  if (!activeJsdom) return;
  activeJsdom.window.close();
  activeJsdom = null;
  for (const key of DOM_GLOBAL_KEYS) {
    const prev = savedDescriptors.get(key);
    if (prev) {
      Object.defineProperty(globalThis, key, prev);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  }
  savedDescriptors.clear();
}

function createTrackedQueryClient(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  activeQueryClients.push(qc);
  return qc;
}

async function flushAct(ms = 15): Promise<void> {
  await act(async () => {
    await new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
  });
}

async function mountInDom(initialElement: React.ReactElement): Promise<{
  readonly rerender: (next: React.ReactElement) => Promise<void>;
  readonly unmount: () => Promise<void>;
}> {
  const dom = ensureJsdomInstalled();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(initialElement);
  });
  await flushAct();

  let unmounted = false;
  const unmount = async (): Promise<void> => {
    if (unmounted) return;
    unmounted = true;
    act(() => {
      root.unmount();
    });
    await flushAct(5);
  };
  activeDomCleanups.push(unmount);

  return {
    rerender: async (next: React.ReactElement): Promise<void> => {
      act(() => {
        root.render(next);
      });
      await flushAct();
    },
    unmount,
  };
}

function expectDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

const TEST_WORKSPACE_ID = asWorkspaceId("ws_m3_test");
const TEST_NAMESPACE = "sync_m3_test_ns";

function createTestTransport(overrides?: {
  readonly push?: (req: SyncPushRequest) => Promise<SyncPushResponse>;
  readonly pull?: (req: SyncPullRequest) => Promise<SyncPullResponse>;
  readonly checksums?: SyncTransport["checksums"];
}): SyncTransport {
  return {
    whoami: () =>
      Promise.resolve({
        workspaceId: TEST_WORKSPACE_ID,
        actorKey: "human:usr_1",
        serverInstanceId: "srv_m3_1",
      }),
    push:
      overrides?.push ??
      (() =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
          syncEpoch: "epoch_1",
          serverCurrentSeq: 1,
          results: [],
          workspaceSchemaVersion: 1,
        })),
    pull:
      overrides?.pull ??
      ((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
          serverInstanceId: "srv_m3_1",
          syncEpoch: "epoch_1",
          serverCurrentSeq: Math.max(1, req.lastSyncSeq),
          scopeHash: "scope_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: Math.max(1, req.lastSyncSeq),
          workspaceSchemaVersion: 1,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        })),
    checksums:
      overrides?.checksums ??
      (() =>
        Promise.resolve({
          syncEpoch: "epoch_1",
          serverCurrentSeq: 1,
          stale: true,
          buckets: [],
        })),
    uploadBlobChunk: (sha256, index, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: totalChunks,
        complete: true,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("Oversize fetch not stubbed")),
    uploadAttachment: () => Promise.reject(new Error("Attachment upload not stubbed")),
  };
}

function makeTestSpace(overrides?: Partial<Space>): Space {
  return {
    id: overrides?.id ?? asSpaceId("spc_m3_default"),
    workspaceId: TEST_WORKSPACE_ID,
    parentId: null,
    slug: "m3-space",
    name: "M3 Space",
    icon: "folder",
    sortOrder: 0,
    archivedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
    ...overrides,
  };
}

function makeSavedView(overrides?: Partial<SavedView>): SavedView {
  return {
    id: overrides?.id ?? asSavedViewId("viw_m3_1"),
    workspaceId: TEST_WORKSPACE_ID,
    targetEntityType: "document",
    name: "Pinned Notes",
    filter: { pinnedOnly: true },
    displayMode: "grid",
    groupByField: null,
    visibleColumns: ["title", "updatedAt"],
    columnWidths: null,
    sortRules: null,
    sortOrder: 0,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

function makeTemplate(overrides?: Partial<DocumentTemplate>): DocumentTemplate {
  return {
    id: overrides?.id ?? asTemplateId("tpl_m3_1"),
    workspaceId: TEST_WORKSPACE_ID,
    name: "Meeting Note",
    kind: "article",
    description: "Weekly notes",
    contentMarkdown: "# Agenda\n",
    isDefaultDaily: false,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

function makeStoredEntity<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta?: {
    readonly spaceId?: ReturnType<typeof asSpaceId> | null | undefined;
    readonly scopeRootType?: SyncEntityType | null | undefined;
    readonly scopeRootId?: string | null | undefined;
    readonly syncSeq?: number | undefined;
    readonly version?: number | null | undefined;
  },
): StoredSyncEntity<T> {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta?.spaceId ?? null,
    scopeRootType: meta?.scopeRootType ?? null,
    scopeRootId: meta?.scopeRootId ?? null,
    syncSeq: meta?.syncSeq ?? 1,
    version: meta?.version ?? null,
    updatedAt: FIXED_TEST_ISO,
    data,
  };
}

function createRealtimeEngineState(
  overrides: Partial<SyncEngineState> = {},
): SyncEngineState {
  return {
    phase: "idle",
    online: true,
    isLeader: true,
    namespace: TEST_NAMESPACE,
    clientId: "cli_realtime_coalesce",
    serverInstanceId: "srv_realtime_coalesce",
    syncEpoch: "epoch_realtime_coalesce",
    lastSeq: 1,
    bootstrapComplete: true,
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
    lastSyncAt: null,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    protocolMismatchBlocked: false,
    ...overrides,
  };
}

function createFakeRealtimeSyncContext(engineState: SyncEngineState): {
  readonly syncContext: SyncEngineContextValue;
  readonly pokes: { count: number };
} {
  const pokes = { count: 0 };
  const engine = {
    getState: () => engineState,
    triggerPoke: () => {
      pokes.count += 1;
    },
  } as unknown as SyncEngine;
  return {
    pokes,
    syncContext: {
      engine,
      replicaStore: null,
      outboxStore: null,
      rebaseRegistry: createActiveEditorRebaseRegistry(),
      recheckProtocolCompatibility: () => Promise.resolve(null),
      confirmDiscardProtocolMismatchAndResetReplica: () => Promise.resolve(null),
      exportAllNamespaceEscapeBundles: () => Promise.resolve([]),
    },
  };
}

function createSseClientForPayload(payload: string): ReturnType<typeof createInkadeClient> {
  const encoder = new TextEncoder();
  return createInkadeClient({
    baseUrl: "http://127.0.0.1:3456",
    token: "tok_realtime_coalesce",
    fetch: () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(payload));
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    },
  });
}

async function expectRealtimeFallbackInvalidation(
  label: string,
  engineState: SyncEngineState,
): Promise<void> {
  const queryClient = createTrackedQueryClient();
  let invalidationCalls = 0;
  const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = (...args: Parameters<QueryClient["invalidateQueries"]>) => {
    invalidationCalls += 1;
    return originalInvalidate(...args);
  };

  const { syncContext } = createFakeRealtimeSyncContext(engineState);
  const event = {
    ...makeTestEventBase({ seq: 31 }),
    type: "entity.changed" as const,
    payload: {
      entity: "document" as const,
      action: "updated" as const,
      entityId: "doc_fallback_1",
    },
  };
  const sseClient = createSseClientForPayload(
    `event: entity.changed\ndata: ${JSON.stringify(event)}\n\n`,
  );
  let received = 0;
  function FallbackHarness(): null {
    useInkadeRealtimeSync(queryClient, {
      enabled: true,
      onEvent: () => {
        received += 1;
      },
    });
    return null;
  }

  const mount = await mountInDom(
    <QueryClientProvider client={queryClient}>
      <InkadeSdkProvider client={sseClient} queryClient={queryClient}>
        <SyncEngineContext.Provider value={syncContext}>
          <FallbackHarness />
        </SyncEngineContext.Provider>
      </InkadeSdkProvider>
    </QueryClientProvider>,
  );
  try {
    await waitForCondition(() => received === 1, { label: `${label} realtime event received` });
    await waitForCondition(() => invalidationCalls > 0, {
      label: `${label} coarse invalidation fallback`,
    });
    expect(invalidationCalls).toBeGreaterThan(0);
  } finally {
    await mount.unmount();
  }
}

function createOutboxRecord(
  mutationId: string,
  docId: DocumentId,
  status: OutboxMutationRecord["status"] = "pending",
): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "cli_test",
    clientSeq: 1,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: docId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(""),
      contentMarkdown: "local edit",
      contentSha256: sha256Hex("local edit"),
      referencedAttachmentIds: [],
    },
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

class ErrorBoundary extends Component<
  { readonly children: React.ReactNode; readonly onError: (error: Error) => void },
  { readonly hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError(): { readonly hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(error: Error): void {
    this.props.onError(error);
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

describe("Wave 3A @inkade/sdk/react SyncEngineProvider & Local-First Bridge", () => {
  const enginesToStop: SyncEngine[] = [];

  beforeEach(() => {
    enginesToStop.length = 0;
    ensureJsdomInstalled();
  });

  afterEach(async () => {
    while (activeDomCleanups.length > 0) {
      const cleanup = activeDomCleanups.pop();
      if (cleanup) {
        await cleanup();
      }
    }
    for (const qc of activeQueryClients) {
      qc.clear();
    }
    activeQueryClients.length = 0;
    for (const engine of enginesToStop) {
      await engine.stop();
    }
    await flushAct(5);
    teardownJsdom();
  });

  test("SyncEngineProvider null handling, useSyncEngine error, and reactive state/conflicts/reviews/deadLetters/diagnostics", async () => {
    const queryClient = createTrackedQueryClient();

    // 1. Outside provider: useOptionalSyncEngine is null and useSyncEngine throws.
    const outsideOptionalBox: { value: SyncEngineContextValue | null | "unset" } = { value: "unset" };
    const outsideErrorBox: { error: Error | null } = { error: null };

    function OutsideOptionalProbe(): null {
      outsideOptionalBox.value = useOptionalSyncEngine();
      return null;
    }

    function ThrowingEngineProbe(): null {
      useSyncEngine();
      return null;
    }

    const mountOutside = await mountInDom(
      <div>
        <OutsideOptionalProbe />
        <ErrorBoundary
          onError={(err) => {
            outsideErrorBox.error = err;
          }}
        >
          <ThrowingEngineProbe />
        </ErrorBoundary>
      </div>,
    );
    expect(outsideOptionalBox.value).toBeNull();
    expect(expectDefined(outsideErrorBox.error, "outsideError").message).toContain(
      "SyncEngineProvider",
    );
    await mountOutside.unmount();

    // 2. engine={null} works gracefully without throwing for optional state/hooks, while useSyncEngine throws.
    const nullErrorBox: { error: Error | null } = { error: null };
    const nullCtxBox: { ctx: SyncEngineContextValue | null } = { ctx: null };
    const nullStateBox: { observed: boolean; value: ReturnType<typeof useSyncEngineState> } = {
      observed: false,
      value: null,
    };

    function NullEngineProbe(): null {
      nullCtxBox.ctx = useOptionalSyncEngine();
      nullStateBox.value = useSyncEngineState();
      nullStateBox.observed = true;
      return null;
    }

    const mountNullEngine = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider engine={null}>
          <NullEngineProbe />
          <ErrorBoundary
            onError={(err) => {
              nullErrorBox.error = err;
            }}
          >
            <ThrowingEngineProbe />
          </ErrorBoundary>
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    expect(nullCtxBox.ctx?.engine).toBeNull();
    expect(nullStateBox.observed).toBe(true);
    expect(nullStateBox.value).toBeNull();
    expect(expectDefined(nullErrorBox.error, "nullEngineError").message).toContain(
      "active SyncEngine",
    );
    await mountNullEngine.unmount();

    // 3. Reactive useSyncEngineState, useSyncConflicts, useSyncMergeReviews, useSyncDeadLetters, useSyncDiagnostics
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const doc1 = asDocumentId("doc_m3_react_1");
    const doc2 = asDocumentId("doc_m3_react_2");
    const doc3 = asDocumentId("doc_m3_react_3");
    const baseDoc = makeTestDocument({
      id: doc1,
      spaceId: asSpaceId("spc_1"),
      version: 1,
      contentMarkdown: "alpha\nbeta",
    });

    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity("document", doc1, baseDoc, {
          spaceId: baseDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc1,
          version: 1,
          syncSeq: 1,
        }),
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    let pushMode: "conflict" | "merged" | "reject" = "conflict";
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      transport: createTestTransport({
        push: (req) => {
          const mut = expectDefined(req.mutations[0], "pushed mutation");
          if (pushMode === "conflict") {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 2,
              results: [
                {
                  mutationId: mut.mutationId,
                  status: "conflict",
                  entityType: "document",
                  entityId: doc1,
                  conflict: {
                    reason: "Overlapping paragraph edit",
                    baseVersion: 1,
                    serverVersion: 2,
                    ancestorMarkdown: "alpha\nbeta",
                    serverMarkdown: "server override",
                    localMarkdown: "local conflict",
                  },
                },
              ],
              workspaceSchemaVersion: 1,
            });
          }
          if (pushMode === "merged") {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 3,
              results: [
                {
                  mutationId: mut.mutationId,
                  status: "merged",
                  entityType: "document",
                  entityId: doc2,
                  newVersion: 2,
                  syncSeq: 3,
                  entity: makeTestDocument({
                    id: doc2,
                    version: 2,
                    contentMarkdown: "merged line",
                  }),
                  mergeReview: {
                    documentId: doc2,
                    baseVersion: 1,
                    mergedVersion: 2,
                    mergedByAgentOrMultiSection: true,
                    autoMergedSections: 1,
                    orphanedCommentIds: [asEntityCommentId("cmt_orphan_1")],
                    mergedAt: FIXED_TEST_ISO,
                  },
                },
              ],
              workspaceSchemaVersion: 1,
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 4,
            results: [
              {
                mutationId: mut.mutationId,
                status: "rejected",
                errorCode: "FORBIDDEN",
                errorMessage: "Permission denied for workspace target",
              },
            ],
            workspaceSchemaVersion: 1,
          });
        },
      }),
    });
    enginesToStop.push(engine);
    await engine.start();

    // Seed 60 diagnostics BEFORE mounting to verify 50-entry slice.
    for (let i = 1; i <= 60; i += 1) {
      await outboxStore.appendDiagnostic({
        id: `diag_${i}`,
        timestamp: FIXED_TEST_ISO,
        level: "info",
        phase: "pull",
        message: `entry-${i}`,
      });
    }

    const renderCounterBox = { count: 0 };
    const stateBox: { current: ReturnType<typeof useSyncEngineState> } = { current: null };
    const conflictsBox: { current: ReturnType<typeof useSyncConflicts> | null } = { current: null };
    const allReviewsBox: { current: ReturnType<typeof useSyncMergeReviews> | null } = {
      current: null,
    };
    const filteredReviewsBox: { current: ReturnType<typeof useSyncMergeReviews> | null } = {
      current: null,
    };
    const deadLettersBox: { current: ReturnType<typeof useSyncDeadLetters> | null } = {
      current: null,
    };
    const diagnosticsBox: { current: ReturnType<typeof useSyncDiagnostics> | null } = {
      current: null,
    };

    function SyncStateRenderCounter(): null {
      renderCounterBox.count += 1;
      stateBox.current = useSyncEngineState();
      return null;
    }

    function OutboxHooksProbe(): null {
      const conflicts = useSyncConflicts();
      const allReviews = useSyncMergeReviews();
      const doc1Reviews = useSyncMergeReviews(doc1);
      const deadLetters = useSyncDeadLetters();
      const diagnostics = useSyncDiagnostics();
      useEffect(() => {
        conflictsBox.current = conflicts;
        allReviewsBox.current = allReviews;
        filteredReviewsBox.current = doc1Reviews;
        deadLettersBox.current = deadLetters;
        diagnosticsBox.current = diagnostics;
      });
      return null;
    }

    await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          queryClient={queryClient}
        >
          <SyncStateRenderCounter />
          <OutboxHooksProbe />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(
      () => diagnosticsBox.current !== null && diagnosticsBox.current.diagnostics.length === 50,
    );
    expect(diagnosticsBox.current?.diagnostics[0]?.message).toBe("entry-11");
    expect(diagnosticsBox.current?.diagnostics[49]?.message).toBe("entry-60");

    // Manual refresh picks up diagnostic #61.
    await outboxStore.appendDiagnostic({
      id: "diag_61",
      timestamp: FIXED_TEST_ISO,
      level: "warn",
      phase: "push",
      message: "manual-refresh-entry",
    });
    await act(async () => {
      await diagnosticsBox.current?.refresh();
    });
    await flushAct();
    expect(diagnosticsBox.current?.diagnostics[49]?.message).toBe("manual-refresh-entry");

    // Identical state transition must NOT trigger extra SyncStateRenderCounter render.
    const rendersBeforeNoopSync = renderCounterBox.count;
    act(() => {
      engine.setOnline(true);
    });
    expect(renderCounterBox.count).toBe(rendersBeforeNoopSync);
    expect(stateBox.current?.online).toBe(true);

    // Enqueue content update -> push conflict -> verify reactive useSyncConflicts & useSyncEngineState
    pushMode = "conflict";
    await act(async () => {
      await engine.enqueueMutation(createOutboxRecord("mut_conflict_1", doc1).op);
      await engine.syncNow();
    });
    await flushAct();
    await waitForCondition(() => (conflictsBox.current?.conflicts.length ?? 0) === 1);
    expect(stateBox.current?.conflictCount).toBe(1);
    expect(conflictsBox.current?.conflicts[0]?.status).toBe("conflict");
    expect(conflictsBox.current?.conflicts[0]?.conflictDetail?.reason).toBe(
      "Overlapping paragraph edit",
    );

    // Seed one dismissed review on doc2 and trigger a merged push on doc2 -> verify filtered vs unfiltered
    const dismissedReview: AutoMergeReviewRecord = {
      id: "mrev_dismissed",
      documentId: doc2,
      baseVersion: 1,
      mergedVersion: 2,
      baseContentMarkdown: "old",
      mergedContentMarkdown: "old",
      orphanedCommentIds: [],
      mergedAt: FIXED_TEST_ISO,
      dismissed: true,
    };
    await outboxStore.putMergeReview(dismissedReview);

    pushMode = "merged";
    await replicaStore.applyEntriesMonotonic([
      makeStoredEntity("document", doc2, makeTestDocument({ id: doc2, version: 1 }), {
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "document",
        scopeRootId: doc2,
        version: 1,
        syncSeq: 2,
      }),
    ]);
    await act(async () => {
      await engine.enqueueMutation({
        op: "prose.patch",
        documentId: doc2,
        baseVersion: 1,
        baseContentSha256: sha256Hex(""),
        contentMarkdown: "local doc2 edit",
        contentSha256: sha256Hex("local doc2 edit"),
        referencedAttachmentIds: [],
      });
      await engine.syncNow();
    });
    await flushAct();
    await waitForCondition(() => (allReviewsBox.current?.mergeReviews.length ?? 0) === 1);
    expect(allReviewsBox.current?.mergeReviews[0]?.documentId).toBe(doc2);
    expect(filteredReviewsBox.current?.mergeReviews).toHaveLength(0);

    // Enqueue rejected mutation on unblocked partition doc3 -> moves to dead letters -> useSyncDeadLetters updates
    pushMode = "reject";
    await act(async () => {
      await engine.enqueueMutation({
        op: "object.patch",
        entityType: "document",
        entityId: doc3,
        patch: { title: "Denied Rename" },
      });
      await engine.syncNow();
    });
    await flushAct();
    await waitForCondition(() => (deadLettersBox.current?.deadLetters.length ?? 0) === 1);
    expect(deadLettersBox.current?.deadLetters[0]?.errorCode).toBe("FORBIDDEN");
  });

  test("ActiveEditorRebaseRegistry & useRegisterActiveEditorRebase dispatch merged rebases with stable handler ref", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const registry = createActiveEditorRebaseRegistry();
    const docId = asDocumentId("doc_rebase_1");
    const spaceId = asSpaceId("spc_rebase_1");

    // Unmounted doc returns { applied: false }
    const unmountedResult = await registry.bridge.applyNonDestructiveRebase({
      documentId: docId,
      expectedBaseSha256: sha256Hex("initial"),
      mergedContentMarkdown: "merged body",
      mergedVersion: 2,
      orphanedCommentIds: [],
    });
    expect(unmountedResult).toEqual({ applied: false });

    // Spy on registry.register to assert zero re-registration churn across re-renders
    let registerCalls = 0;
    const spiedRegistry = {
      bridge: registry.bridge,
      register(targetDocId: DocumentId, handler: ActiveEditorRebaseHandler): () => void {
        registerCalls += 1;
        return registry.register(targetDocId, handler);
      },
    };

    const initialMarkdown = "line 1\nline 2";
    const localMarkdown = "line 1 local\nline 2";
    const mergedMarkdown = "line 1 local\nline 2 remote";

    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity(
          "document",
          docId,
          makeTestDocument({ id: docId, spaceId, version: 1, contentMarkdown: initialMarkdown }),
          { spaceId, scopeRootType: "document", scopeRootId: docId, version: 1, syncSeq: 1 },
        ),
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const receivedEvents: ActiveEditorRebaseEvent[] = [];
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      editorRebaseBridge: spiedRegistry.bridge,
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      transport: createTestTransport({
        push: (req) => {
          const mut = expectDefined(req.mutations[0], "merged push mutation");
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 2,
            results: [
              {
                mutationId: mut.mutationId,
                status: "merged",
                entityType: "document",
                entityId: docId,
                newVersion: 2,
                syncSeq: 2,
                entity: makeTestDocument({
                  id: docId,
                  spaceId,
                  version: 2,
                  contentMarkdown: mergedMarkdown,
                }),
                mergeReview: {
                  documentId: docId,
                  baseVersion: 1,
                  mergedVersion: 2,
                  mergedByAgentOrMultiSection: true,
                  autoMergedSections: 1,
                  orphanedCommentIds: [asEntityCommentId("cmt_rebased_1")],
                  mergedAt: FIXED_TEST_ISO,
                },
              },
            ],
            workspaceSchemaVersion: 1,
          });
        },
      }),
    });
    enginesToStop.push(engine);
    await engine.start();

    function MountedEditor({
      docId: targetId,
      tick,
    }: {
      readonly docId: DocumentId;
      readonly tick: number;
    }): null {
      // Fresh inline handler every render: hook wrapper must avoid re-registering.
      useRegisterActiveEditorRebase(targetId, (event) => {
        receivedEvents.push(event);
        expect(tick).toBeGreaterThanOrEqual(0);
        return { applied: true, currentSha256: sha256Hex(event.mergedContentMarkdown) };
      });
      return null;
    }

    function EditorRebaseHarness({
      mounted,
      tick,
    }: {
      readonly mounted: boolean;
      readonly tick: number;
    }): React.ReactElement | null {
      if (!mounted) return null;
      return <MountedEditor docId={docId} tick={tick} />;
    }

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          rebaseRegistry={spiedRegistry}
          queryClient={queryClient}
        >
          <EditorRebaseHarness mounted={true} tick={1} />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    expect(registerCalls).toBe(1);

    // Re-render with changing handler identity: registerCalls stays 1
    await mount.rerender(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          rebaseRegistry={spiedRegistry}
          queryClient={queryClient}
        >
          <EditorRebaseHarness mounted={true} tick={2} />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    expect(registerCalls).toBe(1);

    // Push merged edit -> SyncEngine invokes editorRebaseBridge with matching expectedBaseSha256
    await act(async () => {
      await engine.enqueueMutation({
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: sha256Hex(""),
        contentMarkdown: localMarkdown,
        contentSha256: sha256Hex(localMarkdown),
        referencedAttachmentIds: [],
      });
      await engine.syncNow();
    });
    await flushAct();

    await waitForCondition(() => receivedEvents.length === 1);
    const rebaseEvt = expectDefined(receivedEvents[0], "rebase event");
    expect(rebaseEvt.documentId).toBe(docId);
    expect(rebaseEvt.expectedBaseSha256).toBe(sha256Hex(localMarkdown));
    expect(rebaseEvt.mergedContentMarkdown).toBe(mergedMarkdown);
    expect(rebaseEvt.mergedVersion).toBe(2);
    expect(rebaseEvt.orphanedCommentIds).toEqual([asEntityCommentId("cmt_rebased_1")]);

    // Unmounting editor cleans up handler
    await mount.rerender(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          rebaseRegistry={spiedRegistry}
          queryClient={queryClient}
        >
          <EditorRebaseHarness mounted={false} tick={3} />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    const afterUnmount = await registry.bridge.applyNonDestructiveRebase(rebaseEvt);
    expect(afterUnmount).toEqual({ applied: false });
  });

  test("Local-first offline create space/doc, edit content, outline batch, daily append, tasks/comments & offline queries", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);

    const existingDocId = asDocumentId("doc_existing_synced");
    const existingSpaceId = asSpaceId("spc_existing_synced");
    const openState: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_open"),
      workspaceId: TEST_WORKSPACE_ID,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    // Seed existing workspace, space, workflow state, synced doc, saved view, and template
    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity("workspace", TEST_WORKSPACE_ID, {
          id: TEST_WORKSPACE_ID,
          name: "Offline Workspace",
        }),
        makeStoredEntity("workflow_state", openState.id, openState, {
          scopeRootType: "workspace",
          scopeRootId: TEST_WORKSPACE_ID,
          syncSeq: 1,
        }),
        makeStoredEntity("space", existingSpaceId, makeTestSpace({ id: existingSpaceId }), {
          spaceId: existingSpaceId,
          scopeRootType: "space",
          scopeRootId: existingSpaceId,
          syncSeq: 1,
        }),
        makeStoredEntity(
          "document",
          existingDocId,
          makeTestDocument({ id: existingDocId, spaceId: existingSpaceId, version: 3 }),
          {
            spaceId: existingSpaceId,
            scopeRootType: "document",
            scopeRootId: existingDocId,
            version: 3,
            syncSeq: 2,
          },
        ),
        makeStoredEntity("saved_view", "viw_m3_1", makeSavedView(), { syncSeq: 3 }),
        makeStoredEntity("document_template", "tpl_m3_1", makeTemplate(), { syncSeq: 4 }),
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 4, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: false,
      localDebounceMs: 40,
      fallbackPullIntervalMs: 0,
      transport: createTestTransport(),
    });
    enginesToStop.push(engine);
    await engine.start();

    // Failing client ensures reads/writes truly come from LocalReplicaStore rather than HTTP!
    const offlineFailingClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_offline",
      fetch: () => Promise.reject(new TypeError("Offline network unavailable")),
    });

    interface CapturedMutations {
      readonly createDoc: ReturnType<typeof useLocalFirstCreateDocument>;
      readonly saveContent: ReturnType<typeof useLocalFirstSaveDocumentContent>;
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
      readonly outlineBatch: ReturnType<typeof useLocalFirstOutlineBatch>;
      readonly dailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
      readonly tasks: UseLocalFirstTaskMutationsResult;
      readonly comments: UseLocalFirstEntityCommentMutationsResult;
      readonly spaces: UseLocalFirstSpaceMutationsResult;
    }

    const capturedBox: { current: CapturedMutations | null } = { current: null };
    const spacesQBox: { current: ReturnType<typeof useInkadeSpaces> | null } = { current: null };
    const docsQBox: { current: ReturnType<typeof useInkadeDocuments> | null } = { current: null };
    const articleQBox: { current: ReturnType<typeof useInkadeDocument> | null } = { current: null };
    const nodesQBox: { current: ReturnType<typeof useInkadeOutlineNodes> | null } = {
      current: null,
    };
    const dailyQBox: { current: ReturnType<typeof useInkadeDailyOutline> | null } = {
      current: null,
    };
    const savedViewsQBox: { current: ReturnType<typeof useInkadeSavedViews> | null } = {
      current: null,
    };
    const templatesQBox: { current: ReturnType<typeof useInkadeTemplates> | null } = {
      current: null,
    };

    function WorkspaceHarness({
      activeArticleId,
      activeOutlineId,
      listParams,
    }: {
      readonly activeArticleId?: DocumentId | undefined;
      readonly activeOutlineId?: DocumentId | undefined;
      readonly listParams: ListDocumentsParams;
    }): null {
      const createDoc = useLocalFirstCreateDocument();
      const saveContent = useLocalFirstSaveDocumentContent();
      const patchMeta = useLocalFirstPatchDocumentMeta();
      const trashRestore = useLocalFirstTrashRestoreDocument();
      const outlineBatch = useLocalFirstOutlineBatch();
      const dailyAppend = useLocalFirstDailyAppend();
      const tasks = useLocalFirstTaskMutations();
      const comments = useLocalFirstEntityCommentMutations();
      const spaces = useLocalFirstSpaceMutations();

      const spacesQ = useInkadeSpaces();
      const docsQ = useInkadeDocuments(listParams);
      const articleQ = useInkadeDocument(activeArticleId);
      const nodesQ = useInkadeOutlineNodes(activeOutlineId);
      const dailyQ = useInkadeDailyOutline("2026-12-07");
      const savedViewsQ = useInkadeSavedViews();
      const templatesQ = useInkadeTemplates();

      useEffect(() => {
        capturedBox.current = {
          createDoc,
          saveContent,
          patchMeta,
          trashRestore,
          outlineBatch,
          dailyAppend,
          tasks,
          comments,
          spaces,
        };
        spacesQBox.current = spacesQ;
        docsQBox.current = docsQ;
        articleQBox.current = articleQ;
        nodesQBox.current = nodesQ;
        dailyQBox.current = dailyQ;
        savedViewsQBox.current = savedViewsQ;
        templatesQBox.current = templatesQ;
      });

      return null;
    }

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={offlineFailingClient} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <WorkspaceHarness listParams={{ includeTrashed: false }} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => capturedBox.current !== null);
    const api = expectDefined(capturedBox.current, "captured mutations");

    // 1. Offline create Space (deterministic ID spc_*)
    let createdSpaceId = asSpaceId("spc_placeholder");
    await act(async () => {
      const res = await api.spaces.upsert.mutateAsync({
        input: { name: "Product Notes", slug: "product-notes", sortOrder: 1 },
      });
      createdSpaceId = res.space.id;
      expect(res.space.id.startsWith("spc_")).toBe(true);
      expect(res.mutationId).toBeTruthy();
    });

    // 2. Offline create Article & Daily Outline documents
    let articleDocId = asDocumentId("doc_placeholder");
    let dailyDocId = asDocumentId("doc_daily_placeholder");
    await act(async () => {
      const art = await api.createDoc.mutateAsync({
        spaceId: createdSpaceId,
        kind: "article",
        title: "Offline Spec",
        contentMarkdown: "- [ ] Initial Task",
        tags: ["wave3a"],
      });
      articleDocId = art.document.id;
      expect(articleDocId.startsWith("doc_")).toBe(true);

      const daily = await api.createDoc.mutateAsync({
        spaceId: createdSpaceId,
        kind: "outline",
        title: "2026-12-07",
        dailyDate: "2026-12-07",
      });
      dailyDocId = daily.document.id;
      expect(daily.document.dailyDate).toBe("2026-12-07");
    });

    // 3. Edit content:
    //   a) On newly created offline doc -> debounced draft folds into pending object.upsert(document)!
    //   b) On existing synced doc -> debounced draft enqueues prose.patch!
    const attId = asAttachmentId("att_offline_01");
    const updatedMarkdown = `# Updated\n\n- [ ] Ship offline bridge\n![pic](/api/v1/attachments/${attId}/download)`;
    await act(async () => {
      const saved = await api.saveContent.mutateAsync({
        documentId: articleDocId,
        contentMarkdown: updatedMarkdown,
      });
      expect(saved.contentSha256).toBe(sha256Hex(updatedMarkdown));
      expect(saved.referencedAttachmentIds).toEqual([attId]);
      expect(saved.mutationId).toBeNull(); // debounced path

      const savedExisting = await api.saveContent.mutateAsync({
        documentId: existingDocId,
        contentMarkdown: "Synced doc offline edit",
      });
      expect(savedExisting.mutationId).toBeNull();
    });
    // Wait beyond localDebounceMs=40ms so drafts auto-flush into outbox
    await waitForCondition(async () => {
      const muts = await outboxStore.listMutations();
      const createMut = muts.find(
        (m) => m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === articleDocId,
      );
      const updateExisting = muts.some(
        (m) => m.op.op === "prose.patch" && m.op.documentId === existingDocId,
      );
      return (
        updateExisting &&
        createMut?.op.op === "object.upsert" &&
        createMut.op.entityType === "document" &&
        createMut.op.payload.contentMarkdown === updatedMarkdown
      );
    });
    await flushAct();

    // 4. Patch metadata + atomic V2 task checklist promotion via enqueueMutationGroup
    await act(async () => {
      const patched = await api.patchMeta.mutateAsync({
        documentId: articleDocId,
        title: "Offline Spec Renamed",
        pinned: true,
        addTags: ["local-first"],
        propertiesPatch: { priority: "P0" },
        triagePatch: { archived: false, markedUnread: true },
      });
      expect(patched.document?.title).toBe("Offline Spec Renamed");
      expect(patched.document?.pinned).toBe(true);

      const promoted = await api.tasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: articleDocId,
        input: { spaceId: createdSpaceId, title: "Ship offline bridge", priority: "p1" },
        groupId: "grp_checklist_1",
      });
      expect(promoted.task.id.startsWith("tsk_")).toBe(true);
      expect(promoted.link.srcId).toBe(promoted.task.id);
      expect(promoted.link.dstId).toBe(articleDocId);
      expect(promoted.mutationIds).toHaveLength(2);
    });
    const offlineTasks = await readReplicaTasks(replicaStore, { spaceId: createdSpaceId });
    expect(offlineTasks?.some((t) => t.title === "Ship offline bridge")).toBe(true);
    const promotedLinks = await readReplicaEntityLinks(replicaStore, {
      dstType: "document",
      dstId: articleDocId,
      relationKind: "derived_from",
    });
    expect(promotedLinks).toHaveLength(1);

    // 5. Outline batch with tempId parent/child + sorting + update + move + delete
    const preNodeId = asOutlineNodeId("nod_m3_precreated");
    await act(async () => {
      const batchRes = await api.outlineBatch.mutateAsync({
        documentId: dailyDocId,
        dailyDate: "2026-12-07",
        operations: [
          { op: "create", tempId: "tmp_root", parentNodeId: null, contentMarkdown: "Parent" },
          {
            op: "create",
            tempId: "tmp_child_b",
            parentNodeId: "tmp_root",
            contentMarkdown: "Child B",
          },
          {
            op: "create",
            tempId: "tmp_child_a",
            parentNodeId: "tmp_root",
            beforeNodeId: "tmp_child_b",
            contentMarkdown: "Child A",
          },
          {
            op: "create",
            id: preNodeId,
            parentNodeId: null,
            contentMarkdown: "Temp Remove Target",
          },
          { op: "delete", nodeId: preNodeId },
          {
            op: "update",
            nodeId: asOutlineNodeId("tmp_child_a"),
            contentMarkdown: "Child A Edited",
          },
        ],
      });
      const rootId = expectDefined(batchRes.tempIdMap.tmp_root, "tmp_root");
      const childAId = expectDefined(batchRes.tempIdMap.tmp_child_a, "tmp_child_a");
      const childBId = expectDefined(batchRes.tempIdMap.tmp_child_b, "tmp_child_b");
      expect(rootId.startsWith("nod_")).toBe(true);
      expect(batchRes.nodes.map((n) => n.id)).toContain(childAId);
      expect(batchRes.nodes.map((n) => n.id)).toContain(childBId);
      expect(batchRes.nodes.some((n) => n.id === preNodeId)).toBe(false);
    });

    // 6. Daily append offline
    await act(async () => {
      const appended = await api.dailyAppend.mutateAsync({
        date: "2026-12-07",
        documentId: dailyDocId,
        input: { contentMarkdown: "Appended journal bullet" },
      });
      expect(appended.node.id.startsWith("nod_")).toBe(true);
      expect(appended.documentId).toBe(dailyDocId);
    });

    // 7. Entity comment + reply + resolve + delete reply
    let commentId = asEntityCommentId("cmt_placeholder");
    await act(async () => {
      const rootComment = await api.comments.create.mutateAsync({
        spaceId: createdSpaceId,
        input: {
          targetType: "document",
          targetId: articleDocId,
          anchorKind: "text_quote",
          color: "amber",
          anchor: { quote: "Ship offline bridge", anchorStatus: "anchored" },
          bodyMarkdown: "Review section",
        },
      });
      commentId = rootComment.comment!.id;
      expect(commentId.startsWith("cmt_")).toBe(true);

      const replyComment = await api.comments.reply.mutateAsync({
        commentId,
        targetType: "document",
        targetId: articleDocId,
        spaceId: createdSpaceId,
        input: { bodyMarkdown: "Verified offline!" },
      });
      expect(replyComment.comment?.id.startsWith("cmt_")).toBe(true);

      const resolved = await api.comments.resolve.mutateAsync(commentId);
      expect(resolved.comment?.status).toBe("resolved");

      await api.comments.remove.mutateAsync({
        commentId: replyComment.comment!.id,
        targetType: "document",
        targetId: articleDocId,
      });
    });

    const replicaCommentsAfterDelete = await readReplicaEntityComments(replicaStore, {
      targetType: "document",
      targetId: articleDocId,
    });
    expect(replicaCommentsAfterDelete.map((c) => c.id)).toEqual([commentId]);
    await hydrateQueryClientFromReplica(queryClient, replicaStore, { online: false });
    const cachedComments = queryClient.getQueryData<readonly EntityCommentRecord[]>(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: articleDocId }),
    );
    expect(cachedComments?.map((c) => c.id)).toEqual([commentId]);

    // 8. Re-render hooks targeting specific IDs and verify ALL offline query hooks resolve from replica!
    await mount.rerender(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={offlineFailingClient} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <WorkspaceHarness
              activeArticleId={articleDocId}
              activeOutlineId={dailyDocId}
              listParams={{ includeTrashed: false }}
            />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(
      () =>
        (spacesQBox.current?.data?.some((s) => s.id === createdSpaceId) ?? false) &&
        (docsQBox.current?.data?.some((d) => d.id === articleDocId) ?? false) &&
        articleQBox.current?.data?.id === articleDocId &&
        (nodesQBox.current?.data?.length ?? 0) === 4 &&
        dailyQBox.current?.data?.document.id === dailyDocId &&
        (savedViewsQBox.current?.data?.length ?? 0) === 1 &&
        (templatesQBox.current?.data?.length ?? 0) === 1,
    );

    expect(articleQBox.current?.data?.title).toBe("Offline Spec Renamed");
    expect(
      nodesQBox.current?.data?.some((n) => n.contentMarkdown === "Appended journal bullet"),
    ).toBe(true);
    const replicaDaily = await readReplicaDailyOutline(replicaStore, "2026-12-07");
    expect(replicaDaily?.nodes).toHaveLength(4);

    // A single paste spans two wire mutations but projects one coherent tree.
    await act(async () => {
      const result = await api.outlineBatch.mutateAsync({
        documentId: dailyDocId,
        operations: [
          { op: "create", tempId: "paste_root", contentMarkdown: "first" },
          ...Array.from({ length: 498 }, (_, i) => ({
            op: "create" as const, tempId: "row_" + i, parentNodeId: "paste_root", contentMarkdown: String(i),
          })),
          { op: "update", nodeId: asOutlineNodeId("paste_root"), contentMarkdown: "second" },
          { op: "update", nodeId: asOutlineNodeId("paste_root"), contentMarkdown: "third" },
          { op: "create", parentNodeId: "paste_root", afterNodeId: "row_497", contentMarkdown: "tail" },
        ],
      });
      const root = expectDefined(result.tempIdMap.paste_root, "paste_root");
      expect(result.mutationIds).toHaveLength(2);
      const rows = await Promise.all(result.mutationIds.map((id) => outboxStore.getMutation(id)));
      const first = rows[0]?.op;
      const rest = rows[1]?.op;
      if (first?.op !== "outline.batch" || rest?.op !== "outline.batch") throw new Error("Missing paste pages");
      expect(first.operations).toHaveLength(500);
      expect(rest.operations).toHaveLength(2);
      expect(rows[1]?.dependsOn).toContain(rows[0]?.mutationId);
      expect(rest.operations[0]).toMatchObject({ nodeId: root, baseFields: { contentMarkdown: "second" } });
      expect(rest.operations[1]).toMatchObject({ parentNodeId: root, afterNodeId: result.tempIdMap.row_497 });
      expect(result.nodes.find((n) => n.id === root)?.contentMarkdown).toBe("third");
      expect((await replicaStore.getEntity("outline_node", root))?.data).toMatchObject({ contentMarkdown: "third" });
    });

    await act(async () => {
      const nodeId = asOutlineNodeId("nod_paste_boundary");
      const prior = await outboxStore.listMutations();
      const initial = queryClient.getQueryData(inkadeQueryKeys.outlineNodes(dailyDocId));
      const prefix = [
        { op: "create" as const, id: nodeId, contentMarkdown: "before" },
        ...Array.from({ length: 499 }, () => ({ op: "update" as const, nodeId, checked: true })),
      ];
      const invalid = await api.outlineBatch.mutateAsync({
        documentId: dailyDocId,
        operations: [...prefix, { op: "update", nodeId, noteMarkdown: "界".repeat(1_100_000) }],
      }).then(() => null, (err: unknown) => err);
      expect(invalid).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect(await outboxStore.listMutations()).toEqual(prior);
      expect(await replicaStore.getEntity("outline_node", nodeId)).toBeNull();
      expect(queryClient.getQueryData(inkadeQueryKeys.outlineNodes(dailyDocId))).toBe(initial);
      const valid = await api.outlineBatch.mutateAsync({
        documentId: dailyDocId,
        operations: [...prefix, { op: "update", nodeId, contentMarkdown: "after" }],
      });
      expect(valid.mutationIds).toHaveLength(2);
      expect(valid.nodes.find((n) => n.id === nodeId)).toMatchObject({ contentMarkdown: "after", checked: true });
    });

    // 9. Trash and restore document + verify filter parity (trashed: false vs trashed: true & pinned)
    await act(async () => {
      await api.trashRestore.mutateAsync({ documentId: articleDocId, action: "trash" });
    });
    const nonTrashed = await readReplicaDocuments(replicaStore, { trashed: false });
    const trashedDocs = await readReplicaDocuments(replicaStore, { trashed: true });
    expect(nonTrashed.some((d) => d.id === articleDocId)).toBe(false);
    expect(trashedDocs.some((d) => d.id === articleDocId)).toBe(true);

    await act(async () => {
      await api.trashRestore.mutateAsync({ documentId: articleDocId, action: "restore" });
    });
    const pinnedDocs = await readReplicaDocuments(replicaStore, { pinned: true });
    expect(pinnedDocs.some((d) => d.id === articleDocId)).toBe(true);
    const restoredDoc = await readReplicaDocument(replicaStore, articleDocId);
    expect(restoredDoc?.trashedAt).toBeNull();

    // 10. Remove comment & archive/remove space
    await act(async () => {
      await api.comments.remove.mutateAsync({
        commentId,
        targetType: "document",
        targetId: articleDocId,
      });
      const archivedSpace = await api.spaces.archive.mutateAsync({
        spaceId: createdSpaceId,
        archived: true,
      });
      expect(archivedSpace.space?.archivedAt).toBeTruthy();
      await api.spaces.remove.mutateAsync({ spaceId: createdSpaceId });
    });
    expect(
      await readReplicaEntityComments(replicaStore, {
        targetType: "document",
        targetId: articleDocId,
      }),
    ).toHaveLength(0);
    expect(await readReplicaDocument(replicaStore, articleDocId)).toBeNull();
  });

  test("Network vs HTTP error fallback, InkadeClient fallback when SyncEngine is absent, and offline cache preservation", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const docId = asDocumentId("doc_fallback_1");
    const spaceId = asSpaceId("spc_fallback_1");

    const replicaDoc = makeTestDocument({
      id: docId,
      spaceId,
      title: "Replica Fallback Doc",
      version: 4,
    });
    await replicaStore.applyEntriesMonotonic([
      makeStoredEntity("space", spaceId, makeTestSpace({ id: spaceId }), {
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        syncSeq: 1,
      }),
      makeStoredEntity("document", docId, replicaDoc, {
        spaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        version: 4,
        syncSeq: 2,
      }),
    ]);

    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      transport: createTestTransport(),
    });
    enginesToStop.push(engine);
    await engine.start();

    expect(isOfflineOrNetworkFailure(new TypeError("Failed to fetch"), engine)).toBe(true);
    expect(
      isOfflineOrNetworkFailure(new InkadeApiError(403, "FORBIDDEN", "Scope denied"), engine),
    ).toBe(false);
    expect(
      isOfflineOrNetworkFailure(new InkadeApiError(401, "UNAUTHORIZED", "Bad token"), engine),
    ).toBe(false);
    expect(
      isOfflineOrNetworkFailure(new InkadeApiError(404, "NOT_FOUND", "Missing"), engine),
    ).toBe(false);

    // Direct bridge fallback vs HTTP denial check
    const netFallbackDoc = await executeReplicaFirstQuery({
      syncCtx: { engine, replicaStore, outboxStore },
      entityType: "document",
      fetchRemote: () => Promise.reject(new TypeError("Failed to fetch")),
      readReplica: (store) => readReplicaDocument(store, docId),
    });
    expect(netFallbackDoc.title).toBe("Replica Fallback Doc");

    let captured403: unknown = null;
    try {
      await executeReplicaFirstQuery({
        syncCtx: { engine, replicaStore, outboxStore },
        entityType: "document",
        fetchRemote: () => Promise.reject(new InkadeApiError(403, "FORBIDDEN", "Scope denied")),
        readReplica: (store) => readReplicaDocument(store, docId),
      });
    } catch (err) {
      captured403 = err;
    }
    expect(isInkadeApiError(captured403) && captured403.status === 403).toBe(true);

    let mode: "network_err" | "forbidden" = "network_err";
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_fb",
      fetch: () => {
        if (mode === "network_err") {
          return Promise.reject(new TypeError("ECONNREFUSED"));
        }
        return Promise.resolve(jsonResponse({ error: { code: "FORBIDDEN", message: "No access" } }, 403));
      },
    });

    const docResultBox: { current: ReturnType<typeof useInkadeDocument> | null } = {
      current: null,
    };
    function DocProbe(): null {
      const q = useInkadeDocument(docId);
      useEffect(() => {
        docResultBox.current = q;
      });
      return null;
    }

    const mountFallback = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <DocProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => docResultBox.current?.data?.title === "Replica Fallback Doc");
    await mountFallback.unmount();

    // Now test 403 surfaces error on useInkadeDocument rather than succeeding from replica
    mode = "forbidden";
    const errQueryClient = createTrackedQueryClient();
    const forbiddenResultBox: { current: ReturnType<typeof useInkadeDocument> | null } = {
      current: null,
    };
    function ForbiddenDocProbe(): null {
      const q = useInkadeDocument(docId);
      useEffect(() => {
        forbiddenResultBox.current = q;
      });
      return null;
    }

    const mountForbidden = await mountInDom(
      <QueryClientProvider client={errQueryClient}>
        <InkadeSdkProvider client={client} queryClient={errQueryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={errQueryClient}
          >
            <ForbiddenDocProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => forbiddenResultBox.current?.isError === true);
    const forbiddenErr = forbiddenResultBox.current?.error;
    expect(isInkadeApiError(forbiddenErr) && forbiddenErr.status === 403).toBe(true);
    await mountForbidden.unmount();

    // Direct InkadeClient fallback when SyncEngine is NOT mounted
    let serverCreated = 0;
    const directClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_direct",
      fetch: () => {
        serverCreated += 1;
        return Promise.resolve(
          jsonResponse(
            { document: makeTestDocument({ id: asDocumentId("doc_srv_1") }) },
            201,
          ),
        );
      },
    });
    const directCreateBox: { current: ReturnType<typeof useLocalFirstCreateDocument> | null } = {
      current: null,
    };
    function DirectHookProbe(): null {
      const mut = useLocalFirstCreateDocument();
      useEffect(() => {
        directCreateBox.current = mut;
      });
      return null;
    }

    const directQc = createTrackedQueryClient();
    const mountDirect = await mountInDom(
      <QueryClientProvider client={directQc}>
        <InkadeSdkProvider client={directClient} queryClient={directQc}>
          <DirectHookProbe />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => directCreateBox.current !== null);
    await act(async () => {
      const created = await expectDefined(directCreateBox.current, "directCreateHook").mutateAsync({
        spaceId,
        kind: "article",
        title: "Created Online",
      });
      expect(created.document.id).toBe(asDocumentId("doc_srv_1"));
      expect(created.mutationId).toBeNull();
    });
    expect(serverCreated).toBe(1);
    await mountDirect.unmount();

    // Offline hydration preserves existing cached query views without calling invalidateQueries,
    // properly updates paginated infinite library queries while never clobbering unknown 4-segment
    // shapes or regressing newer cached document versions
    let invalidateCalls = 0;
    const spyQc = createTrackedQueryClient();
    spyQc.setQueryData(inkadeQueryKeys.documents({}), []);
    const infiniteKey = [...inkadeQueryKeys.documents({}), "infinite"] as const;
    const infiniteSentinel = { pages: [{ documents: [], total: 0, hasMore: false }], pageParams: [0] };
    const custom4Key = [...inkadeQueryKeys.documents({}), "custom-shape"] as const;
    const customSentinel = { custom: true };
    spyQc.setQueryData(infiniteKey, infiniteSentinel);
    spyQc.setQueryData(custom4Key, customSentinel);
    const origInvalidate = spyQc.invalidateQueries.bind(spyQc);
    spyQc.invalidateQueries = (...args: Parameters<QueryClient["invalidateQueries"]>) => {
      invalidateCalls += 1;
      return origInvalidate(...args);
    };

    await hydrateQueryClientFromReplica(spyQc, replicaStore, {
      online: false,
      changedDocumentIds: [docId],
    });
    expect(invalidateCalls).toBe(0);
    expect(spyQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Replica Fallback Doc",
    );
    expect(spyQc.getQueryData<readonly unknown[]>(inkadeQueryKeys.documents({}))).toHaveLength(1);
    const hydratedInfinite = spyQc.getQueryData<{
      pages: Array<{ documents: Array<{ id: string }>; total: number; hasMore: boolean }>;
      pageParams: number[];
    }>(infiniteKey);
    expect(hydratedInfinite?.pages[0]?.documents.map((d) => d.id)).toEqual([docId]);
    expect(hydratedInfinite?.pages[0]?.total).toBe(1);
    expect(spyQc.getQueryData(custom4Key)).toEqual(customSentinel);

    // Newer live server version in QueryClient must never be regressed by an older replica entry
    const cachedDoc = spyQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))!;
    spyQc.setQueryData(inkadeQueryKeys.document(docId), {
      ...cachedDoc,
      title: "Newer Server Title v99",
      version: 99,
    });
    await hydrateQueryClientFromReplica(spyQc, replicaStore, {
      online: false,
      changedDocumentIds: [docId],
    });
    expect(spyQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Newer Server Title v99",
    );

    // Online hydration must NOT clobber active server-paginated trashed/infinite document lists
    // or live task queries with a stale pre-pull replica snapshot.
    const trashInfiniteKey = [...inkadeQueryKeys.documentsPrefix(), { trashedOnly: true }, "infinite"] as const;
    const liveTrashPages = {
      pages: [
        {
          documents: [{ id: "doc_live_trash_1", title: "Live Trash 1" }],
          total: 4,
          hasMore: true,
          nextOffset: 2,
          rewoundToZero: false,
        },
      ],
      pageParams: [0],
    };
    const liveTasksKey = inkadeQueryKeys.tasks({});
    const liveTasks = [{ id: "task_live_1", title: "Live Todo" }];
    spyQc.setQueryData(trashInfiniteKey, liveTrashPages);
    spyQc.setQueryData(liveTasksKey, liveTasks);
    spyQc.setQueryData(inkadeQueryKeys.savedViews(), []);
    await hydrateQueryClientFromReplica(spyQc, replicaStore, { online: true });
    expect(spyQc.getQueryData(trashInfiniteKey)).toEqual(liveTrashPages);
    expect(spyQc.getQueryData(liveTasksKey)).toEqual(liveTasks);
    expect(spyQc.getQueryData(inkadeQueryKeys.savedViews())).toEqual([]);
  });

  test("realtime.ts sync.poke triggers SyncEngine.triggerPoke() in startInkadeRealtimeSyncSubscription & SyncEngineProvider", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const pokedDocId = asDocumentId("doc_poked_from_sse");
    const pokedSpaceId = asSpaceId("spc_poked_1");

    // 1. Unit verification of startInkadeRealtimeSyncSubscription onSyncPoke
    const pokeEvent: InkadeEvent<"sync.poke"> = {
      ...makeTestEventBase({ spaceId: pokedSpaceId }),
      type: "sync.poke",
      payload: {
        syncSeq: 42,
        syncEpoch: "epoch_1",
        reason: "changelog_advance",
      },
    };
    const ssePayload = `event: sync.poke\ndata: ${JSON.stringify(pokeEvent)}\n\n`;

    const receivedDirectPokes: number[] = [];
    let subRef: ReturnType<typeof startInkadeRealtimeSyncSubscription> | null = null;
    subRef = startInkadeRealtimeSyncSubscription({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_sse_unit",
      queryClient,
      fetch: () =>
        Promise.resolve(
          new Response(ssePayload, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        ),
      initialRetryDelayMs: 5,
      maxRetryDelayMs: 10,
      setState: () => {},
      setReconnectAttempt: () => {},
      setLastEventSeq: () => {},
      setActiveTools: () => {},
      onSyncPoke: (evt) => {
        receivedDirectPokes.push(evt.payload.syncSeq);
        subRef?.unsubscribe();
      },
    });
    await waitForCondition(() => receivedDirectPokes.length === 1);
    subRef.unsubscribe();
    expect(receivedDirectPokes).toEqual([42]);

    // 2. End-to-end: useInkadeRealtimeSync inside SyncEngineProvider receives SSE sync.poke -> calls triggerPoke()
    let pullCalls = 0;
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      transport: createTestTransport({
        pull: (req) => {
          pullCalls += 1;
          const pulledDoc = makeTestDocument({
            id: pokedDocId,
            spaceId: pokedSpaceId,
            title: "Pulled via sync.poke",
            version: 1,
          });
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_m3_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: 5,
            scopeHash: "scope_1",
            entries:
              pullCalls >= 1 && req.lastSyncSeq < 5
                ? [
                    {
                      entityType: "space",
                      entityId: pokedSpaceId,
                      op: "put",
                      syncSeq: 4,
                      scopeRootType: "space",
                      scopeRootId: pokedSpaceId,
                      spaceId: pokedSpaceId,
                      data: makeTestSpace({ id: pokedSpaceId }),
                    },
                    {
                      entityType: "document",
                      entityId: pokedDocId,
                      op: "put",
                      syncSeq: 5,
                      scopeRootType: "document",
                      scopeRootId: pokedDocId,
                      spaceId: pokedSpaceId,
                      data: pulledDoc,
                    },
                  ]
                : [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 5,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
    });
    enginesToStop.push(engine);
    await engine.start();

    const triggerPokeBox = { count: 0 };
    const origTriggerPoke = engine.triggerPoke.bind(engine);
    engine.triggerPoke = (): void => {
      triggerPokeBox.count += 1;
      origTriggerPoke();
    };

    const sseClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_sse_e2e",
      fetch: () => {
        const stream = new ReadableStream<Uint8Array>({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode(ssePayload));
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      },
    });

    function RealtimeHarness(): null {
      useInkadeRealtimeSync(queryClient, { enabled: true });
      useInkadeDocument(pokedDocId);
      return null;
    }

    await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={sseClient} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <RealtimeHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => triggerPokeBox.count >= 1, { label: "triggerPoke called" });
    await waitForCondition(
      async () => (await readReplicaDocument(replicaStore, pokedDocId))?.title === "Pulled via sync.poke",
      { label: "replicaStore doc populated" },
    );
    await waitForCondition(
      () =>
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(pokedDocId))?.title ===
        "Pulled via sync.poke",
      { label: "queryClient doc hydrated" },
    );

    expect(triggerPokeBox.count).toBeGreaterThanOrEqual(1);
    const hydratedOutlineCheck = await readReplicaOutlineNodes(replicaStore, pokedDocId);
    expect(hydratedOutlineCheck).toEqual([]);
  });

  test("leader tab coalesces 5 entity.changed events within 50ms into one pull without coarse invalidations", async () => {
    const queryClient = createTrackedQueryClient();
    let invalidationCalls = 0;
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (...args: Parameters<QueryClient["invalidateQueries"]>) => {
      invalidationCalls += 1;
      return originalInvalidate(...args);
    };

    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const spaceId = asSpaceId("spc_burst_coalesce");
    const docId = asDocumentId("doc_burst_coalesce");
    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity("space", spaceId, makeTestSpace({ id: spaceId }), {
          spaceId,
          scopeRootType: "space",
          scopeRootId: spaceId,
          syncSeq: 1,
        }),
        makeStoredEntity(
          "document",
          docId,
          makeTestDocument({ id: docId, spaceId, title: "Burst Doc", version: 1 }),
          {
            spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
            version: 1,
            syncSeq: 2,
          },
        ),
      ],
      [],
      { syncEpoch: "epoch_burst", lastSeq: 2, bootstrapComplete: true, bootstrapPhase: "ready" },
    );
    let pullCalls = 0;
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createTestTransport({
        pull: (req) => {
          pullCalls += 1;
          const nextSeq = req.lastSyncSeq + 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_burst_1",
            syncEpoch: "epoch_burst",
            serverCurrentSeq: nextSeq,
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: nextSeq,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
    });
    enginesToStop.push(engine);
    await engine.start();

    expect(engine.getState().bootstrapComplete).toBe(true);
    expect(engine.getState().online).toBe(true);
    expect(engine.getState().isLeader).toBe(true);
    expect(engine.getState().phase).toBe("idle");
    expect(engine.getState().protocolMismatchBlocked).toBe(false);

    const baselinePullCalls = pullCalls;
    const triggerPokes = { count: 0 };
    const origTriggerPoke = engine.triggerPoke.bind(engine);
    engine.triggerPoke = (): void => {
      triggerPokes.count += 1;
      origTriggerPoke();
    };

    const events = Array.from({ length: 5 }, (_, index) => ({
      ...makeTestEventBase({ seq: 10 + index }),
      type: "entity.changed" as const,
      payload: {
        entity: "document" as const,
        action: "updated" as const,
        entityId: docId,
      },
    }));
    const ssePayload = events
      .map((event) => `event: entity.changed\ndata: ${JSON.stringify(event)}\n\n`)
      .join("");
    const sseClient = createSseClientForPayload(ssePayload);
    let receivedEvents = 0;
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };
    function RealtimeBurstHarness(): null {
      ctxRef.current = useOptionalSyncEngine();
      useInkadeRealtimeSync(queryClient, {
        enabled: true,
        onEvent: () => {
          receivedEvents += 1;
        },
      });
      return null;
    }

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={sseClient} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <RealtimeBurstHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    try {
      await waitForCondition(() => receivedEvents === 5, {
        label: "all five burst entity.changed events received",
      });
      // Event #1 arms pendingCatchupPull; events #2-#5 must still coalesce without coarse invalidations.
      const ctx = expectDefined(ctxRef.current, "realtime sync context");
      expect(ctx.realtimeFreshness?.getSnapshot().pendingCatchupPull).toBe(true);
      expect(isRealtimeReplicaFresh(ctx)).toBe(false);
      expect(invalidationCalls).toBe(0);

      await waitForCondition(() => triggerPokes.count >= 1, {
        label: "single debounced triggerPoke after burst",
      });
      await waitForCondition(() => pullCalls >= baselinePullCalls + 1, {
        label: "pull triggered by coalesced burst",
      });
      expect(triggerPokes.count).toBe(1);
      expect(pullCalls).toBe(baselinePullCalls + 1);
      expect(invalidationCalls).toBe(0);
    } finally {
      await mount.unmount();
    }
  });

  test("syncing leader phase coalesces 5 entity.changed events without coarse invalidations", async () => {
    const queryClient = createTrackedQueryClient();
    let invalidationCalls = 0;
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (...args: Parameters<QueryClient["invalidateQueries"]>) => {
      invalidationCalls += 1;
      return originalInvalidate(...args);
    };
    const { syncContext, pokes } = createFakeRealtimeSyncContext(
      createRealtimeEngineState({ phase: "syncing" }),
    );
    const events = Array.from({ length: 5 }, (_, index) => ({
      ...makeTestEventBase({ seq: 40 + index }),
      type: "entity.changed" as const,
      payload: {
        entity: "document" as const,
        action: "updated" as const,
        entityId: "doc_syncing_burst_1",
      },
    }));
    const sseClient = createSseClientForPayload(
      events.map((event) => `event: entity.changed\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    );
    let received = 0;
    function SyncingBurstHarness(): null {
      useInkadeRealtimeSync(queryClient, {
        enabled: true,
        onEvent: () => {
          received += 1;
        },
      });
      return null;
    }
    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={sseClient} queryClient={queryClient}>
          <SyncEngineContext.Provider value={syncContext}>
            <SyncingBurstHarness />
          </SyncEngineContext.Provider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    try {
      await waitForCondition(() => received === 5, {
        label: "all five syncing-phase burst events received",
      });
      expect(invalidationCalls).toBe(0);
      await waitForCondition(() => pokes.count >= 1, {
        label: "single debounced poke for syncing-phase burst",
      });
      expect(pokes.count).toBe(1);
      expect(invalidationCalls).toBe(0);
    } finally {
      await mount.unmount();
    }
  });

  test("degraded_quota phase keeps coarse query invalidation fallback", async () => {
    await expectRealtimeFallbackInvalidation(
      "degraded_quota",
      createRealtimeEngineState({ phase: "degraded_quota", quotaDegradedLevel: 3 }),
    );
  });

  test("Follower tab (isLeader === false) keeps coarse query invalidation fallback", async () => {
    await expectRealtimeFallbackInvalidation(
      "follower",
      createRealtimeEngineState({ isLeader: false }),
    );
  });

  test("bootstrapping phase keeps coarse query invalidation fallback", async () => {
    await expectRealtimeFallbackInvalidation(
      "bootstrapping",
      createRealtimeEngineState({ phase: "bootstrapping", bootstrapComplete: false }),
    );
  });

  test("paused_session_expired and revoked phases keep coarse query invalidation fallback", async () => {
    await expectRealtimeFallbackInvalidation(
      "paused_session_expired",
      createRealtimeEngineState({ phase: "paused_session_expired" }),
    );
    await expectRealtimeFallbackInvalidation(
      "revoked",
      createRealtimeEngineState({ phase: "revoked" }),
    );
  });

  test("offline and protocolMismatchBlocked states keep coarse query invalidation fallback", async () => {
    await expectRealtimeFallbackInvalidation(
      "offline",
      createRealtimeEngineState({ phase: "offline", online: false }),
    );
    await expectRealtimeFallbackInvalidation(
      "protocolMismatchBlocked",
      createRealtimeEngineState({ protocolMismatchBlocked: true }),
    );
  });

  test("SSE sync.gap invalidates coarse caches and triggers SyncEngine.triggerPoke()", async () => {
    const queryClient = createTrackedQueryClient();
    const invalidated: string[] = [];
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((options: { readonly queryKey: readonly unknown[] }) => {
      invalidated.push(JSON.stringify(options.queryKey));
      return originalInvalidate(options);
    }) as typeof queryClient.invalidateQueries;

    const gapFrame = {
      type: "sync.gap",
      workspaceId: "ws_default",
      fromSeq: 3,
      currentSeq: 11,
    };
    const ssePayload = `event: sync.gap\ndata: ${JSON.stringify(gapFrame)}\n\n`;

    applyInkadeEventToQueryCache(queryClient, gapFrame as unknown as InkadeEvent);
    expect(invalidated.some((key) => key.includes('"documents"'))).toBe(true);
    expect(invalidated.some((key) => key.includes('"workspace-summary"'))).toBe(true);
    invalidated.length = 0;

    const receivedFromSeq: number[] = [];
    let directSub: ReturnType<typeof startInkadeRealtimeSyncSubscription> | null = null;
    directSub = startInkadeRealtimeSyncSubscription({
      baseUrl: "http://127.0.0.1:3456",
      queryClient,
      fetch: () => Promise.resolve(new Response(ssePayload, { status: 200 })),
      setState: () => {},
      setReconnectAttempt: () => {},
      setLastEventSeq: () => {},
      setActiveTools: () => {},
      onSyncGap: (gap) => {
        receivedFromSeq.push(gap.fromSeq);
        directSub?.unsubscribe();
      },
    });
    await waitForCondition(() => receivedFromSeq.length === 1, { label: "onSyncGap fired" });
    expect(receivedFromSeq).toEqual([3]);
    directSub.unsubscribe();

    let pokeCount = 0;
    const fakeEngine = {
      triggerPoke: () => {
        pokeCount += 1;
      },
    } as unknown as SyncEngine;
    const syncContext: SyncEngineContextValue = {
      engine: fakeEngine,
      replicaStore: null,
      outboxStore: null,
      rebaseRegistry: createActiveEditorRebaseRegistry(),
      recheckProtocolCompatibility: () => Promise.resolve(null),
      confirmDiscardProtocolMismatchAndResetReplica: () => Promise.resolve(null),
      exportAllNamespaceEscapeBundles: () => Promise.resolve([]),
    };
    const sseClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "tok_gap_e2e",
      fetch: () => Promise.resolve(new Response(ssePayload, { status: 200 })),
    });

    function GapHarness(): null {
      useInkadeRealtimeSync(queryClient, { enabled: true });
      return null;
    }

    await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={sseClient} queryClient={queryClient}>
          <SyncEngineContext.Provider value={syncContext}>
            <GapHarness />
          </SyncEngineContext.Provider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await waitForCondition(() => pokeCount >= 1, { label: "sync.gap triggerPoke" });
    expect(pokeCount).toBeGreaterThanOrEqual(1);
  });
});

describe("useInkadeRealtimeSync lastEventId preservation", () => {
  afterEach(() => {
    teardownJsdom();
  });

  test("token rotation resubscribes with the last applied event id", async () => {
    const queryClient = new QueryClient();
    const seenLastEventIds: Array<string | null> = [];
    const receivedSeqs: number[] = [];
    const rotatedEvent = {
      ...makeTestEventBase({ seq: 7 }),
      type: "entity.changed" as const,
      payload: { entity: "document" as const, action: "updated" as const, entityId: "doc_1" },
    };
    const encoder = new TextEncoder();
    const fetchFn = (_input: string | URL | Request, init?: RequestInit) => {
      seenLastEventIds.push(new Headers(init?.headers).get("last-event-id"));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(`id: 7\ndata: ${JSON.stringify(rotatedEvent)}\n\n`),
          );
        },
      });
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
      );
    };

    function RealtimeResumeHarness({ token }: { readonly token: string }): null {
      useInkadeRealtimeSync(queryClient, {
        enabled: true,
        baseUrl: "http://127.0.0.1:3456",
        token,
        fetch: fetchFn,
        onEvent: (event) => receivedSeqs.push(event.seq),
      });
      return null;
    }

    const mount = await mountInDom(<RealtimeResumeHarness token="tok_embed_a" />);
    try {
      await waitForCondition(() => receivedSeqs.length === 1, { label: "initial realtime event" });
      expect(seenLastEventIds).toEqual([null]);

      await mount.rerender(<RealtimeResumeHarness token="tok_embed_b" />);
      await waitForCondition(() => seenLastEventIds.length === 2, {
        label: "realtime resubscription after token rotation",
      });
    } finally {
      queryClient.clear();
      await mount.unmount();
    }

    expect(seenLastEventIds).toEqual([null, "7"]);
  });
});

describe("Sync V3 prose.patch & D5 fail-closed guard", () => {
  afterEach(() => {
    teardownJsdom();
  });

  test("prose.patch carries baseVersion + baseContentSha256 + referencedAttachmentIds and preserves revision conflict semantics", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const docId = asDocumentId("doc_prose_neg_1");
    const spcId = asSpaceId("spc_1");
    const attId = asAttachmentId("att_prose_neg_1");
    const baselineMarkdown = "settled server body";
    const baselineSha = sha256Hex(baselineMarkdown);
    const baseDoc = makeTestDocument({
      id: docId,
      spaceId: spcId,
      title: "Prose Neg",
      contentMarkdown: baselineMarkdown,
      version: 4,
    });
    await replicaStore.applyEntriesMonotonic([
      {
        ...makeStoredEntity("document", docId, baseDoc, {
          spaceId: spcId,
          scopeRootType: "document",
          scopeRootId: docId,
          version: 4,
          syncSeq: 9,
        }),
        contentSha256: baselineSha,
      },
    ]);

    let conflictTriggered = false;
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: false,
      transport: createTestTransport({
        push: (req) => {
          const mut = expectDefined(req.mutations[0], "prose.patch mutation");
          conflictTriggered = true;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 12,
            results: [
              {
                mutationId: mut.mutationId,
                status: "conflict",
                entityType: "document",
                entityId: docId,
                conflict: {
                  reason: "version_conflict",
                  baseVersion: 4,
                  serverVersion: 5,
                  ancestorMarkdown: baselineMarkdown,
                  serverMarkdown: "remote v5",
                  localMarkdown: "local v4 edit",
                },
              },
            ],
            workspaceSchemaVersion: 1,
          });
        },
      }),
    });
    await engine.start();

    let saveMutation: ReturnType<typeof useLocalFirstSaveDocumentContent> | null = null;
    function ProseHarness(): null {
      saveMutation = useLocalFirstSaveDocumentContent();
      return null;
    }
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <ProseHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    try {
      const newMarkdown = `local v4 edit ![ref](/api/v1/attachments/${attId}/download)`;
      await act(async () => {
        await expectDefined(saveMutation, "saveMutation").mutateAsync({
          documentId: docId,
          contentMarkdown: newMarkdown,
          immediate: true,
          referencedAttachmentIds: [attId],
        });
      });

      const queued = await outboxStore.listMutations();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.op).toEqual({
        op: "prose.patch",
        documentId: docId,
        baseVersion: 4,
        baseContentSha256: baselineSha,
        contentMarkdown: newMarkdown,
        contentSha256: sha256Hex(newMarkdown),
        referencedAttachmentIds: [attId],
      });

      // Trigger push conflict -> conflict preserves baseVersion=4, serverVersion=5 without dead-letter drop
      engine.setOnline(true);
      await act(async () => {
        await engine.syncNow();
      });
      expect(conflictTriggered).toBe(true);
      const afterConflict = await outboxStore.listMutations();
      expect(afterConflict[0]?.status).toBe("conflict");
      expect(afterConflict[0]?.conflictDetail?.baseVersion).toBe(4);
      expect(afterConflict[0]?.conflictDetail?.serverVersion).toBe(5);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("D5 protocolMismatchBlocked exposes blocked state & recovery actions without turning local edits into dead letters", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const docId = asDocumentId("doc_d5_guard_sdk");
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: false,
      namespaceProtocolVersion: 2,
      uncommittedDrafts: [
        {
          documentId: docId,
          baseVersion: 1,
          protocolVersion: 2,
          incompatibleReason: "legacy_draft",
        },
      ],
      transport: createTestTransport(),
    });
    await engine.start();

    const mismatchBox: { current: ReturnType<typeof useSyncProtocolMismatch> | null } = {
      current: null,
    };
    const stateBox: { current: ReturnType<typeof useSyncEngineState> } = { current: null };

    function MismatchHarness(): null {
      mismatchBox.current = useSyncProtocolMismatch();
      stateBox.current = useSyncEngineState();
      return null;
    }

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <MismatchHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    try {
      expect(stateBox.current?.protocolMismatchBlocked).toBe(true);
      expect(stateBox.current?.droppedLegacyMutationsCount).toBe(0);
      expect(mismatchBox.current?.protocolMismatchBlocked).toBe(true);
      expect(mismatchBox.current?.blockedReason).toBe("legacy_uncommitted_drafts");
      expect(mismatchBox.current?.protocolMismatch?.blocked).toBe(true);
      expect(await outboxStore.listDeadLetters()).toEqual([]);

      const bundles = await expectDefined(mismatchBox.current, "mismatch").exportAllNamespaceEscapeBundles();
      expect(bundles.length).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await expectDefined(mismatchBox.current, "mismatch").confirmDiscardProtocolMismatchAndResetReplica({
          confirmDiscard: true,
        });
      });
      expect(stateBox.current?.protocolMismatchBlocked).toBe(false);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("local-first space upsert rejects self-parenting and descendant cycles with INVALID_PARENT_CYCLE before queuing", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: false,
      transport: createTestTransport(),
    });
    await engine.start();

    const spaceBox: { current: ReturnType<typeof useLocalFirstSpaceMutations> | null } = {
      current: null,
    };
    function SpaceHarness(): null {
      const m = useLocalFirstSpaceMutations();
      useEffect(() => {
        spaceBox.current = m;
      });
      return null;
    }

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <SpaceHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    try {
      await waitForCondition(() => spaceBox.current !== null);
      const spaces = expectDefined(spaceBox.current, "space mutations");
      const root = await spaces.upsert.mutateAsync({ input: { name: "Root", slug: "root" } });
      const child = await spaces.upsert.mutateAsync({
        input: { name: "Child", slug: "child", parentId: root.space.id },
      });

      let selfError: unknown = null;
      try {
        await spaces.upsert.mutateAsync({
          spaceId: root.space.id,
          input: { parentId: root.space.id },
        });
      } catch (err) {
        selfError = err;
      }
      expect((selfError as { code?: string })?.code).toBe("INVALID_PARENT_CYCLE");

      let cycleError: unknown = null;
      try {
        await spaces.upsert.mutateAsync({
          spaceId: root.space.id,
          input: { parentId: child.space.id },
        });
      } catch (err) {
        cycleError = err;
      }
      expect((cycleError as { code?: string })?.code).toBe("INVALID_PARENT_CYCLE");

      // Only the valid Root + Child creations should exist in the outbox.
      expect((await outboxStore.listMutations()).length).toBe(2);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("SyncEngineProvider isolates volatile syncState ticks from handle and online-selector consumers", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const docIso = asDocumentId("doc_render_isolation_1");
    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity(
          "document",
          docIso,
          makeTestDocument({ id: docIso, spaceId: asSpaceId("spc_1"), version: 1 }),
          {
            spaceId: asSpaceId("spc_1"),
            scopeRootType: "document",
            scopeRootId: docIso,
            version: 1,
            syncSeq: 1,
          },
        ),
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    let currentSeq = 1;
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createTestTransport({
        push: (req) => {
          currentSeq += 1;
          const mut = expectDefined(req.mutations[0], "pushed mutation");
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: currentSeq,
            results: [
              {
                mutationId: mut.mutationId,
                status: "applied",
                entityType: "document",
                entityId: docIso,
                newVersion: 2,
                syncSeq: currentSeq,
                entity: makeTestDocument({ id: docIso, spaceId: asSpaceId("spc_1"), version: 2 }),
              },
            ],
            workspaceSchemaVersion: 1,
          });
        },
        pull: (): Promise<SyncPullResponse> => {
          currentSeq += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_m3_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: currentSeq,
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: currentSeq,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
    });
    await engine.start();

    const renders = {
      handle: 0,
      onlineSelector: 0,
      stateIndicator: 0,
      mismatchIndicator: 0,
    };
    const observed = {
      online: true,
      lastSeq: 0,
      phases: [] as string[],
    };
    const selectOnline = (state: ReturnType<typeof useSyncEngineState>): boolean =>
      state?.online ?? true;

    function HandleConsumer(): null {
      renders.handle += 1;
      useOptionalSyncEngine();
      useSyncEngine();
      return null;
    }

    function OnlineSelectorConsumer(): null {
      renders.onlineSelector += 1;
      observed.online = useSyncEngineSelector(selectOnline);
      return null;
    }

    function StateIndicator(): null {
      renders.stateIndicator += 1;
      const st = useSyncEngineState();
      if (st) {
        observed.lastSeq = st.lastSeq;
        observed.phases.push(st.phase);
      }
      return null;
    }

    function MismatchIndicator(): null {
      renders.mismatchIndicator += 1;
      const mismatch = useSyncProtocolMismatch();
      expect(mismatch.protocolMismatchBlocked).toBe(false);
      return null;
    }

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: () => Promise.resolve(jsonResponse({}, 200)),
    });

    const outsideMismatchBox: {
      current: ReturnType<typeof useSyncProtocolMismatch> | null;
    } = { current: null };
    function OutsideMismatchProbe(): null {
      outsideMismatchBox.current = useSyncProtocolMismatch();
      expect(useSyncEngineSelector(selectOnline)).toBe(true);
      return null;
    }
    const outsideMount = await mountInDom(<OutsideMismatchProbe />);
    const outsideMismatch = expectDefined(outsideMismatchBox.current, "outsideMismatch");
    expect(outsideMismatch.protocolMismatchBlocked).toBe(false);
    expect(outsideMismatch.blockedReason).toBeNull();
    expect(outsideMismatch.protocolMismatch).toBeNull();
    expect(await outsideMismatch.recheckProtocolCompatibility()).toBeNull();
    expect(
      await outsideMismatch.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true }),
    ).toBeNull();
    expect(await outsideMismatch.exportAllNamespaceEscapeBundles()).toEqual([]);
    await outsideMount.unmount();

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <HandleConsumer />
            <OnlineSelectorConsumer />
            <StateIndicator />
            <MismatchIndicator />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    try {
      await act(async () => {
        await engine.syncNow();
      });
      await waitForCondition(() => engine.getState().lastSeq >= 1, { label: "initial sync cycle" });
      const baseHandle = renders.handle;
      const baseOnline = renders.onlineSelector;
      const baseIndicator = renders.stateIndicator;
      const baseMismatch = renders.mismatchIndicator;

      await act(async () => {
        await engine.enqueueMutation(createOutboxRecord("mut_render_isolation_1", docIso).op);
        await engine.syncNow();
      });
      await waitForCondition(() => engine.getState().lastSeq >= 3 && engine.getState().pendingCount === 0, {
        label: "second sync cycle completed",
      });

      // Volatile sync ticks must not re-render handle-only or unchanged online-selector consumers.
      expect(renders.handle - baseHandle).toBe(0);
      expect(renders.onlineSelector - baseOnline).toBe(0);
      expect(renders.stateIndicator).toBeGreaterThan(baseIndicator);
      expect(renders.mismatchIndicator).toBeGreaterThan(baseMismatch);
      expect(observed.lastSeq).toBeGreaterThanOrEqual(3);

      // Online transition MUST re-render the online-selector consumer while still keeping handle-only at 0.
      act(() => {
        engine.setOnline(false);
      });
      await waitForCondition(() => observed.online === false, { label: "online switched false" });
      expect(renders.onlineSelector).toBe(baseOnline + 1);
      expect(renders.handle - baseHandle).toBe(0);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("SyncEngineProvider scheduleHydration, 50ms delta coalescing, and zero-rerender isRealtimeReplicaFresh gating", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const docId = asDocumentId("doc_sched_fresh_1");
    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity(
          "document",
          docId,
          makeTestDocument({ id: docId, spaceId: asSpaceId("spc_1"), title: "Initial Doc", version: 1 }),
          {
            spaceId: asSpaceId("spc_1"),
            scopeRootType: "document",
            scopeRootId: docId,
            version: 1,
            syncSeq: 1,
          },
        ),
      ],
      [],
      { syncEpoch: "epoch_sched", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    let pullSeq = 1;
    let releasePull!: () => void;
    let nextPullGate: Promise<void> | null = null;
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createTestTransport({
        pull: async (): Promise<SyncPullResponse> => {
          if (nextPullGate) {
            await nextPullGate;
          }
          pullSeq += 1;
          return {
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_sched_1",
            syncEpoch: "epoch_sched",
            serverCurrentSeq: pullSeq,
            scopeHash: "scope_1",
            entries: [
              {
                entityType: "document",
                entityId: docId,
                op: "put",
                syncSeq: pullSeq,
                spaceId: asSpaceId("spc_1"),
                scopeRootType: "document",
                scopeRootId: docId,
                data: makeTestDocument({
                  id: docId,
                  spaceId: asSpaceId("spc_1"),
                  title: "Pulled via Catchup",
                  version: 2,
                }),
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: pullSeq,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          };
        },
      }),
    });
    await engine.start();

    const scheduledQueue: Array<() => void> = [];
    const scheduleHydration = (run: () => void): (() => void) => {
      scheduledQueue.push(run);
      return () => {
        const idx = scheduledQueue.indexOf(run);
        if (idx >= 0) scheduledQueue.splice(idx, 1);
      };
    };

    const inactiveTasksKey = inkadeQueryKeys.tasks({});
    queryClient.setQueryData(inactiveTasksKey, []);

    const handleRenders = { count: 0 };
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };

    function HandleProbe(): null {
      handleRenders.count += 1;
      ctxRef.current = useOptionalSyncEngine();
      return null;
    }

    function DocObserverProbe(): null {
      useInkadeDocument(docId);
      return null;
    }

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          queryClient={queryClient}
          scheduleHydration={scheduleHydration}
        >
          <HandleProbe />
          <DocObserverProbe />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    try {
      const ctx = expectDefined(ctxRef.current, "syncCtx");
      const baseRenders = handleRenders.count;

      // Initially false before realtimeConnected becomes true.
      expect(isRealtimeReplicaFresh(ctx)).toBe(false);
      expect(isRealtimeReplicaFresh(null)).toBe(false);
      expect(isRealtimeReplicaFresh({ ...ctx, replicaStore: null })).toBe(false);

      ctx.realtimeFreshness?.setRealtimeConnected(true);
      expect(isRealtimeReplicaFresh(ctx)).toBe(true);
      // External store signal causes zero SyncEngineProvider subtree re-renders.
      expect(handleRenders.count).toBe(baseRenders);

      // requestCatchupPull blocks freshness while pull & scheduled hydration remain pending.
      nextPullGate = new Promise<void>((resolve) => {
        releasePull = resolve;
      });
      ctx.realtimeFreshness?.requestCatchupPull();
      expect(isRealtimeReplicaFresh(ctx)).toBe(false);

      releasePull();
      nextPullGate = null;

      await waitForCondition(() => scheduledQueue.length > 0, {
        label: "scheduleHydration received coalesced delta callback",
      });
      // Still false until scheduledHydration executes and finishes!
      expect(isRealtimeReplicaFresh(ctx)).toBe(false);
      const runScheduled = scheduledQueue.shift()!;
      act(() => {
        runScheduled();
      });

      await waitForCondition(
        () =>
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title ===
          "Pulled via Catchup",
        { label: "active doc hydrated through scheduleHydration" },
      );
      await waitForCondition(() => isRealtimeReplicaFresh(ctx) === true, {
        label: "isRealtimeReplicaFresh restored after catchup & hydration",
      });
      expect(handleRenders.count).toBe(baseRenders);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("bootstrapFinished without replica changes or deferred invalidations does not schedule an empty delta hydration", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(TEST_NAMESPACE);
    const outboxStore = new MemoryOutboxStore(TEST_NAMESPACE);
    const engine = new SyncEngine({
      namespace: TEST_NAMESPACE,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createTestTransport({
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_empty_bootstrap",
            syncEpoch: "epoch_empty_boot",
            serverCurrentSeq: 0,
            scopeHash: "scope_empty",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
      }),
    });
    await engine.start();

    let scheduleHydrationCalls = 0;
    const scheduleHydration = (run: () => void): (() => void) => {
      scheduleHydrationCalls += 1;
      run();
      return () => undefined;
    };

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          replicaStore={replicaStore}
          outboxStore={outboxStore}
          queryClient={queryClient}
          scheduleHydration={scheduleHydration}
        >
          <div />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    try {
      expect(engine.getState().bootstrapComplete).toBe(false);
      await act(async () => {
        await engine.syncNow();
      });
      await waitForCondition(() => engine.getState().bootstrapComplete === true, {
        label: "empty bootstrap finished",
      });
      await flushAct(70);
      expect(scheduleHydrationCalls).toBe(0);
    } finally {
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("real SyncEngine rollback propagates replaceKeys through SyncEngineProvider without manual delta injection", async () => {
    const queryClient = createTrackedQueryClient();
    const replicaStore = new MemoryReplicaStore(`${TEST_NAMESPACE}_rb_provider`);
    const outboxStore = new MemoryOutboxStore(`${TEST_NAMESPACE}_rb_provider`);
    const spcInbox = asSpaceId("spc_provider_inbox");
    const docA = asDocumentId("doc_provider_rb_a");
    const docGhost = asDocumentId("doc_provider_rb_ghost");
    const inboxSpace: Space = makeTestSpace({ id: spcInbox, slug: "inbox", name: "Inbox" });
    const confirmedDoc = makeTestDocument({
      id: docA,
      workspaceId: TEST_WORKSPACE_ID,
      spaceId: spcInbox,
      title: "Confirmed Server Title",
      version: 1,
      updatedAt: FIXED_TEST_ISO,
    });
    const ghostDoc = makeTestDocument({
      id: docGhost,
      workspaceId: TEST_WORKSPACE_ID,
      spaceId: spcInbox,
      title: "Ghost Optimistic Clip",
      kind: "clip",
      version: 1,
      updatedAt: "2026-12-15T10:05:00.000Z",
    });
    const badOptDoc: DocumentRecord = {
      ...confirmedDoc,
      title: "Rejected Optimistic Title",
      updatedAt: "2026-12-15T10:05:00.000Z",
    };

    await replicaStore.applyEntriesMonotonic(
      [
        makeStoredEntity("space", spcInbox, inboxSpace, {
          spaceId: spcInbox,
          scopeRootType: "space",
          scopeRootId: spcInbox,
          syncSeq: 1,
        }),
        makeStoredEntity("document", docA, confirmedDoc, {
          spaceId: spcInbox,
          scopeRootType: "document",
          scopeRootId: docA,
          version: 1,
          syncSeq: 2,
        }),
      ],
      [],
      {
        syncEpoch: "epoch_1",
        lastSeq: 2,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        lastChecksumAt: Date.now(),
      },
    );

    const engine = new SyncEngine({
      namespace: `${TEST_NAMESPACE}_rb_provider`,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 60 * 60 * 1000,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createTestTransport({
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 3,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "rejected" as const,
              errorCode: "FORBIDDEN",
              errorMessage: "denied",
              retryable: false,
            })),
            workspaceSchemaVersion: 1,
          }),
        checksums: () => {
          const docB = computeSyncEntityChecksum(docA, 2);
          const spcB = computeSyncEntityChecksum(spcInbox, 1);
          return Promise.resolve({
            syncEpoch: "epoch_1",
            serverCurrentSeq: 3,
            stale: true,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: docB.bucket, count: 1, hashHiSum: docB.hashHi, hashLoSum: docB.hashLo },
            ],
          });
        },
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_m3_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: 3,
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 3,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
      }),
    });
    await engine.start();

    const feedKey = inkadeQueryKeys.inboxFeed({ includeRead: false });
    const seedFeed = {
      items: [
        {
          kind: "triage" as const,
          id: `triage:${docA}`,
          documentId: docA,
          spaceId: spcInbox,
          documentKind: "article" as const,
          title: badOptDoc.title,
          updatedAt: badOptDoc.updatedAt,
          isRead: false,
          document: badOptDoc,
        },
        {
          kind: "triage" as const,
          id: `triage:${docGhost}`,
          documentId: docGhost,
          spaceId: spcInbox,
          documentKind: "clip" as const,
          title: ghostDoc.title,
          updatedAt: ghostDoc.updatedAt,
          isRead: false,
          document: ghostDoc,
        },
      ],
      nextCursor: null,
      counts: { total: 2, unread: 2, triage: 2, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
    });
    const { QueryObserver } = await import("@tanstack/react-query");
    queryClient.setQueryData(inkadeQueryKeys.document(docA), badOptDoc);
    queryClient.setQueryData(inkadeQueryKeys.documents({}), [badOptDoc, ghostDoc]);
    queryClient.setQueryData(feedKey, seedFeed);
    const activeObservers = [
      new QueryObserver(queryClient, {
        queryKey: inkadeQueryKeys.document(docA),
        queryFn: () => new Promise(() => undefined),
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: inkadeQueryKeys.documents({}),
        queryFn: () => new Promise(() => undefined),
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: feedKey,
        queryFn: () => new Promise(() => undefined),
        staleTime: Infinity,
      }),
    ];
    const unsubObservers = activeObservers.map((obs) => obs.subscribe(() => undefined));

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={queryClient}
          >
            <div />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    try {
      await act(async () => {
        await engine.enqueueMutationWithProjection({
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: docA,
            expectedVersion: 1,
            patch: { title: badOptDoc.title },
          },
          projection: {
            puts: [
              {
                ...makeStoredEntity("document", docA, badOptDoc, {
                  spaceId: spcInbox,
                  scopeRootType: "document",
                  scopeRootId: docA,
                  version: 1,
                  syncSeq: 0,
                }),
                updatedAt: badOptDoc.updatedAt,
              },
            ],
          },
        });
        await engine.enqueueMutationWithProjection({
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docGhost,
            payload: { spaceId: spcInbox, kind: "clip", title: ghostDoc.title, contentMarkdown: "" },
          },
          projection: {
            puts: [
              {
                ...makeStoredEntity("document", docGhost, ghostDoc, {
                  spaceId: spcInbox,
                  scopeRootType: "document",
                  scopeRootId: docGhost,
                  version: 1,
                  syncSeq: 0,
                }),
                updatedAt: ghostDoc.updatedAt,
              },
            ],
          },
        });
      });

      await act(async () => {
        await engine.syncNow();
      });

      await waitForCondition(
        () =>
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docA))?.title ===
          "Confirmed Server Title",
        { label: "equal-version document replaced via real SyncEngineProvider rollback delta" },
      );

      const docsAfter = queryClient.getQueryData<readonly DocumentRecord[]>(inkadeQueryKeys.documents({}));
      expect(docsAfter?.map((d) => `${d.id}:${d.title}`)).toEqual([`${docA}:Confirmed Server Title`]);
      const feedAfter = queryClient.getQueryData<typeof seedFeed>(feedKey);
      expect(feedAfter?.items.map((it) => `${it.documentId}:${it.title}`)).toEqual([
        `${docA}:Confirmed Server Title`,
      ]);
    } finally {
      for (const unsub of unsubObservers) unsub();
      queryClient.clear();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("F5: useSyncEngineState re-renders when expectedWorkspaceSchemaVersion or actualWorkspaceSchemaVersion changes", async () => {
    const replica = new MemoryReplicaStore("ns_f5_eq");
    const outbox = new MemoryOutboxStore("ns_f5_eq");
    const engine = new SyncEngine({
      namespace: "ns_f5_eq",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createTestTransport(),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
    });
    const listeners = new Set<(state: SyncEngineState) => void>();
    let currentState: SyncEngineState = {
      ...engine.getState(),
      protocolMismatchBlocked: true,
      blockedReason: "workspace_schema_regression",
      protocolMismatch: {
        blocked: true,
        expectedProtocolVersion: null,
        expectedWorkspaceSchemaVersion: 2,
        actualWorkspaceSchemaVersion: 1,
        primaryReason: "workspace_schema_regression",
        totalIncompatibleMutations: 0,
        totalIncompatibleConflicts: 0,
        totalUncommittedDrafts: 0,
        totalPendingBlobs: 0,
        namespaces: [],
        recoveryActions: [],
        needsDisposableReplicaReset: false,
      },
    };
    const getStateSpy = spyOn(engine, "getState").mockImplementation(() => currentState);
    const subSpy = spyOn(engine, "subscribe").mockImplementation((fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    });
    const emit = (next: SyncEngineState): void => {
      currentState = next;
      for (const fn of [...listeners]) fn(next);
    };

    const observed: Array<string> = [];
    function Probe(): React.ReactElement | null {
      const state = useSyncEngineState();
      observed.push(
        `${state?.protocolMismatch?.expectedWorkspaceSchemaVersion}:${state?.protocolMismatch?.actualWorkspaceSchemaVersion}`,
      );
      return null;
    }

    const mount = await mountInDom(
      <SyncEngineProvider engine={engine} outboxStore={outbox} replicaStore={replica}>
        <Probe />
      </SyncEngineProvider>,
    );
    try {
      expect(observed[observed.length - 1]).toBe("2:1");
      act(() => {
        emit({
          ...currentState,
          protocolMismatch: {
            ...currentState.protocolMismatch!,
            expectedWorkspaceSchemaVersion: 3,
          },
        });
      });
      await flushAct();
      expect(observed[observed.length - 1]).toBe("3:1");

      act(() => {
        emit({
          ...currentState,
          protocolMismatch: {
            ...currentState.protocolMismatch!,
            actualWorkspaceSchemaVersion: 2,
          },
        });
      });
      await flushAct();
      expect(observed[observed.length - 1]).toBe("3:2");
    } finally {
      getStateSpy.mockRestore();
      subSpy.mockRestore();
      await mount.unmount();
      await engine.stop();
    }
  });

  test("phase=revoked removes data queries while preserving bootstrap, whoami, and session-boot for revalidation", async () => {
    const queryClient = createTrackedQueryClient();
    const replica = new MemoryReplicaStore("ns_revoke_preserve_boot");
    const outbox = new MemoryOutboxStore("ns_revoke_preserve_boot");
    const engine = new SyncEngine({
      namespace: "ns_revoke_preserve_boot",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createTestTransport(),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
    });
    const listeners = new Set<(state: SyncEngineState) => void>();
    let currentState: SyncEngineState = {
      ...engine.getState(),
      online: true,
      phase: "idle",
      bootstrapComplete: true,
    };
    const getStateSpy = spyOn(engine, "getState").mockImplementation(() => currentState);
    const subSpy = spyOn(engine, "subscribe").mockImplementation((fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    });
    const emit = (next: SyncEngineState): void => {
      currentState = next;
      for (const fn of [...listeners]) fn(next);
    };

    queryClient.setQueryData(inkadeQueryKeys.bootstrap(), { initialized: true });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), { workspaceId: "ws_1" });
    queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), {
      authenticated: true,
      authStatus: "authenticated",
    });
    queryClient.setQueryData(inkadeQueryKeys.documentsPrefix(), [{ id: "doc_secret" }]);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [{ id: "spc_secret" }]);
    queryClient.setQueryData(["unrelated", "cached"], { secret: true });

    const invalidatedCalls: Array<{ readonly key: string; readonly cancelRefetch?: boolean | undefined }> = [];
    const invalidateSpy = spyOn(queryClient, "invalidateQueries").mockImplementation(
      (filters, options) => {
        if (filters?.queryKey) {
          invalidatedCalls.push({
            key: JSON.stringify(filters.queryKey),
            cancelRefetch: options?.cancelRefetch,
          });
        }
        return Promise.resolve();
      },
    );

    const mount = await mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider
          engine={engine}
          outboxStore={outbox}
          queryClient={queryClient}
          replicaStore={replica}
        >
          <div />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    try {
      act(() => {
        emit({ ...currentState, phase: "revoked" });
      });
      await flushAct();

      expect(queryClient.getQueryData(inkadeQueryKeys.bootstrap())).toEqual({ initialized: true });
      expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toEqual({ workspaceId: "ws_1" });
      expect(queryClient.getQueryData(inkadeQueryKeys.sessionBoot())).toEqual({
        authenticated: true,
        authStatus: "authenticated",
      });
      expect(queryClient.getQueryData(inkadeQueryKeys.documentsPrefix())).toBeUndefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.spaces(false))).toBeUndefined();
      expect(queryClient.getQueryData(["unrelated", "cached"])).toBeUndefined();
      expect(invalidatedCalls).toContainEqual({
        key: JSON.stringify(inkadeQueryKeys.whoami()),
        cancelRefetch: undefined,
      });
      expect(invalidatedCalls).toContainEqual({
        key: JSON.stringify(inkadeQueryKeys.sessionBoot()),
        cancelRefetch: false,
      });
    } finally {
      invalidateSpy.mockRestore();
      getStateSpy.mockRestore();
      subSpy.mockRestore();
      await mount.unmount();
      await engine.stop();
    }
  });
});
