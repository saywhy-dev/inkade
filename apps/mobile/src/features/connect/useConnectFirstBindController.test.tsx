import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import { act } from "react";
import type { LocalVaultSession } from "../../api/local-vault-session.ts";
import type { VerifiedFirstBindTarget } from "../../api/useConnectForm.ts";
import * as credentialsMod from "../../storage/credentials.ts";
import { openFirstBindMigrationStore } from "../../storage/first-bind-migration-store.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { removeKvKey } from "../../storage/kv.ts";
import { createLocalVaultId } from "../../storage/local-vault-id.ts";
import {
  readActiveSessionModeIntent,
  readFirstBindMigrationCheckpoint,
  readLocalVaultRegistry,
  registerLocalVault,
  writeActiveSessionModeIntent,
  writeFirstBindMigrationCheckpoint,
} from "../../storage/local-vault-registry.ts";
import {
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "../../storage/local-vault-store.ts";
import { useAppStore } from "../../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../../store/whoami-cache.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import type {
  useConnectFirstBindController as UseConnectFirstBindControllerFn,
  UseConnectFirstBindControllerOptions,
} from "./useConnectFirstBindController.ts";

let activeScreen: RenderedMobileScreen | null = null;
let createLocalVaultSessionFn: typeof import("../../api/local-vault-session.ts").createLocalVaultSession;
let MobileSdkSyncProviderComp: typeof import("../../providers/MobileSdkSyncProvider.tsx").MobileSdkSyncProvider;
let useConnectFirstBindControllerFn: typeof UseConnectFirstBindControllerFn;

function createInMemoryExecutor(db: Database) {
  type SqlBindings = Parameters<ReturnType<Database["prepare"]>["run"]>;
  return {
    exec: (sql: string) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql: string, params: readonly unknown[] = []) => {
      const info = db.prepare(sql).run(...(params as SqlBindings));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get: <T,>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
    all: <T,>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
  };
}

function makeVerifiedTarget(
  state: "truly_empty" | "has_user_content" = "truly_empty",
): VerifiedFirstBindTarget {
  const whoami = createOfflineFallbackWhoami("local-auto");
  return {
    baseUrl: "https://remote.inkade.test",
    authMode: "local-auto",
    authHeaders: {},
    whoami,
    binding: {
      targetOrigin: "https://remote.inkade.test",
      serverInstanceId: "srv_1",
      workspaceId: whoami.workspaceId,
      principalKey: "token:tok_1",
    },
    preflight: {
      workspaceId: whoami.workspaceId,
      state,
      pristineSeedDocuments: [],
      userDocumentCount: state === "has_user_content" ? 2 : 0,
      userTaskCount: 0,
      userProjectCount: 0,
    },
    canWrite: true,
  };
}

type ControllerReturn = ReturnType<typeof UseConnectFirstBindControllerFn>;

function createHarness(
  onCtrl: (ctrl: ControllerReturn) => void,
  opts?: Partial<UseConnectFirstBindControllerOptions>,
) {
  return function Harness() {
    const ctrl = useConnectFirstBindControllerFn({
      isReauth: false,
      ...opts,
    });
    onCtrl(ctrl);
    return <div data-testid="ctrl-phase">{ctrl.pendingCheckpoint?.phase ?? "none"}</div>;
  };
}

async function mountControllerScreen(
  session: LocalVaultSession,
  onCtrl: (ctrl: ControllerReturn) => void,
  opts?: Partial<UseConnectFirstBindControllerOptions>,
): Promise<RenderedMobileScreen> {
  const Harness = createHarness(onCtrl, opts);
  const screen = await renderMobileScreen(
    <MobileSdkSyncProviderComp localVaultSession={session}>
      <Harness />
    </MobileSdkSyncProviderComp>,
    { connected: false },
  );
  activeScreen = screen;
  return screen;
}

describe("useConnectFirstBindController (Wave 3A Lane 2)", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
    const [sessionMod, providerMod, ctrlMod] = await Promise.all([
      import("../../api/local-vault-session.ts"),
      import("../../providers/MobileSdkSyncProvider.tsx"),
      import("./useConnectFirstBindController.ts"),
    ]);
    createLocalVaultSessionFn = sessionMod.createLocalVaultSession;
    MobileSdkSyncProviderComp = providerMod.MobileSdkSyncProvider;
    useConnectFirstBindControllerFn = ctrlMod.useConnectFirstBindController;
  });

  beforeEach(() => {
    installExpoSqliteMock();
    resetMockSqliteDbs();
    resetLocalVaultHandleCacheForTesting();
    removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
    removeKvKey(MOBILE_KV_KEYS.activeSessionMode);
    removeKvKey(MOBILE_KV_KEYS.firstBindMigrationState);
    useAppStore.getState().clearConnection();
    useAppStore.setState({ toasts: [] });
  });

  afterEach(async () => {
    if (activeScreen) {
      await activeScreen.unmount();
      activeScreen = null;
    }
    resetLocalVaultHandleCacheForTesting();
    resetMockSqliteDbs();
  });

  test("refreshes pendingCheckpoint on async activeLocalVaultId hydration and surfaces error toast on paused/blocked results", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const handle = await openLocalVaultStore(vaultId, { executor: createInMemoryExecutor(db) });
    const session = await createLocalVaultSessionFn({ vaultId, storeHandle: handle });
    const target = makeVerifiedTarget("truly_empty");
    let latestCtrl: ControllerReturn | null = null;
    const observedRunIds: string[] = [];

    let nextResultPhase: "paused_retryable" | "blocked_auth" = "paused_retryable";
    let nextResultCode = "NETWORK_ERROR";
    try {
      const screen = await mountControllerScreen(
        session,
        (ctrl) => {
          latestCtrl = ctrl;
        },
        {
          executeAdapter: (_mode, opts) => {
            observedRunIds.push(opts.runId);
            return Promise.resolve({
              runId: opts.runId,
              sourceVaultId: opts.sourceVaultId,
              phase: nextResultPhase,
              binding: opts.expectedBinding,
              errorCode: nextResultCode,
              errorMessage: "failed detail",
              migratedEntities: 0,
              migratedBlobs: 0,
            });
          },
        },
      );
      expect(latestCtrl!.pendingCheckpoint).toBeNull();

      act(() => {
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_hydrate_1",
          sourceVaultId: vaultId,
          phase: "paused_retryable",
          resumeFromPhase: "commit_entities",
          binding: target.binding,
          updatedAt: "2026-12-23T01:00:00.000Z",
        });
        registerLocalVault(vaultId);
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint?.runId === "run_hydrate_1");

      act(() => {
        latestCtrl!.handleTargetVerified(target);
      });
      await act(async () => {
        latestCtrl!.handleResumeMigration();
        await Promise.resolve();
      });
      await screen.waitFor(() =>
        useAppStore.getState().toasts.some((toast) => toast.tone === "error"),
      );

      // blocked_auth with BINDING_TUPLE_MISMATCH shows mismatch toast; runId generation uses CSPRNG, not Math.random.
      act(() => {
        removeKvKey(MOBILE_KV_KEYS.firstBindMigrationState);
        useAppStore.setState({ toasts: [] });
        useAppStore.getState().clearConnection();
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint === null);
      act(() => {
        useAppStore.getState().setLocalVaultSession(vaultId);
        latestCtrl!.handleTargetVerified(target);
      });
      nextResultPhase = "blocked_auth";
      nextResultCode = "BINDING_TUPLE_MISMATCH";
      const randomSpy = spyOn(Math, "random");
      try {
        await act(async () => {
          latestCtrl!.handleStartMigration();
          await Promise.resolve();
        });
        expect(randomSpy).not.toHaveBeenCalled();
      } finally {
        randomSpy.mockRestore();
      }
      await screen.waitFor(() =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.connect.reauthPrincipalMismatch),
      );
      expect(observedRunIds[1]).toMatch(/^run_[0-9a-z]+_[0-9a-f]{24}$/);
    } finally {
      await session.dispose();
      db.close();
    }
  });

  test("handleAbandonMigration passes sourceHandle and unfreezes on cancel; stays frozen with toast on atomic_switch refusal", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const handle = await openLocalVaultStore(vaultId, { executor: createInMemoryExecutor(db) });
    const session = await createLocalVaultSessionFn({ vaultId, storeHandle: handle });
    const target = makeVerifiedTarget("truly_empty");
    let latestCtrl: ControllerReturn | null = null;

    try {
      const screen = await mountControllerScreen(session, (ctrl) => {
        latestCtrl = ctrl;
      });

      const migStore = await openFirstBindMigrationStore(vaultId);
      await migStore.upsertRun({
        runId: "run_abandon_ok",
        sourceVaultId: vaultId,
        binding: target.binding,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "OFFLINE",
        errorMessage: "dropped",
        updatedAt: "2026-12-23T01:00:00.000Z",
      });
      await migStore.close();

      act(() => {
        registerLocalVault(vaultId);
        handle.setFrozen(true);
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_abandon_ok",
          sourceVaultId: vaultId,
          phase: "paused_retryable",
          resumeFromPhase: "commit_entities",
          binding: target.binding,
          updatedAt: "2026-12-23T01:00:00.000Z",
        });
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint?.runId === "run_abandon_ok");

      await act(async () => {
        await latestCtrl!.handleAbandonMigration();
      });
      expect(handle.isFrozen()).toBe(false);
      expect(latestCtrl!.pendingCheckpoint).toBeNull();
      const cp = readFirstBindMigrationCheckpoint();
      expect(cp.status === "ok" && cp.value.phase).toBe("aborted");

      // If atomic_switch started, abandon refuses and keeps handle frozen with error toast.
      useAppStore.setState({ toasts: [] });
      act(() => {
        handle.setFrozen(true);
        useAppStore.getState().clearConnection();
      });
      act(() => {
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_abandon_blocked",
          sourceVaultId: vaultId,
          phase: "atomic_switch",
          resumeFromPhase: "atomic_switch",
          binding: target.binding,
          updatedAt: "2026-12-23T01:05:00.000Z",
        });
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint?.runId === "run_abandon_blocked");

      await act(async () => {
        await latestCtrl!.handleAbandonMigration();
      });
      expect(handle.isFrozen()).toBe(true);
      expect(useAppStore.getState().toasts.some((toast) => toast.tone === "error")).toBe(true);
    } finally {
      await session.dispose();
      db.close();
    }
  });

  test("handleKeepLocalOnly aborts pre-switch migration, writes local_only intent, and unfreezes sourceHandle", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const handle = await openLocalVaultStore(vaultId, { executor: createInMemoryExecutor(db) });
    const session = await createLocalVaultSessionFn({ vaultId, storeHandle: handle });
    const target = makeVerifiedTarget("truly_empty");
    let latestCtrl: ControllerReturn | null = null;

    try {
      const screen = await mountControllerScreen(session, (ctrl) => {
        latestCtrl = ctrl;
      });
      act(() => {
        registerLocalVault(vaultId);
        handle.setFrozen(true);
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_keep_local_ctrl",
          sourceVaultId: vaultId,
          phase: "paused_retryable",
          resumeFromPhase: "upload_blobs",
          binding: target.binding,
          updatedAt: "2026-12-23T01:00:00.000Z",
        });
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint?.runId === "run_keep_local_ctrl");

      act(() => {
        latestCtrl!.handleKeepLocalOnly();
      });
      await screen.waitFor(() =>
        screen.routerCalls.some(
          (call) => call.method === "replace" && call.target === "/(tabs)/daily",
        ),
      );
      expect(handle.isFrozen()).toBe(false);
      expect(readActiveSessionModeIntent()).toBe("local_only");
      const cp = readFirstBindMigrationCheckpoint();
      expect(cp.status === "ok" && cp.value.phase).toBe("aborted");
    } finally {
      await session.dispose();
      db.close();
    }
  });

  test("handleNonEmptyLoginWithoutUpload does not clear prompt or fake success without verifiedTarget, and rolls back on switch failure", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const handle = await openLocalVaultStore(vaultId, { executor: createInMemoryExecutor(db) });
    const session = await createLocalVaultSessionFn({ vaultId, storeHandle: handle });
    const target = makeVerifiedTarget("has_user_content");
    let latestCtrl: ControllerReturn | null = null;
    const disposeSpy = spyOn(session, "dispose").mockRejectedValueOnce(new Error("dispose boom"));
    const saveSpy = spyOn(credentialsMod, "saveCredentials");

    try {
      const screen = await mountControllerScreen(session, (ctrl) => {
        latestCtrl = ctrl;
      });
      act(() => {
        registerLocalVault(vaultId);
        writeActiveSessionModeIntent("local_only");
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_non_empty_ctrl",
          sourceVaultId: vaultId,
          phase: "blocked_non_empty",
          resumeFromPhase: "preflight",
          binding: target.binding,
          updatedAt: "2026-12-23T01:00:00.000Z",
        });
        useAppStore.getState().setLocalVaultSession(vaultId);
      });
      await screen.waitFor(() => latestCtrl?.nonEmptyPromptVisible === true);

      // Without verifiedTarget, prompt stays visible and no fake success toast is emitted.
      await act(async () => {
        await latestCtrl!.handleNonEmptyLoginWithoutUpload();
      });
      expect(latestCtrl!.nonEmptyPromptVisible).toBe(true);
      expect(latestCtrl!.pendingCheckpoint?.runId).toBe("run_non_empty_ctrl");
      expect(
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.connect.loginOnlySwitchSuccessToast),
      ).toBe(false);

      // With verifiedTarget, failure during dispose rolls back credentials, vault status, activeVaultId, and mode intent.
      useAppStore.setState({ toasts: [] });
      act(() => {
        latestCtrl!.handleTargetVerified(target);
      });
      await act(async () => {
        await latestCtrl!.handleNonEmptyLoginWithoutUpload();
      });
      expect(saveSpy).toHaveBeenCalled();
      expect(readActiveSessionModeIntent()).toBe("local_only");
      const reg = readLocalVaultRegistry();
      expect(reg.status).toBe("ok");
      if (reg.status === "ok") {
        expect(reg.value.activeVaultId).toBe(vaultId);
        expect(reg.value.vaults.find((v) => v.vaultId === vaultId)?.status).toBe("active");
      }
      expect(useAppStore.getState().toasts.some((toast) => toast.tone === "error")).toBe(true);
      expect(latestCtrl!.nonEmptyPromptVisible).toBe(true);
    } finally {
      disposeSpy.mockRestore();
      saveSpy.mockRestore();
      await session.dispose();
      db.close();
    }
  });

  test("EXT-40: handleNonEmptyLoginWithoutUpload aborts residual blocked_non_empty run after switching remote", async () => {
    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const handle = await openLocalVaultStore(vaultId, { executor: createInMemoryExecutor(db) });
    const session = await createLocalVaultSessionFn({ vaultId, storeHandle: handle });
    const target = makeVerifiedTarget("has_user_content");
    let latestCtrl: ControllerReturn | null = null;

    const migStoreMod = await import("../../storage/first-bind-migration-store.ts");
    const screen = await mountControllerScreen(session, (ctrl) => {
      latestCtrl = ctrl;
    });
    const migStore = await migStoreMod.openFirstBindMigrationStore(vaultId);
    const openSpy = spyOn(migStoreMod, "openFirstBindMigrationStore").mockResolvedValue({
      ...migStore,
      close: () => Promise.resolve(),
    });
    try {
      await migStore.upsertRun({
        runId: "run_non_empty_abort",
        sourceVaultId: vaultId,
        binding: target.binding,
        phase: "blocked_non_empty",
        resumeFromPhase: "preflight",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "TARGET_NON_EMPTY",
        errorMessage: "Target workspace already has user content",
        updatedAt: "2026-12-23T01:00:00.000Z",
      });
      act(() => {
        registerLocalVault(vaultId);
        writeActiveSessionModeIntent("local_only");
        writeFirstBindMigrationCheckpoint({
          version: 1,
          runId: "run_non_empty_abort",
          sourceVaultId: vaultId,
          phase: "blocked_non_empty",
          resumeFromPhase: "preflight",
          binding: target.binding,
          updatedAt: "2026-12-23T01:00:00.000Z",
        });
        useAppStore.getState().setLocalVaultSession(vaultId);
        latestCtrl!.handleTargetVerified(target);
      });
      await screen.waitFor(() => latestCtrl?.pendingCheckpoint?.phase === "blocked_non_empty");

      await act(async () => {
        await latestCtrl!.handleNonEmptyLoginWithoutUpload();
      });

      expect(latestCtrl!.nonEmptyPromptVisible).toBe(false);
      expect(latestCtrl!.pendingCheckpoint).toBeNull();
      expect(readActiveSessionModeIntent()).toBe("remote");
      const cp = readFirstBindMigrationCheckpoint();
      expect(cp.status).toBe("ok");
      if (cp.status === "ok") {
        expect(cp.value.phase).toBe("aborted");
        expect(cp.value.errorCode).toBe("LOGIN_WITHOUT_UPLOAD");
      }
      const runRow = await migStore.getRun("run_non_empty_abort");
      expect(runRow?.phase).toBe("aborted");
      expect(runRow?.errorCode).toBe("LOGIN_WITHOUT_UPLOAD");
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await session.dispose();
      db.close();
    }
  });
});
