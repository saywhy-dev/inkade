import { Database } from "bun:sqlite";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  todayLocalDateString,
  type DocumentId,
} from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { QueryClient } from "@tanstack/react-query";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { act } from "react";
import { createLocalVaultSession, type LocalVaultSession } from "../../src/api/local-vault-session.ts";
import {
  hydrateQueryClientFromLocalVault,
  readLocalVaultDailyOutline,
  readLocalVaultDocuments,
  readLocalVaultSpaces,
  readLocalVaultTasks,
  searchLocalVault,
} from "../../src/shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../src/shell/mobile-session-mode.ts";
import { createLocalVaultId } from "../../src/storage/local-vault-id.ts";
import type { LocalVaultFileSystem } from "../../src/storage/local-vault-blobs.ts";
import { openLocalVaultStore } from "../../src/storage/local-vault-store.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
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

    // Direct local vault query verification + hydration into QueryClient.
    const queryClient = new QueryClient();
    await hydrateQueryClientFromLocalVault(queryClient, session);
    const spaces = await readLocalVaultSpaces(session.observedReplicaStore);
    const docs = await readLocalVaultDocuments(session.observedReplicaStore);
    const tasks = await readLocalVaultTasks(session.observedReplicaStore);
    const daily = await readLocalVaultDailyOutline(session.observedReplicaStore, todayIso);
    expect(spaces.length).toBeGreaterThanOrEqual(1);
    expect(docs.map((d) => d.title)).toContain("Offline Field Manual");
    expect(docs.map((d) => d.title)).toContain("Captured Local Note");
    expect(tasks.map((t) => t.title)).toContain("Pack solar charger");
    expect(daily?.nodes.map((n) => n.contentMarkdown)).toContain("Morning local log entry");

    const searchRes = await searchLocalVault(session, {
      query: "solar",
      kindFilter: "all",
    });
    expect(searchRes.items.some((i) => i.title === "Pack solar charger")).toBe(true);

    const docSearchRes = await searchLocalVault(session, {
      query: "Offline Field",
      kindFilter: "all",
    });
    expect(docSearchRes.items.some((i) => i.title === "Offline Field Manual")).toBe(true);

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
});
