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
import { RefreshControl, ScrollView, StyleSheet } from "react-native";
import { InsetGroup, MobileBanner } from "../../components/native/index.ts";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { DailySectionFilter } from "./DailyControlsBar.tsx";
import { DailyFocusTasksCard } from "./DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "./DailyOutlineStream.tsx";
import { DailyResurfacingStrip } from "./DailyResurfacingStrip.tsx";
import { DailyRolloverSection } from "./DailyRolloverSection.tsx";

export interface DailyTabScrollContentProps {
  readonly scrollBottomPadding: number;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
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
      contentContainerStyle={[
        styles.scrollContent,
        {
          paddingHorizontal: theme.spacing.screenX,
          paddingBottom: scrollBottomPadding,
          gap: 20,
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
            isPending={rolloverPending}
            onRollover={onRollover}
            onDismiss={onDismissRollover}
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
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 10, paddingBottom: 24 },
});
