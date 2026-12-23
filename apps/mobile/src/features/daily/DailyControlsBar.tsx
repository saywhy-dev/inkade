import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { CalendarIcon } from "@solar-icons/react-native/linear/calendar";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileFilterBar,
  NativeGlassSurface,
  resolveCompactHitSlop,
  resolveMobileHeaderTopPadding,
  resolveMobileTouchTarget,
  useTopSafeAreaConsumed,
  type MobileHeaderAction,
  type MobileHeaderSyncStatus,
  type MobileFilterOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type DailySectionFilter = "all" | "focus" | "stream" | "resurfacing";

export interface DailyRootHeaderProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly syncStatus?: MobileHeaderSyncStatus | undefined;
  readonly bordered?: boolean | undefined;
  readonly actions: readonly MobileHeaderAction[];
  readonly onOpenCalendar: () => void;
  readonly testID?: string | undefined;
}

/**
 * Single-line Daily root header matching `MobileHeader` root geometry while turning the
 * title into a direct `"今日 ▾"` / date calendar picker trigger (zero extra header stack).
 */
export function DailyRootHeader({
  title,
  subtitle,
  syncStatus,
  bordered = false,
  actions,
  onOpenCalendar,
  testID,
}: DailyRootHeaderProps): React.ReactElement {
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
  // TabsStatusBanners already owns the single top status banner when topSafeAreaConsumed is true.
  const visibleSync = !topSafeAreaConsumed && syncStatus && syncStatus !== "synced" ? syncStatus : null;
  let syncColor: string = theme.colors.info;
  let syncText: string | null = null;
  if (visibleSync === "conflicts") {
    syncColor = theme.colors.destructive;
    syncText = t("mobile.common.conflicts");
  } else if (visibleSync === "offline") {
    syncColor = theme.colors.warning;
    syncText = t("mobile.common.offline");
  } else if (visibleSync === "syncing") {
    syncText = t("mobile.common.syncing");
  }
  const metaText = [syncText, subtitle].filter(Boolean).join(" · ");
  const minTouch = resolveMobileTouchTarget(theme);

  return (
    <View
      testID={testID}
      style={[
        styles.headerContainer,
        {
          paddingTop: topPadding,
          paddingLeft: Math.max(insets.left, theme.spacing.screenX),
          paddingRight: Math.max(insets.right, theme.spacing.screenX),
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
          borderBottomWidth: bordered ? StyleSheet.hairlineWidth : 0,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <Pressable
          testID="daily-calendar-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.calendarPicker")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenCalendar();
          }}
          style={({ pressed }) => [
            styles.titleTrigger,
            { minHeight: minTouch, opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <View style={styles.titleLine}>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.pageTitle.maxFontSizeMultiplier}
              style={[
                styles.rootTitle,
                {
                  color: theme.colors.foreground,
                  fontSize: theme.typography.pageTitle.fontSize,
                  lineHeight: theme.typography.pageTitle.lineHeight,
                  fontWeight: theme.typography.pageTitle.fontWeight,
                },
              ]}
            >
              {title}
            </Text>
            <AltArrowDownIcon size={18} color={theme.colors.statusIconForeground} />
          </View>
          {metaText.length > 0 ? (
            <View style={styles.metaRow}>
              {visibleSync ? (
                <View style={[styles.syncDot, { backgroundColor: syncColor }]} />
              ) : null}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={{
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                  color: theme.colors.mutedForeground,
                  flexShrink: 1,
                }}
              >
                {metaText}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {actions.length > 0 ? (
          <NativeGlassSurface
            borderRadius={20}
            interactive
            style={styles.dualActionsCapsule}
          >
            {actions.slice(0, 2).map((action, index) => (
              <React.Fragment key={action.key}>
                {index > 0 ? (
                  <View
                    pointerEvents="none"
                    style={[styles.capsuleDivider, { backgroundColor: theme.colors.surfaceRim }]}
                  />
                ) : null}
                <Pressable
                  testID={action.testID}
                  accessibilityRole="button"
                  accessibilityLabel={action.accessibilityLabel}
                  hitSlop={{ top: 4, bottom: 4, left: 3, right: 3 }}
                  onPress={action.onPress}
                  style={({ pressed }) => [
                    styles.capsuleDualBtn,
                    pressed ? { backgroundColor: theme.colors.pressWash } : undefined,
                  ]}
                >
                  {action.icon}
                </Pressable>
              </React.Fragment>
            ))}
          </NativeGlassSurface>
        ) : null}
      </View>
    </View>
  );
}

export interface DailyControlsBarProps {
  readonly sectionFilter: DailySectionFilter;
  readonly onSelectSectionFilter: (next: DailySectionFilter) => void;
  readonly onOpenCalendar?: (() => void) | undefined;
}

/**
 * Single-row Daily control band with section filter chips and optional calendar entry,
 * scrolled inline with Daily content instead of pinning a duplicate fixed header layer.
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
        {onOpenCalendar ? (
          <View style={[styles.calendarWrap, { paddingRight: theme.spacing.screenX }]}>
            <Pressable
              testID="daily-controls-calendar-btn"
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
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerContainer: { paddingBottom: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  titleTrigger: { flex: 1, justifyContent: "center", gap: 2 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  rootTitle: { letterSpacing: -0.5, flexShrink: 1 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "nowrap" },
  syncDot: { width: 7, height: 7, borderRadius: 3.5 },
  dualActionsCapsule: { height: 40, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  capsuleDivider: { width: StyleSheet.hairlineWidth, height: 16 },
  capsuleDualBtn: { width: 42, height: 40, alignItems: "center", justifyContent: "center" },
  root: { paddingTop: 2, paddingBottom: 2 },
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
