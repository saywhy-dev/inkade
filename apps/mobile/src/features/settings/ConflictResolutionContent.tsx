import { isSafeExternalUrl } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalSyncEngine, useSyncConflicts } from "@inkade/sdk/react";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import * as Linking from "expo-linking";
import React, { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ConfirmActionSheet, MobileEmptyState } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useOptionalMobileObjectReplicaController } from "../../providers/MobileSdkSyncProvider.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ConflictDiffCard } from "./ConflictDiffCard.tsx";
import { buildConflictDiffViewModel, buildConflictWebDocUrl } from "./settings-helpers.ts";

/**
 * Interactive Sync Conflict Resolution content listing conflicted outbox records with
 * local vs remote excerpts, token-level diff highlights, and confirmed resolution actions.
 */
export function ConflictResolutionContent(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const connection = useAppStore((s) => s.connection);
  const baseUrl =
    connection.status === "connected" || connection.status === "connecting" ? connection.baseUrl : "";

  const syncCtx = useOptionalSyncEngine();
  const replicaController = useOptionalMobileObjectReplicaController();
  const { conflicts, isLoading, refresh } = useSyncConflicts();
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [pendingResolution, setPendingResolution] = useState<{
    readonly mutationId: string;
    readonly strategy: "keep_local" | "use_remote";
  } | null>(null);

  const handleResolve = async (
    mutationId: string,
    strategy: "keep_local" | "use_remote",
  ): Promise<boolean> => {
    const engine = syncCtx?.engine;
    if (!engine || resolvingId !== null) return false;

    setResolvingId(mutationId);
    setResolveError(null);
    try {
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
    const ok = await handleResolve(pendingResolution.mutationId, pendingResolution.strategy);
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
          return (
            <ConflictDiffCard
              key={vm.mutationId}
              vm={vm}
              isBusy={resolvingId === vm.mutationId}
              canResolve={Boolean(syncCtx?.engine)}
              webUrl={buildConflictWebDocUrl(baseUrl, vm)}
              theme={theme}
              onOpenInWeb={handleOpenInWeb}
              onResolve={(id, strategy) => {
                setResolveError(null);
                setPendingResolution({ mutationId: id, strategy });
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
