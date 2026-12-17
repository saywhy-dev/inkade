import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@solar-icons/react-native/linear/calendar";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileFilterBar,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileFilterOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type DailySectionFilter = "all" | "focus" | "stream" | "resurfacing";

export interface DailyControlsBarProps {
  readonly sectionFilter: DailySectionFilter;
  readonly onSelectSectionFilter: (next: DailySectionFilter) => void;
  readonly onOpenCalendar: () => void;
}

/**
 * Single-row Daily control band with section filter chips and a compact calendar entry,
 * preserving unified toggle-deselect and "All" reset semantics.
 */
export function DailyControlsBar({
  sectionFilter,
  onSelectSectionFilter,
  onOpenCalendar,
}: DailyControlsBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const sharpRadii = theme.radii.pill === 0;
  const calendarHitSlop = resolveCompactHitSlop(34, resolveMobileTouchTarget(theme), 6);

  const filterOptions = useMemo<readonly MobileFilterOption<DailySectionFilter>[]>(
    () => [
      { key: "all", label: t(MOBILE_NATIVE_I18N_KEYS.common.all), testID: "daily-filter-all" },
      { key: "focus", label: t("mobile.tabs.tasks"), testID: "daily-filter-focus" },
      { key: "stream", label: t("mobile.daily.todayStream"), testID: "daily-filter-stream" },
      {
        key: "resurfacing",
        label: t("mobile.daily.resurfacingTitle"),
        testID: "daily-filter-resurfacing",
      },
    ],
    [t],
  );

  return (
    <View style={styles.root}>
      <View style={styles.controlsRow}>
        <View style={styles.filterSlot}>
          <MobileFilterBar
            testID="daily-filter-bar"
            options={filterOptions}
            selectedKey={sectionFilter}
            allKey="all"
            onSelect={(next) => onSelectSectionFilter(next ?? "all")}
          />
        </View>
        <View style={[styles.calendarWrap, { paddingRight: theme.spacing.screenX }]}>
          <Pressable
            testID="daily-calendar-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.daily.calendarPicker")}
            hitSlop={calendarHitSlop}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenCalendar();
            }}
            style={({ pressed }) => [
              styles.calendarBtn,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.surfaceRim,
                borderRadius: sharpRadii ? 0 : 17,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <CalendarIcon size={17} color={theme.colors.statusIconForeground} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingTop: 4, paddingBottom: 4 },
  controlsRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  filterSlot: { flex: 1, minWidth: 0 },
  calendarWrap: { flexShrink: 0 },
  calendarBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
