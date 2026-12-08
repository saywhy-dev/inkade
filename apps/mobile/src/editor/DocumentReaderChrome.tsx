import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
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

export {
  DocumentReaderFloatingBar,
  type DocumentReaderFloatingBarProps,
} from "./DocumentReaderFloatingBar.tsx";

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

function ReadHeaderActionCapsule({
  findOpen,
  iconPressScale,
  textPressScale,
  pressedTint,
  onOpenFind,
  onEnterEdit,
}: {
  readonly findOpen: boolean;
  readonly iconPressScale: number;
  readonly textPressScale: number;
  readonly pressedTint: string;
  readonly onOpenFind: () => void;
  readonly onEnterEdit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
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
          if (pressed) bgColor = pressedTint;
          else if (findOpen) bgColor = theme.colors.actionTintSubtle;
          return [
            styles.readCapsuleIconBtn,
            { backgroundColor: bgColor, transform: [{ scale: pressed ? iconPressScale : 1 }] },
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
            ? { backgroundColor: pressedTint, transform: [{ scale: textPressScale }] }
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
  );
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
        { paddingTop: topPadding, paddingHorizontal: theme.spacing.screenX, backgroundColor: surfaceBg },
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
            pressed ? { opacity: 0.82, transform: [{ scale: iconPressScale }] } : undefined,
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
          <ReadHeaderActionCapsule
            findOpen={findOpen}
            iconPressScale={iconPressScale}
            textPressScale={textPressScale}
            pressedTint={pressedTint}
            onOpenFind={onOpenFind}
            onEnterEdit={onEnterEdit}
          />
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
        { backgroundColor: surfaceBg, borderBottomColor: theme.colors.hairline },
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

const styles = StyleSheet.create({
  readHeader: { paddingBottom: 8 },
  readHeaderRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  readBackTouchWrap: {
    width: 48,
    height: 48,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  readBackCapsule: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  readTitleBlock: { flex: 1, minWidth: 0, gap: 2 },
  readTitle: { fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.15 },
  readSyncRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  readSyncDot: { width: 7, height: 7, borderRadius: 3.5 },
  readSyncText: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  readActionsGroup: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  readActionCapsule: { height: 40, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  readCapsuleIconBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  capsuleDivider: { width: StyleSheet.hairlineWidth, height: 16 },
  readCapsuleEditBtn: { height: 40, paddingHorizontal: 13, alignItems: "center", justifyContent: "center" },
  readEditText: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  quickViewStrip: { borderBottomWidth: StyleSheet.hairlineWidth },
  quickViewHeader: { minHeight: 44, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 7 },
  quickViewTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600", flexShrink: 0 },
  quickViewPreview: { flex: 1, fontSize: 13, lineHeight: 18, opacity: 0.85 },
  quickViewBody: { marginBottom: 10, paddingHorizontal: 14, paddingVertical: 10 },
});
