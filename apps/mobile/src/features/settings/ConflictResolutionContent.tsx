import {
  asDocumentId,
  asTaskId,
  CORE_ENTITY_TYPES,
  isSafeExternalUrl,
  SYNC_OP_NAMES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useOptionalSyncEngine, useSyncConflicts } from "@inkade/client-runtime";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ConfirmActionSheet, MobileEmptyState } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import { useOptionalMobileObjectReplicaController } from "../../providers/MobileSdkSyncProvider.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ConflictDiffCard } from "./ConflictDiffCard.tsx";
import {
  buildConflictDiffViewModel,
  buildConflictWebDocUrl,
  type ConflictDiffViewModel,
} from "./settings-helpers.ts";

export interface ConflictResolutionContentProps {
  /** Optional freshness hook for deterministic tests verifying stale-remote precheck. */
  readonly checkRemoteFreshness?:
    | ((documentId: string, entityType?: string) => Promise<number | null>)
    | undefined;
}

type FreshnessOutcome =
  | { readonly ok: true; readonly version: number | null; readonly deleted?: boolean }
  | { readonly ok: false; readonly reason: "stale" | "drift" | "error" | "unsupported" | "deleted"; readonly message: string };

function readNumericVersion(value: unknown): number | null {
  if (typeof value === "number") return value;
  return null;
}

function resolveConnectionBaseUrl(connection: ReturnType<typeof useAppStore.getState>["connection"]): string {
  if (connection.status === "connected" || connection.status === "connecting") {
    return connection.baseUrl;
  }
  return "";
}

function resolveConflictEntityType(record: OutboxMutationRecord | undefined): string {
  if (!record) return CORE_ENTITY_TYPES.byKey.Document;
  if (
    record.op.op === SYNC_OP_NAMES.byKey.ProsePatch ||
    record.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    record.op.op === SYNC_OP_NAMES.byKey.DailyAppend
  ) {
    return CORE_ENTITY_TYPES.byKey.Document;
  }
  if ("entityType" in record.op && typeof record.op.entityType === "string") {
    return record.op.entityType;
  }
  return CORE_ENTITY_TYPES.byKey.Document;
}

/**
 * Interactive Sync Conflict Resolution content listing conflicted outbox records with
 * local vs remote excerpts, token-level diff highlights, fail-closed remote version freshness
 * precheck (distinguishing entity types and blocking TOCTOU drift), confirmed resolution actions,
 * and automatic back navigation when the last conflict clears.
 */
export function ConflictResolutionContent({
  checkRemoteFreshness,
}: ConflictResolutionContentProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const navigateBack = useMobileBackAction("/settings/sync");
  const sdkClient = useInkadeClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const isOnline = useAppStore((s) => s.isOnline);
  const showToast = useAppStore((s) => s.showToast);
  const connection = useAppStore((s) => s.connection);
  const baseUrl = resolveConnectionBaseUrl(connection);

  const syncCtx = useOptionalSyncEngine();
  const replicaController = useOptionalMobileObjectReplicaController();
  const { conflicts, isLoading, refresh } = useSyncConflicts();
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [pendingResolution, setPendingResolution] = useState<{
    readonly mutationId: string;
    readonly strategy: "keep_local" | "use_remote";
    readonly documentId: string;
    readonly entityType: string;
    readonly expectedServerVersion: number;
    readonly acknowledgedDeleted?: boolean | undefined;
  } | null>(null);
  const hadConflictsRef = useRef(false);
  const didAutoBackRef = useRef(false);

  useEffect(() => {
    if (conflicts.length > 0) {
      hadConflictsRef.current = true;
      didAutoBackRef.current = false;
      return;
    }
    if (!isLoading && hadConflictsRef.current && !didAutoBackRef.current) {
      didAutoBackRef.current = true;
      navigateBack();
    }
  }, [conflicts.length, isLoading, navigateBack]);

  const queryRemoteVersion = async (
    entityId: string,
    entityType: string,
    allowDeletedProceed: boolean,
  ): Promise<FreshnessOutcome> => {
    if (checkRemoteFreshness) {
      try {
        const version = await checkRemoteFreshness(entityId, entityType);
        return { ok: true, version };
      } catch (err) {
        if (isInkadeApiError(err) && err.status === 404) {
          if (allowDeletedProceed) return { ok: true, version: null, deleted: true };
          return { ok: false, reason: "deleted", message: t("mobile.settings.conflictRemoteDeletedError") };
        }
        return {
          ok: false,
          reason: "error",
          message: t("mobile.settings.conflictVerifyFailedError", { error: formatErrorMessage(err, t) }),
        };
      }
    }

    if (!isOnline || connection.status !== "connected") {
      return {
        ok: false,
        reason: "error",
        message: t("mobile.settings.conflictVerifyFailedError", { error: t("mobile.offline.bannerOffline") }),
      };
    }

    try {
      if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
        const latest = await sdkClient.documents.get(asDocumentId(entityId));
        return { ok: true, version: readNumericVersion(latest.version) };
      }
      if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
        const latest = await sdkClient.tasks.get(asTaskId(entityId));
        return { ok: true, version: readNumericVersion(latest.version) };
      }
      return {
        ok: false,
        reason: "unsupported",
        message: t("mobile.settings.conflictUnsupportedEntityError", { entityType }),
      };
    } catch (err) {
      if (isInkadeApiError(err) && err.status === 404) {
        if (allowDeletedProceed) return { ok: true, version: null, deleted: true };
        return { ok: false, reason: "deleted", message: t("mobile.settings.conflictRemoteDeletedError") };
      }
      return {
        ok: false,
        reason: "error",
        message: t("mobile.settings.conflictVerifyFailedError", { error: formatErrorMessage(err, t) }),
      };
    }
  };

  const verifyRemoteVersionFresh = async (
    entityId: string,
    entityType: string,
    expectedServerVersion: number,
    phase: "precheck" | "commit",
    allowDeletedProceed: boolean,
  ): Promise<boolean> => {
    const outcome = await queryRemoteVersion(entityId, entityType, allowDeletedProceed);
    if (!outcome.ok) {
      if (outcome.reason === "deleted") {
        setPendingResolution((prev) => (prev ? { ...prev, acknowledgedDeleted: true } : prev));
      }
      setResolveError(outcome.message);
      void triggerOutcomeHaptic(hapticsEnabled, outcome.reason === "deleted" ? "warning" : "error");
      showToast({ message: outcome.message, tone: outcome.reason === "deleted" ? "warning" : "error" });
      return false;
    }
    if (outcome.version !== null && outcome.version !== expectedServerVersion) {
      await refresh();
      const staleMsg =
        phase === "commit"
          ? t("mobile.settings.conflictVersionDriftError", {
              expected: expectedServerVersion,
              actual: outcome.version,
            })
          : t("mobile.settings.conflictRemoteStaleError");
      setResolveError(staleMsg);
      void triggerOutcomeHaptic(hapticsEnabled, "warning");
      showToast({ message: staleMsg, tone: "warning" });
      return false;
    }
    return true;
  };

  const handleResolve = async (
    mutationId: string,
    strategy: "keep_local" | "use_remote",
    documentId: string,
    entityType: string,
    expectedServerVersion: number,
    acknowledgedDeleted = false,
  ): Promise<boolean> => {
    const engine = syncCtx?.engine;
    if (!engine || resolvingId !== null) return false;

    setResolvingId(mutationId);
    setResolveError(null);
    try {
      const freshBefore = await verifyRemoteVersionFresh(
        documentId,
        entityType,
        expectedServerVersion,
        "precheck",
        acknowledgedDeleted,
      );
      if (!freshBefore) return false;

      // Second fail-closed verification right before commit guards against TOCTOU version drift.
      const freshCommit = await verifyRemoteVersionFresh(
        documentId,
        entityType,
        expectedServerVersion,
        "commit",
        acknowledgedDeleted,
      );
      if (!freshCommit) return false;

      if (strategy === "keep_local") {
        await engine.resolveConflictKeepLocal(mutationId);
      } else {
        await engine.resolveConflictAcceptServer(mutationId);
      }
      await refresh();
      await replicaController?.refreshFromStores();
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.settings.conflictResolved"), tone: "success" });
      return true;
    } catch (error) {
      const message = formatErrorMessage(error, t);
      setResolveError(message);
      showToast({ message, tone: "error" });
      return false;
    } finally {
      setResolvingId(null);
    }
  };

  const handleExportSnapshot = useCallback(
    (vm: ConflictDiffViewModel): void => {
      const snapshot = JSON.stringify(
        {
          mutationId: vm.mutationId,
          documentId: vm.documentId,
          baseVersion: vm.baseVersion,
          serverVersion: vm.serverVersion,
          reason: vm.reason,
          localExcerpt: vm.localExcerpt,
          serverExcerpt: vm.serverExcerpt,
        },
        null,
        2,
      );
      void Clipboard.setStringAsync(snapshot)
        .then(() => {
          showToast({ message: t("mobile.settings.conflictExportLocalToast"), tone: "success" });
        })
        .catch((err) => {
          showToast({ message: formatErrorMessage(err, t), tone: "error" });
        });
    },
    [showToast, t],
  );

  const handleOpenInWeb = useCallback(
    (url: string): void => {
      if (!isSafeExternalUrl(url)) return;
      void Linking.openURL(url).catch(() => {
        showToast({ message: t("mobile.settings.conflictOpenInWebFailed"), tone: "error" });
      });
    },
    [showToast, t],
  );

  const handleConfirmResolve = async (): Promise<void> => {
    if (!pendingResolution || resolvingId !== null) return;
    const ok = await handleResolve(
      pendingResolution.mutationId,
      pendingResolution.strategy,
      pendingResolution.documentId,
      pendingResolution.entityType,
      pendingResolution.expectedServerVersion,
      pendingResolution.acknowledgedDeleted === true,
    );
    if (ok) {
      setResolveError(null);
      setPendingResolution(null);
    }
  };

  const confirmTitle =
    pendingResolution?.strategy === "keep_local"
      ? t("mobile.settings.conflictKeepLocal")
      : t("mobile.settings.conflictUseRemote");
  const confirmDescription =
    pendingResolution?.strategy === "keep_local"
      ? t("mobile.settings.conflictKeepLocalDesc")
      : t("mobile.settings.conflictUseRemoteDesc");

  return (
    <>
      <View testID="settings-conflicts-content" style={styles.body}>
        {isLoading && conflicts.length === 0 ? <MobileEmptyState variant="loading" compact /> : null}

        {!isLoading && conflicts.length === 0 ? (
          <MobileEmptyState
            compact
            icon={<CheckCircleIcon size={24} color={theme.colors.success} />}
            title={t("sync.conflictEmptyTitle")}
          />
        ) : null}

        {conflicts.map((conflict) => {
          const vm = buildConflictDiffViewModel(conflict, t);
          if (!vm) return null;
          const entityType = resolveConflictEntityType(conflict);
          return (
            <ConflictDiffCard
              key={vm.mutationId}
              vm={vm}
              isBusy={resolvingId === vm.mutationId}
              canResolve={Boolean(syncCtx?.engine)}
              webUrl={buildConflictWebDocUrl(baseUrl, vm)}
              theme={theme}
              onOpenInWeb={handleOpenInWeb}
              onExportSnapshot={() => handleExportSnapshot(vm)}
              onResolve={(id, strategy) => {
                setResolveError(null);
                setPendingResolution({
                  mutationId: id,
                  strategy,
                  documentId: vm.documentId,
                  entityType,
                  expectedServerVersion: vm.serverVersion,
                  acknowledgedDeleted: false,
                });
              }}
            />
          );
        })}
      </View>

      <ConfirmActionSheet
        visible={pendingResolution !== null}
        policyId="sync.resolve_conflict"
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={confirmTitle}
        loading={resolvingId !== null}
        errorMessage={resolveError}
        testID="conflict-resolve-confirm-sheet"
        confirmTestID="conflict-resolve-confirm-btn"
        cancelTestID="conflict-resolve-cancel-btn"
        onConfirm={handleConfirmResolve}
        onClose={() => {
          if (resolvingId === null) {
            setResolveError(null);
            setPendingResolution(null);
          }
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
});
