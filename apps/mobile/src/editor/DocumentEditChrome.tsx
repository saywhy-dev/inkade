import type { MobileCanvasBreadcrumbItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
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

  return (
    <View
      testID="doc-edit-header"
      style={[
        styles.editHeader,
        {
          paddingTop: Math.max(insets.top + 8, 14),
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.background,
          borderBottomColor: theme.colors.border,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      <Pressable
        testID="doc-edit-done-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.done)}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onDone();
        }}
        style={({ pressed }) => [
          styles.donePill,
          {
            backgroundColor: theme.colors.primary,
            borderRadius: theme.radii.pill,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <CheckIcon size={17} color={theme.colors.onPrimary} />
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.doneLabel, { color: theme.colors.onPrimary }]}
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
        <Pressable
          testID="doc-edit-undo-btn"
          accessibilityRole="button"
          accessibilityLabel={t("outline.undo")}
          accessibilityState={{ disabled: !canUndo }}
          disabled={!canUndo}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onUndo();
          }}
          style={({ pressed }) => [
            styles.headerIconBtn,
            { opacity: canUndo ? 1 : 0.35, borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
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
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onRedo();
          }}
          style={({ pressed }) => [
            styles.headerIconBtn,
            { opacity: canRedo ? 1 : 0.35, borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <UndoRightRoundIcon size={20} color={theme.colors.foreground} />
        </Pressable>

        <Pressable
          testID="doc-edit-more-btn"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenMore();
          }}
          style={({ pressed }) => [
            styles.headerIconBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <MenuDotsIcon size={20} color={theme.colors.foreground} />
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

  return (
    <View
      testID="doc-outline-breadcrumb"
      accessibilityLabel={t("outline.breadcrumbLabel")}
      style={[
        styles.breadcrumbBar,
        { backgroundColor: theme.colors.card, borderBottomColor: theme.colors.border },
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
              {idx > 0 ? <AltArrowRightIcon size={14} color={theme.colors.mutedForeground} /> : null}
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
                    backgroundColor: pressed && !isLast ? theme.colors.surfaceActive : "transparent",
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.breadcrumbText,
                    {
                      color: isLast ? theme.colors.foreground : theme.colors.primary,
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
  donePill: {
    minHeight: 44,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  doneLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  editTitleBlock: { flex: 1, minWidth: 0, gap: 1 },
  editDocTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "600" },
  editSyncLabel: { fontSize: 12.5, lineHeight: 16 },
  editActions: { flexDirection: "row", alignItems: "center", gap: 2, marginRight: -6 },
  headerIconBtn: { minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
  breadcrumbBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  breadcrumbScroll: { flexDirection: "row", alignItems: "center", paddingVertical: 6, gap: 2 },
  breadcrumbEntry: { flexDirection: "row", alignItems: "center", gap: 2 },
  breadcrumbBtn: { minHeight: 34, paddingHorizontal: 6, justifyContent: "center", maxWidth: 160 },
  breadcrumbText: { fontSize: 13, lineHeight: 17 },
});
