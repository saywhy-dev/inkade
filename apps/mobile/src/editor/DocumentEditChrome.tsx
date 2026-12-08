import type { MobileCanvasBreadcrumbItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/index.ts";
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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;
  const dividerColor = theme.isDark ? "#26282E" : "#E4E6EB";
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View
      testID="doc-edit-header"
      style={[
        styles.editHeader,
        {
          paddingTop: Math.max(insets.top + 8, 14),
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: surfaceBg,
          borderBottomColor: dividerColor,
          borderBottomWidth: 1,
        },
      ]}
    >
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
          styles.doneTextBtn,
          pressed
            ? {
                opacity: 0.7,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.doneLabel, { color: theme.colors.actionTint }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.common.done)}
        </Text>
      </Pressable>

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

      <View style={styles.editActions}>
        {!formatMatrixOpen ? (
          <>
            <Pressable
              testID="doc-edit-undo-btn"
              accessibilityRole="button"
              accessibilityLabel={t("outline.undo")}
              accessibilityState={{ disabled: !canUndo }}
              disabled={!canUndo}
              hitSlop={4}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onUndo();
              }}
              style={({ pressed }) => [
                styles.headerIconBtn,
                { opacity: canUndo ? 1 : 0.34, borderRadius: theme.radii.control },
                pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
              ]}
            >
              <UndoLeftRoundIcon size={20} color={theme.colors.foreground} />
            </Pressable>

            <Pressable
              testID="doc-edit-redo-btn"
              accessibilityRole="button"
              accessibilityLabel={t("outline.redo")}
              accessibilityState={{ disabled: !canRedo }}
              disabled={!canRedo}
              hitSlop={4}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onRedo();
              }}
              style={({ pressed }) => [
                styles.headerIconBtn,
                { opacity: canRedo ? 1 : 0.34, borderRadius: theme.radii.control },
                pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
              ]}
            >
              <UndoRightRoundIcon size={20} color={theme.colors.foreground} />
            </Pressable>
          </>
        ) : null}

        <Pressable
          testID="doc-edit-more-btn"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
          hitSlop={4}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenMore();
          }}
          style={({ pressed }) => [
            styles.headerIconBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
          ]}
        >
          <MenuDotsIcon size={20} color={theme.colors.statusIconForeground} />
        </Pressable>
      </View>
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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (items.length === 0) return null;

  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;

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
        contentContainerStyle={[styles.breadcrumbScroll, { paddingHorizontal: theme.spacing.screenX }]}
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
  doneTextBtn: {
    minHeight: 44,
    paddingHorizontal: 6,
    marginLeft: -6,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  doneLabel: { fontSize: 15.5, lineHeight: 21, fontWeight: "600" },
  editTitleBlock: { flex: 1, minWidth: 0, gap: 1 },
  editDocTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "600" },
  editSyncLabel: { fontSize: 13, lineHeight: 17 },
  editActions: { flexDirection: "row", alignItems: "center", gap: 2, marginRight: -6 },
  headerIconBtn: { minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
  breadcrumbBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  breadcrumbScroll: { flexDirection: "row", alignItems: "center", paddingVertical: 6, gap: 2 },
  breadcrumbEntry: { flexDirection: "row", alignItems: "center", gap: 2 },
  breadcrumbBtn: { minHeight: 34, paddingHorizontal: 6, justifyContent: "center", maxWidth: 160 },
  breadcrumbText: { fontSize: 13, lineHeight: 17 },
});
