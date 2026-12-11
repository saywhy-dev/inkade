import type { DocumentId, TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@solar-icons/react-native/linear/calendar";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, type MobileHeaderAction } from "../../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../../src/editor/useActiveKeyboardHeight.ts";
import { DailyDatePickerSheet } from "../../src/features/daily/DailyDatePickerSheet.tsx";
import { DailyFocusTasksCard } from "../../src/features/daily/DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "../../src/features/daily/DailyOutlineStream.tsx";
import { DailyQuickAppendDock } from "../../src/features/daily/DailyQuickAppendDock.tsx";
import { DailyResurfacingStrip } from "../../src/features/daily/DailyResurfacingStrip.tsx";
import { DailySevenDayStrip } from "../../src/features/daily/DailySevenDayStrip.tsx";
import { useDailyTabState } from "../../src/features/daily/useDailyTabState.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import {
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
} from "../../src/shell/FloatingCapsuleTabBar.tsx";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function computeDailyDockMetrics(
  bottomInset: number,
  keyboardHeight: number,
  isViewingToday: boolean,
) {
  const appendBottomOffset =
    keyboardHeight > 0 ? keyboardHeight : Math.max(bottomInset, 10) + FLOATING_DOCK_HEIGHT + 12;
  const basePadding =
    keyboardHeight > 0 ? keyboardHeight + 80 : computeFloatingDockClearance(bottomInset) + 74;
  const scrollBottomPadding = !isViewingToday && keyboardHeight === 0 ? basePadding + 44 : basePadding;
  return { appendBottomOffset, scrollBottomPadding };
}

function useDailyHeaderActions(
  hapticsEnabled: boolean,
  onOpenCalendar: () => void,
): readonly MobileHeaderAction[] {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return useMemo(
    () => [
      {
        key: "calendar",
        icon: <CalendarIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.daily.calendarPicker"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenCalendar();
        },
      },
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
    ],
    [hapticsEnabled, onOpenCalendar, t, theme.colors.statusIconForeground],
  );
}

export default function NativeDailyTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useActiveKeyboardHeight();
  const params = useLocalSearchParams<{ readonly date?: string | string[] }>();
  const state = useDailyTabState(params.date);
  const openCalendar = useCallback(() => state.setPickerVisible(true), [state]);
  const headerActions = useDailyHeaderActions(state.hapticsEnabled, openCalendar);

  const handleOpenDocument = useCallback((documentId: DocumentId) => router.push(`/doc/${documentId}`), []);
  const handleOpenTask = useCallback(
    (taskId: TaskId) => router.push(`/tasks?taskId=${encodeURIComponent(taskId)}`),
    [],
  );
  const handleOpenWikilink = useCallback((q: string) => router.push({ pathname: "/search", params: { q } }), []);
  const handleClickTag = useCallback((tag: string) => router.push({ pathname: "/search", params: { q: `#${tag}` } }), []);
  const { appendBottomOffset, scrollBottomPadding } = computeDailyDockMetrics(
    insets.bottom,
    keyboardHeight,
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
          <DailyFocusTasksCard
            selectedDate={state.selectedDate}
            todayDate={state.todayIso}
            isViewingToday={state.isViewingToday}
            onOpenTasks={() => router.push("/tasks")}
            onOpenTask={handleOpenTask}
          />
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
          <DailyResurfacingStrip
            documentId={state.dailyDoc?.id}
            workspaceDocs={state.workspaceDocs}
            todayDate={state.todayIso}
            onOpenDocument={handleOpenDocument}
          />
        </ScrollView>
      </View>
      <DailyQuickAppendDock
        draftText={state.draftText}
        isViewingToday={state.isViewingToday}
        isPending={state.dailyAppendPending}
        keyboardHeight={keyboardHeight}
        appendBottomOffset={appendBottomOffset}
        hapticsEnabled={state.hapticsEnabled}
        onChangeDraftText={state.setDraftText}
        onSubmit={() => void state.handleQuickAppend()}
        onJumpToday={() => state.setSelectedDate(state.todayIso)}
      />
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
