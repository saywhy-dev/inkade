import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarDateIcon } from "@solar-icons/react-native/linear/calendar-date";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { SleepingIcon } from "@solar-icons/react-native/linear/sleeping";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { resolveCompactHitSlop, resolveMobileTouchTarget } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { ResurfacingCandidate } from "./daily-helpers.ts";

export interface DailyResurfacingCardProps {
  readonly item: ResurfacingCandidate;
  readonly isKept: boolean;
  readonly showDivider: boolean;
  readonly hapticsEnabled: boolean;
  readonly onOpenDocument: (documentId: DocumentId) => void;
  readonly onToggleKeep: (documentId: string) => void;
  readonly onSnooze: (documentId: string) => void;
}

function ResurfacingTriageRow({
  item,
  isKept,
  onToggleKeep,
  onSnooze,
}: {
  readonly item: ResurfacingCandidate;
  readonly isKept: boolean;
  readonly onToggleKeep: (documentId: string) => void;
  readonly onSnooze: (documentId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const actionHitSlop = resolveCompactHitSlop(36, resolveMobileTouchTarget(theme), 8);

  return (
    <View style={styles.triageRow}>
      <View style={styles.dateBadge}>
        <View
          style={[
            styles.dateTick,
            { backgroundColor: isKept ? theme.colors.actionTint : theme.colors.statusIconForeground },
          ]}
        />
        <CalendarDateIcon size={13} color={theme.colors.statusIconForeground} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.dateText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
        >
          {item.createdAtIso}
        </Text>
      </View>

      <View style={styles.triageActions}>
        <Pressable
          testID={`daily-resurface-keep-${item.documentId}`}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.resurfaceKeep")}
          accessibilityState={{ selected: isKept }}
          hitSlop={actionHitSlop}
          onPress={() => onToggleKeep(item.documentId)}
          style={({ pressed }) => [
            styles.bareActionBtn,
            { opacity: pressed ? 0.68 : 1, transform: [{ scale: pressed ? pressScale : 1 }] },
          ]}
        >
          {isKept ? (
            <CheckIcon size={14} color={theme.colors.actionTint} />
          ) : (
            <PinIcon size={14} color={theme.colors.actionTint} />
          )}
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.bareActionText,
              { color: theme.colors.actionTint, fontWeight: isKept ? "700" : "600" },
            ]}
          >
            {t("mobile.daily.resurfaceKeep")}
          </Text>
        </Pressable>

        <Pressable
          testID={`daily-resurface-snooze-${item.documentId}`}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.resurfaceSnooze")}
          hitSlop={actionHitSlop}
          onPress={() => onSnooze(item.documentId)}
          style={({ pressed }) => [
            styles.bareActionBtn,
            { opacity: pressed ? 0.68 : 1, transform: [{ scale: pressed ? pressScale : 1 }] },
          ]}
        >
          <SleepingIcon size={14} color={theme.colors.mutedForeground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.bareActionText, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.daily.resurfaceSnooze")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function DailyResurfacingCard({
  item,
  isKept,
  showDivider,
  hapticsEnabled,
  onOpenDocument,
  onToggleKeep,
  onSnooze,
}: DailyResurfacingCardProps): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      testID={`daily-resurface-card-${item.documentId}`}
      style={[
        styles.cardRow,
        showDivider
          ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.hairline }
          : undefined,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.title}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenDocument(item.documentId);
        }}
        style={({ pressed }) => [
          styles.cardBody,
          { minHeight: resolveMobileTouchTarget(theme) },
          pressed ? { opacity: 0.72 } : undefined,
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.cardTitle, { color: theme.colors.foreground }]}
        >
          {item.title}
        </Text>
        {item.excerpt.length > 0 ? (
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={1.2}
            style={[styles.cardExcerpt, { color: theme.colors.mutedForeground }]}
          >
            {item.excerpt}
          </Text>
        ) : null}
      </Pressable>
      <ResurfacingTriageRow
        item={item}
        isKept={isKept}
        onToggleKeep={onToggleKeep}
        onSnooze={onSnooze}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  cardRow: { paddingHorizontal: 14, paddingVertical: 11, gap: 8 },
  cardBody: { gap: 3 },
  cardTitle: { fontSize: 15, lineHeight: 21, fontWeight: "600" },
  cardExcerpt: { fontSize: 13.5, lineHeight: 20 },
  triageRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  dateBadge: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  dateTick: { width: 2, height: 11, borderRadius: 1 },
  dateText: { fontSize: 12.5, lineHeight: 17, fontWeight: "500" },
  triageActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  bareActionBtn: {
    minHeight: 36,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  bareActionText: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
});
