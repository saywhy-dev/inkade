import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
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
  readonly onEnterEdit: () => void;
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

function resolveReaderSurfaceBg(theme: MobileTheme): string {
  return theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;
}

/**
 * Borderless single-row Read Mode header on pure paper canvas: `<` back, title, optional task
 * progress ring, in-note Find icon, and bare `actionTint` Edit text button (zero duplicate chrome).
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
  onEnterEdit,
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
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const iconPressScale = theme.effectiveReducedMotion ? 1 : 0.94;
  const textPressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View
      testID="doc-read-header"
      style={[
        styles.readHeader,
        {
          paddingTop: topPadding,
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: surfaceBg,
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
            pressed
              ? {
                  backgroundColor: theme.colors.subtleSurface,
                  transform: [{ scale: iconPressScale }],
                }
              : undefined,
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
                bgColor = theme.colors.subtleSurface;
              } else if (findOpen) {
                bgColor = theme.colors.actionTintSubtle;
              }
              return [
                styles.readActionBtn,
                {
                  minWidth: actionSize,
                  minHeight: actionSize,
                  borderRadius: theme.radii.pill === 0 ? 0 : actionSize / 2,
                  backgroundColor: bgColor,
                  transform: [{ scale: pressed ? iconPressScale : 1 }],
                },
              ];
            }}
          >
            <MagnifierIcon
              size={20}
              color={findOpen ? theme.colors.actionTint : theme.colors.statusIconForeground}
            />
          </Pressable>

          <Pressable
            testID="doc-header-edit-btn"
            accessibilityRole="button"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
            hitSlop={8}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onEnterEdit();
            }}
            style={({ pressed }) => [
              styles.readEditBtn,
              pressed
                ? {
                    opacity: 0.7,
                    transform: [{ scale: textPressScale }],
                  }
                : undefined,
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.readEditText, { color: theme.colors.actionTint }]}
            >
              {t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
            </Text>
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

/**
 * Borderless single-line collapsible AI Quick View disclosure strip sitting directly on paper.
 */
export function DocumentQuickViewCard({
  summary,
  expanded,
  onToggle,
}: DocumentQuickViewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const collapsedPreview = summary.replace(/\s+/g, " ").trim();

  return (
    <View
      testID="doc-ai-quickview"
      style={[
        styles.quickViewStrip,
        {
          backgroundColor: surfaceBg,
          borderBottomColor: theme.colors.hairline,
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
        style={({ pressed }) => [
          styles.quickViewHeader,
          {
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: pressed ? theme.colors.subtleSurface : "transparent",
          },
        ]}
      >
        {expanded ? (
          <AltArrowDownIcon size={14} color={theme.colors.statusIconForeground} />
        ) : (
          <AltArrowRightIcon size={14} color={theme.colors.statusIconForeground} />
        )}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.quickViewTitle, { color: theme.colors.mutedForeground }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.doc.aiQuickView)}
        </Text>
        {!expanded && collapsedPreview.length > 0 ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.quickViewPreview, { color: theme.colors.mutedForeground }]}
          >
            {collapsedPreview}
          </Text>
        ) : null}
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.quickViewBody,
            {
              marginHorizontal: theme.spacing.screenX,
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <NativeRichText markdown={summary} usePaperPalette={false} />
        </View>
      ) : null}
    </View>
  );
}

export interface DocumentReaderFloatingBarProps {
  readonly visible: boolean;
  readonly annotationsCount: number;
  readonly onOpenToc: () => void;
  readonly onOpenRelations: () => void;
  readonly onOpenTypography: () => void;
  readonly onOpenMore: () => void;
}

/**
 * Full-width borderless bottom reader dock on pure canvas with hairline top divider, inline
 * annotations count (zero overlapping corner badge), and zero duplicate Edit button.
 */
export function DocumentReaderFloatingBar({
  visible,
  annotationsCount,
  onOpenToc,
  onOpenRelations,
  onOpenTypography,
  onOpenMore,
}: DocumentReaderFloatingBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (!visible) return null;

  const surfaceBg = resolveReaderSurfaceBg(theme);
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const formattedCount = annotationsCount > 99 ? "99+" : String(annotationsCount);

  return (
    <View
      testID="doc-reader-floating-bar"
      style={[
        styles.dockedBar,
        {
          backgroundColor: surfaceBg,
          borderTopColor: theme.colors.hairline,
          paddingTop: 6,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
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
          styles.dockBtnCompact,
          { borderRadius: theme.radii.control },
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <ListIcon size={18} color={theme.colors.statusIconForeground} />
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
          styles.dockBtnWide,
          { borderRadius: theme.radii.control },
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <Text
          maxFontSizeMultiplier={1.15}
          style={[styles.aaGlyph, { color: theme.colors.statusIconForeground }]}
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
          styles.dockBtnRelations,
          { borderRadius: theme.radii.control },
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <ChatRoundQuoteIcon size={18} color={theme.colors.statusIconForeground} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dockLabel, { color: theme.colors.foreground }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab)}
        </Text>
        {annotationsCount > 0 ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.inlineCountText,
              theme.typography.tabularNums,
              { color: theme.colors.actionTint },
            ]}
          >
            {formattedCount}
          </Text>
        ) : null}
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
          styles.dockMoreBtn,
          { borderRadius: theme.radii.control },
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <MenuDotsIcon size={19} color={theme.colors.statusIconForeground} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  readHeader: {
    paddingBottom: 6,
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
    gap: 4,
  },
  readActionBtn: {
    alignItems: "center",
    justifyContent: "center",
  },
  readEditBtn: {
    minHeight: 44,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  readEditText: {
    fontSize: 15.5,
    lineHeight: 21,
    fontWeight: "600",
  },
  quickViewStrip: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  quickViewHeader: {
    minHeight: 44,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  quickViewTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 0,
  },
  quickViewPreview: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    opacity: 0.85,
  },
  quickViewBody: {
    marginBottom: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  dockedBar: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    gap: 4,
  },
  dockBtn: {
    minHeight: 48,
    paddingHorizontal: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  dockBtnCompact: {
    flex: 0.9,
  },
  dockBtnWide: {
    flex: 1.25,
  },
  dockBtnRelations: {
    flex: 1.15,
  },
  dockMoreBtn: {
    width: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dockLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  inlineCountText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  aaGlyph: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
});
