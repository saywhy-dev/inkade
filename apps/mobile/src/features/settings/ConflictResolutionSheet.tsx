import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalSyncEngine, useSyncConflicts } from "@inkade/sdk/react";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import React, { useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileEmptyState } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildConflictDiffViewModel } from "./settings-helpers.ts";

export interface ConflictResolutionSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
}

/**
 * Interactive Sync Conflict Resolution Sheet listing conflicted outbox records with
 * local vs remote excerpts, token-level diff highlights, and 1-tap resolution actions.
 */
export function ConflictResolutionSheet({
  visible,
  onClose,
}: ConflictResolutionSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const syncCtx = useOptionalSyncEngine();
  const { conflicts, isLoading, refresh } = useSyncConflicts();
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  const handleResolve = async (
    mutationId: string,
    strategy: "keep_local" | "use_remote",
  ): Promise<void> => {
    const engine = syncCtx?.engine;
    if (!engine || resolvingId !== null) return;

    setResolvingId(mutationId);
    try {
      if (strategy === "keep_local") {
        await engine.resolveConflictKeepLocal(mutationId);
      } else {
        await engine.resolveConflictAcceptServer(mutationId);
      }
      await refresh();
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.settings.conflictResolved"), tone: "success" });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={t("mobile.settings.conflicts")}
      subtitle={t("sync.conflictDrawerTitle")}
    >
      <View style={styles.body}>
        {isLoading && conflicts.length === 0 ? (
          <MobileEmptyState variant="loading" compact />
        ) : null}

        {!isLoading && conflicts.length === 0 ? (
          <MobileEmptyState
            compact
            icon={<CheckCircleIcon size={24} color={theme.colors.success} />}
            title={t("sync.conflictEmptyTitle")}
          />
        ) : null}

        {conflicts.map((conflict) => {
          const vm = buildConflictDiffViewModel(conflict);
          if (!vm) return null;
          const isBusy = resolvingId === vm.mutationId;

          return (
            <View
              key={vm.mutationId}
              style={[
                styles.card,
                {
                  backgroundColor: theme.colors.card,
                  borderColor: theme.colors.warning,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.card,
                },
              ]}
            >
              <View style={styles.cardHeader}>
                <ShieldWarningIcon size={18} color={theme.colors.warning} />
                <View style={styles.cardHeaderText}>
                  <Text
                    numberOfLines={1}
                    style={[styles.docLabel, { color: theme.colors.foreground }]}
                  >
                    {t("sync.conflictDocumentLabel", { doc: vm.documentId })}
                  </Text>
                  <Text style={[styles.metaLabel, { color: theme.colors.mutedForeground }]}>
                    {t("sync.conflictVersionsMeta", {
                      baseVersion: vm.baseVersion,
                      serverVersion: vm.serverVersion,
                    })}
                  </Text>
                </View>
              </View>

              <View style={styles.sideBySide}>
                <View
                  style={[
                    styles.excerptBox,
                    {
                      backgroundColor: theme.colors.background,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                >
                  <Text style={[styles.excerptHeading, { color: theme.colors.primary }]}>
                    {t("sync.conflictYourDraft")}
                  </Text>
                  <Text
                    numberOfLines={4}
                    style={[styles.excerptText, { color: theme.colors.foreground }]}
                  >
                    {vm.localExcerpt || t("mobile.common.empty")}
                  </Text>
                </View>

                <View
                  style={[
                    styles.excerptBox,
                    {
                      backgroundColor: theme.colors.background,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                >
                  <Text style={[styles.excerptHeading, { color: theme.colors.info }]}>
                    {t("sync.conflictServerVersion")}
                  </Text>
                  <Text
                    numberOfLines={4}
                    style={[styles.excerptText, { color: theme.colors.foreground }]}
                  >
                    {vm.serverExcerpt || t("mobile.common.empty")}
                  </Text>
                </View>
              </View>

              {vm.tokens.length > 0 ? (
                <View
                  style={[
                    styles.diffBox,
                    {
                      backgroundColor: theme.colors.code,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                >
                  <Text style={[styles.diffStats, { color: theme.colors.mutedForeground }]}>
                    {t("sync.mergeDiffStats", {
                      additions: vm.additions,
                      deletions: vm.deletions,
                    })}
                  </Text>
                  <Text
                    numberOfLines={8}
                    style={[
                      styles.diffCode,
                      {
                        fontFamily: monoFont,
                        color: theme.colors.codeForeground,
                      },
                    ]}
                  >
                    {vm.tokens.map((tok, idx) => {
                      const key = `cf-${idx}`;
                      if (tok.kind === "insert") {
                        return (
                          <Text
                            key={key}
                            style={{
                              backgroundColor: theme.colors.successSubtle,
                              color: theme.colors.success,
                              fontWeight: "600",
                            }}
                          >
                            {tok.text}
                          </Text>
                        );
                      }
                      if (tok.kind === "delete") {
                        return (
                          <Text
                            key={key}
                            style={[
                              styles.deletedText,
                              {
                                backgroundColor: theme.colors.destructiveSubtle,
                                color: theme.colors.destructive,
                              },
                            ]}
                          >
                            {tok.text}
                          </Text>
                        );
                      }
                      return <React.Fragment key={key}>{tok.text}</React.Fragment>;
                    })}
                  </Text>
                </View>
              ) : null}

              <View style={styles.actionsRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.settings.conflictKeepLocal")}
                  disabled={isBusy || !syncCtx?.engine}
                  onPress={() => void handleResolve(vm.mutationId, "keep_local")}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor: theme.colors.primary,
                      borderRadius: theme.radii.control,
                      opacity: isBusy || pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color={theme.colors.onPrimary} />
                  ) : (
                    <Text style={[styles.actionBtnText, { color: theme.colors.onPrimary }]}>
                      {t("mobile.settings.conflictKeepLocal")}
                    </Text>
                  )}
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.settings.conflictUseRemote")}
                  disabled={isBusy || !syncCtx?.engine}
                  onPress={() => void handleResolve(vm.mutationId, "use_remote")}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor: theme.colors.background,
                      borderColor: theme.colors.input,
                      borderWidth: theme.borderWidth,
                      borderRadius: theme.radii.control,
                      opacity: isBusy || pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.actionBtnText, { color: theme.colors.foreground }]}>
                    {t("mobile.settings.conflictUseRemote")}
                  </Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 14,
    paddingBottom: 20,
  },
  card: {
    padding: 14,
    gap: 12,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  cardHeaderText: {
    flex: 1,
    gap: 2,
  },
  docLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  metaLabel: {
    fontSize: 13,
    lineHeight: 17,
  },
  sideBySide: {
    flexDirection: "row",
    gap: 8,
  },
  excerptBox: {
    flex: 1,
    borderWidth: 1,
    padding: 10,
    gap: 4,
  },
  excerptHeading: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "700",
  },
  excerptText: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  diffBox: {
    borderWidth: 1,
    padding: 10,
    gap: 6,
  },
  diffStats: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  diffCode: {
    fontSize: 13,
    lineHeight: 19,
  },
  deletedText: {
    textDecorationLine: "line-through",
  },
  actionsRow: {
    flexDirection: "row",
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "center",
  },
});
