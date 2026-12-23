import { Database } from "bun:sqlite";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentRecord,
} from "@inkade/core";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type OutboxMutationRecord,
  type SqliteExecutor,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { createLocalVaultSession, type LocalVaultSession } from "../api/local-vault-session.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { openLocalVaultStore } from "../storage/local-vault-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { renderMobileScreen, type RenderedMobileScreen } from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";

let MobileSdkSyncProvider: typeof import("../providers/MobileSdkSyncProvider.tsx").MobileSdkSyncProvider;
let useDocumentSaveLifecycle: typeof import("./useDocumentSaveLifecycle.ts").useDocumentSaveLifecycle;

let activeScreen: RenderedMobileScreen | null = null;
const openDbs: Database[] = [];
const sessionsToDispose: LocalVaultSession[] = [];

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const exec: SqliteExecutor = {
    exec(sql: string) {
      db.exec(sql);
      return Promise.resolve();
    },
    run(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const info = stmt.run(...((params ?? []) as Parameters<typeof stmt.run>));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const row = stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null | undefined;
      return Promise.resolve(row ?? null);
    },
    all<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      return Promise.resolve(stmt.all(...((params ?? []) as Parameters<typeof stmt.all>)) as T[]);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return exec;
}

function createDeferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDoc(id: string, kind: "article" | "outline", markdown = "# Hello"): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_1"),
    kind,
    visibility: "user",
    title: id,
    slug: id,
    dailyDate: null,
    contentMarkdown: markdown,
    contentText: markdown,
    excerpt: markdown,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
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

async function openTestLocalVaultSession(): Promise<LocalVaultSession> {
  const db = new Database(":memory:");
  openDbs.push(db);
  const vaultId = createLocalVaultId();
  const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
  const session = await createLocalVaultSession({ vaultId, storeHandle: handle });
  sessionsToDispose.push(session);
  useAppStore.getState().setLocalVaultSession(vaultId);
  return session;
}

function makePendingDocMutation(docId: string): OutboxMutationRecord {
  const baseHash = sha256Hex("# Hello");
  return {
    mutationId: `mut_pending_${docId}`,
    clientId: "cli_slice_03",
    clientSeq: 1,
    partitionKey: `doc:${docId}`,
    groupId: `grp_${docId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId(docId),
      baseVersion: 1,
      baseContentSha256: baseHash,
      referencedAttachmentIds: [],
      contentMarkdown: "# Pending",
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

async function unmountActive(): Promise<void> {
  if (!activeScreen) return;
  await activeScreen.unmount();
  activeScreen = null;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ MobileSdkSyncProvider } = await import("../providers/MobileSdkSyncProvider.tsx"));
  ({ useDocumentSaveLifecycle } = await import("./useDocumentSaveLifecycle.ts"));
});

afterEach(async () => {
  await unmountActive();
  for (const session of sessionsToDispose.splice(0)) {
    await session.dispose();
  }
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  useAppStore.getState().setProtocolMismatchBlocked(false);
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
});

describe("useDocumentSaveLifecycle (Slice 0.3)", () => {
  test("tracks overlapping local_only markdown and outline batch saves in isSaving and recovers after failure or unmount", async () => {
    const doc = makeDoc("doc_local_saving", "outline", "# Initial");
    const session = await openTestLocalVaultSession();
    await session.writer.upsertDocument({
      id: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: doc.title,
      contentMarkdown: doc.contentMarkdown,
    });
    useAppStore.getState().setIsOnline(true);

    const mdGate = createDeferred();
    const outlineGate = createDeferred();
    const origUpsert = session.writer.upsertDocument.bind(session.writer);
    const origPatch = session.writer.patchOutlineNodes.bind(session.writer);

    session.writer.upsertDocument = async (input) => {
      await mdGate.promise;
      await origUpsert(input);
    };
    session.writer.patchOutlineNodes = async (documentId, operations) => {
      await outlineGate.promise;
      await origPatch(documentId, operations);
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const canvasRef: React.RefObject<EditorCanvasWebViewHandle | null> = { current: null };
    const latestDraftRef: React.MutableRefObject<string | null> = { current: doc.contentMarkdown };
    let lifecycle!: ReturnType<typeof useDocumentSaveLifecycle>;

    function Harness() {
      lifecycle = useDocumentSaveLifecycle({
        documentId: doc.id,
        document: doc,
        canvasRef,
        latestDraftMarkdownRef: latestDraftRef,
        isOnline: true,
        syncState: null,
      });
      return null;
    }

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
        <Harness />
      </MobileSdkSyncProvider>,
      { connected: false, isOnline: true },
    );
    act(() => {
      useAppStore.getState().setLocalVaultSession(session.vaultId);
      useAppStore.getState().setIsOnline(true);
    });

    expect(lifecycle.headerSync).toEqual({ status: "synced", labelKey: "mobile.doc.saved" });

    // Start overlapping markdown + outline saves; both enter saving state immediately.
    let outlinePromise: void | Promise<unknown>;
    act(() => {
      lifecycle.handleSaveMarkdown({
        documentId: doc.id,
        markdown: "# Updated Local",
        expectedVersion: doc.version,
      });
    });
    expect(lifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });

    act(() => {
      outlinePromise = lifecycle.handleOutlineBatch({
        documentId: doc.id,
        operations: [
          { op: "create", parentNodeId: null, contentMarkdown: "Child bullet", checked: null, collapsed: false },
        ],
      });
    });
    expect(lifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });

    // Resolving only markdown leaves outline pending -> must stay in saving state.
    await act(async () => {
      mdGate.resolve();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });

    // Resolving outline finishes both -> returns to non-saving state.
    await act(async () => {
      outlineGate.resolve();
      await outlinePromise;
    });
    expect(lifecycle.headerSync).toEqual({ status: "synced", labelKey: "mobile.doc.saved" });

    // Failing outline batch still clears saving state cleanly via finally.
    const failGate = createDeferred();
    session.writer.patchOutlineNodes = async () => {
      await failGate.promise;
      throw new Error("outline write failed");
    };
    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      let failingPromise: void | Promise<unknown>;
      act(() => {
        failingPromise = lifecycle.handleOutlineBatch({
          documentId: doc.id,
          operations: [
            { op: "create", parentNodeId: null, contentMarkdown: "Failing bullet", checked: null, collapsed: false },
          ],
        });
      });
      expect(lifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });
      await act(async () => {
        failGate.resolve();
        await failingPromise;
      });
      expect(lifecycle.headerSync).toEqual({ status: "synced", labelKey: "mobile.doc.saved" });
    } finally {
      console.warn = origWarn;
    }

    // Unmounting while a local save is still pending does not emit setState-after-unmount warnings.
    const unmountGate = createDeferred();
    session.writer.upsertDocument = async (input) => {
      await unmountGate.promise;
      await origUpsert(input);
    };
    const origError = console.error;
    const errorCalls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      errorCalls.push(args);
    };
    try {
      act(() => {
        lifecycle.handleSaveMarkdown({
          documentId: doc.id,
          markdown: "# After Unmount",
          expectedVersion: doc.version,
        });
      });
      expect(lifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });
      await unmountActive();
      unmountGate.resolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(errorCalls).toEqual([]);
    } finally {
      console.error = origError;
    }
  });

  test("derives localOnly from sessionMode === 'local_only' instead of !isOnline", async () => {
    // Case A: local_only with isOnline=true -> pending document mutation reports local_only ("offline"), NOT pending_sync ("syncing").
    const localDoc = makeDoc("doc_local_online", "article");
    const session = await openTestLocalVaultSession();
    useAppStore.getState().setIsOnline(true);
    await session.stores.outboxStore.enqueue(makePendingDocMutation(localDoc.id));

    const queryClientA = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const canvasRef: React.RefObject<EditorCanvasWebViewHandle | null> = { current: null };
    const latestDraftRef: React.MutableRefObject<string | null> = { current: localDoc.contentMarkdown };
    let localLifecycle!: ReturnType<typeof useDocumentSaveLifecycle>;

    function LocalHarness() {
      localLifecycle = useDocumentSaveLifecycle({
        documentId: localDoc.id,
        document: localDoc,
        canvasRef,
        latestDraftMarkdownRef: latestDraftRef,
        isOnline: true,
        syncState: null,
      });
      return null;
    }

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClientA}>
        <LocalHarness />
      </MobileSdkSyncProvider>,
      { connected: false, isOnline: true },
    );
    await act(async () => {
      useAppStore.getState().setLocalVaultSession(session.vaultId);
      useAppStore.getState().setIsOnline(true);
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(localLifecycle.headerSync).toEqual({ status: "offline", labelKey: "mobile.common.offline" });
    await unmountActive();

    // Case B: connected mode with isOnline=false while sync engine still reports online=true ->
    // pending mutation stays pending_sync ("syncing"), NOT falsely labeled local_only ("offline").
    const remoteDoc = makeDoc("doc_remote_offline", "article");
    const replicaStore = new MemoryReplicaStore("ns_slice_03_remote");
    const outboxStore = new MemoryOutboxStore("ns_slice_03_remote");
    await outboxStore.enqueue(makePendingDocMutation(remoteDoc.id));
    const baseClient = {
      getConnectionConfig: () => ({ baseUrl: "https://mob.inkade.test", authMode: "token" as const, token: "tok_slice_03" }),
      sync: {},
      attachments: {},
    } as unknown as Parameters<typeof createSdkSyncTransport>[0];
    const engine = new SyncEngine({
      namespace: "ns_slice_03_remote",
      replicaStore,
      outboxStore,
      initialOnline: true,
      transport: {
        ...createSdkSyncTransport(baseClient),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            serverInstanceId: "srv_slice_03",
            syncEpoch: "ep_slice_03",
            serverCurrentSeq: 0,
            bootstrapStartSeq: null,
            scopeHash: "scope_slice_03",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 4,
            syncEpoch: "ep_slice_03",
            serverCurrentSeq: 0,
            results: [],
          }),
      },
      fallbackPullIntervalMs: 0,
    });
    engine.setOnline(true);

    const queryClientB = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    let remoteLifecycle!: ReturnType<typeof useDocumentSaveLifecycle>;

    function RemoteHarness(props: { readonly doc: DocumentRecord }) {
      remoteLifecycle = useDocumentSaveLifecycle({
        documentId: props.doc.id,
        document: props.doc,
        canvasRef,
        latestDraftMarkdownRef: latestDraftRef,
        isOnline: false,
        syncState: engine.getState(),
      });
      return null;
    }

    activeScreen = await renderMobileScreen(
      <QueryClientProvider client={queryClientB}>
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <RemoteHarness doc={remoteDoc} />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { connected: true, isOnline: false },
    );
    await act(async () => {
      useAppStore.getState().setConnectionReady({
        baseUrl: "https://mob.inkade.test",
        authMode: "token",
        token: "tok_slice_03",
        whoami: createOfflineFallbackWhoami("token", "ws_main"),
      });
      useAppStore.getState().setIsOnline(false);
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(remoteLifecycle.headerSync).toEqual({ status: "syncing", labelKey: "mobile.common.syncing" });
    await unmountActive();

    // Case C: connected mode offline with no pending mutation still renders offline status cleanly.
    const cleanDoc = makeDoc("doc_remote_clean_offline", "article");
    activeScreen = await renderMobileScreen(
      <QueryClientProvider client={queryClientB}>
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <RemoteHarness doc={cleanDoc} />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { connected: true, isOnline: false },
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(remoteLifecycle.headerSync).toEqual({ status: "offline", labelKey: "mobile.common.offline" });
  });
});
