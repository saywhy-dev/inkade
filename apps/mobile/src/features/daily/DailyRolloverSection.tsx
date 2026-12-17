import type { OutlineNode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileButton } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface DailyRolloverSectionProps {
  readonly rolloverTodos: readonly OutlineNode[];
  readonly isPending: boolean;
  readonly onRollover: () => void;
  readonly onDismiss: () => void;
}

/**
 * Yesterday-incomplete rollover prompt rendered inside Daily's unified `InsetGroup surface="trough"`.
 */
export function DailyRolloverSection({
  rolloverTodos,
  isPending,
  onRollover,
  onDismiss,
}: DailyRolloverSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (rolloverTodos.length === 0) return null;

  return (
    <View
      testID="daily-rollover-section"
      style={[styles.container, { borderTopColor: theme.colors.hairline }]}
    >
      <View style={styles.headerRow}>
        <HistoryIcon size={15} color={theme.colors.actionTint} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.title, { color: theme.colors.foreground }]}
        >
          {t("mobile.daily.rolloverTitle")}
        </Text>
      </View>

      <Text
        maxFontSizeMultiplier={1.25}
        style={[styles.description, { color: theme.colors.mutedForeground }]}
      >
        {t("mobile.daily.rolloverDescription", { count: rolloverTodos.length })}
      </Text>

      <View style={styles.actionsRow}>
        <MobileButton
          testID="daily-rollover-action-btn"
          variant="primary"
          size="compact"
          loading={isPending}
          label={t("mobile.daily.rolloverAction")}
          onPress={onRollover}
        />
        <MobileButton
          testID="daily-rollover-dismiss-btn"
          variant="ghost"
          size="compact"
          disabled={isPending}
          label={t("outline.rolloverDismiss")}
          onPress={onDismiss}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
  },
});
