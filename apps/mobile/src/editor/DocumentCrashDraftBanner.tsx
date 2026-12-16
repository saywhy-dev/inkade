import { useInkadeTranslation } from "@inkade/i18n";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileCrashDraft } from "./crash-drafts.ts";

export interface DocumentCrashDraftBannerProps {
  readonly draft: MobileCrashDraft;
  readonly onRestore: () => void;
  readonly onDiscard: () => void;
}

/**
 * Quiet borderless recovery strip rendered above the canvas when reopening a document
 * that has an unacknowledged SQLite crash draft snapshot.
 */
export function DocumentCrashDraftBanner({
  draft,
  onRestore,
  onDiscard,
}: DocumentCrashDraftBannerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;
  const pillRadius = theme.radii.pill === 0 ? 0 : 999;

  return (
    <View
      testID="doc-crash-draft-banner"
      style={[
        styles.banner,
        {
          backgroundColor: surfaceBg,
          borderBottomColor: theme.colors.hairline,
          paddingHorizontal: theme.spacing.screenX,
        },
      ]}
    >
      <View
        style={[
          styles.innerCard,
          {
            backgroundColor: theme.colors.subtleSurface,
            borderColor: theme.colors.surfaceRim,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <View style={styles.copyBlock}>
          <View style={styles.titleRow}>
            <HistoryIcon size={15} color={theme.colors.warning} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.titleText, { color: theme.colors.foreground }]}
            >
              {t("document.unsavedDialogTitle")}
            </Text>
          </View>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.metaText, { color: theme.colors.mutedForeground }]}
          >
            {`${t("editor.conflictYourDraft")} · ${t("common.version", { version: draft.baseVersion })}`}
          </Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            testID="doc-crash-draft-discard-btn"
            accessibilityRole="button"
            accessibilityLabel={t("sync.settingsDeadLetterDiscard")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onDiscard();
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                borderRadius: pillRadius,
                backgroundColor: pressed ? theme.colors.hairline : "transparent",
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.discardLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("sync.settingsDeadLetterDiscard")}
            </Text>
          </Pressable>

          <Pressable
            testID="doc-crash-draft-restore-btn"
            accessibilityRole="button"
            accessibilityLabel={t("common.restore")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onRestore();
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                borderRadius: pillRadius,
                backgroundColor: theme.colors.actionTint,
                opacity: pressed ? 0.84 : 1,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.restoreLabel, { color: theme.colors.actionTintOnSolid }]}
            >
              {t("common.restore")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  innerCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  copyBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  titleText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 1,
  },
  metaText: {
    fontSize: 12.5,
    lineHeight: 16,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  actionBtn: {
    minHeight: 36,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  discardLabel: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  restoreLabel: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
});
