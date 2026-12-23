import type {
  DocumentId,
  DocumentSummary,
  DocumentTemplate,
  OutlineNode,
  TaskId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter } from "expo-router";
import React from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { InsetGroup, MobileBanner } from "../../components/native/index.ts";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DailyControlsBar, type DailySectionFilter } from "./DailyControlsBar.tsx";
import { DailyFocusTasksCard } from "./DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "./DailyOutlineStream.tsx";
import { DailyResurfacingStrip } from "./DailyResurfacingStrip.tsx";
import { DailyRolloverSection, type DailyRolloverTasksState } from "./DailyRolloverSection.tsx";
import { DailySevenDayStrip } from "./DailySevenDayStrip.tsx";
import type { DailyStripDay } from "./daily-helpers.ts";

export interface DailyTabScrollContentProps {
  readonly scrollBottomPadding: number;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onScrollOffsetChange?: ((offsetY: number) => void) | undefined;
  readonly stripDays: readonly DailyStripDay[];
  readonly populatedDates: ReadonlySet<string>;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly onSelectDate: (isoDate: string) => void;
  readonly onSelectSectionFilter: (next: DailySectionFilter) => void;
  readonly showTemplateBanner: boolean;
  readonly defaultDailyTemplate: DocumentTemplate | null;
  readonly onApplyTemplate: () => void;
  readonly onDismissTemplateBanner: () => void;
  readonly sectionFilter: DailySectionFilter;
  readonly selectedDate: string;
  readonly todayIso: string;
  readonly isViewingToday: boolean;
  readonly dailyDoc: DocumentSummary | null | undefined;
  readonly dailyNodes: readonly OutlineNode[];
  readonly dailyLoading: boolean;
  readonly canWriteOutline?: boolean | undefined;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly rolloverTodos: readonly OutlineNode[];
  readonly rolloverSourceDate?: string | null | undefined;
  readonly rolloverTasksState?: DailyRolloverTasksState | undefined;
  readonly rolloverPending: boolean;
  readonly onRollover: () => void;
  readonly onDismissRollover: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
  readonly onOpenTask: (taskId: TaskId) => void;
  readonly onOpenWikilink: (q: string) => void;
  readonly onClickTag: (tag: string) => void;
}

/**
 * Scrollable paper-domain stream for the Daily tab uniting Today Focus + Yesterday rollover
 * inside `InsetGroup surface="trough"`, outline stream, template banner, and resurfacing.
 */
export function DailyTabScrollContent({
  scrollBottomPadding,
  refreshing,
  onRefresh,
  onScrollOffsetChange,
  stripDays,
  populatedDates,
  locale,
  hapticsEnabled,
  onSelectDate,
  onSelectSectionFilter,
  showTemplateBanner,
  defaultDailyTemplate,
  onApplyTemplate,
  onDismissTemplateBanner,
  sectionFilter,
  selectedDate,
  todayIso,
  isViewingToday,
  dailyDoc,
  dailyNodes,
  dailyLoading,
  canWriteOutline = true,
  workspaceDocs,
  rolloverTodos,
  rolloverSourceDate,
  rolloverTasksState,
  rolloverPending,
  onRollover,
  onDismissRollover,
  onOpenDocument,
  onOpenTask,
  onOpenWikilink,
  onClickTag,
}: DailyTabScrollContentProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showFocus = sectionFilter === "all" || sectionFilter === "focus";
  const showStream = sectionFilter === "all" || sectionFilter === "stream";
  const showResurfacing = sectionFilter === "all" || sectionFilter === "resurfacing";

  return (
    <ScrollView
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      onScroll={
        onScrollOffsetChange
          ? (event) => onScrollOffsetChange(event.nativeEvent.contentOffset.y)
          : undefined
      }
      contentContainerStyle={[
        styles.scrollContent,
        {
          paddingBottom: scrollBottomPadding,
          gap: 16,
        },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.colors.actionTint}
        />
      }
    >
      <DailySevenDayStrip
        stripDays={stripDays}
        populatedDates={populatedDates}
        locale={locale}
        hapticsEnabled={hapticsEnabled}
        onSelectDate={onSelectDate}
      />
      <DailyControlsBar
        sectionFilter={sectionFilter}
        onSelectSectionFilter={onSelectSectionFilter}
      />
      <View style={[styles.bodySection, { paddingHorizontal: theme.spacing.screenX }]}>
      {showTemplateBanner && defaultDailyTemplate ? (
        <MobileBanner
          testID="daily-template-banner"
          tone="info"
          message={t("daily.templateBannerTitle", { name: defaultDailyTemplate.name })}
          actionLabel={t("daily.applyDefaultTemplate")}
          onAction={onApplyTemplate}
          dismissLabel={t("outline.rolloverDismiss")}
          onDismiss={onDismissTemplateBanner}
        />
      ) : null}
      {showFocus ? (
        <InsetGroup
          surface="trough"
          testID="daily-focus-trough"
          padding={16}
          paddingVertical={10}
        >
          <DailyFocusTasksCard
            selectedDate={selectedDate}
            todayDate={todayIso}
            isViewingToday={isViewingToday}
            onOpenTasks={() => navigateToTab(router, "tasks")}
            onOpenTask={onOpenTask}
          />
          <DailyRolloverSection
            rolloverTodos={rolloverTodos}
            rolloverSourceDate={rolloverSourceDate}
            rolloverTasksState={rolloverTasksState}
            isPending={rolloverPending}
            onRollover={onRollover}
            onDismiss={onDismissRollover}
            onOpenTask={onOpenTask}
          />
        </InsetGroup>
      ) : null}
      {showStream ? (
        <DailyOutlineStream
          documentId={dailyDoc?.id}
          dailyDate={dailyDoc?.dailyDate ?? undefined}
          selectedDate={selectedDate}
          isViewingToday={isViewingToday}
          nodes={dailyNodes}
          isLoading={dailyLoading}
          canWrite={canWriteOutline}
          onOpenFullEdit={onOpenDocument}
          onOpenWikilink={onOpenWikilink}
          onClickTag={onClickTag}
        />
      ) : null}
      {showResurfacing ? (
        <DailyResurfacingStrip
          key={selectedDate}
          selectedDate={selectedDate}
          isLoading={dailyLoading}
          documentId={dailyDoc?.id}
          workspaceDocs={workspaceDocs}
          todayDate={todayIso}
          onOpenDocument={onOpenDocument}
        />
      ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 2, paddingBottom: 24 },
  bodySection: { gap: 20 },
});
