import {
  todayLocalDateString,
  type AdeThreadBinding,
  type ProjectRecord,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
  NativeRichText,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { isTaskOverdue, isTaskRecordDone } from "./task-helpers.ts";
import { TaskDetailMetaSection } from "./TaskDetailMetaSection.tsx";
import { WorkflowStateBadge } from "./TaskMetaBadges.tsx";

export interface TaskDetailSheetProps {
  readonly task: TaskRecord | null;
  readonly workflowState?: WorkflowStateRecord | null | undefined;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly project?: ProjectRecord | null | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onToggleDone: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
}

function TaskDetailNotesSection({ noteMarkdown }: { readonly noteMarkdown: string }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.section}>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[
          styles.sectionLabel,
          {
            fontSize: theme.typography.caption.fontSize,
            lineHeight: theme.typography.caption.lineHeight,
            color: theme.colors.mutedForeground,
          },
        ]}
      >
        {t("mobile.library.taskNotes")}
      </Text>
      <View
        style={[
          styles.notesCard,
          { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
        ]}
      >
        {noteMarkdown.length > 0 ? (
          <NativeRichText markdown={noteMarkdown} usePaperPalette={false} />
        ) : (
          <Text
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
              color: theme.colors.mutedForeground,
            }}
          >
            {t("mobile.library.taskNotesPlaceholder")}
          </Text>
        )}
      </View>
    </View>
  );
}

export function TaskDetailSheet({
  task,
  workflowState,
  workflowStates,
  project,
  assigneeName,
  delegatedBinding,
  visible,
  onClose,
  onToggleDone,
  onDeferTomorrow,
  onChangePriority,
  onChangeStatus,
  onOpenDelegate,
  onFilterByProject,
}: TaskDetailSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (!task) {
    return (
      <MobileBottomSheet visible={false} onClose={onClose} detent="tall" title={t("mobile.library.taskDetailTitle")}>
        <View />
      </MobileBottomSheet>
    );
  }

  const todayIso = todayLocalDateString();
  const isCompleted = isTaskRecordDone(task, workflowState);
  const overdue = isTaskOverdue(
    { ...task, ...(workflowState ? { statusCategory: workflowState.category } : {}) },
    todayIso,
  );
  const noteMarkdown = task.descriptionMarkdown.trim();

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={t("mobile.library.taskDetailTitle")}
      subtitle={task.taskKey ?? project?.name ?? undefined}
      testID="task-detail-sheet"
    >
      <View style={styles.body}>
        <View style={styles.titleSection}>
          <View style={styles.checkboxHit}>
            <MobileTaskCheckbox
              checked={isCompleted}
              overdue={overdue}
              accessibilityLabel={t("tasks.toggleTaskAria", { title: task.title })}
              onPress={() => onToggleDone(task, isCompleted)}
            />
          </View>
          <View style={styles.titleWrap}>
            <NativeInlineMarkdown
              text={task.title}
              variant="prose"
              muted={isCompleted}
              selectable
              style={[
                styles.titleText,
                isCompleted
                  ? { textDecorationLine: "line-through", color: theme.colors.mutedForeground }
                  : undefined,
              ]}
            />
            {workflowState ? (
              <View style={styles.stateRow}>
                <WorkflowStateBadge state={workflowState} />
              </View>
            ) : null}
          </View>
        </View>

        <TaskDetailMetaSection
          task={task}
          todayIso={todayIso}
          isCompleted={isCompleted}
          project={project}
          workflowStates={workflowStates}
          assigneeName={assigneeName}
          delegatedBinding={delegatedBinding}
          onDeferTomorrow={onDeferTomorrow}
          onChangePriority={onChangePriority}
          onChangeStatus={onChangeStatus}
          onOpenDelegate={onOpenDelegate}
          onFilterByProject={onFilterByProject}
        />

        <TaskDetailNotesSection noteMarkdown={noteMarkdown} />
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 18, paddingBottom: 20 },
  titleSection: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  checkboxHit: { marginLeft: -10, marginTop: -8 },
  titleWrap: { flex: 1, paddingTop: 2, gap: 6 },
  titleText: { fontWeight: "600" },
  stateRow: { flexDirection: "row" },
  section: { gap: 8 },
  sectionLabel: { fontWeight: "600" },
  notesCard: { padding: 14, minHeight: 72 },
});
