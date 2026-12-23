import type { DocumentId, TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { useRouter, useIsFocused, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileScreen,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../../src/editor/useActiveKeyboardHeight.ts";
import {
  DailyRootHeader,
  type DailySectionFilter,
} from "../../src/features/daily/DailyControlsBar.tsx";
import { DailyDatePickerSheet } from "../../src/features/daily/DailyDatePickerSheet.tsx";
import {
  computeDailyDockMetrics,
  DailyJumpTodayPill,
  DailyQuickAppendDock,
} from "../../src/features/daily/DailyQuickAppendDock.tsx";
import { DailyTabScrollContent } from "../../src/features/daily/DailyTabScrollContent.tsx";
import { useDailyTabState } from "../../src/features/daily/useDailyTabState.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileTaskRoutePath,
} from "../../src/shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function useDailyHeaderActions(hapticsEnabled: boolean): readonly MobileHeaderAction[] {
  const router = useRouter();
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
    [router, hapticsEnabled, t, theme.colors.statusIconForeground],
  );
}

export default function NativeDailyTabScreen(): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const keyboardHeight = useActiveKeyboardHeight({ enabled: isFocused });
  const params = useLocalSearchParams<{ readonly date?: string | string[] }>();
  const state = useDailyTabState(params.date, { quickAppendEnabled: isFocused });
  const [sectionFilter, setSectionFilter] = useState<DailySectionFilter>("all");
  const [headerBordered, setHeaderBordered] = useState(false);
  const openCalendar = useCallback(() => state.setPickerVisible(true), [state]);
  const handleScrollOffsetChange = useCallback((offsetY: number) => {
    setHeaderBordered((prev) => {
      const next = offsetY > 4;
      return prev === next ? prev : next;
    });
  }, []);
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

  const handleOpenDocument = useCallback(
    (documentId: DocumentId) => router.push(buildMobileDocumentRoutePath(documentId)),
    [router],
  );
  const handleOpenTask = useCallback(
    (taskId: TaskId) => router.push(buildMobileTaskRoutePath(taskId)),
    [router],
  );
  const handleOpenWikilink = useCallback((q: string) => router.push({ pathname: "/search", params: { q } }), [router]);
  const handleClickTag = useCallback((tag: string) => router.push({ pathname: "/search", params: { q: `#${tag}` } }), [router]);
  const { appendBottomOffset, scrollBottomPadding, jumpTodayBottomOffset } = computeDailyDockMetrics(
    insets.bottom,
    keyboardHeight,
    state.quickAppendOpen,
    state.isViewingToday,
  );

  return (
    <MobileScreen surface="paper" testID="daily-screen">
      <DailyRootHeader
        bordered={headerBordered}
        title={state.isViewingToday ? t("mobile.daily.today") : state.formattedDateLabel}
        subtitle={state.isViewingToday ? state.formattedDateLabel : state.selectedDate}
        syncStatus={state.syncStatus}
        actions={headerActions}
        onOpenCalendar={openCalendar}
        testID="daily-header"
      />
      <View style={styles.scrollArea}>
        <DailyTabScrollContent
          scrollBottomPadding={scrollBottomPadding}
          refreshing={state.refreshing}
          onRefresh={() => void state.handleRefresh()}
          onScrollOffsetChange={handleScrollOffsetChange}
          stripDays={state.stripDays}
          populatedDates={state.populatedDates}
          locale={state.locale}
          hapticsEnabled={state.hapticsEnabled}
          onSelectDate={state.setSelectedDate}
          onSelectSectionFilter={setSectionFilter}
          showTemplateBanner={state.showTemplateBanner}
          defaultDailyTemplate={state.defaultDailyTemplate}
          onApplyTemplate={state.handleApplyTemplate}
          onDismissTemplateBanner={state.dismissTemplateBanner}
          sectionFilter={sectionFilter}
          selectedDate={state.selectedDate}
          todayIso={state.todayIso}
          isViewingToday={state.isViewingToday}
          dailyDoc={state.dailyDoc}
          dailyNodes={state.dailyNodes}
          dailyLoading={state.dailyLoading}
          canWriteOutline={state.canWriteOutline}
          workspaceDocs={state.workspaceDocs}
          rolloverTodos={state.rolloverTodos}
          rolloverSourceDate={state.rolloverSourceDate}
          rolloverTasksState={state.rolloverTasksState}
          rolloverPending={state.rolloverPending}
          onRollover={state.handleRollover}
          onDismissRollover={state.dismissRollover}
          onOpenDocument={handleOpenDocument}
          onOpenTask={handleOpenTask}
          onOpenWikilink={handleOpenWikilink}
          onClickTag={handleClickTag}
        />
      </View>
      {!state.isViewingToday && !state.quickAppendOpen && keyboardHeight === 0 ? (
        <DailyJumpTodayPill
          bottomOffset={jumpTodayBottomOffset}
          hapticsEnabled={state.hapticsEnabled}
          onJumpToday={() => state.setSelectedDate(state.todayIso)}
        />
      ) : null}
      {state.quickAppendOpen && isFocused && state.canQuickAppend ? (
        <DailyQuickAppendDock
          draftText={state.draftText}
          targetDate={state.selectedDate}
          isViewingToday={state.isViewingToday}
          isPending={state.dailyAppendPending}
          isDailyLoading={state.dailyLoading}
          canAppend={state.canQuickAppend}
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
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  scrollArea: { flex: 1, position: "relative" },
});
