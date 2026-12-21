import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { MemoryOutboxStore, MemoryReplicaStore, type LocalOutboxStore } from "@inkade/sync-engine";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactElement } from "react";
import {
  resetInkadeClient,
  signOutSession,
  TOKEN_STORAGE_KEY,
} from "../../lib/api.ts";
import {
  CONTINUE_LAST_OUTLINE_STORAGE_PREFIX,
  readContinueLastOutline,
  resolveContinueLastOutlineIdentity,
  writeContinueLastOutline,
} from "../../lib/continue-last-storage.ts";
import { inspectLocalDraftRisk } from "../../lib/user-scoped-storage.ts";
import { listSessionExitAudit } from "../../lib/sync-runtime/session-exit-audit.ts";
import { purgeActiveWebSyncSessions } from "../../lib/sync-runtime/session-registry.ts";
import {
  authorizeForcedSessionWipe,
  beginSessionExitGuard,
  exportSessionExitBackup,
  SessionExitExportError,
  syncBeforeSessionExit,
} from "../../lib/sync-runtime/session-exit-guard.ts";
import * as fflate from "fflate";
import * as syncEngine from "@inkade/sync-engine";
import {
  createWebSyncRuntime,
  type WebSyncRuntime,
} from "../../lib/sync-runtime.ts";
import { AccountSettings } from "../../pages/settings/AccountSettings.tsx";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { resetSessionExitGuardState } from "./session-exit-store.ts";
import { SessionExitGuardHost } from "./SessionExitGuardHost.tsx";
import { WorkspaceSidebar } from "../../components/WorkspaceSidebar.tsx";

const WORKSPACE_ID = asWorkspaceId("ws_guard");
const PRINCIPAL_ID = "user:usr_alice";
const SERVER_INSTANCE_ID = "srv_guard";
const DOC_ID = asDocumentId("doc_offline_outline_guard");

interface StoreBucket {
  replicaStore: MemoryReplicaStore;
  outboxStore: MemoryOutboxStore;
}

/**
 * Deterministic per-namespace store bucket so a "restart" (dispose + new runtime) reads the very
 * same local stores a previous page session left behind, just like persisted browser storage.
 */
function createStoreRegistry(): {
  readonly factory: (ns: string) => StoreBucket;
  readonly bucketFor: (ns: string) => StoreBucket;
  readonly namespace: () => string;
} {
  const buckets = new Map<string, StoreBucket>();
  const factory = (ns: string): StoreBucket => {
    const existing = buckets.get(ns);
    if (existing) return existing;
    const created: StoreBucket = {
      replicaStore: new MemoryReplicaStore(ns),
      outboxStore: new MemoryOutboxStore(ns),
    };
    buckets.set(ns, created);
    return created;
  };
  return {
    factory,
    bucketFor: (ns: string) => {
      const bucket = buckets.get(ns);
      if (!bucket) throw new Error(`missing store bucket for namespace ${ns}`);
      return bucket;
    },
    namespace: () => {
      const first = [...buckets.keys()][0];
      if (!first) throw new Error("no sync namespace has been created");
      return first;
    },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function createRouterFor(ui: ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui, notFoundComponent: () => null });
  const paths = ["/daily", "/inbox", "/tasks", "/library", "/graph", "/search", "/settings/integrations", "/trash", "/settings"];
  const children = paths.map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  const docRoute = createRoute({ getParentRoute: () => rootRoute, path: "/docs/$docId", component: () => null });
  const spaceRoute = createRoute({ getParentRoute: () => rootRoute, path: "/spaces/$spaceId", component: () => null });
  const settingsSectionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings/$section", component: () => null });
  return createRouter({
    routeTree: rootRoute.addChildren([...children, docRoute, spaceRoute, settingsSectionRoute]),
    history: createMemoryHistory({ initialEntries: ["/daily"] }),
  });
}

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function countContinueLastKeys(storage: Storage): number {
  let count = 0;
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(CONTINUE_LAST_OUTLINE_STORAGE_PREFIX)) count += 1;
  }
  return count;
}

function seedContinueLastOutlineRecord(): void {
  const identity = resolveContinueLastOutlineIdentity({
    origin: "http://localhost:3456",
    userId: "usr_guard",
    workspaceId: WORKSPACE_ID,
  });
  if (!identity) throw new Error("missing continue-last identity");
  writeContinueLastOutline(identity, {
    docId: asDocumentId("doc_guard_continue"),
    nodeId: asOutlineNodeId("nod_guard_continue"),
    updatedAt: "2026-12-04T08:00:00.000Z",
  });
}

function signOutCalls(fetchCalls: readonly string[]): number {
  return fetchCalls.filter((url) => /\/api\/v1\/(?:auth\/)?sign-out|\/sign-out$/.test(url)).length;
}

function seedRuntime(
  client: InkadeClient,
  stores: ReturnType<typeof createStoreRegistry>,
  initialOnline = false,
): WebSyncRuntime {
  return createWebSyncRuntime({
    client,
    embed: false,
    workspaceId: WORKSPACE_ID,
    principalId: PRINCIPAL_ID,
    serverInstanceId: SERVER_INSTANCE_ID,
    initialOnline,
    webLocks: null,
    storeFactory: stores.factory,
  });
}

async function seedPendingOutline(runtime: WebSyncRuntime, marker: string): Promise<void> {
  runtime.engine.enqueueDraftContent({
    documentId: DOC_ID,
    baseVersion: 1,
    contentMarkdown: `# Offline outline\n\n${marker} must never be dropped by an active sign-out.`,
  });
  await runtime.engine.flushLocalDraftsNow();
}

async function seedDeadLetter(outboxStore: LocalOutboxStore): Promise<void> {
  await outboxStore.putDeadLetter({
    mutationId: "mut_dead_1",
    clientId: "cli_guard",
    clientSeq: 7,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: DOC_ID,
      baseVersion: 1,
      baseContentSha256: "f".repeat(64),
      contentMarkdown: "DEADLETTER42 body",
      contentSha256: "0".repeat(64),
      referencedAttachmentIds: [],
    },
    errorCode: "VALIDATION_FAILED",
    errorMessage: "rejected",
    failedAt: "2026-12-01T00:00:00.000Z",
    retryable: false,
  });
}

async function seedPendingAttachment(outboxStore: LocalOutboxStore): Promise<void> {
  await outboxStore.putPendingBlob({
    attachmentId: asAttachmentId("att_guard_1"),
    documentId: DOC_ID,
    filename: "ATTACHMENT42.png",
    mimeType: "image/png",
    byteSize: 3,
    sha256: "1".repeat(64),
    bytes: new Uint8Array([1, 2, 3]),
    status: "pending_upload",
    createdAt: "2026-12-01T00:00:00.000Z",
    orphanedAt: null,
  });
}

function pendingMarkerCount(outboxStore: LocalOutboxStore): Promise<number> {
  return outboxStore
    .listMutations()
    .then((records) => records.filter((record) => JSON.stringify(record.op).includes("UNSENT42")).length);
}

function createSyncReadyClient(pushBodies: string[]): InkadeClient {
  const base = createTestInkadeClient();
  // Keep the SDK client prototype (getConnectionConfig, request builders, ...) while overriding
  // only the transport methods that need to observe a successful push.
  const proto = Object.getPrototypeOf(base) as object | null;
  const client = Object.assign(Object.create(proto) as object, base) as Record<string, unknown>;
  client.auth = {
    ...base.auth,
    whoami: () =>
      Promise.resolve({
        workspaceId: WORKSPACE_ID,
        serverInstanceId: SERVER_INSTANCE_ID,
        principalKind: "user" as const,
        tokenId: null,
        userId: asUserId("usr_alice"),
      }),
  };
  client.sync = {
    push: (request: { readonly mutations: readonly { readonly mutationId: string }[] }) => {
      pushBodies.push(JSON.stringify(request.mutations));
      return Promise.resolve({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        workspaceSchemaVersion: 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "epoch_guard",
        serverCurrentSeq: 1,
        results: request.mutations.map((mutation) => ({
          mutationId: mutation.mutationId,
          status: "applied" as const,
          syncSeq: 1,
        })),
      });
    },
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        workspaceSchemaVersion: 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: SERVER_INSTANCE_ID,
        syncEpoch: "epoch_guard",
        serverCurrentSeq: 0,
        bootstrapStartSeq: null,
        scopeHash: "scope_guard",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 0,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    checksums: () =>
      Promise.resolve({
        syncEpoch: "epoch_guard",
        serverCurrentSeq: 0,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (
      sha256: string,
      chunkIndex: number,
      _totalChunks: number,
      bytes: Uint8Array,
    ) =>
      Promise.resolve({
        sha256,
        chunkIndex,
        receivedChunks: 1,
        complete: true,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: (entityType: string, entityId: string) =>
      Promise.resolve({ entityType, entityId, contentSha256: "abc", data: {} }),
  };
  return client as unknown as InkadeClient;
}

async function clickGuardAction(testId: string): Promise<void> {
  const button = await waitForCondition(
    () => document.body.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`) ?? null,
    { label: testId },
  );
  click(button);
  await flushUi(10);
}

describe("P0-01 active sign-out guard", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;
  let runtime: WebSyncRuntime | null = null;
  let fetchCalls: string[] = [];
  let origFetch: typeof fetch | null = null;

  beforeEach(async () => {
    // Other web test files share this Bun process and leave tracked runtimes/namespaces behind.
    // Start each case from a genuinely empty browser profile.
    await purgeActiveWebSyncSessions();
    resetSessionExitGuardState();
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    fetchCalls = [];
    origFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      return Promise.resolve(jsonResponse({ ok: true, sessions: [], spaces: [], workspaces: [] }));
    }) as typeof fetch;
    window.localStorage.setItem(TOKEN_STORAGE_KEY, "ink_alice_token");
    resetInkadeClient();
  });

  afterEach(async () => {
    try {
      await mounted?.unmount();
    } catch {
      // ignore unmount failures in teardown
    }
    mounted = null;
    await runtime?.dispose().catch(() => undefined);
    runtime = null;
    if (origFetch) globalThis.fetch = origFetch;
    origFetch = null;
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  function whoamiClient(): InkadeClient {
    return createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_alice",
            tokenId: null,
            tokenName: "Alice Session",
            workspaceId: WORKSPACE_ID,
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              allowedEntityTypes: null,
              tagAllowlist: null,
              denyHardDelete: true,
            },
            visibleSpaces: [{ id: asSpaceId("spc_guard"), name: "Guard Space", icon: "atom", color: "#6366f1" }],
            workspaces: [
              {
                workspaceId: WORKSPACE_ID,
                name: "Guard Studio",
                slug: "guard",
                role: "owner",
                memberCount: 1,
              },
            ],
          }),
        );
      }
      if (url.includes("/api/v1/bootstrap")) {
        return Promise.resolve(jsonResponse({ authMode: "local-auto", setupCompleted: true }));
      }
      if (url.includes("/api/v1/account/sessions")) return Promise.resolve(jsonResponse({ sessions: [] }));
      return Promise.resolve(jsonResponse({ spaces: [], documents: [], savedViews: [], workspaces: [] }));
    });
  }

  async function mountSidebar(): Promise<WebDomHarness> {
    if (!harness) throw new Error("harness not installed");
    const activeHarness = harness;
    const client = whoamiClient();
    const router = createRouterFor(
      <>
        <WorkspaceSidebar
        effectiveTheme="light"
        isSettingsRoute={false}
        onCloseDrawers={() => {}}
        onOpenCommandPalette={() => {}}
        onOpenNewDoc={() => {}}
        onOpenSavedViewDialog={() => {}}
        onOpenSettingsModal={() => {}}
        onOpenShortcuts={() => {}}
        onOpenSpaceDialog={() => {}}
        onSetSidebarCollapsed={() => {}}
        onToggleTheme={() => {}}
        pathname="/daily"
        realtimeState="connected"
        reconnectAttempt={0}
          searchStr=""
        />
        <SessionExitGuardHost />
      </>,
    );
    mounted = await renderWithApp(<RouterProvider router={router} />, {
      container: activeHarness.container,
      client,
    });
    return activeHarness;
  }

  async function openSidebarSignOut(): Promise<void> {
    const activeHarness = harness;
    if (!activeHarness) throw new Error("harness not installed");
    const trigger = await waitForCondition(
      () => activeHarness.container.querySelector<HTMLButtonElement>("button[aria-label*='Guard Studio']") ?? null,
      { label: "workspace menu trigger" },
    );
    click(trigger);
    const signOut = await waitForCondition(
      () => activeHarness.document.body.querySelector<HTMLElement>('[data-testid="workspace-menu-sign-out"]') ?? null,
      { label: "sidebar sign-out item" },
    );
    click(signOut);
    await flushUi(10);
  }

  it("blocks a sidebar sign-out that would drop a queued offline outline and keeps the original text", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");

    await mountSidebar();
    await openSidebarSignOut();

    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(1);
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();
    expect(signOutCalls(fetchCalls)).toBe(0);
  });

  it("blocks a settings sign-out when only dead letters remain", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedDeadLetter(runtime.outboxStore);

    const container = harness.document.createElement("div");
    harness.document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <AccountSettings />
        <SessionExitGuardHost />
      </>,
      { container, client: whoamiClient() },
    );
    await flushUi(10);

    const signOutButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    click(signOutButton);
    await flushUi(10);

    expect(await runtime.outboxStore.listDeadLetters()).toHaveLength(1);
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();
    expect(signOutCalls(fetchCalls)).toBe(0);
  });

  it("blocks a settings sign-out when only an un-uploaded attachment draft remains", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingAttachment(runtime.outboxStore);

    const container = harness.document.createElement("div");
    harness.document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <AccountSettings />
        <SessionExitGuardHost />
      </>,
      { container, client: whoamiClient() },
    );
    await flushUi(10);

    const signOutButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    click(signOutButton);
    await flushUi(10);

    expect(await runtime.outboxStore.listPendingBlobs()).toHaveLength(1);
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();
    expect(signOutCalls(fetchCalls)).toBe(0);
  });

  it("lets a zero-risk sidebar sign-out through without a dialog", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    seedContinueLastOutlineRecord();
    expect(inspectLocalDraftRisk().total).toBe(0);
    expect(countContinueLastKeys(window.localStorage)).toBe(1);

    await mountSidebar();
    await openSidebarSignOut();

    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).toBeNull();
    expect(signOutCalls(fetchCalls)).toBeGreaterThan(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(countContinueLastKeys(window.localStorage)).toBe(0);
  });

  it("keeps the queued outline readable after cancelling the guard and reloading the page", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");
    const namespace = runtime.namespace;

    await mountSidebar();
    await openSidebarSignOut();

    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();
    const cancelButton = Array.from(harness.document.body.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Cancel",
    );
    click(cancelButton);
    await flushUi(10);

    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(1);

    await runtime.dispose();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    expect(runtime.namespace).toBe(namespace);
    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(1);
    const stored = await runtime.outboxStore.listMutations();
    expect(JSON.stringify(stored)).toContain("UNSENT42");
  });

  it("pushes pending work, re-checks, and only then signs out so the new identity cannot read the old outline", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    const pushBodies: string[] = [];
    runtime = seedRuntime(createSyncReadyClient(pushBodies), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");
    const oldNamespace = runtime.namespace;

    await mountSidebar();
    await openSidebarSignOut();
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();

    // The user reconnects before choosing "sync then exit".
    runtime.engine.setOnline(true);
    await clickGuardAction("session-exit-guard-sync");

    expect(pushBodies.some((body) => body.includes("UNSENT42"))).toBe(true);
    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(0);
    expect(await runtime.engine.checkAccountSwitchGuard()).toMatchObject({ blocked: false });
    expect(signOutCalls(fetchCalls)).toBeGreaterThan(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).toBeNull();

    // The next identity gets a separate namespace and cannot observe the previous draft.
    const nextIdentity = createWebSyncRuntime({
      client: whoamiClient(),
      embed: false,
      workspaceId: WORKSPACE_ID,
      principalId: "user:usr_bob",
      serverInstanceId: SERVER_INSTANCE_ID,
      initialOnline: false,
      webLocks: null,
      storeFactory: stores.factory,
    });
    try {
      await nextIdentity.start();
      expect(nextIdentity.namespace).not.toBe(oldNamespace);
      expect(await nextIdentity.outboxStore.listMutations()).toHaveLength(0);
      expect(await stores.bucketFor(oldNamespace).outboxStore.listMutations()).toHaveLength(0);
    } finally {
      await nextIdentity.dispose();
    }
  });

  it("keeps the offline outline and the session when the backup export fails verification", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");
    runtime.outboxStore.exportEscapeBundle = () =>
      Promise.reject(new Error("simulated disk failure"));

    await mountSidebar();
    await openSidebarSignOut();
    await clickGuardAction("session-exit-guard-export");

    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-error"]')?.textContent).toContain(
      "Backup export or verification failed",
    );
    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(1);
    expect(signOutCalls(fetchCalls)).toBe(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).not.toBeNull();
  });

  it("blocks the final purge when another tab writes new unsynced data during confirmation", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");

    await mountSidebar();
    await openSidebarSignOut();
    const secondTabSequence = await runtime.outboxStore.nextClientSeq();
    await runtime.outboxStore.enqueue({
      mutationId: "mut_multitab_42",
      clientId: "cli_other_tab",
      clientSeq: secondTabSequence,
      partitionKey: `doc:${DOC_ID}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: DOC_ID,
        baseVersion: 2,
        baseContentSha256: "1".repeat(64),
        contentMarkdown: "MULTITAB42 from a second tab",
        contentSha256: "2".repeat(64),
        referencedAttachmentIds: [],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const toggle = await waitForCondition(
      () => document.body.querySelector<HTMLElement>('[data-testid="session-exit-guard-discard-toggle"]') ?? null,
      { label: "discard confirmation checkbox" },
    );
    click(toggle);
    await flushUi(3);
    await clickGuardAction("session-exit-guard-discard");

    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).not.toBeNull();
    expect(await runtime.outboxStore.listMutations()).toHaveLength(2);
    expect(signOutCalls(fetchCalls)).toBe(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).not.toBeNull();
    expect(listSessionExitAudit().some((entry) => entry.kind === "exit_blocked")).toBe(true);
  });

  it("clears local data only after an explicit discard confirmation", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");

    await mountSidebar();
    await openSidebarSignOut();
    await clickGuardAction("session-exit-guard-export");
    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(1);

    const toggle = await waitForCondition(
      () => document.body.querySelector<HTMLElement>('[data-testid="session-exit-guard-discard-toggle"]') ?? null,
      { label: "discard confirmation checkbox" },
    );
    click(toggle);
    await flushUi(3);
    await clickGuardAction("session-exit-guard-discard");

    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(0);
    expect(signOutCalls(fetchCalls)).toBeGreaterThan(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(listSessionExitAudit().some((entry) => entry.kind === "user_confirmed_discard")).toBe(true);
  });

  it("uses the independent forced-revocation path without waiting for the user guard", async () => {
    if (!harness) throw new Error("harness not installed");
    const stores = createStoreRegistry();
    runtime = seedRuntime(whoamiClient(), stores);
    await runtime.start();
    await seedPendingOutline(runtime, "UNSENT42");
    seedContinueLastOutlineRecord();
    const identity = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_guard",
      workspaceId: WORKSPACE_ID,
    });
    if (!identity) throw new Error("missing continue-last identity");
    expect(readContinueLastOutline(identity)?.docId).toBe(asDocumentId("doc_guard_continue"));
    expect(countContinueLastKeys(window.localStorage)).toBe(1);
    expect(inspectLocalDraftRisk().total).toBe(0);

    await signOutSession(undefined, authorizeForcedSessionWipe("token_revoked"));

    expect(await pendingMarkerCount(runtime.outboxStore)).toBe(0);
    expect(signOutCalls(fetchCalls)).toBeGreaterThan(0);
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(countContinueLastKeys(window.localStorage)).toBe(0);
    expect(readContinueLastOutline(identity)).toBeNull();
    expect(inspectLocalDraftRisk().total).toBe(0);
    expect(harness.document.body.querySelector('[data-testid="session-exit-guard-dialog"]')).toBeNull();
    const audit = listSessionExitAudit().find((entry) => entry.kind === "forced_revocation");
    expect(audit?.reason).toBe("token_revoked");
    expect(JSON.stringify(listSessionExitAudit())).not.toContain("UNSENT42");
  });

});

/**
 * The exit guard opens a window where every engine is stopped. Any exception in the middle of that
 * window must restore the freeze, otherwise either background writers run while the dialog inspects
 * (inspection-then-write race) or the app is left permanently unable to sync.
 */
describe("P0-01 session exit write-freeze balance", () => {
  let runtime: WebSyncRuntime | null = null;

  beforeEach(async () => {
    await purgeActiveWebSyncSessions();
    resetSessionExitGuardState();
  });

  afterEach(async () => {
    await runtime?.dispose().catch(() => undefined);
    runtime = null;
    await purgeActiveWebSyncSessions();
  });

  function countFreezeTransitions(engine: WebSyncRuntime["engine"]): {
    readonly frozen: () => number;
    readonly restore: () => void;
  } {
    const stopSpy = spyOn(engine, "stop");
    const startSpy = spyOn(engine, "start");
    return {
      frozen: () => stopSpy.mock.calls.length - startSpy.mock.calls.length,
      restore: () => {
        stopSpy.mockRestore();
        startSpy.mockRestore();
      },
    };
  }

  async function captureError(task: () => Promise<unknown>): Promise<unknown> {
    try {
      await task();
      return null;
    } catch (error) {
      return error;
    }
  }

  function exitClient(): InkadeClient {
    return createTestInkadeClient(() => Promise.resolve(jsonResponse({ ok: true })));
  }

  async function startRuntime(): Promise<WebSyncRuntime> {
    const stores = createStoreRegistry();
    const started = seedRuntime(exitClient(), stores);
    await started.start();
    runtime = started;
    return started;
  }

  it("releases the write freeze when the risk inspection throws inside beginSessionExitGuard", async () => {
    const started = await startRuntime();
    const transitions = countFreezeTransitions(started.engine);
    const guardSpy = spyOn(syncEngine, "checkAccountSwitchGuard").mockImplementation(() =>
      Promise.reject(new Error("store exploded")),
    );
    try {
      const failure = await captureError(() => beginSessionExitGuard());
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe("store exploded");
      // Balanced: the freeze was undone, so a failed inspection can neither strand the app frozen
      // nor leave a window where background writers race the next inspection.
      expect(transitions.frozen()).toBe(0);
    } finally {
      guardSpy.mockRestore();
      transitions.restore();
    }
  });

  it("re-freezes writes when a sync attempt throws inside syncBeforeSessionExit", async () => {
    const started = await startRuntime();
    const transitions = countFreezeTransitions(started.engine);
    const syncSpy = spyOn(started.engine, "syncNow").mockImplementation(() => {
      throw new Error("sync exploded");
    });
    try {
      const failure = await captureError(() => syncBeforeSessionExit());
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe("sync exploded");
      // Net frozen: the release window is closed again even though the sync threw synchronously.
      expect(transitions.frozen()).toBe(1);
    } finally {
      syncSpy.mockRestore();
      transitions.restore();
    }
  });

  it("re-freezes writes when the pre-export draft drain throws", async () => {
    const started = await startRuntime();
    const transitions = countFreezeTransitions(started.engine);
    const drainSpy = spyOn(started.engine, "flushLocalDraftsNow").mockImplementation(() => {
      throw new Error("drain exploded");
    });
    try {
      const failure = await captureError(() => exportSessionExitBackup({ download: false }));
      expect(failure).toBeInstanceOf(SessionExitExportError);
      expect(transitions.frozen()).toBe(1);
    } finally {
      drainSpy.mockRestore();
      transitions.restore();
    }
  });

  it("exports one verified multi-namespace archive with a single final zipSync", async () => {
    const started = await startRuntime();
    await seedPendingOutline(started, "UNSENT42");
    const stores = createStoreRegistry();
    const second = createWebSyncRuntime({
      client: exitClient(),
      embed: false,
      workspaceId: WORKSPACE_ID,
      principalId: "user:usr_bob",
      serverInstanceId: SERVER_INSTANCE_ID,
      initialOnline: false,
      webLocks: null,
      storeFactory: stores.factory,
    });
    try {
      await second.start();
      await seedPendingOutline(second, "UNSENT43");
      expect(second.namespace).not.toBe(started.namespace);

      const originalZipSync = fflate.zipSync;
      const produced: Uint8Array[] = [];
      const zipSpy = spyOn(fflate, "zipSync").mockImplementation(
        (...args: Parameters<typeof originalZipSync>) => {
          const bytes = originalZipSync(...args);
          produced.push(bytes);
          return bytes;
        },
      );
      let receipt: Awaited<ReturnType<typeof exportSessionExitBackup>>;
      try {
        receipt = await exportSessionExitBackup({ download: false });
      } finally {
        zipSpy.mockRestore();
      }

      // Exactly one archive build: no per-bundle zip -> unzip round trip on the main thread.
      expect(produced).toHaveLength(1);
      expect(receipt.namespaces).toBe(2);
      expect(receipt.mutations).toBe(2);

      const entries = fflate.unzipSync(produced[0] ?? new Uint8Array());
      expect(Object.keys(entries)).toContain("SESSION-EXIT-README.txt");
      for (const namespace of [started.namespace, second.namespace]) {
        expect(Object.keys(entries)).toContain(`namespace-${namespace}/outbox-manifest.json`);
      }
    } finally {
      await second.dispose().catch(() => undefined);
    }
  });
});
