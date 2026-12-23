import { Database } from "bun:sqlite";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  CORE_ENTITY_TYPES,
  stripMarkdownToPlainText,
  todayLocalDateString,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import { enUS, t as inkadeT } from "@inkade/i18n";
import { QueryClient } from "@tanstack/react-query";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { act, type MutableRefObject, type ReactElement, type RefObject } from "react";
import { createLocalVaultSession, type LocalVaultSession } from "../../src/api/local-vault-session.ts";
import type { EditorCanvasWebViewHandle } from "../../src/editor/EditorCanvasWebView.tsx";
import {
  hydrateQueryClientFromLocalVault,
  normalizeLocalVaultDocument,
  readLocalVaultDailyOutline,
  readLocalVaultTasks,
} from "../../src/shell/local-vault-queries.ts";
import { useWorkspaceAdapterValue } from "../../src/providers/workspace-data-adapter-context.ts";
import { createLocalVaultAdapter } from "../../src/storage/local-vault-adapter.ts";
import { buildMobileCrashDraftKvKey, setMobileDraftSafetyControllerForTesting } from "../../src/storage/draft-safety-store.ts";
import { readKvString, removeKvKey } from "../../src/storage/kv.ts";
import { isMobileWorkspaceQueryEnabled } from "../../src/shell/mobile-session-mode.ts";
import { createLocalVaultId } from "../../src/storage/local-vault-id.ts";
import type { LocalVaultFileSystem } from "../../src/storage/local-vault-blobs.ts";
import { openLocalVaultStore } from "../../src/storage/local-vault-store.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { emitMockAppStateChange, ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import type { RenderedMobileScreen } from "../../src/test-utils/rn-screen-harness.tsx";

let appendLocalVaultDailyNote: typeof import("../../src/capture/local-vault-capture.ts").appendLocalVaultDailyNote;
let pickLocalVaultMediaAttachment: typeof import("../../src/capture/local-vault-capture.ts").pickLocalVaultMediaAttachment;
let runLocalVaultCaptureSubmit: typeof import("../../src/capture/local-vault-capture.ts").runLocalVaultCaptureSubmit;
let MobileSdkSyncProvider: typeof import("../../src/providers/MobileSdkSyncProvider.tsx").MobileSdkSyncProvider;
let renderMobileScreen: typeof import("../../src/test-utils/rn-screen-harness.tsx").renderMobileScreen;
let NativeTasksList: typeof import("../../src/features/tasks/NativeTasksList.tsx").NativeTasksList;
let MobileTaskDetailScreen: typeof import("../../src/features/tasks/MobileTaskDetailScreen.tsx").MobileTaskDetailScreen;
let MobileProjectDetailScreen: typeof import("../../src/features/projects/MobileProjectDetailScreen.tsx").MobileProjectDetailScreen;
let useDocumentQueriesAndSync: typeof import("../../src/editor/useDocumentQueriesAndSync.ts").useDocumentQueriesAndSync;
let useLibraryTabState: typeof import("../../src/features/library/useLibraryTabState.ts").useLibraryTabState;
let useDailyTabState: typeof import("../../src/features/daily/useDailyTabState.ts").useDailyTabState;
let redirectSystemPath: typeof import("../+native-intent.tsx").redirectSystemPath;
let useDocumentSaveLifecycleHook: typeof import("../../src/editor/useDocumentSaveLifecycle.ts").useDocumentSaveLifecycle;
let DailyOutlineStreamComponent: typeof import("../../src/features/daily/DailyOutlineStream.tsx").DailyOutlineStream;
let resolveMobileCrashDraftOwnerKeyFn: typeof import("../../src/editor/crash-drafts.ts").resolveMobileCrashDraftOwnerKey;
let readCrashDraftFn: typeof import("../../src/editor/crash-drafts.ts").readCrashDraft;

type DocumentSaveLifecycle = ReturnType<typeof import("../../src/editor/useDocumentSaveLifecycle.ts").useDocumentSaveLifecycle>;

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

function createInMemoryBlobFs(): LocalVaultFileSystem {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes(path, bytes) {
      files.set(path, new Uint8Array(bytes));
      return Promise.resolve();
    },
    readBytes: (path) => Promise.resolve(files.get(path) ?? null),
    getSize: (path) => Promise.resolve(files.get(path)?.byteLength ?? null),
    exists: (path) => Promise.resolve(files.has(path)),
    rename(from, to) {
      const data = files.get(from);
      if (data) {
        files.set(to, data);
        files.delete(from);
      }
      return Promise.resolve();
    },
    deleteFile(path) {
      files.delete(path);
      return Promise.resolve();
    },
    listFiles(dir) {
      const prefix = `${dir}/`;
      return Promise.resolve(
        [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
      );
    },
  };
}

function LibraryProbe({
  onState,
}: {
  readonly onState: (state: ReturnType<typeof useLibraryTabState>) => void;
}) {
  const state = useLibraryTabState({});
  onState(state);
  return <div data-testid="library-probe">{state.documents.map((d) => d.title).join(",")}</div>;
}

function DailyProbe({
  onState,
}: {
  readonly onState: (state: ReturnType<typeof useDailyTabState>) => void;
}) {
  const state = useDailyTabState(undefined);
  onState(state);
  return <div data-testid="daily-probe">{state.dailyNodes.map((n) => n.contentMarkdown).join(",")}</div>;
}

function DocumentDetailProbe({
  documentId,
}: {
  readonly documentId: DocumentId;
}) {
  const canvasRef = { current: null };
  const draftRef = { current: null };
  const q = useDocumentQueriesAndSync({
    documentId,
    isConnected: false,
    isOnline: false,
    canvasRef,
    latestDraftMarkdownRef: draftRef,
    onRebaseApplied: () => undefined,
  });
  return (
    <div data-testid="doc-detail-probe">
      {q.docQuery.isLoading ? "LOADING" : (q.document?.title ?? "NOT_FOUND")}
    </div>
  );
}

interface SaveLifecycleProbeProps {
  readonly document: DocumentRecord;
  readonly latestDraftRef: MutableRefObject<string | null>;
  readonly canvasRef: RefObject<EditorCanvasWebViewHandle | null>;
  readonly onLifecycle: (lifecycle: DocumentSaveLifecycle) => void;
}

function SaveLifecycleProbe(props: SaveLifecycleProbeProps): ReactElement {
  const lifecycle = useDocumentSaveLifecycleHook({
    documentId: props.document.id,
    document: props.document,
    canvasRef: props.canvasRef,
    latestDraftMarkdownRef: props.latestDraftRef,
    isOnline: false,
    syncState: null,
  });
  props.onLifecycle(lifecycle);
  return (
    <div
      data-testid="save-lifecycle-probe"
      data-dirty={lifecycle.isDirty ? "dirty" : "clean"}
      data-recoverable={lifecycle.recoverableDraft?.markdown ?? ""}
    />
  );
}

function SessionGatedSaveLifecycleProbe(props: SaveLifecycleProbeProps): ReactElement {
  const sessionKey = useAppStore(
    (s) => `${s.sessionMode ?? "none"}:${s.activeLocalVaultId ?? "none"}`,
  );
  return <SaveLifecycleProbe key={sessionKey} {...props} />;
}

let activeScreen: RenderedMobileScreen | null = null;
let activeSession: LocalVaultSession | null = null;
let activeDb: Database | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({
    appendLocalVaultDailyNote,
    pickLocalVaultMediaAttachment,
    runLocalVaultCaptureSubmit,
  } = await import("../../src/capture/local-vault-capture.ts"));
  ({ MobileSdkSyncProvider } = await import("../../src/providers/MobileSdkSyncProvider.tsx"));
  ({ renderMobileScreen } = await import("../../src/test-utils/rn-screen-harness.tsx"));
  ({ NativeTasksList } = await import("../../src/features/tasks/NativeTasksList.tsx"));
  ({ MobileTaskDetailScreen } = await import("../../src/features/tasks/MobileTaskDetailScreen.tsx"));
  ({ MobileProjectDetailScreen } = await import("../../src/features/projects/MobileProjectDetailScreen.tsx"));
  ({ useDocumentQueriesAndSync } = await import("../../src/editor/useDocumentQueriesAndSync.ts"));
  ({ useLibraryTabState } = await import("../../src/features/library/useLibraryTabState.ts"));
  ({ useDailyTabState } = await import("../../src/features/daily/useDailyTabState.ts"));
  ({ redirectSystemPath } = await import("../+native-intent.tsx"));
  ({ useDocumentSaveLifecycle: useDocumentSaveLifecycleHook } = await import(
    "../../src/editor/useDocumentSaveLifecycle.ts"
  ));
  ({ DailyOutlineStream: DailyOutlineStreamComponent } = await import(
    "../../src/features/daily/DailyOutlineStream.tsx"
  ));
  ({
    resolveMobileCrashDraftOwnerKey: resolveMobileCrashDraftOwnerKeyFn,
    readCrashDraft: readCrashDraftFn,
  } = await import("../../src/editor/crash-drafts.ts"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  if (activeSession) {
    await activeSession.dispose();
    activeSession = null;
  }
  if (activeDb) {
    activeDb.close();
    activeDb = null;
  }
  useAppStore.getState().clearConnection();
});

describe("S4.3-fix-mobile-ui: local_only end-to-end main screens, capture, and zero HTTP", () => {
  test("reads & searches documents, daily outline, tasks, and spaces with zero HTTP requests when connection.status === 'unconfigured'", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP request in local_only mode"));
      },
      { preconnect: () => undefined },
    );
    try {

    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    activeDb = db;
    const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
    const session = await createLocalVaultSession({
      vaultId,
      storeHandle: handle,
      blobFs: createInMemoryBlobFs(),
    });
    activeSession = session;

    const todayIso = todayLocalDateString();
    await session.writer.upsertSpace({
      id: asSpaceId("spc_local_notes"),
      slug: "notes",
      name: "Local Notes",
    });
    await session.writer.upsertDocument({
      id: asDocumentId("doc_local_1"),
      spaceId: asSpaceId("spc_local_notes"),
      kind: "article",
      title: "Offline Field Manual",
      contentMarkdown: "Zero server required for local vault reading.",
      tags: ["local"],
    });
    await session.writer.upsertTask({
      id: asTaskId("tsk_local_1"),
      spaceId: asSpaceId("spc_local_notes"),
      title: "Pack solar charger",
      statusId: "todo",
      scheduledDate: todayIso,
    });
    await appendLocalVaultDailyNote({
      session,
      date: todayIso,
      contentMarkdown: "Morning local log entry",
      defaultSpaceName: "Inbox",
    });

    // Capture a note with no explicit spaceId (must auto-resolve/ensure local space).
    const captured = await runLocalVaultCaptureSubmit({
      session,
      form: {
        mode: "note",
        target: "inbox",
        title: "Captured Local Note",
        url: "",
        content: "Saved offline straight to local vault",
        tagsRaw: "offline,capture",
      },
      cleanContent: "Saved offline straight to local vault",
      tags: ["offline", "capture"],
      selectedSpaceId: undefined,
      hapticsEnabled: false,
      showToast: () => "toast_1",
      t: inkadeT,
    });
    expect(captured.done).toBe(true);

    // Sidecar attachment persistence works locally without server.
    const blob = await session.blobs.putBlob({
      attachmentId: "att_local_1",
      documentId: captured.bindDocumentId ?? null,
      filename: "sketch.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("local-sketch"),
    });
    expect(blob.status).toBe("local_ready");

    useAppStore.getState().setLocalVaultSession(vaultId);
    expect(useAppStore.getState().connection.status).toBe("unconfigured");
    expect(isMobileWorkspaceQueryEnabled(useAppStore.getState())).toBe(true);

    // Direct local vault adapter verification + hydration into QueryClient.
    const queryClient = new QueryClient();
    await hydrateQueryClientFromLocalVault(queryClient, session);
    const localAdapter = createLocalVaultAdapter({
      handle: session.handle,
      writer: session.writer,
    });
    const spaces = await localAdapter.spaces.list();
    const docs = await localAdapter.documents.list();
    const tasks = await readLocalVaultTasks(session.observedReplicaStore);
    const daily = await readLocalVaultDailyOutline(session.observedReplicaStore, todayIso);
    expect(spaces.length).toBeGreaterThanOrEqual(1);
    expect(docs.map((d) => d.title)).toContain("Offline Field Manual");
    expect(docs.map((d) => d.title)).toContain("Captured Local Note");
    expect(tasks.map((t) => t.title)).toContain("Pack solar charger");
    expect(daily?.nodes.map((n) => n.contentMarkdown)).toContain("Morning local log entry");

    const searchRes = await localAdapter.searchEnriched({
      query: "solar",
    });
    expect(searchRes.some((i) => i.title === "Pack solar charger")).toBe(true);

    const docSearchRes = await localAdapter.searchEnriched({
      query: "Offline Field",
    });
    expect(docSearchRes.some((i) => i.title === "Offline Field Manual")).toBe(true);

    // Drive real Library, Daily, and Tasks UI hooks under local_only provider.
    let latestLibrary: ReturnType<typeof useLibraryTabState> | null = null;
    let latestDaily: ReturnType<typeof useDailyTabState> | null = null;
    const screen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
        <LibraryProbe onState={(s) => { latestLibrary = s; }} />
        <DailyProbe onState={(s) => { latestDaily = s; }} />
        <NativeTasksList />
      </MobileSdkSyncProvider>,
      { connected: false, locale: "en-US" },
    );
    activeScreen = screen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    });

    await screen.waitFor(() =>
      Boolean(latestLibrary?.documents.some((d) => d.title === "Offline Field Manual")),
    );
    await screen.waitFor(() =>
      Boolean(latestDaily?.dailyNodes.some((n) => n.contentMarkdown === "Morning local log entry")),
    );
    await screen.waitFor(() => screen.container.textContent?.includes("Pack solar charger"));

    expect(httpCallCount).toBe(0);
    expect(useAppStore.getState().connection.status).toBe("unconfigured");
    } finally {
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });

  test("+native-intent routes auth_expired deep links to /connect?mode=reauth", () => {
    useAppStore.getState().setSessionExpired(true, "token expired");
    expect(redirectSystemPath({ path: "inkade://doc/doc_42", initial: false })).toBe(
      "/connect?mode=reauth",
    );
  });

  test("regression (Seat1 P1-A & P1-B): local_only renders task/project/document details and persists & binds capture sidecar attachments with zero HTTP", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP call"));
      },
      { preconnect: () => undefined },
    );
    try {

    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    activeDb = db;
    const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
    const session = await createLocalVaultSession({
      vaultId,
      storeHandle: handle,
      blobFs: createInMemoryBlobFs(),
    });
    activeSession = session;

    await session.writer.upsertSpace({
      id: asSpaceId("spc_detail_1"),
      slug: "field",
      name: "Field Notes",
    });
    await session.writer.upsertProject({
      id: asProjectId("prj_detail_1"),
      spaceId: asSpaceId("spc_detail_1"),
      title: "Expedition Alpha",
    });
    await session.writer.upsertDocument({
      id: asDocumentId("doc_detail_1"),
      spaceId: asSpaceId("spc_detail_1"),
      kind: "article",
      title: "Base Camp Checklist",
      contentMarkdown: "Verify compass and batteries.",
    });
    await session.writer.upsertTask({
      id: asTaskId("tsk_detail_1"),
      spaceId: asSpaceId("spc_detail_1"),
      projectId: asProjectId("prj_detail_1"),
      title: "Inspect headlamp",
      statusId: "todo",
    });

    // P1-B: stage photo via local capture media path and bind to newly captured document.
    const photoBytes = new TextEncoder().encode("offline-photo-payload-v1");
    const picked = await pickLocalVaultMediaAttachment({
      kind: "photo",
      adapter: {
        isAvailable: true,
        pickPhoto: () =>
          Promise.resolve({
            filename: "camp.jpg",
            mimeType: "image/jpeg",
            uri: "file:///tmp/camp.jpg",
            byteSize: photoBytes.byteLength,
            data: photoBytes,
          }),
      },
      session,
      showToast: () => "toast_p",
      t: inkadeT,
    });
    expect(picked.ok).toBe(true);
    expect(picked.attachment).toBeDefined();
    expect(picked.markdown).toContain("local-att://");

    const submitted = await runLocalVaultCaptureSubmit({
      session,
      form: {
        mode: "note",
        target: "inbox",
        title: "Camp Photo Note",
        url: "",
        content: `Attached snapshot\n${picked.markdown ?? ""}`,
        tagsRaw: "photo",
      },
      cleanContent: `Attached snapshot\n${picked.markdown ?? ""}`,
      tags: ["photo"],
      selectedSpaceId: asSpaceId("spc_detail_1"),
      pendingAttachments: picked.attachment ? [picked.attachment] : [],
      hapticsEnabled: false,
      showToast: () => "toast_s",
      t: inkadeT,
    });
    expect(submitted.done).toBe(true);
    expect(submitted.bindDocumentId).toBeDefined();
    const verified = await session.blobs.readVerifiedBlob(picked.attachment!.attachmentId);
    expect(verified.record.documentId).toBe(submitted.bindDocumentId ?? null);
    expect(new TextDecoder().decode(verified.bytes)).toBe("offline-photo-payload-v1");

    // P1-A: render Task Detail, Project Detail, and Document Detail under local_only.
    useAppStore.getState().setLocalVaultSession(vaultId);
    const queryClient = new QueryClient();
    const screen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
        <MobileTaskDetailScreen taskId="tsk_detail_1" />
        <MobileProjectDetailScreen projectId={asProjectId("prj_detail_1")} />
        <DocumentDetailProbe documentId={asDocumentId("doc_detail_1")} />
      </MobileSdkSyncProvider>,
      { connected: false, locale: "en-US" },
    );
    activeScreen = screen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    });

    await screen.waitFor(() =>
      Boolean(
        screen.container.textContent?.includes("Inspect headlamp") &&
          screen.container.textContent?.includes("Expedition Alpha") &&
          screen.container.textContent?.includes("Base Camp Checklist"),
      ),
    );
    expect(screen.container.textContent).not.toContain("Unable to load document");
    expect(httpCallCount).toBe(0);
    } finally {
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });

  test("regression C1: useWorkspaceAdapterValue with an inline arrow reader reads exactly once without a re-render loop", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    activeDb = db;
    const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
    const session = await createLocalVaultSession({
      vaultId,
      storeHandle: handle,
      blobFs: createInMemoryBlobFs(),
    });
    activeSession = session;
    const localAdapter = createLocalVaultAdapter({
      handle: session.handle,
      writer: session.writer,
    });
    let renderCount = 0;
    let readCount = 0;

    function InlineReaderProbe(): ReactElement {
      renderCount += 1;
      const value = useWorkspaceAdapterValue(
        localAdapter,
        true,
        (adapter) => {
          readCount += 1;
          return Promise.resolve(adapter ? ["ok"] : []);
        },
        [] as readonly string[],
        "inline-reader-loop-regression",
      );
      return (
        <div data-testid="inline-reader-probe">
          {value.isPending ? "pending" : "ready"}
        </div>
      );
    }

    const screen = await renderMobileScreen(<InlineReaderProbe />);
    activeScreen = screen;
    await screen.waitFor(() =>
      screen.getByTestId("inline-reader-probe").textContent === "ready" ? true : null,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(readCount).toBe(1);
    expect(renderCount).toBeLessThanOrEqual(4);
  });

  test("L5-P0-1: local_only markdown save persists content and plain contentText while preserving metadata with zero HTTP", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP call in local_only save"));
      },
      { preconnect: () => undefined },
    );
    try {
      const vaultId = createLocalVaultId();
      const db = new Database(":memory:");
      activeDb = db;
      const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
      const session = await createLocalVaultSession({
        vaultId,
        storeHandle: handle,
        blobFs: createInMemoryBlobFs(),
      });
      activeSession = session;
      const docId = asDocumentId("doc_local_save_1");
      await session.writer.upsertDocument({
        id: docId,
        spaceId: asSpaceId("spc_local_save"),
        kind: "article",
        title: "Local Save Doc",
        contentMarkdown: "# Original\n\nOriginal body.",
        tags: ["local", "save"],
        docStatus: "draft",
        slug: "local-save-doc",
        sourceUrl: "https://example.com/local-save",
        sourceMeta: { url: "https://example.com/local-save" },
        icon: "note",
        pinned: true,
        properties: { priority: "high" },
        aliases: ["Local Save"],
        triage: {
          archived: false,
          snoozedUntil: null,
          markedUnread: false,
          noteMarkdown: "triage note",
        },
        readingMinutes: 2,
      });
      const initialEntity = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.Document,
        docId,
      );
      if (!initialEntity) throw new Error("missing local document");
      const document = normalizeLocalVaultDocument(initialEntity.data, initialEntity.version ?? 1);
      if (!document) throw new Error("failed to normalize local document");

      const queryClient = new QueryClient();
      const latestDraftRef: MutableRefObject<string | null> = { current: document.contentMarkdown };
      const canvasRef: RefObject<EditorCanvasWebViewHandle | null> = { current: null };
      let lifecycle: DocumentSaveLifecycle | null = null;
      const screen = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
          <SessionGatedSaveLifecycleProbe
            document={document}
            latestDraftRef={latestDraftRef}
            canvasRef={canvasRef}
            onLifecycle={(next) => {
              lifecycle = next;
            }}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = screen;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => (lifecycle ? screen.getByTestId("save-lifecycle-probe") : null));

      const updatedMarkdown = "# Updated Local Heading\n\n**Bold** local body with [link](https://example.com).";
      act(() => {
        lifecycle!.setIsDirty(true);
        lifecycle!.handleSaveMarkdown({
          documentId: document.id,
          markdown: updatedMarkdown,
          expectedVersion: document.version,
        });
      });
      await screen.waitFor(async () => {
        const row = await session.observedReplicaStore.getEntity(
          CORE_ENTITY_TYPES.byKey.Document,
          docId,
        );
        if (!row) return null;
        const data = row.data as Record<string, unknown>;
        return data["contentMarkdown"] === updatedMarkdown &&
          data["contentText"] === stripMarkdownToPlainText(updatedMarkdown)
          ? true
          : null;
      });
      const persisted = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.Document,
        docId,
      );
      const data = persisted?.data as Record<string, unknown>;
      expect(data["tags"]).toEqual(["local", "save"]);
      expect(data["docStatus"]).toBe("draft");
      expect(data["slug"]).toBe("local-save-doc");
      expect(data["sourceUrl"]).toBe("https://example.com/local-save");
      expect(data["sourceMeta"]).toEqual({ url: "https://example.com/local-save" });
      expect(data["icon"]).toBe("note");
      expect(data["pinned"]).toBe(true);
      expect(data["properties"]).toEqual({ priority: "high" });
      expect(data["aliases"]).toEqual(["Local Save"]);
      expect(data["triage"]).toMatchObject({ noteMarkdown: "triage note" });
      expect(data["readingMinutes"]).toBe(2);
      await screen.waitFor(() => (lifecycle!.isDirty === false ? true : null));
      const ownerKey = resolveMobileCrashDraftOwnerKeyFn();
      expect(ownerKey).toBe(`local::${vaultId}`);
      const draftKey = buildMobileCrashDraftKvKey(docId, ownerKey ?? "");
      await screen.waitFor(() => (readKvString(draftKey) === null ? true : null));
      expect(httpCallCount).toBe(0);
    } finally {
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });

  test("L5-P0-1: local_only outline batch create/update/move/delete and Daily todo toggle persist with zero HTTP", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP call in local_only outline"));
      },
      { preconnect: () => undefined },
    );
    try {
      const vaultId = createLocalVaultId();
      const db = new Database(":memory:");
      activeDb = db;
      const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
      const session = await createLocalVaultSession({
        vaultId,
        storeHandle: handle,
        blobFs: createInMemoryBlobFs(),
      });
      activeSession = session;
      const docId = asDocumentId("doc_local_outline_save_1");
      await session.writer.upsertDocument({
        id: docId,
        spaceId: asSpaceId("spc_local_outline"),
        kind: "outline",
        title: "Local Outline Doc",
        contentMarkdown: "",
      });
      await session.writer.patchOutlineNodes(docId, [
        {
          op: "upsert",
          node: {
            id: "nod_existing_1",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Existing node",
            noteMarkdown: "Keep note",
            checked: false,
            collapsed: true,
          },
        },
        {
          op: "upsert",
          node: { id: "nod_delete_root", parentNodeId: null, orderKey: "a1", contentMarkdown: "Delete root" },
        },
        {
          op: "upsert",
          node: {
            id: "nod_delete_child",
            parentNodeId: "nod_delete_root",
            orderKey: "a0",
            contentMarkdown: "Delete child",
          },
        },
      ]);
      const initialEntity = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.Document,
        docId,
      );
      if (!initialEntity) throw new Error("missing local outline document");
      const document = normalizeLocalVaultDocument(initialEntity.data, initialEntity.version ?? 1);
      if (!document) throw new Error("failed to normalize local outline document");

      const queryClient = new QueryClient();
      const latestDraftRef: MutableRefObject<string | null> = { current: document.contentMarkdown };
      const canvasRef: RefObject<EditorCanvasWebViewHandle | null> = { current: null };
      let lifecycle: DocumentSaveLifecycle | null = null;
      const screen = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
          <SessionGatedSaveLifecycleProbe
            document={document}
            latestDraftRef={latestDraftRef}
            canvasRef={canvasRef}
            onLifecycle={(next) => {
              lifecycle = next;
            }}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = screen;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => (lifecycle ? screen.getByTestId("save-lifecycle-probe") : null));

      let batchResult: BatchOutlineNodesResult | null = null;
      await act(async () => {
        const returned = lifecycle!.handleOutlineBatch({
          documentId: docId,
          operations: [
            {
              op: "create",
              tempId: "tmp_root",
              parentNodeId: null,
              contentMarkdown: "Root created",
              checked: null,
              collapsed: false,
              authorType: "human",
            },
            {
              op: "create",
              tempId: "tmp_child",
              parentNodeId: "tmp_root",
              contentMarkdown: "Child created",
              noteMarkdown: "Child note",
              checked: false,
              collapsed: false,
              authorType: "human",
            },
            {
              op: "update",
              nodeId: asOutlineNodeId("nod_existing_1"),
              contentMarkdown: "Existing updated",
            },
            {
              op: "move",
              nodeId: asOutlineNodeId("nod_existing_1"),
              parentNodeId: "tmp_root",
              afterNodeId: "tmp_child",
            },
            {
              op: "delete",
              nodeId: asOutlineNodeId("nod_delete_root"),
            },
          ],
        });
        const awaited = await returned;
        if (awaited) batchResult = awaited;
      });
      if (!batchResult) throw new Error("expected structured outline batch result");
      const resolvedBatch: BatchOutlineNodesResult = batchResult;
      const rootId = resolvedBatch.tempIdMap["tmp_root"];
      const childId = resolvedBatch.tempIdMap["tmp_child"];
      if (!rootId || !childId) throw new Error("expected tempIdMap entries");
      expect(resolvedBatch.nodes.find((node) => node.id === rootId)?.contentMarkdown).toBe("Root created");
      expect(resolvedBatch.nodes.find((node) => node.id === childId)?.noteMarkdown).toBe("Child note");
      const updatedNode = resolvedBatch.nodes.find((node) => node.id === "nod_existing_1");
      expect(updatedNode?.contentMarkdown).toBe("Existing updated");
      expect(updatedNode?.noteMarkdown).toBe("Keep note");
      expect(updatedNode?.collapsed).toBe(true);
      expect(updatedNode?.parentNodeId).toBe(rootId);
      expect(resolvedBatch.nodes.some((node) => node.id === "nod_delete_root")).toBe(false);
      expect(resolvedBatch.deletedIds).toContain(asOutlineNodeId("nod_delete_root"));
      expect(resolvedBatch.deletedIds).toContain(asOutlineNodeId("nod_delete_child"));

      const persistedRoot = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        rootId,
      );
      expect((persistedRoot?.data as Record<string, unknown>)["contentMarkdown"]).toBe("Root created");
      const persistedExisting = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        asOutlineNodeId("nod_existing_1"),
      );
      const existingData = persistedExisting?.data as Record<string, unknown>;
      expect(existingData["contentMarkdown"]).toBe("Existing updated");
      expect(existingData["noteMarkdown"]).toBe("Keep note");
      expect(existingData["collapsed"]).toBe(true);
      expect(existingData["parentNodeId"]).toBe(rootId);
      const persistedDeleted = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        asOutlineNodeId("nod_delete_root"),
      );
      expect(typeof (persistedDeleted?.data as Record<string, unknown>)["deletedAt"]).toBe("string");
      const persistedDeletedChild = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        asOutlineNodeId("nod_delete_child"),
      );
      expect(typeof (persistedDeletedChild?.data as Record<string, unknown>)["deletedAt"]).toBe("string");

      // Daily todo toggle uses the same local vault writer and never calls the remote outline batch.
      const dailyDate = "2026-12-23";
      const dailyDocId = asDocumentId("doc_local_daily_1");
      await session.writer.upsertDocument({
        id: dailyDocId,
        spaceId: asSpaceId("spc_local_outline"),
        kind: "outline",
        title: dailyDate,
        dailyDate,
        contentMarkdown: "",
      });
      await session.writer.patchOutlineNodes(dailyDocId, [
        {
          op: "upsert",
          node: {
            id: "nod_daily_todo_1",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Local daily todo",
            noteMarkdown: "Keep daily note",
            checked: false,
            collapsed: true,
          },
        },
      ]);
      const daily = await readLocalVaultDailyOutline(session.observedReplicaStore, dailyDate);
      if (!daily) throw new Error("missing local daily outline");
      await activeScreen.unmount();
      activeScreen = null;
      const dailyScreen = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={new QueryClient()}>
          <DailyOutlineStreamComponent
            documentId={dailyDocId}
            dailyDate={dailyDate}
            selectedDate={dailyDate}
            nodes={daily.nodes}
            isLoading={false}
            canWrite
            onOpenFullEdit={() => undefined}
            onOpenWikilink={() => undefined}
            onClickTag={() => undefined}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = dailyScreen;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await dailyScreen.waitFor(() =>
        dailyScreen.queryByText("Local daily todo") !== null ? true : null,
      );
      const checkbox = dailyScreen.getByAriaLabel(enUS.outline.todoMarkCompleteAria);
      expect(checkbox.getAttribute("aria-checked")).toBe("false");
      await dailyScreen.press(checkbox);
      await dailyScreen.waitFor(async () => {
        const row = await session.observedReplicaStore.getEntity(
          CORE_ENTITY_TYPES.byKey.OutlineNode,
          asOutlineNodeId("nod_daily_todo_1"),
        );
        const nodeData = row?.data as Record<string, unknown> | undefined;
        return nodeData?.["checked"] === true ? true : null;
      });
      const toggledRow = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        asOutlineNodeId("nod_daily_todo_1"),
      );
      const toggledData = toggledRow?.data as Record<string, unknown>;
      expect(toggledData["checked"]).toBe(true);
      expect(toggledData["contentMarkdown"]).toBe("Local daily todo");
      expect(toggledData["noteMarkdown"]).toBe("Keep daily note");
      expect(toggledData["collapsed"]).toBe(true);
      expect(httpCallCount).toBe(0);
    } finally {
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });

  test("L5-P0-1/L5-P3-5: local_only crash drafts are vault-isolated and recover after simulated restart with zero HTTP", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP call in local_only crash draft"));
      },
      { preconnect: () => undefined },
    );
    setMobileDraftSafetyControllerForTesting(null);
    const vault1 = createLocalVaultId();
    const ownerKey1 = `local::${vault1}`;
    const docId = asDocumentId("doc_local_crash_1");
    const draftKey = buildMobileCrashDraftKvKey(docId, ownerKey1);
    removeKvKey(draftKey);
    try {
      const db = new Database(":memory:");
      activeDb = db;
      const handle = await openLocalVaultStore(vault1, { executor: createBunSqliteExecutor(db) });
      const session = await createLocalVaultSession({
        vaultId: vault1,
        storeHandle: handle,
        blobFs: createInMemoryBlobFs(),
      });
      activeSession = session;
      await session.writer.upsertDocument({
        id: docId,
        spaceId: asSpaceId("spc_local_crash"),
        kind: "article",
        title: "Crash Local",
        contentMarkdown: "# Saved local body",
      });
      const initialEntity = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.Document,
        docId,
      );
      if (!initialEntity) throw new Error("missing local crash document");
      const document = normalizeLocalVaultDocument(initialEntity.data, initialEntity.version ?? 1);
      if (!document) throw new Error("failed to normalize local crash document");

      const latestDraftRef: MutableRefObject<string | null> = { current: document.contentMarkdown };
      const canvasRef: RefObject<EditorCanvasWebViewHandle | null> = { current: null };
      let lifecycle: DocumentSaveLifecycle | null = null;
      const screen = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={new QueryClient()}>
          <SessionGatedSaveLifecycleProbe
            document={document}
            latestDraftRef={latestDraftRef}
            canvasRef={canvasRef}
            onLifecycle={(next) => {
              lifecycle = next;
            }}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = screen;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vault1);
      });
      await screen.waitFor(() => (lifecycle ? screen.getByTestId("save-lifecycle-probe") : null));
      expect(resolveMobileCrashDraftOwnerKeyFn()).toBe(ownerKey1);

      const unsavedDraft = "# Unsaved local draft\n\nRecover me";
      act(() => {
        lifecycle!.setIsDirty(true);
        latestDraftRef.current = unsavedDraft;
      });
      await act(async () => {
        emitMockAppStateChange("background");
        await Promise.resolve();
      });
      await screen.waitFor(() => (readKvString(draftKey) !== null ? true : null));
      const rawPersisted = readKvString(draftKey);
      const persisted = JSON.parse(rawPersisted ?? "{}") as Record<string, unknown>;
      expect(persisted["docId"]).toBe(docId);
      expect(persisted["markdown"]).toBe(unsavedDraft);
      expect(persisted["ownerKey"]).toBe(ownerKey1);
      expect(persisted["origin"]).toBe("local_standalone");
      expect(persisted["derivedFromServerReplica"]).toBe(false);
      expect(persisted["serverEntityId"]).toBeNull();

      await screen.unmount();
      activeScreen = null;
      const vault2 = createLocalVaultId();
      act(() => {
        useAppStore.getState().setLocalVaultSession(vault2);
      });
      expect(resolveMobileCrashDraftOwnerKeyFn()).toBe(`local::${vault2}`);
      expect(readCrashDraftFn(docId, { ownerKey: `local::${vault2}` })).toBeNull();
      expect(readCrashDraftFn(docId, { ownerKey: ownerKey1 })?.markdown).toBe(unsavedDraft);
      act(() => {
        useAppStore.getState().setLocalVaultSession(vault1);
      });
      latestDraftRef.current = document.contentMarkdown;
      let reopenedLifecycle: DocumentSaveLifecycle | null = null;
      const reopened = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={new QueryClient()}>
          <SessionGatedSaveLifecycleProbe
            document={document}
            latestDraftRef={latestDraftRef}
            canvasRef={canvasRef}
            onLifecycle={(next) => {
              reopenedLifecycle = next;
            }}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = reopened;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vault1);
      });
      await reopened.waitFor(() => {
        const probe = reopened.queryByTestId("save-lifecycle-probe");
        return probe?.getAttribute("data-recoverable") === unsavedDraft ? probe : null;
      });
      expect(reopenedLifecycle!.recoverableDraft?.markdown).toBe(unsavedDraft);
      expect(httpCallCount).toBe(0);
    } finally {
      removeKvKey(draftKey);
      emitMockAppStateChange("active");
      setMobileDraftSafetyControllerForTesting(null);
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });

  test("L5-P1-1/2/3 & L5-P2-8: local_only enables writeAccess, SpaceHub, ProjectFormSheet create/edit/archive, and full-field task fidelity with zero HTTP", async () => {
    const prevFetch = globalThis.fetch;
    let httpCallCount = 0;
    globalThis.fetch = Object.assign(
      () => {
        httpCallCount += 1;
        return Promise.reject(new Error("Unexpected HTTP call in Wave 3B local_only regression"));
      },
      { preconnect: () => undefined },
    );
    try {
      const { resolveMobileWriteAccess } = await import("../../src/lib/useMobileWriteAccess.ts");
      const { MobileSpaceHubScreen } = await import("../../src/features/spaces/MobileSpaceHubScreen.tsx");
      const { NativeProjectsList } = await import("../../src/features/projects/NativeProjectsList.tsx");
      const { buildLocalVaultTaskUpsertInput } = await import("../../src/features/tasks/useMobileTaskActions.ts");
      const { TaskDetailMetaSection } = await import("../../src/features/tasks/TaskDetailMetaSection.tsx");
      const { asProjectMilestoneId, asUserId, asWorkflowStateId, isClientDeterministicId, ID_PREFIXES } = await import("@inkade/core");

      // L5-P1-1: pure resolveMobileWriteAccess in local_only writable vs read-only
      const writableAccess = resolveMobileWriteAccess({
        connection: { status: "unconfigured" },
        isOnline: false,
        sessionMode: "local_only",
        localVaultWritable: true,
      });
      expect(writableAccess.canWrite).toBe(true);
      expect(writableAccess.canAppend).toBe(true);
      expect(writableAccess.canHardDelete).toBe(true);
      expect(writableAccess.canWriteInSpace("spc_any")).toBe(true);
      const readonlyAccess = resolveMobileWriteAccess({
        connection: { status: "unconfigured" },
        isOnline: false,
        sessionMode: "local_only",
        localVaultWritable: false,
      });
      expect(readonlyAccess.canWrite).toBe(false);
      expect(readonlyAccess.canWriteInSpace("spc_any")).toBe(false);

      const vaultId = createLocalVaultId();
      const db = new Database(":memory:");
      activeDb = db;
      const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
      const session = await createLocalVaultSession({
        vaultId,
        storeHandle: handle,
        blobFs: createInMemoryBlobFs(),
      });
      activeSession = session;

      const spaceId = asSpaceId("spc_hub_w3b");
      await session.writer.upsertSpace({ id: spaceId, slug: "hub", name: "Local Hub" });
      await session.writer.upsertDocument({
        id: asDocumentId("doc_hub_w3b"),
        spaceId,
        kind: "article",
        title: "Hub Field Note",
        contentMarkdown: "Body in local hub.",
      });
      await session.writer.upsertProject({
        id: asProjectId("prj_hub_w3b"),
        spaceId,
        name: "Hub Project",
        keyPrefix: "HUB",
      });
      await session.writer.upsertTask({
        id: asTaskId("tsk_hub_w3b"),
        spaceId,
        projectId: asProjectId("prj_hub_w3b"),
        milestoneId: asProjectMilestoneId("mls_local_keep"),
        parentTaskId: asTaskId("tsk_parent_keep"),
        title: "Hub Task",
        statusId: "todo",
        dueTimeMin: 600,
        scheduledEndDate: "2026-12-30",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 45,
        timezone: "Asia/Shanghai",
        recurrenceRule: "FREQ=DAILY",
        recurrenceMode: "schedule",
        estimate: 2,
        assigneeId: asUserId("usr_local_1"),
        sourceKind: "native",
        properties: { customKey: "keep" },
      });

      const taskEntity = await session.observedReplicaStore.getEntity(
        CORE_ENTITY_TYPES.byKey.Task,
        asTaskId("tsk_hub_w3b"),
      );
      const { normalizeLocalVaultTask } = await import("../../src/shell/local-vault-queries.ts");
      const fullTask = normalizeLocalVaultTask(taskEntity!.data, 1)!;

      // L5-P1-3: full-field fidelity + explicit null clear
      const upsertPayload = buildLocalVaultTaskUpsertInput(fullTask, {
        title: "Hub Task Renamed",
        dueDate: null,
        scheduledSlot: null,
      });
      expect(upsertPayload.milestoneId).toBe(asProjectMilestoneId("mls_local_keep"));
      expect(upsertPayload.parentTaskId).toBe(asTaskId("tsk_parent_keep"));
      expect(upsertPayload.dueTimeMin).toBe(600);
      expect(upsertPayload.scheduledEndDate).toBe("2026-12-30");
      expect(upsertPayload.scheduledSlot).toBeNull();
      expect(upsertPayload.scheduledStartMin).toBe(540);
      expect(upsertPayload.durationMin).toBe(45);
      expect(upsertPayload.timezone).toBe("Asia/Shanghai");
      expect(upsertPayload.recurrenceRule).toBe("FREQ=DAILY");
      expect(upsertPayload.recurrenceMode).toBe("schedule");
      expect(upsertPayload.estimate).toBe(2);
      expect(upsertPayload.assigneeId).toBe(asUserId("usr_local_1"));
      expect(upsertPayload.properties).toEqual({ customKey: "keep" });
      expect(upsertPayload.dueDate).toBeNull();

      // L5-P1-2: MobileSpaceHubScreen renders local docs/tasks/projects and toggles task
      // L5-P1-1: NativeProjectsList enables Create button and persists project via localVaultSession
      // L5-P2-8: TaskDetailMetaSection shows honest local milestone unavailable message
      useAppStore.getState().setLocalVaultSession(vaultId);
      const screen = await renderMobileScreen(
        <MobileSdkSyncProvider localVaultSession={session} queryClient={new QueryClient()}>
          <MobileSpaceHubScreen spaceId={spaceId} />
          <NativeProjectsList spaceId={spaceId} />
          <TaskDetailMetaSection
            task={{ ...fullTask, statusId: asWorkflowStateId("todo") }}
            todayIso={todayLocalDateString()}
            isCompleted={false}
            onDeferTomorrow={() => undefined}
            onChangePriority={() => undefined}
          />
        </MobileSdkSyncProvider>,
        { connected: false, locale: "en-US" },
      );
      activeScreen = screen;
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
      });

      await screen.waitFor(() => screen.queryByTestId("space-hub-doc-doc_hub_w3b"));
      expect(screen.getByTestId("space-hub-header").textContent).toContain("Local Hub");

      // Honest milestone status (never fake "No milestone")
      const milestoneRow = await screen.waitFor(() => screen.queryByTestId("task-detail-milestone-row"));
      expect(milestoneRow.textContent).toContain("mls_local_keep");
      expect(milestoneRow.textContent).not.toContain(enUS.tasks.noMilestoneOption);

      // Toggle task in Space Hub
      await screen.press(screen.getByTestId("space-hub-tab-tasks"));
      await screen.waitFor(() => screen.queryByTestId("space-hub-task-tsk_hub_w3b"));
      await screen.press(screen.getByAriaLabel(enUS.tasks.toggleTaskAria.replace("{{title}}", "Hub Task")));
      await screen.waitFor(async () => {
        const updated = await session.observedReplicaStore.getEntity(
          CORE_ENTITY_TYPES.byKey.Task,
          asTaskId("tsk_hub_w3b"),
        );
        return (updated?.data as Record<string, unknown> | undefined)?.["completedAt"] ? true : null;
      });

      // Create project locally via NativeProjectsList + ProjectFormSheet
      const createBtn = await screen.waitFor(() => screen.queryByTestId("projects-create-btn"));
      await screen.press(createBtn);
      await screen.waitFor(() => screen.queryByTestId("project-form-sheet"));
      await screen.changeText(
        screen.getByTestId("project-form-name-input") as HTMLInputElement,
        "Local Vault Alpha",
      );
      await screen.press(screen.getByTestId("project-form-submit-btn"));
      await screen.waitFor(async () => {
        const projects = await session.observedReplicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Project);
        return projects.find((p) => (p.data as Record<string, unknown>)["name"] === "Local Vault Alpha") ?? null;
      });
      const allProjects = await session.observedReplicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Project);
      const createdProj = allProjects.find(
        (p) => (p.data as Record<string, unknown>)["name"] === "Local Vault Alpha",
      );
      expect(isClientDeterministicId(ID_PREFIXES.project, createdProj?.entityId)).toBe(true);
      expect(httpCallCount).toBe(0);
    } finally {
      if (activeScreen) {
        await activeScreen.unmount();
        activeScreen = null;
      }
      globalThis.fetch = prevFetch;
    }
  });
});
