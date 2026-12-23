import {
  ignoreExpectedError,
  MIGRATION_TARGET_STATES,
  type MigrationTargetPreflight,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import {
  cancelFirstBindMigration,
  executeFirstBindMigrationAdapter,
  inspectPendingFirstBindMigration,
  keepLocalVaultLocalOnly,
  type FirstBindMigrationHttpAdapterOptions,
} from "../../api/first-bind-migration-adapter.ts";
import { resetSharedMobileHttpTransport } from "../../api/mobile-client-factory.ts";
import type { VerifiedFirstBindTarget } from "../../api/useConnectForm.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import {
  clearCredentials,
  saveCredentials,
} from "../../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { removeKvKey } from "../../storage/kv.ts";
import type { LocalVaultId } from "../../storage/local-vault-id.ts";
import {
  readActiveSessionModeIntent,
  readLocalVaultRegistry,
  registerLocalVault,
  updateLocalVaultStatus,
  writeActiveSessionModeIntent,
  type FirstBindMigrationCheckpoint,
  type LocalVaultRegistryEntry,
  type PersistedSessionModeIntent,
} from "../../storage/local-vault-registry.ts";
import { useAppStore } from "../../store/app-store.ts";

export interface UseConnectFirstBindControllerOptions {
  readonly isReauth: boolean;
  readonly adapterOptions?:
    | Omit<FirstBindMigrationHttpAdapterOptions, "sourceVaultId" | "sourceHandle" | "blobs">
    | null;
  readonly executeAdapter?: typeof executeFirstBindMigrationAdapter | undefined;
}

function nextMigrationRunId(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.getRandomValues !== "function") {
    throw new Error("Secure random generator unavailable for migration run ID");
  }
  const bytes = new Uint8Array(12);
  cryptoObj.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return `run_${Date.now().toString(36)}_${hex}`;
}

async function rollbackAtomicRemoteSwitch(snapshot: {
  readonly credsSaved: boolean;
  readonly vaultStatusUpdated: boolean;
  readonly modeIntentWritten: boolean;
  readonly vaultId: LocalVaultId | null;
  readonly previousModeIntent: PersistedSessionModeIntent | null;
  readonly previousVaultEntry: LocalVaultRegistryEntry | null;
  readonly previousActiveVaultId: LocalVaultId | null;
}): Promise<void> {
  if (snapshot.credsSaved) {
    try {
      await clearCredentials();
      resetSharedMobileHttpTransport();
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
  if (snapshot.modeIntentWritten) {
    try {
      if (snapshot.previousModeIntent) {
        writeActiveSessionModeIntent(snapshot.previousModeIntent);
      } else {
        removeKvKey(MOBILE_KV_KEYS.activeSessionMode);
      }
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
  if (snapshot.vaultStatusUpdated && snapshot.vaultId && snapshot.previousVaultEntry) {
    try {
      updateLocalVaultStatus(snapshot.vaultId, snapshot.previousVaultEntry.status);
      if (snapshot.previousActiveVaultId === snapshot.vaultId) {
        registerLocalVault(snapshot.vaultId, { setActive: true });
      }
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
}

/**
 * Encapsulates real end-to-end first-bind migration UX state for `/connect`:
 * - holds verified target preflight before touching any local vault data
 * - starts, resumes, keeps local only, and abandons migration runs via the adapter/runner
 * - persists source vault as `migrated_snapshot` before switching remote (with failure rollback)
 * - keeps `activeLocalVaultId` intact on cancel or incomplete migration
 */
export function useConnectFirstBindController({
  isReauth,
  adapterOptions,
  executeAdapter = executeFirstBindMigrationAdapter,
}: UseConnectFirstBindControllerOptions) {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const localVaultSession = useOptionalLocalVaultSession();
  const activeLocalVaultId = useAppStore((s) => s.activeLocalVaultId);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const showToast = useAppStore((s) => s.showToast);

  const [pendingCheckpoint, setPendingCheckpoint] =
    useState<FirstBindMigrationCheckpoint | null>(() =>
      inspectPendingFirstBindMigration(activeLocalVaultId),
    );
  const [verifiedTarget, setVerifiedTarget] = useState<VerifiedFirstBindTarget | null>(null);
  const [nonEmptyPromptVisible, setNonEmptyPromptVisible] = useState(
    () => pendingCheckpoint?.phase === "blocked_non_empty",
  );
  const [pristineSeedDocs, setPristineSeedDocs] = useState<
    MigrationTargetPreflight["pristineSeedDocuments"]
  >([]);
  const [migrationBusy, setMigrationBusy] = useState(false);

  useEffect(() => {
    const refreshed = inspectPendingFirstBindMigration(activeLocalVaultId);
    setPendingCheckpoint(refreshed);
    setNonEmptyPromptVisible(refreshed?.phase === "blocked_non_empty");
  }, [activeLocalVaultId]);

  const isLocalVaultActive = sessionMode === "local_only" && activeLocalVaultId !== null;
  const readyEmptyTarget =
    verifiedTarget !== null &&
    verifiedTarget.preflight.state === MIGRATION_TARGET_STATES.byKey.TrulyEmpty &&
    !nonEmptyPromptVisible &&
    pristineSeedDocs.length === 0;

  const completeAtomicRemoteSwitch = useCallback(
    async (target: VerifiedFirstBindTarget) => {
      const vaultId = localVaultSession?.vaultId ?? activeLocalVaultId;
      const previousModeIntent = readActiveSessionModeIntent();
      const previousRegistry = vaultId ? readLocalVaultRegistry() : null;
      if (vaultId && previousRegistry?.status !== "ok") {
        throw new Error(
          `Cannot complete remote switch for vault "${vaultId}": registry is ${previousRegistry?.status ?? "missing"}`,
        );
      }
      const previousVaultEntry =
        vaultId && previousRegistry?.status === "ok"
          ? (previousRegistry.value.vaults.find((entry) => entry.vaultId === vaultId) ?? null)
          : null;
      if (vaultId && !previousVaultEntry) {
        throw new Error(`Cannot complete remote switch: vault "${vaultId}" not found in registry`);
      }
      const previousActiveVaultId =
        previousRegistry?.status === "ok" ? previousRegistry.value.activeVaultId : null;

      let vaultStatusUpdated = false;
      let modeIntentWritten = false;
      let credsSaved = false;
      try {
        if (vaultId) {
          updateLocalVaultStatus(vaultId, "migrated_snapshot", {
            clearActiveIfMatches: true,
          });
          vaultStatusUpdated = true;
        }
        writeActiveSessionModeIntent("remote");
        modeIntentWritten = true;
        await saveCredentials({
          baseUrl: target.baseUrl,
          authMode: target.authMode,
          ...(target.token ? { token: target.token } : {}),
        });
        credsSaved = true;
        resetSharedMobileHttpTransport();
        if (localVaultSession) {
          await localVaultSession.dispose();
        }
        useAppStore.getState().setConnectionReady({
          baseUrl: target.baseUrl,
          authMode: target.authMode,
          ...(target.token ? { token: target.token } : {}),
          whoami: target.whoami,
        });
      } catch (err) {
        await rollbackAtomicRemoteSwitch({
          credsSaved,
          vaultStatusUpdated,
          modeIntentWritten,
          vaultId,
          previousModeIntent,
          previousVaultEntry,
          previousActiveVaultId,
        });
        throw err;
      }
    },
    [activeLocalVaultId, localVaultSession],
  );

  const handleTargetVerified = useCallback((target: VerifiedFirstBindTarget) => {
    setVerifiedTarget(target);
    if (target.preflight.state === MIGRATION_TARGET_STATES.byKey.HasUserContent) {
      setPristineSeedDocs([]);
      setNonEmptyPromptVisible(true);
      return;
    }
    if (target.preflight.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly) {
      setNonEmptyPromptVisible(false);
      setPristineSeedDocs(target.preflight.pristineSeedDocuments);
      return;
    }
    setNonEmptyPromptVisible(false);
    setPristineSeedDocs([]);
  }, []);

  const handleKeepLocalOnly = useCallback(() => {
    if (migrationBusy) return;
    const vaultId = pendingCheckpoint?.sourceVaultId ?? activeLocalVaultId;
    const execute = async (): Promise<void> => {
      if (vaultId) {
        const sourceHandle =
          localVaultSession?.vaultId === vaultId ? localVaultSession.handle : undefined;
        setMigrationBusy(true);
        try {
          await keepLocalVaultLocalOnly(vaultId, sourceHandle ? { sourceHandle } : undefined);
        } catch (err) {
          showToast({ message: formatErrorMessage(err, t), tone: "error" });
          return;
        } finally {
          setMigrationBusy(false);
        }
      } else {
        try {
          writeActiveSessionModeIntent("local_only");
        } catch (err) {
          showToast({ message: formatErrorMessage(err, t), tone: "error" });
          return;
        }
      }
      setPendingCheckpoint(null);
      setVerifiedTarget(null);
      setNonEmptyPromptVisible(false);
      setPristineSeedDocs([]);
      showToast({
        message: t("mobile.connect.keepLocalOnlyToast"),
        tone: "default",
      });
      router.replace("/(tabs)/daily");
    };
    void execute();
  }, [
    activeLocalVaultId,
    localVaultSession,
    migrationBusy,
    pendingCheckpoint?.sourceVaultId,
    router,
    showToast,
    t,
  ]);

  const handleAbandonMigration = useCallback(async () => {
    const vaultId = pendingCheckpoint?.sourceVaultId ?? activeLocalVaultId;
    if (!vaultId || migrationBusy) return;
    const sourceHandle =
      localVaultSession?.vaultId === vaultId ? localVaultSession.handle : undefined;
    setMigrationBusy(true);
    try {
      await cancelFirstBindMigration(vaultId, sourceHandle ? { sourceHandle } : undefined);
      setPendingCheckpoint(null);
      setVerifiedTarget(null);
      setNonEmptyPromptVisible(false);
      setPristineSeedDocs([]);
      showToast({
        message: t("mobile.connect.abandonMigrationToast"),
        tone: "default",
      });
    } catch (err) {
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setMigrationBusy(false);
    }
  }, [
    activeLocalVaultId,
    localVaultSession,
    migrationBusy,
    pendingCheckpoint?.sourceVaultId,
    showToast,
    t,
  ]);

  const resolveAdapterOptions = useCallback((): FirstBindMigrationHttpAdapterOptions | null => {
    if (!localVaultSession) return null;
    if (adapterOptions) {
      return {
        ...adapterOptions,
        sourceVaultId: localVaultSession.vaultId,
        sourceHandle: localVaultSession.handle,
        blobs: localVaultSession.blobs,
      };
    }
    if (!verifiedTarget) return null;
    return {
      runId: pendingCheckpoint?.runId ?? nextMigrationRunId(),
      baseUrl: verifiedTarget.baseUrl,
      authHeaders: verifiedTarget.authHeaders,
      expectedBinding: verifiedTarget.binding,
      sourceVaultId: localVaultSession.vaultId,
      sourceHandle: localVaultSession.handle,
      blobs: localVaultSession.blobs,
      onAtomicSwitch: async () => {
        await completeAtomicRemoteSwitch(verifiedTarget);
      },
    };
  }, [adapterOptions, completeAtomicRemoteSwitch, localVaultSession, pendingCheckpoint?.runId, verifiedTarget]);

  const runMigration = useCallback(
    async (mode: "start" | "resume", confirmPurgePristineSeeds = false) => {
      const resolved = resolveAdapterOptions();
      if (!resolved || migrationBusy) return;
      setMigrationBusy(true);
      try {
        const result = await executeAdapter(mode, {
          ...resolved,
          confirmPurgePristineSeeds,
          onPreflightObserved: (preflight) => {
            if (preflight.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly) {
              setPristineSeedDocs(preflight.pristineSeedDocuments);
            } else {
              setPristineSeedDocs([]);
            }
            resolved.onPreflightObserved?.(preflight);
          },
        });
        if (result.phase === "blocked_non_empty") {
          setNonEmptyPromptVisible(true);
          setPendingCheckpoint(inspectPendingFirstBindMigration(resolved.sourceVaultId));
          return;
        }
        if (result.phase === "completed") {
          setPendingCheckpoint(null);
          setVerifiedTarget(null);
          setNonEmptyPromptVisible(false);
          setPristineSeedDocs([]);
          showToast({
            message: t("mobile.connect.migrationCompletedToast"),
            tone: "success",
          });
          return;
        }
        setPendingCheckpoint(inspectPendingFirstBindMigration(resolved.sourceVaultId));
        const toastMessage =
          result.errorCode === "BINDING_TUPLE_MISMATCH"
            ? t("mobile.connect.reauthPrincipalMismatch")
            : t("mobile.connect.connectionFailed", {
                error: formatErrorMessage(
                  { code: result.errorCode, message: result.errorMessage ?? result.phase },
                  t,
                ),
              });
        showToast({ message: toastMessage, tone: "error" });
      } catch (err) {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      } finally {
        setMigrationBusy(false);
      }
    },
    [executeAdapter, migrationBusy, resolveAdapterOptions, showToast, t],
  );

  const handleStartMigration = useCallback(() => {
    void runMigration("start", false);
  }, [runMigration]);

  const handleResumeMigration = useCallback(() => {
    void runMigration("resume", false);
  }, [runMigration]);

  const handleConfirmPurgePristineSeeds = useCallback(() => {
    void runMigration("start", true);
  }, [runMigration]);

  const handleNonEmptySwitchWorkspace = useCallback(() => {
    setNonEmptyPromptVisible(false);
    setVerifiedTarget(null);
    showToast({
      message: t("mobile.connect.nonEmptySwitchHintToast"),
      tone: "default",
    });
  }, [showToast, t]);

  const handleNonEmptyLoginWithoutUpload = useCallback(async () => {
    if (migrationBusy) return;
    if (!verifiedTarget) {
      showToast({
        message: t("mobile.connect.errorRecoveryHint"),
        tone: "warning",
      });
      return;
    }
    const vaultId =
      pendingCheckpoint?.sourceVaultId ?? localVaultSession?.vaultId ?? activeLocalVaultId;
    const shouldAbortBlockedRun = pendingCheckpoint?.phase === "blocked_non_empty";
    setMigrationBusy(true);
    try {
      await completeAtomicRemoteSwitch(verifiedTarget);
      if (vaultId && shouldAbortBlockedRun) {
        try {
          await cancelFirstBindMigration(vaultId, {
            errorCode: "LOGIN_WITHOUT_UPLOAD",
            errorMessage: "User switched to non-empty remote workspace without uploading local vault",
          });
        } catch (cancelErr) {
          console.warn("[connect] failed aborting residual blocked_non_empty run:", cancelErr);
        }
      }
      setNonEmptyPromptVisible(false);
      setPendingCheckpoint(null);
      setVerifiedTarget(null);
      setPristineSeedDocs([]);
      showToast({
        message: t("mobile.connect.loginOnlySwitchSuccessToast"),
        tone: "success",
      });
    } catch (err) {
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setMigrationBusy(false);
    }
  }, [
    activeLocalVaultId,
    completeAtomicRemoteSwitch,
    localVaultSession?.vaultId,
    migrationBusy,
    pendingCheckpoint?.phase,
    pendingCheckpoint?.sourceVaultId,
    showToast,
    t,
    verifiedTarget,
  ]);

  const handleNonEmptyCancel = useCallback(() => {
    setVerifiedTarget(null);
    setNonEmptyPromptVisible(false);
    setPristineSeedDocs([]);
    router.replace("/(tabs)/daily");
  }, [router]);

  return {
    isLocalVaultActive,
    isReauth,
    pendingCheckpoint,
    verifiedTarget,
    readyEmptyTarget,
    nonEmptyPromptVisible,
    pristineSeedCount: pristineSeedDocs.length,
    pristineSeedDocs,
    migrationBusy,
    handleTargetVerified,
    handleStartMigration,
    handleKeepLocalOnly,
    handleResumeMigration,
    handleAbandonMigration,
    handleConfirmPurgePristineSeeds,
    handleNonEmptySwitchWorkspace,
    handleNonEmptyLoginWithoutUpload,
    handleNonEmptyCancel,
  };
}
