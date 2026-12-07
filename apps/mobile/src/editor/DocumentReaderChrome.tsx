import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { PenIcon } from "@solar-icons/react-native/linear/pen";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOBILE_NATIVE_I18N_KEYS, NativeRichText } from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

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
      pointerEvents="box-none"
      style={[
        styles.floatingBarWrap,
        {
          bottom: Math.max(insets.bottom, 12) + 8,
          paddingHorizontal: theme.spacing.screenX,
        },
      ]}
    >
      <View
        testID="doc-reader-floating-bar"
        style={[
          styles.floatingBar,
          {
            backgroundColor: theme.colors.popover || theme.colors.card,
            borderColor: theme.colors.borderOverlay,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.pill === 0 ? 0 : 28,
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
            styles.readerActionBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <ListIcon size={20} color={theme.colors.foreground} />
        </Pressable>

        <Pressable
          testID="doc-reader-relations-btn"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab)}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenRelations();
          }}
          style={({ pressed }) => [
            styles.readerActionBtn,
            styles.relationsBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <ChatRoundQuoteIcon size={20} color={theme.colors.foreground} />
          {relationsCount > 0 ? (
            <View style={[styles.countBadge, { backgroundColor: theme.colors.subtle }]}>
              <Text
                maxFontSizeMultiplier={1.15}
                style={[styles.countBadgeText, { color: theme.colors.subtleText }]}
              >
                {relationsCount > 99 ? "99+" : String(relationsCount)}
              </Text>
            </View>
          ) : null}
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
            styles.readerActionBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <Text
            maxFontSizeMultiplier={1.2}
            style={[styles.aaGlyph, { color: theme.colors.foreground }]}
          >
            {t("reader.typographySampleGlyph")}
          </Text>
        </Pressable>

        <Pressable
          testID="doc-reader-edit-btn"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onEnterEdit();
          }}
          style={({ pressed }) => [
            styles.editPillBtn,
            {
              backgroundColor: theme.colors.primary,
              borderRadius: theme.radii.pill,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <PenIcon size={17} color={theme.colors.onPrimary} />
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.editPillLabel, { color: theme.colors.onPrimary }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  quickViewCard: { marginTop: 8, marginBottom: 4, overflow: "hidden" },
  quickViewHeader: {
    minHeight: 44,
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
  floatingBarWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 60,
  },
  floatingBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  readerActionBtn: {
    minWidth: 48,
    minHeight: 44,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  relationsBtn: { flexDirection: "row", gap: 5 },
  countBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999 },
  countBadgeText: { fontSize: 12, lineHeight: 15, fontWeight: "600" },
  aaGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "700" },
  editPillBtn: {
    minWidth: 86,
    minHeight: 44,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  editPillLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
});
