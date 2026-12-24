import { MOBILE_PAPER_MODES, type MobileCanvasBreadcrumbItem } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  resolveCompactHitSlop,
  resolveMobileHeaderTopPadding,
  resolveMobileTouchTarget,
  useTopSafeAreaConsumed,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentEditHeaderProps {
  readonly title: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly formatMatrixOpen?: boolean | undefined;
  readonly syncLabel: string;
  readonly onDone: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onOpenMore: () => void;
}

function EditHeaderIconButton({
  testID,
  label,
  disabled = false,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      hitSlop={4}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.headerIconBtn,
        { opacity: disabled ? 0.34 : 1, borderRadius: theme.radii.control },
        pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
      ]}
    >
      {children}
    </Pressable>
  );
}

export function DocumentEditHeader({
  title,
  canUndo,
  canRedo,
  formatMatrixOpen = false,
  syncLabel,
  onDone,
  onUndo,
  onRedo,
  onOpenMore,
}: DocumentEditHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const surfaceBg =
    theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
      ? theme.colors.paper.background
      : theme.colors.canvas;
  const dividerColor = theme.colors.hairline;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const topPadding = resolveMobileHeaderTopPadding({
    includeTopInset: true,
    topSafeAreaConsumed,
    insetTop: insets.top,
  });

  return (
    <View
      testID="doc-edit-header"
      style={[
        styles.editHeader,
        {
          paddingTop: topPadding,
          paddingLeft: Math.max(insets.left, theme.spacing.screenX),
          paddingRight: Math.max(insets.right, theme.spacing.screenX),
          backgroundColor: surfaceBg,
          borderBottomColor: dividerColor,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      <View
        testID="doc-edit-leading-actions"
        style={[
          styles.editLeadingActions,
          insets.left > 0 ? styles.editLeadingActionsInset : undefined,
        ]}
      >
        {!formatMatrixOpen ? (
          <>
            <EditHeaderIconButton
              testID="doc-edit-undo-btn"
              label={t("outline.undo")}
              disabled={!canUndo}
              onPress={onUndo}
            >
              <UndoLeftRoundIcon size={20} color={theme.colors.foreground} />
            </EditHeaderIconButton>
            <EditHeaderIconButton
              testID="doc-edit-redo-btn"
              label={t("outline.redo")}
              disabled={!canRedo}
              onPress={onRedo}
            >
              <UndoRightRoundIcon size={20} color={theme.colors.foreground} />
            </EditHeaderIconButton>
          </>
        ) : null}

        <EditHeaderIconButton
          testID="doc-edit-more-btn"
          label={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
          onPress={onOpenMore}
        >
          <MenuDotsIcon size={20} color={theme.colors.statusIconForeground} />
        </EditHeaderIconButton>
      </View>

      <View style={styles.editTitleBlock}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.editDocTitle, { color: theme.colors.foreground }]}
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.editSyncLabel, { color: theme.colors.mutedForeground }]}
        >
          {syncLabel}
        </Text>
      </View>

      <Pressable
        testID="doc-edit-done-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.done)}
        hitSlop={8}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onDone();
        }}
        style={({ pressed }) => [
          styles.doneCapsuleBtn,
          {
            backgroundColor: theme.colors.actionTint,
            borderRadius: 19,
          },
          pressed ? { opacity: 0.85, transform: [{ scale: pressScale }] } : undefined,
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.doneLabel, { color: theme.colors.actionTintOnSolid }]}
        >
          {`${t(MOBILE_NATIVE_I18N_KEYS.common.done)} ✓`}
        </Text>
      </Pressable>
    </View>
  );
}

export interface OutlineZoomBreadcrumbStripProps {
  readonly items: readonly MobileCanvasBreadcrumbItem[];
  readonly onSelectCrumb: (item: MobileCanvasBreadcrumbItem, index: number) => void;
}

export function OutlineZoomBreadcrumbStrip({
  items,
  onSelectCrumb,
}: OutlineZoomBreadcrumbStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (items.length === 0) return null;

  const surfaceBg =
    theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
      ? theme.colors.paper.background
      : theme.colors.canvas;
  const crumbHitSlop = resolveCompactHitSlop(34, resolveMobileTouchTarget(theme), 4);

  return (
    <View
      testID="doc-outline-breadcrumb"
      accessibilityLabel={t("outline.breadcrumbLabel")}
      style={[
        styles.breadcrumbBar,
        { backgroundColor: surfaceBg, borderBottomColor: theme.colors.hairline },
      ]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.breadcrumbScroll,
          {
            paddingLeft: Math.max(insets.left, theme.spacing.screenX),
            paddingRight: Math.max(insets.right, theme.spacing.screenX),
          },
        ]}
      >
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          const label = item.label.trim() || t("common.untitled");
          return (
            <View key={`${item.id}-${idx}`} style={styles.breadcrumbEntry}>
              {idx > 0 ? (
                <AltArrowRightIcon size={14} color={theme.colors.statusIconForeground} />
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                disabled={isLast}
                hitSlop={crumbHitSlop}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onSelectCrumb(item, idx);
                }}
                style={({ pressed }) => [
                  styles.breadcrumbBtn,
                  {
                    borderRadius: theme.radii.control,
                    backgroundColor: pressed && !isLast ? theme.colors.subtleSurface : "transparent",
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.breadcrumbText,
                    {
                      color: isLast ? theme.colors.foreground : theme.colors.actionTint,
                      fontWeight: isLast ? "600" : "500",
                    },
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  editHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 10,
    gap: 10,
  },
  editLeadingActions: { flexDirection: "row", alignItems: "center", gap: 2, marginLeft: -6 },
  editLeadingActionsInset: { marginLeft: 0 },
  doneCapsuleBtn: {
    minWidth: 44,
    minHeight: 38,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  doneLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  editTitleBlock: { flex: 1, minWidth: 0, gap: 1 },
  editDocTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "600" },
  editSyncLabel: { fontSize: 13, lineHeight: 17 },
  headerIconBtn: { minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
  breadcrumbBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  breadcrumbScroll: { flexDirection: "row", alignItems: "center", paddingVertical: 6, gap: 2 },
  breadcrumbEntry: { flexDirection: "row", alignItems: "center", gap: 2 },
  breadcrumbBtn: { minHeight: 34, paddingHorizontal: 6, justifyContent: "center", maxWidth: 160 },
  breadcrumbText: { fontSize: 13, lineHeight: 17 },
});
