import { Database } from "bun:sqlite";
import { asTaskId, type SyncMutationOp } from "@inkade/core";
import type { WorkspaceDataAdapter } from "@inkade/client-runtime";
import { MemoryReplicaStore, type SqliteExecutor, type SyncEngine } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act } from "react";
import { createLocalVaultSession, type LocalVaultSession } from "../api/local-vault-session.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { openLocalVaultStore } from "../storage/local-vault-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { renderMobileScreen, type RenderedMobileScreen } from "../test-utils/rn-screen-harness.tsx";
import {
  createMobileConnectedAdapter,
  MobileSdkSyncProvider,
  useOptionalWorkspaceDataAdapter,
  useWorkspaceDataAdapter,
} from "./index.ts";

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
      return Promise.resolve((stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null) ?? null);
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

async function openTestLocalSession(): Promise<LocalVaultSession> {
  const db = new Database(":memory:");
  openDbs.push(db);
  const vaultId = createLocalVaultId();
  const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
  const session = await createLocalVaultSession({ vaultId, storeHandle: handle });
  sessionsToDispose.push(session);
  return session;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  for (const session of sessionsToDispose.splice(0)) {
    await session.dispose();
  }
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  useAppStore.getState().clearConnection();
});

describe("MobileSdkSyncProvider WorkspaceDataAdapter context (Slice 4.1b)", () => {
  test("useOptionalWorkspaceDataAdapter returns null outside provider and useWorkspaceDataAdapter throws", async () => {
    let optionalValue: WorkspaceDataAdapter | null = null;
    function OptionalProbe() {
      optionalValue = useOptionalWorkspaceDataAdapter();
      return null;
    }
    activeScreen = await renderMobileScreen(<OptionalProbe />, { connected: false });
    expect(optionalValue).toBeNull();
    await activeScreen.unmount();
    activeScreen = null;

    let caught: unknown = null;
    const origError = console.error;
    console.error = () => undefined;
    try {
      function StrictProbe() {
        useWorkspaceDataAdapter();
        return null;
      }
      try {
        activeScreen = await renderMobileScreen(<StrictProbe />, { connected: false });
      } catch (err) {
        caught = err;
      }
    } finally {
      console.error = origError;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("MobileSdkSyncProvider");
  });

  test("injects LocalVaultAdapter in local_only mode and ConnectedSyncAdapter in connected mode", async () => {
    const session = await openTestLocalSession();
    const queryClient = new QueryClient();
    const observed: { mode: string | null; strictAdapter: WorkspaceDataAdapter | null } = {
      mode: null,
      strictAdapter: null,
    };

    function StrictConsumer() {
      observed.strictAdapter = useWorkspaceDataAdapter();
      return null;
    }

    function ModeProbe() {
      const optional = useOptionalWorkspaceDataAdapter();
      observed.mode = optional?.mode ?? null;
      return optional ? <StrictConsumer /> : null;
    }

    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session} queryClient={queryClient}>
        <ModeProbe />
      </MobileSdkSyncProvider>,
      { connected: false },
    );
    act(() => {
      useAppStore.getState().setLocalVaultSession(session.vaultId);
    });
    expect(observed.mode).toBe("local_only");
    expect(observed.strictAdapter?.mode).toBe("local_only");
    if (!observed.strictAdapter) {
      throw new Error("expected local_only WorkspaceDataAdapter");
    }

    // Local daily append auto-creates the default local space via getDefaultSpaceName.
    const dailyRes = await observed.strictAdapter.daily.append("2026-12-24", {
      contentMarkdown: "Adapter daily note",
    });
    expect(dailyRes.created).toBe(true);
    const spaces = await observed.strictAdapter.spaces.list({ includeArchived: false });
    expect(spaces).toHaveLength(1);
    await activeScreen.unmount();
    activeScreen = null;

    const connected: { mode: string | null } = { mode: null };
    function ConnectedProbe() {
      connected.mode = useWorkspaceDataAdapter().mode;
      return null;
    }
    activeScreen = await renderMobileScreen(
      <MobileSdkSyncProvider queryClient={queryClient}>
        <ConnectedProbe />
      </MobileSdkSyncProvider>,
      { connected: true },
    );
    expect(connected.mode).toBe("connected");
  });

  test("createMobileConnectedAdapter falls back to object.patch enqueue for pre-bootstrap tasks missing from replicaStore", async () => {
    const replicaStore = new MemoryReplicaStore("ns_preboot_task");
    const enqueued: SyncMutationOp[] = [];
    let notifyCount = 0;
    const fakeEngine = {
      enqueueMutationWithProjection: (input: { readonly op: SyncMutationOp }) => {
        enqueued.push(input.op);
        return Promise.resolve({ records: [] });
      },
      subscribeReplicaDelta: () => () => undefined,
      getState: () => ({ online: true, bootstrapComplete: false }),
    } as unknown as SyncEngine;

    const adapter = createMobileConnectedAdapter({
      engine: fakeEngine,
      replicaStore,
    });
    const unsub = adapter.subscribe(() => {
      notifyCount += 1;
    });
    try {
      const taskId = asTaskId("tsk_preboot_1");
      await adapter.tasks.update(taskId, { scheduledDate: "2026-12-24", expectedVersion: 3 });
      await adapter.tasks.complete(taskId, true);
      expect(enqueued).toEqual([
        {
          op: "object.patch",
          entityType: "task",
          entityId: taskId,
          expectedVersion: 3,
          patch: { scheduledDate: "2026-12-24", expectedVersion: 3 },
        },
        {
          op: "object.patch",
          entityType: "task",
          entityId: taskId,
          expectedVersion: 1,
          patch: { completed: true },
        },
      ]);
      expect(notifyCount).toBe(2);
    } finally {
      unsub();
    }
  });
});
