import type { DocumentId, TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, type MobileHeaderAction } from "../../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../../src/editor/useActiveKeyboardHeight.ts";
import {
  DailyControlsBar,
  type DailySectionFilter,
} from "../../src/features/daily/DailyControlsBar.tsx";
import { DailyDatePickerSheet } from "../../src/features/daily/DailyDatePickerSheet.tsx";
import { DailyFocusTasksCard } from "../../src/features/daily/DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "../../src/features/daily/DailyOutlineStream.tsx";
import {
  computeDailyDockMetrics,
  DailyJumpTodayPill,
  DailyQuickAppendDock,
} from "../../src/features/daily/DailyQuickAppendDock.tsx";
import { DailyResurfacingStrip } from "../../src/features/daily/DailyResurfacingStrip.tsx";
import { DailySevenDayStrip } from "../../src/features/daily/DailySevenDayStrip.tsx";
import { useDailyTabState } from "../../src/features/daily/useDailyTabState.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { buildMobileTasksTabRoutePath } from "../../src/shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function useDailyHeaderActions(hapticsEnabled: boolean): readonly MobileHeaderAction[] {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return useMemo(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "daily-search-btn",
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "daily-settings-btn",
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/settings");
        },
      },
    ],
    [hapticsEnabled, t, theme.colors.statusIconForeground],
  );
}

export default function NativeDailyTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const keyboardHeight = useActiveKeyboardHeight({ enabled: isFocused });
  const params = useLocalSearchParams<{ readonly date?: string | string[] }>();
  const state = useDailyTabState(params.date, { quickAppendEnabled: isFocused });
  const [sectionFilter, setSectionFilter] = useState<DailySectionFilter>("all");
  const openCalendar = useCallback(() => state.setPickerVisible(true), [state]);
  const showFocus = sectionFilter === "all" || sectionFilter === "focus";
  const showStream = sectionFilter === "all" || sectionFilter === "stream";
  const showResurfacing = sectionFilter === "all" || sectionFilter === "resurfacing";
  const headerActions = useDailyHeaderActions(state.hapticsEnabled);
  const closeQuickAppend = state.closeQuickAppend;
  const wasKeyboardVisibleRef = useRef(false);

  useEffect(() => {
    if (keyboardHeight > 0) {
      wasKeyboardVisibleRef.current = true;
      return;
    }
    if (wasKeyboardVisibleRef.current) {
      wasKeyboardVisibleRef.current = false;
      closeQuickAppend();
    }
  }, [closeQuickAppend, keyboardHeight]);

  const handleOpenDocument = useCallback((documentId: DocumentId) => router.push(`/doc/${documentId}`), []);
  const handleOpenTask = useCallback(
    (taskId: TaskId) => router.push(buildMobileTasksTabRoutePath({ taskId })),
    [],
  );
  const handleOpenWikilink = useCallback((q: string) => router.push({ pathname: "/search", params: { q } }), []);
  const handleClickTag = useCallback((tag: string) => router.push({ pathname: "/search", params: { q: `#${tag}` } }), []);
  const { appendBottomOffset, scrollBottomPadding, jumpTodayBottomOffset } = computeDailyDockMetrics(
    insets.bottom,
    keyboardHeight,
    state.quickAppendOpen,
    state.isViewingToday,
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        bordered={false}
        title={state.isViewingToday ? t("mobile.daily.today") : state.formattedDateLabel}
        subtitle={state.isViewingToday ? state.formattedDateLabel : state.selectedDate}
        syncStatus={state.syncStatus}
        actions={headerActions}
      />
      <DailySevenDayStrip
        stripDays={state.stripDays}
        populatedDates={state.populatedDates}
        locale={state.locale}
        hapticsEnabled={state.hapticsEnabled}
        onSelectDate={state.setSelectedDate}
      />
      <DailyControlsBar
        sectionFilter={sectionFilter}
        onSelectSectionFilter={setSectionFilter}
        onOpenCalendar={openCalendar}
      />
      <View style={styles.scrollArea}>
        <ScrollView
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.scrollContent,
            { paddingHorizontal: theme.spacing.screenX, paddingBottom: scrollBottomPadding },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={state.refreshing}
              onRefresh={() => void state.handleRefresh()}
              tintColor={theme.colors.actionTint}
            />
          }
        >
          {showFocus ? (
            <DailyFocusTasksCard
              selectedDate={state.selectedDate}
              todayDate={state.todayIso}
              isViewingToday={state.isViewingToday}
              onOpenTasks={() => router.push(buildMobileTasksTabRoutePath())}
              onOpenTask={handleOpenTask}
            />
          ) : null}
          {showStream ? (
            <DailyOutlineStream
              documentId={state.dailyDoc?.id}
              selectedDate={state.selectedDate}
              isViewingToday={state.isViewingToday}
              nodes={state.dailyNodes}
              isLoading={state.dailyLoading}
              onOpenFullEdit={handleOpenDocument}
              onOpenWikilink={handleOpenWikilink}
              onClickTag={handleClickTag}
            />
          ) : null}
          {showResurfacing ? (
            <DailyResurfacingStrip
              documentId={state.dailyDoc?.id}
              workspaceDocs={state.workspaceDocs}
              todayDate={state.todayIso}
              onOpenDocument={handleOpenDocument}
            />
          ) : null}
        </ScrollView>
      </View>
      {!state.isViewingToday && !state.quickAppendOpen && keyboardHeight === 0 ? (
        <DailyJumpTodayPill
          bottomOffset={jumpTodayBottomOffset}
          hapticsEnabled={state.hapticsEnabled}
          onJumpToday={() => state.setSelectedDate(state.todayIso)}
        />
      ) : null}
      {state.quickAppendOpen && isFocused ? (
        <DailyQuickAppendDock
          draftText={state.draftText}
          isViewingToday={state.isViewingToday}
          isPending={state.dailyAppendPending}
          keyboardHeight={keyboardHeight}
          appendBottomOffset={appendBottomOffset}
          hapticsEnabled={state.hapticsEnabled}
          onChangeDraftText={state.setDraftText}
          onSubmit={() => void state.handleQuickAppend()}
          onDismiss={closeQuickAppend}
        />
      ) : null}
      <DailyDatePickerSheet
        visible={state.pickerVisible}
        selectedDate={state.selectedDate}
        todayDate={state.todayIso}
        documents={state.workspaceDocs}
        onSelectDate={state.setSelectedDate}
        onClose={() => state.setPickerVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollArea: { flex: 1, position: "relative" },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 16, paddingBottom: 24, gap: 24 },
});
