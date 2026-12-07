import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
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
  readonly onOpenMore?: (() => void) | undefined;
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
  onOpenMore,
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
            backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.subtle,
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
            <View style={[styles.countBadge, { backgroundColor: theme.colors.primary }]}>
              <Text
                maxFontSizeMultiplier={1.1}
                style={[styles.countBadgeText, { color: theme.colors.onPrimary }]}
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

      {onOpenMore ? (
        <Pressable
          testID="doc-reader-more-btn"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenMore();
          }}
          style={({ pressed }) => [
            styles.dockBtn,
            { borderRadius: theme.radii.control },
            pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
          ]}
        >
          <MenuDotsIcon size={19} color={theme.colors.foreground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.dockLabel, { color: theme.colors.foreground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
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
    fontSize: 12.5,
    lineHeight: 16,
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
    top: -6,
    right: -12,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadgeText: { fontSize: 10.5, lineHeight: 13, fontWeight: "700" },
  aaGlyph: { fontSize: 16, lineHeight: 19, fontWeight: "700" },
});
