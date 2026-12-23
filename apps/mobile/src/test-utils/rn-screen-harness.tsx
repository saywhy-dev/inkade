import { asSpaceId, type DocumentId, type SpaceId, type TaskRecord, type WorkspaceId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, type InkadeLocale } from "@inkade/i18n";
import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type DeadLetterRecord,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import {
  disposeMobileSyncSession,
  getActiveMobileSyncStores,
  mobileQueryClient,
} from "../api/mobile-sync-runtime.ts";
import { resetSharedMobileHttpTransport } from "../api/mobile-client-factory.ts";
import {
  createMobileConnectedAdapter,
  MobileWorkspaceDataAdapterContext,
} from "../providers/workspace-data-adapter-context.ts";
import { setActiveLibraryView } from "../shell/tab-fab-visibility.ts";
import { removeKvKeysByPrefix, writeKvString } from "../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createRoot,
  createScreenQueryHelpers,
  flushMicrotasks,
  installMobileJsdomSession,
} from "./rn-dom-queries.ts";
import {
  applySyncOpToSeedState,
  createMobileSeedState,
  createMockInkadeFetch,
  type MobileScreenSeedData,
  type MutableMobileSeedState,
  type RecordedMockRequest,
} from "./rn-mock-client.ts";
import {
  ensureRnModuleMocks,
  getRouterCalls,
  resetMockSqliteDbs,
  resetRnMocks,
  setMockCanGoBack,
  setMockModalDelayedExit,
  setMockReduceMotion,
  setMockRouteParams,
  setMockSafeAreaInsets,
  setMockWindowMetrics,
  type MockSafeAreaInsets,
  type MockWindowMetrics,
  type RouterCall,
} from "./rn-module-mocks.ts";
import { setMockRouteLocation } from "./rn-mock-host-env.ts";

export interface SeedSqliteDocInput {
  readonly id: DocumentId;
  readonly spaceId?: SpaceId | undefined;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly kind?: "article" | "outline" | "clip" | undefined;
}

export interface RenderMobileScreenOptions {
  readonly seedData?: MobileScreenSeedData | undefined;
  readonly routeParams?: Readonly<Record<string, string | string[] | undefined>> | undefined;
  readonly routeLocation?: { readonly pathname: string; readonly segmentList: readonly string[] } | undefined;
  readonly surfacePreference?: "system" | "light" | "dark" | undefined;
  readonly connected?: boolean | undefined;
  readonly isOnline?: boolean | undefined;
  readonly locale?: InkadeLocale | undefined;
  readonly activeWorkspaceId?: WorkspaceId | null | undefined;
  readonly seedSqliteDocs?: readonly SeedSqliteDocInput[] | undefined;
  readonly seedReplicaTasks?: readonly TaskRecord[] | undefined;
  readonly seedDeadLetters?: readonly DeadLetterRecord[] | undefined;
  readonly seedOutboxRecords?: readonly OutboxMutationRecord[] | undefined;
  readonly delayedModalExit?: boolean | { readonly enabled: boolean; readonly delayMs?: number | undefined } | undefined;
  readonly reduceMotion?: boolean | undefined;
  readonly safeAreaInsets?: MockSafeAreaInsets | undefined;
  readonly windowMetrics?: Partial<MockWindowMetrics> | undefined;
  readonly canGoBack?: boolean | undefined;
}

export interface RenderedMobileScreen {
  readonly container: HTMLElement;
  readonly document: Document;
  readonly queryClient: QueryClient;
  readonly seedState: MutableMobileSeedState;
  readonly outboxStore: MemoryOutboxStore;
  readonly replicaStore: MemoryReplicaStore;
  readonly requests: readonly RecordedMockRequest[];
  readonly routerCalls: readonly RouterCall[];
  getByTestId(testId: string): HTMLElement;
  queryByTestId(testId: string): HTMLElement | null;
  getAllByTestId(testId: string): readonly HTMLElement[];
  getByText(matcher: string | RegExp): HTMLElement;
  queryByText(matcher: string | RegExp): HTMLElement | null;
  getAllByText(matcher: string | RegExp): readonly HTMLElement[];
  getByPlaceholder(matcher: string | RegExp): HTMLInputElement | HTMLTextAreaElement;
  getByAriaLabel(matcher: string | RegExp): HTMLElement;
  press(element: Element): Promise<void>;
  longPress(element: Element): Promise<void>;
  changeText(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void>;
  toggleSwitch(element: HTMLInputElement): Promise<void>;
  waitFor<T>(predicate: () => T | Promise<T>, timeoutMs?: number): Promise<NonNullable<T>>;
  unmount(): Promise<void>;
}

async function seedSqliteForTest(
  seedState: MutableMobileSeedState,
  docs: readonly SeedSqliteDocInput[] | undefined,
  deadLetters: readonly DeadLetterRecord[] | undefined,
): Promise<void> {
  if ((!docs || docs.length === 0) && (!deadLetters || deadLetters.length === 0)) return;
  const stores = await getActiveMobileSyncStores();
  const nowIso = "2026-12-08T09:00:00.000Z";
  if (docs && docs.length > 0) {
    await stores.replicaStore.applyEntriesMonotonic(
      docs.map((item, idx) => ({
        key: `document:${item.id}`,
        entityType: "document" as const,
        entityId: item.id,
        spaceId: item.spaceId ?? asSpaceId("spc_research"),
        scopeRootType: "document" as const,
        scopeRootId: item.id,
        syncSeq: idx + 1,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: item.id,
          workspaceId: seedState.whoami.workspaceId,
          spaceId: item.spaceId ?? asSpaceId("spc_research"),
          kind: item.kind ?? "article",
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
          title: item.title,
          slug: item.id,
          dailyDate: null,
          contentMarkdown: item.contentMarkdown,
          contentText: item.contentMarkdown,
          excerpt: item.contentMarkdown.slice(0, 160),
          tags: [],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      })),
    );
  }
  if (deadLetters && deadLetters.length > 0) {
    for (const dl of deadLetters) {
      await stores.outboxStore.putDeadLetter(dl);
    }
    useAppStore.getState().setDeadLetterMutationCount(deadLetters.length);
  }
}

async function seedReplicaTasksForTest(
  replicaStore: MemoryReplicaStore,
  tasks: readonly TaskRecord[] | undefined,
): Promise<void> {
  if (!tasks || tasks.length === 0) return;
  await replicaStore.applyEntriesMonotonic(
    tasks.map((task, idx) => ({
      key: `task:${task.id}`,
      entityType: "task" as const,
      entityId: task.id,
      spaceId: task.spaceId,
      scopeRootType: "task" as const,
      scopeRootId: task.id,
      syncSeq: idx + 1,
      version: task.version,
      updatedAt: task.updatedAt,
      data: task,
    })),
  );
}

function configureAppStoreForTest(
  seedState: MutableMobileSeedState,
  options: RenderMobileScreenOptions,
): void {
  const store = useAppStore.getState();
  store.clearConnection();
  useAppStore.setState({ toasts: [], activeModalIds: [] });
  store.setIsOnline(options.isOnline ?? true);
  store.setHapticsEnabled(true);
  if (options.connected !== false) {
    store.setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_mobile_test",
      whoami: seedState.whoami,
    });
    if (options.activeWorkspaceId !== undefined) {
      store.setActiveWorkspaceId(options.activeWorkspaceId);
    }
  } else {
    store.setConnectionUnconfigured();
  }
}

async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  timeoutMs = 3_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const val = await predicate();
      if (val !== null && val !== undefined && val !== false) {
        return val;
      }
    } catch (err) {
      lastErr = err;
    }
    await flushMicrotasks();
  }
  if (lastErr instanceof Error) throw lastErr;
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

export async function renderMobileScreen(
  element: React.ReactElement,
  options: RenderMobileScreenOptions = {},
): Promise<RenderedMobileScreen> {
  const { ThemeProviderComponent } = await ensureRnModuleMocks();
  const { ToastHost } = await import("../components/ToastHost.tsx");
  resetRnMocks();
  resetMockSqliteDbs();
  setActiveLibraryView("documents");
  removeKvKeysByPrefix("inkade:");
  if (options.surfacePreference) {
    writeKvString(MOBILE_KV_KEYS.surface, options.surfacePreference);
  }
  await disposeMobileSyncSession();
  resetSharedMobileHttpTransport();
  mobileQueryClient.clear();

  const origFetch = globalThis.fetch;
  const prevConnection = useAppStore.getState().connection;
  const domSession = installMobileJsdomSession();
  try {
    initInkadeI18n(options.locale ?? "en-US");
    if (options.routeParams) setMockRouteParams(options.routeParams);
    if (options.routeLocation) setMockRouteLocation(options.routeLocation);
    if (typeof options.canGoBack === "boolean") setMockCanGoBack(options.canGoBack);
    if (options.safeAreaInsets) setMockSafeAreaInsets(options.safeAreaInsets);
    if (options.windowMetrics) setMockWindowMetrics(options.windowMetrics);
    if (typeof options.reduceMotion === "boolean") setMockReduceMotion(options.reduceMotion);
    if (options.delayedModalExit !== undefined) setMockModalDelayedExit(options.delayedModalExit);

    const seedState = createMobileSeedState(options.seedData);
    const mockFetch = createMockInkadeFetch(seedState);
    globalThis.fetch = mockFetch as typeof globalThis.fetch;

    configureAppStoreForTest(seedState, options);
    await seedSqliteForTest(seedState, options.seedSqliteDocs, options.seedDeadLetters);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    const mockClient = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      preferJsonAttachmentUpload: true,
      fetch: mockFetch,
    });
    const replicaStore = new MemoryReplicaStore("ns_mobile_screen_test");
    await seedReplicaTasksForTest(replicaStore, options.seedReplicaTasks);
    const outboxStore = new MemoryOutboxStore("ns_mobile_screen_test");
    for (const record of options.seedOutboxRecords ?? []) {
      await outboxStore.enqueue(record);
    }
    const engine = new SyncEngine({
      namespace: "ns_mobile_screen_test",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(mockClient),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: options.isOnline ?? true,
      fallbackPullIntervalMs: 0,
    });
    const origEnqueueMutation = engine.enqueueMutation.bind(engine);
    engine.enqueueMutation = async (op, options) => {
      applySyncOpToSeedState(seedState, op);
      return origEnqueueMutation(op, options);
    };
    const origEnqueueMutationWithProjection = engine.enqueueMutationWithProjection.bind(engine);
    engine.enqueueMutationWithProjection = async (input) => {
      applySyncOpToSeedState(seedState, input.op);
      return origEnqueueMutationWithProjection(input);
    };

    const enqueueGroup = engine.enqueueMutationGroupWithProjection.bind(engine);
    engine.enqueueMutationGroupWithProjection = async (input) => {
      const result = await enqueueGroup(input);
      if (input.atomicity === "outline_sequence") {
        for (const record of result.records) applySyncOpToSeedState(seedState, record.op);
      }
      return result;
    };

    const workspaceDataAdapter =
      options.connected === false
        ? null
        : createMobileConnectedAdapter({
            client: mockClient,
            engine,
            replicaStore,
            workspaceId: seedState.whoami.workspaceId,
          });

    const contentWithToast = (
      <>
        {element}
        <ToastHost />
      </>
    );

    const root = createRoot(domSession.container);
    act(() => {
      root.render(
        <InkadeI18nProvider>
          <ThemeProviderComponent>
            <QueryClientProvider client={queryClient}>
              <InkadeSdkProvider client={mockClient} queryClient={queryClient}>
                <SyncEngineProvider
                  engine={engine}
                  outboxStore={outboxStore}
                  replicaStore={replicaStore}
                  queryClient={queryClient}
                >
                  {workspaceDataAdapter ? (
                    <MobileWorkspaceDataAdapterContext.Provider value={workspaceDataAdapter}>
                      {contentWithToast}
                    </MobileWorkspaceDataAdapterContext.Provider>
                  ) : (
                    contentWithToast
                  )}
                </SyncEngineProvider>
              </InkadeSdkProvider>
            </QueryClientProvider>
          </ThemeProviderComponent>
        </InkadeI18nProvider>,
      );
    });
    await flushMicrotasks();

    const helpers = createScreenQueryHelpers(domSession.container, domSession.win);
    let unmounted = false;

    return {
      container: domSession.container,
      document: domSession.win.document,
      queryClient,
      seedState,
      outboxStore,
      replicaStore,
      requests: seedState.requests,
      get routerCalls() {
        return getRouterCalls();
      },
      ...helpers,
      waitFor: waitForCondition,
      async unmount(): Promise<void> {
        if (unmounted) return;
        unmounted = true;
        act(() => root.unmount());
        await flushMicrotasks();
        await engine.stop().catch((err) => {
          console.warn("[rn-screen-harness] sync engine stop warning", err);
        });
        queryClient.clear();
        await disposeMobileSyncSession();
        resetSharedMobileHttpTransport();
        setActiveLibraryView("documents");
        useAppStore.getState().clearConnection();
        useAppStore.setState({ connection: prevConnection, toasts: [], activeModalIds: [] });
        globalThis.fetch = origFetch;
        initInkadeI18n("zh-CN");
        domSession.restore();
      },
    };
  } catch (err) {
    globalThis.fetch = origFetch;
    initInkadeI18n("zh-CN");
    domSession.restore();
    throw err;
  }
}
