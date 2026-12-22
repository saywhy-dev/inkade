import { MIGRATION_TARGET_STATES, type MigrationTargetPreflight } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter } from "expo-router";
import { useCallback, useState } from "react";
import {
  cancelFirstBindMigration,
  executeFirstBindMigrationAdapter,
  inspectPendingFirstBindMigration,
  type FirstBindMigrationHttpAdapterOptions,
} from "../../api/first-bind-migration-adapter.ts";
import { resetSharedMobileHttpTransport } from "../../api/mobile-client-factory.ts";
import type { VerifiedFirstBindTarget } from "../../api/useConnectForm.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { saveCredentials } from "../../storage/credentials.ts";
import {
  updateLocalVaultStatus,
  writeActiveSessionModeIntent,
  type FirstBindMigrationCheckpoint,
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
  return `run_${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffffff).toString(16)}`;
}

/**
 * Encapsulates real end-to-end first-bind migration UX state for `/connect`:
 * - holds verified target preflight before touching any local vault data
 * - starts, resumes, and abandons migration runs via `executeFirstBindMigrationAdapter`
 * - persists source vault as `migrated_snapshot` before switching remote (never purges local data)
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

  const isLocalVaultActive = sessionMode === "local_only" && activeLocalVaultId !== null;
  const readyEmptyTarget =
    verifiedTarget !== null &&
    verifiedTarget.preflight.state === MIGRATION_TARGET_STATES.byKey.TrulyEmpty &&
    !nonEmptyPromptVisible &&
    pristineSeedDocs.length === 0;

  const completeAtomicRemoteSwitch = useCallback(
    async (target: VerifiedFirstBindTarget) => {
      const vaultId = localVaultSession?.vaultId ?? activeLocalVaultId;
      await saveCredentials({
        baseUrl: target.baseUrl,
        authMode: target.authMode,
        ...(target.token ? { token: target.token } : {}),
      });
      if (vaultId) {
        updateLocalVaultStatus(vaultId, "migrated_snapshot", {
          clearActiveIfMatches: true,
        });
      }
      writeActiveSessionModeIntent("remote");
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
    setVerifiedTarget(null);
    setNonEmptyPromptVisible(false);
    setPristineSeedDocs([]);
    showToast({
      message: t("mobile.connect.keepLocalOnlyToast"),
      tone: "default",
    });
    router.replace("/(tabs)/daily");
  }, [router, showToast, t]);

  const handleAbandonMigration = useCallback(async () => {
    const vaultId = pendingCheckpoint?.sourceVaultId ?? activeLocalVaultId;
    if (!vaultId || migrationBusy) return;
    setMigrationBusy(true);
    try {
      await cancelFirstBindMigration(vaultId);
      setPendingCheckpoint(null);
      setVerifiedTarget(null);
      setNonEmptyPromptVisible(false);
      setPristineSeedDocs([]);
      showToast({
        message: t("mobile.connect.abandonMigrationToast"),
        tone: "default",
      });
    } finally {
      setMigrationBusy(false);
    }
  }, [activeLocalVaultId, migrationBusy, pendingCheckpoint?.sourceVaultId, showToast, t]);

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
    if (!verifiedTarget || migrationBusy) {
      setNonEmptyPromptVisible(false);
      setPendingCheckpoint(null);
      showToast({
        message: t("mobile.connect.nonEmptyLoginOnlyToast"),
        tone: "default",
      });
      return;
    }
    setMigrationBusy(true);
    try {
      await completeAtomicRemoteSwitch(verifiedTarget);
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
  }, [completeAtomicRemoteSwitch, migrationBusy, showToast, t, verifiedTarget]);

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
