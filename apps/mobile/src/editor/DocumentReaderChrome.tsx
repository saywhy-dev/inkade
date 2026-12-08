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
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import {
  MOBILE_NATIVE_I18N_KEYS,
  NativeGlassGroup,
  NativeGlassSurface,
  NativeRichText,
  resolveMobileHeaderTopPadding,
  resolveVisibleHeaderSyncStatus,
  useTopSafeAreaConsumed,
  type MobileHeaderSyncStatus,
  type MobileVisibleHeaderSyncStatus,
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

function resolveReadSyncDotColor(
  theme: MobileTheme,
  status: MobileVisibleHeaderSyncStatus,
): string {
  switch (status) {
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
 * Bear 2 × Linear Read Mode header with floating native glass capsules:
 * circular `<` back well, quiet-when-healthy title block, optional task progress ring,
 * and merged dual `[Find | Edit]` glass capsule with crisp vertical hairline divider.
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
  const visibleSyncStatus = resolveVisibleHeaderSyncStatus(syncStatus);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const iconPressScale = theme.effectiveReducedMotion ? 1 : 0.94;
  const textPressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.06)";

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
            styles.readBackTouchWrap,
            pressed
              ? {
                  opacity: 0.82,
                  transform: [{ scale: iconPressScale }],
                }
              : undefined,
          ]}
        >
          <NativeGlassSurface borderRadius={20} interactive style={styles.readBackCapsule}>
            <AltArrowLeftIcon size={20} color={theme.colors.foreground} />
          </NativeGlassSurface>
        </Pressable>

        <View style={styles.readTitleBlock}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={[styles.readTitle, { color: theme.colors.foreground }]}
          >
            {title}
          </Text>
          {visibleSyncStatus && syncLabel ? (
            <View style={styles.readSyncRow}>
              <View
                style={[
                  styles.readSyncDot,
                  { backgroundColor: resolveReadSyncDotColor(theme, visibleSyncStatus) },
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

        <NativeGlassGroup spacing={6} style={styles.readActionsGroup}>
          <DocumentTaskRingBadge
            completed={completedTasks}
            total={totalTasks}
            onPress={onPressTaskRing}
          />

          <NativeGlassSurface borderRadius={20} interactive style={styles.readActionCapsule}>
            <Pressable
              testID="doc-header-find-btn"
              accessibilityRole="button"
              accessibilityLabel={t("mobile.doc.findInDoc")}
              accessibilityState={{ selected: findOpen }}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 2 }}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onOpenFind();
              }}
              style={({ pressed }) => {
                let bgColor = "transparent";
                if (pressed) {
                  bgColor = pressedTint;
                } else if (findOpen) {
                  bgColor = theme.colors.actionTintSubtle;
                }
                return [
                  styles.readCapsuleIconBtn,
                  {
                    backgroundColor: bgColor,
                    transform: [{ scale: pressed ? iconPressScale : 1 }],
                  },
                ];
              }}
            >
              <MagnifierIcon
                size={19}
                color={findOpen ? theme.colors.actionTint : theme.colors.statusIconForeground}
              />
            </Pressable>

            <View
              pointerEvents="none"
              style={[styles.capsuleDivider, { backgroundColor: theme.colors.surfaceRim }]}
            />

            <Pressable
              testID="doc-header-edit-btn"
              accessibilityRole="button"
              accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
              hitSlop={{ top: 4, bottom: 4, left: 2, right: 4 }}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onEnterEdit();
              }}
              style={({ pressed }) => [
                styles.readCapsuleEditBtn,
                pressed
                  ? {
                      backgroundColor: pressedTint,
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
          </NativeGlassSurface>
        </NativeGlassGroup>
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
              borderColor: theme.colors.surfaceRim,
              borderWidth: StyleSheet.hairlineWidth,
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
 * Floating native glass bottom reader capsule sitting above the live canvas with honest inline
 * annotations count (zero overlapping corner badge) and zero duplicate Edit button.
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

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.06)";
  const btnRadius = theme.radii.pill === 0 ? 0 : 21;
  const formattedCount = annotationsCount > 99 ? "99+" : String(annotationsCount);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const bottomFadeHeight = Math.max(insets.bottom, 10) + 86;

  return (
    <View pointerEvents="box-none" style={styles.floatingDockRoot}>
      <View pointerEvents="none" style={[styles.bottomFadeWrap, { height: bottomFadeHeight }]}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="inkade-reader-floating-bar-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={surfaceBg} stopOpacity="0" />
              <Stop offset="45%" stopColor={surfaceBg} stopOpacity="0.85" />
              <Stop offset="78%" stopColor={surfaceBg} stopOpacity="1" />
              <Stop offset="100%" stopColor={surfaceBg} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect
            x="0"
            y="0"
            width="100%"
            height="100%"
            fill="url(#inkade-reader-floating-bar-fade)"
          />
        </Svg>
      </View>

      <View
        pointerEvents="box-none"
        style={[
          styles.floatingDockWrap,
          {
            paddingBottom: Math.max(insets.bottom, 10) + 6,
          },
        ]}
      >
        <NativeGlassSurface
          testID="doc-reader-floating-bar"
          borderRadius={26}
          strong
          style={styles.floatingDockCapsule}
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
            { borderRadius: btnRadius },
            pressed
              ? {
                  backgroundColor: pressedTint,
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
            { borderRadius: btnRadius },
            pressed
              ? {
                  backgroundColor: pressedTint,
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
            { borderRadius: btnRadius },
            pressed
              ? {
                  backgroundColor: pressedTint,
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
          hitSlop={4}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenMore();
          }}
          style={({ pressed }) => [
            styles.dockMoreBtn,
            { borderRadius: btnRadius },
            pressed
              ? {
                  backgroundColor: pressedTint,
                  transform: [{ scale: pressScale }],
                }
              : undefined,
          ]}
        >
          <MenuDotsIcon size={19} color={theme.colors.statusIconForeground} />
        </Pressable>
        </NativeGlassSurface>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  readHeader: {
    paddingBottom: 8,
  },
  readHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  readBackTouchWrap: {
    width: 48,
    height: 48,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  readBackCapsule: {
    width: 40,
    height: 40,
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
    letterSpacing: -0.15,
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
  readActionsGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  readActionCapsule: {
    height: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  readCapsuleIconBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  capsuleDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  readCapsuleEditBtn: {
    height: 40,
    paddingHorizontal: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  readEditText: {
    fontSize: 15,
    lineHeight: 20,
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
  floatingDockRoot: {
    width: "100%",
    position: "relative",
  },
  bottomFadeWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  floatingDockWrap: {
    width: "100%",
    paddingHorizontal: 14,
    alignItems: "center",
  },
  floatingDockCapsule: {
    width: "100%",
    maxWidth: 460,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 5,
    paddingVertical: 3,
    gap: 2,
  },
  dockBtn: {
    minHeight: 46,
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
    flex: 1.2,
  },
  dockBtnRelations: {
    flex: 1.15,
  },
  dockMoreBtn: {
    width: 44,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dockLabel: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  inlineCountText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  aaGlyph: {
    fontSize: 14.5,
    lineHeight: 18,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
});
