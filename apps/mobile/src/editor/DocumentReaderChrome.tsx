import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import { PenIcon } from "@solar-icons/react-native/linear/pen";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  NativeRichText,
  resolveMobileHeaderTopPadding,
  useTopSafeAreaConsumed,
  type MobileHeaderSyncStatus,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";
import { DocumentTaskRingBadge } from "./DocumentTaskRingBadge.tsx";

export interface DocumentReadHeaderProps {
  readonly title: string;
  readonly syncStatus?: MobileHeaderSyncStatus | undefined;
  readonly syncLabel?: string | undefined;
  readonly findOpen?: boolean | undefined;
  readonly completedTasks: number;
  readonly totalTasks: number;
  readonly onBack: () => void;
  readonly onPressTaskRing: () => void;
  readonly onOpenFind: () => void;
  readonly onOpenMore: () => void;
}

function resolveReadSyncDotColor(theme: MobileTheme, status: MobileHeaderSyncStatus): string {
  switch (status) {
    case "synced":
      return theme.colors.success;
    case "syncing":
      return theme.colors.info;
    case "offline":
      return theme.colors.warning;
    case "conflicts":
      return theme.colors.destructive;
  }
}

/**
 * Single-row Read Mode header embedding Craft's inline title task progress ring alongside
 * 1-tap In-Note Find and More actions without adding an extra vertical row.
 */
export function DocumentReadHeader({
  title,
  syncStatus,
  syncLabel,
  findOpen = false,
  completedTasks,
  totalTasks,
  onBack,
  onPressTaskRing,
  onOpenFind,
  onOpenMore,
}: DocumentReadHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const topPadding = resolveMobileHeaderTopPadding({
    includeTopInset: true,
    topSafeAreaConsumed,
    insetTop: insets.top,
  });
  const actionSize = Math.max(48, theme.spacing.touchTarget);

  return (
    <View
      testID="doc-read-header"
      style={[
        styles.readHeader,
        {
          paddingTop: topPadding,
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.background,
          borderBottomColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.readHeaderRow}>
        <Pressable
          testID="doc-header-back-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.back")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onBack();
          }}
          style={({ pressed }) => [
            styles.readBackBtn,
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <AltArrowLeftIcon size={22} color={theme.colors.foreground} />
        </Pressable>

        <View style={styles.readTitleBlock}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={[styles.readTitle, { color: theme.colors.foreground }]}
          >
            {title}
          </Text>
          {syncStatus && syncLabel ? (
            <View style={styles.readSyncRow}>
              <View
                style={[
                  styles.readSyncDot,
                  { backgroundColor: resolveReadSyncDotColor(theme, syncStatus) },
                ]}
              />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[styles.readSyncText, { color: theme.colors.mutedForeground }]}
              >
                {syncLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.readActions}>
          <DocumentTaskRingBadge
            completed={completedTasks}
            total={totalTasks}
            onPress={onPressTaskRing}
          />

          <Pressable
            testID="doc-header-find-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.doc.findInDoc")}
            accessibilityState={{ selected: findOpen }}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenFind();
            }}
            style={({ pressed }) => {
              let bgColor = "transparent";
              if (pressed) {
                bgColor = theme.colors.surfaceActive;
              } else if (findOpen) {
                bgColor = theme.colors.primarySubtle;
              }
              return [
                styles.readActionBtn,
                {
                  minWidth: actionSize,
                  minHeight: actionSize,
                  borderRadius: theme.radii.pill === 0 ? 0 : actionSize / 2,
                  backgroundColor: bgColor,
                },
              ];
            }}
          >
            <MagnifierIcon
              size={20}
              color={findOpen ? theme.colors.primary : theme.colors.foreground}
            />
          </Pressable>

          <Pressable
            testID="doc-header-more-btn"
            accessibilityRole="button"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenMore();
            }}
            style={({ pressed }) => [
              styles.readActionBtn,
              {
                minWidth: actionSize,
                minHeight: actionSize,
                borderRadius: theme.radii.pill === 0 ? 0 : actionSize / 2,
              },
              pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
            ]}
          >
            <MenuDotsIcon size={20} color={theme.colors.foreground} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export interface DocumentQuickViewCardProps {
  readonly summary: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

export function DocumentQuickViewCard({
  summary,
  expanded,
  onToggle,
}: DocumentQuickViewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <View
      testID="doc-ai-quickview"
      style={[
        styles.quickViewCard,
        {
          marginHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.aiQuickView)}
        accessibilityState={{ expanded }}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onToggle();
        }}
        style={styles.quickViewHeader}
      >
        <View style={styles.quickViewTitleRow}>
          <StarsMinimalisticIcon size={16} color={theme.colors.primary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.25}
            style={[styles.quickViewTitle, { color: theme.colors.foreground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.doc.aiQuickView)}
          </Text>
        </View>
        {expanded ? (
          <AltArrowUpIcon size={16} color={theme.colors.mutedForeground} />
        ) : (
          <AltArrowDownIcon size={16} color={theme.colors.mutedForeground} />
        )}
      </Pressable>

      {expanded ? (
        <View style={[styles.quickViewBody, { borderTopColor: theme.colors.border }]}>
          <NativeRichText markdown={summary} usePaperPalette={false} />
        </View>
      ) : null}
    </View>
  );
}

export interface DocumentReaderFloatingBarProps {
  readonly visible: boolean;
  readonly relationsCount: number;
  readonly onOpenToc: () => void;
  readonly onOpenRelations: () => void;
  readonly onOpenTypography: () => void;
  readonly onEnterEdit: () => void;
}

/**
 * Full-width docked auto-hiding bottom reader bar sitting cleanly below the document canvas
 * (never floating over prose or colliding with the Android/iOS gesture bar).
 */
export function DocumentReaderFloatingBar({
  visible,
  relationsCount,
  onOpenToc,
  onOpenRelations,
  onOpenTypography,
  onEnterEdit,
}: DocumentReaderFloatingBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (!visible) return null;

  return (
    <View
      testID="doc-reader-floating-bar"
      style={[
        styles.dockedBar,
        {
          backgroundColor: theme.colors.card,
          borderTopWidth: Math.max(StyleSheet.hairlineWidth, theme.borderWidth),
          borderTopColor: theme.colors.border,
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      <Pressable
        testID="doc-reader-edit-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onEnterEdit();
        }}
        style={({ pressed }) => [
          styles.dockBtn,
          {
            backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <PenIcon size={19} color={theme.colors.primary} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dockLabel, { color: theme.colors.primary, fontWeight: "700" }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
        </Text>
      </Pressable>

      <Pressable
        testID="doc-reader-toc-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle)}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenToc();
        }}
        style={({ pressed }) => [
          styles.dockBtn,
          { borderRadius: theme.radii.control },
          pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
        ]}
      >
        <ListIcon size={19} color={theme.colors.foreground} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dockLabel, { color: theme.colors.foreground }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle)}
        </Text>
      </Pressable>

      <Pressable
        testID="doc-reader-typography-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenTypography();
        }}
        style={({ pressed }) => [
          styles.dockBtn,
          { borderRadius: theme.radii.control },
          pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
        ]}
      >
        <Text
          maxFontSizeMultiplier={1.15}
          style={[styles.aaGlyph, { color: theme.colors.foreground }]}
        >
          {t("mobile.doc.typographyGlyph")}
        </Text>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dockLabel, { color: theme.colors.foreground }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
        </Text>
      </Pressable>

      <Pressable
        testID="doc-reader-relations-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.doc.relationsTitle")}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenRelations();
        }}
        style={({ pressed }) => [
          styles.dockBtn,
          { borderRadius: theme.radii.control },
          pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
        ]}
      >
        <View style={styles.iconWithBadge}>
          <ChatRoundQuoteIcon size={19} color={theme.colors.foreground} />
          {relationsCount > 0 ? (
            <View
              style={[
                styles.countBadge,
                {
                  backgroundColor: theme.colors.primary,
                  borderColor: theme.colors.card,
                },
              ]}
            >
              <Text
                maxFontSizeMultiplier={1.1}
                style={[
                  theme.typography.tabularNums,
                  styles.countBadgeText,
                  { color: theme.colors.onPrimary },
                ]}
              >
                {relationsCount > 99 ? "99+" : String(relationsCount)}
              </Text>
            </View>
          ) : null}
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dockLabel, { color: theme.colors.foreground }]}
        >
          {t("mobile.doc.relationsTitle")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  readHeader: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  readHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  readBackBtn: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    marginLeft: -12,
    alignItems: "center",
    justifyContent: "center",
  },
  readTitleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  readTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  readSyncRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  readSyncDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  readSyncText: {
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  readActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    marginRight: -6,
  },
  readActionBtn: {
    alignItems: "center",
    justifyContent: "center",
  },
  quickViewCard: { marginTop: 8, marginBottom: 4, overflow: "hidden" },
  quickViewHeader: {
    minHeight: 48,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  quickViewTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  quickViewTitle: { fontSize: 14, lineHeight: 18, fontWeight: "600" },
  quickViewBody: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  dockedBar: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    gap: 4,
  },
  dockBtn: {
    flex: 1,
    minWidth: 48,
    minHeight: 50,
    paddingHorizontal: 4,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  dockLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    textAlign: "center",
  },
  iconWithBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  countBadge: {
    position: "absolute",
    top: -7,
    left: 11,
    minWidth: 19,
    height: 19,
    paddingHorizontal: 4,
    borderRadius: 9.5,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadgeText: { fontSize: 11, lineHeight: 13, fontWeight: "700" },
  aaGlyph: { fontSize: 16, lineHeight: 19, fontWeight: "700" },
});
