import type { InlineTokenDiff } from "@inkade/core";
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
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  buildConflictDiffViewModel,
  type ConflictDiffViewModel,
} from "./settings-helpers.ts";

export interface ConflictResolutionSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

function ConflictDiffTokens({
  tokens,
  additions,
  deletions,
  theme,
}: {
  readonly tokens: readonly InlineTokenDiff[];
  readonly additions: number;
  readonly deletions: number;
  readonly theme: MobileTheme;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <View
      style={[
        styles.diffBox,
        { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
      ]}
    >
      <Text style={[styles.diffStats, { color: theme.colors.mutedForeground }]}>
        {t("sync.mergeDiffStats", { additions, deletions })}
      </Text>
      <Text
        numberOfLines={8}
        style={[styles.diffCode, { fontFamily: MONO_FONT, color: theme.colors.codeForeground }]}
      >
        {tokens.map((tok, idx) => {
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
  );
}

function ConflictActionButtons({
  mutationId,
  isBusy,
  canResolve,
  theme,
  onResolve,
}: {
  readonly mutationId: string;
  readonly isBusy: boolean;
  readonly canResolve: boolean;
  readonly theme: MobileTheme;
  readonly onResolve: (mutationId: string, strategy: "keep_local" | "use_remote") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={styles.actionsRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflictKeepLocal")}
        disabled={isBusy || !canResolve}
        onPress={() => onResolve(mutationId, "keep_local")}
        style={({ pressed }) => [
          styles.actionBtn,
          {
            backgroundColor: theme.colors.actionTint,
            borderRadius: theme.radii.control,
            opacity: isBusy ? 0.65 : 1,
            transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
          },
        ]}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
        ) : (
          <Text style={[styles.actionBtnText, { color: theme.colors.actionTintOnSolid }]}>
            {t("mobile.settings.conflictKeepLocal")}
          </Text>
        )}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflictUseRemote")}
        disabled={isBusy || !canResolve}
        onPress={() => onResolve(mutationId, "use_remote")}
        style={({ pressed }) => [
          styles.actionBtn,
          {
            backgroundColor: theme.colors.canvas,
            borderRadius: theme.radii.control,
            opacity: isBusy ? 0.65 : 1,
            transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
          },
        ]}
      >
        <Text style={[styles.actionBtnText, { color: theme.colors.foreground }]}>
          {t("mobile.settings.conflictUseRemote")}
        </Text>
      </Pressable>
    </View>
  );
}

function ConflictDiffCard({
  vm,
  isBusy,
  canResolve,
  theme,
  onResolve,
}: {
  readonly vm: ConflictDiffViewModel;
  readonly isBusy: boolean;
  readonly canResolve: boolean;
  readonly theme: MobileTheme;
  readonly onResolve: (mutationId: string, strategy: "keep_local" | "use_remote") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
      ]}
    >
      <View style={styles.cardHeader}>
        <ShieldWarningIcon size={18} color={theme.colors.warning} />
        <View style={styles.cardHeaderText}>
          <Text numberOfLines={1} style={[styles.docLabel, { color: theme.colors.foreground }]}>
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
            { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
          ]}
        >
          <Text style={[styles.excerptHeading, { color: theme.colors.actionTint }]}>
            {t("sync.conflictYourDraft")}
          </Text>
          <Text numberOfLines={4} style={[styles.excerptText, { color: theme.colors.foreground }]}>
            {vm.localExcerpt || t("mobile.common.empty")}
          </Text>
        </View>

        <View
          style={[
            styles.excerptBox,
            { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
          ]}
        >
          <Text style={[styles.excerptHeading, { color: theme.colors.info }]}>
            {t("sync.conflictServerVersion")}
          </Text>
          <Text numberOfLines={4} style={[styles.excerptText, { color: theme.colors.foreground }]}>
            {vm.serverExcerpt || t("mobile.common.empty")}
          </Text>
        </View>
      </View>

      {vm.tokens.length > 0 ? (
        <ConflictDiffTokens
          tokens={vm.tokens}
          additions={vm.additions}
          deletions={vm.deletions}
          theme={theme}
        />
      ) : null}

      <ConflictActionButtons
        mutationId={vm.mutationId}
        isBusy={isBusy}
        canResolve={canResolve}
        theme={theme}
        onResolve={onResolve}
      />
    </View>
  );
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
        {isLoading && conflicts.length === 0 ? <MobileEmptyState variant="loading" compact /> : null}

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
          return (
            <ConflictDiffCard
              key={vm.mutationId}
              vm={vm}
              isBusy={resolvingId === vm.mutationId}
              canResolve={Boolean(syncCtx?.engine)}
              theme={theme}
              onResolve={(id, strategy) => void handleResolve(id, strategy)}
            />
          );
        })}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 20 },
  card: { padding: 14, gap: 12 },
  cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  cardHeaderText: { flex: 1, gap: 2 },
  docLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  metaLabel: { fontSize: 13, lineHeight: 17 },
  sideBySide: { flexDirection: "row", gap: 8 },
  excerptBox: { flex: 1, padding: 10, gap: 4 },
  excerptHeading: { fontSize: 13, lineHeight: 17, fontWeight: "700" },
  excerptText: { fontSize: 13.5, lineHeight: 19 },
  diffBox: { padding: 10, gap: 6 },
  diffStats: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  diffCode: { fontSize: 13, lineHeight: 19 },
  deletedText: { textDecorationLine: "line-through" },
  actionsRow: { flexDirection: "row", gap: 10 },
  actionBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: { fontSize: 14, lineHeight: 18, fontWeight: "600", textAlign: "center" },
});
