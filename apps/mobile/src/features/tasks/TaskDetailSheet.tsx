import {
  resolveDocumentDisplayTitle,
  todayLocalDateString,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileChip,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
  NativeRichText,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
  resolveTaskPriorityLabelKey,
  type TaskDateVisualTone,
} from "./task-helpers.ts";

export interface TaskDetailSheetProps {
  readonly task: WorkspaceTaskItem | null;
  readonly sourceDocTitle?: string | null | undefined;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onToggleDone: (task: WorkspaceTaskItem) => void;
  readonly onDeferTomorrow: (task: WorkspaceTaskItem) => void;
  readonly onChangePriority: (task: WorkspaceTaskItem, priority: TaskPriority | null) => void;
  readonly onOpenDocument: (documentId: string) => void;
}

const PRIORITY_CHOICES: readonly (TaskPriority | null)[] = ["p1", "p2", "p3", "p4", null];

function resolveDetailDateIconColor(tone: TaskDateVisualTone, theme: MobileTheme): string {
  if (tone === "overdue" || tone === "today") return theme.colors.todayFlag;
  return theme.colors.statusIconForeground;
}

function resolvePriorityFlagColor(
  priority: TaskPriority,
  selected: boolean,
  theme: MobileTheme,
): string {
  if (priority === "p1") return theme.colors.destructive;
  if (selected) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

function TaskDetailDueAndPriority({
  task,
  todayIso,
  isCompleted,
  onDeferTomorrow,
  onChangePriority,
}: {
  readonly task: WorkspaceTaskItem;
  readonly todayIso: string;
  readonly isCompleted: boolean;
  readonly onDeferTomorrow: (task: WorkspaceTaskItem) => void;
  readonly onChangePriority: (task: WorkspaceTaskItem, priority: TaskPriority | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const effectiveDate = getTaskEffectiveDate(task);
  const visualDateTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
  const isDueTodayOrOverdue =
    !isCompleted && (visualDateTone === "overdue" || visualDateTone === "today");
  let dateLabel = t("mobile.library.tasksNoDate");
  if (effectiveDate) {
    dateLabel = effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
  }
  const sectionLabelStyle = [
    styles.sectionLabel,
    {
      fontSize: theme.typography.caption.fontSize,
      lineHeight: theme.typography.caption.lineHeight,
      color: theme.colors.mutedForeground,
    },
  ];

  return (
    <>
      <View style={styles.section}>
        <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
          {t("mobile.library.taskDueDate")}
        </Text>
        <View style={styles.chipsRow}>
          <View style={styles.bareDateRow}>
            <CalendarMinimalisticIcon size={16} color={resolveDetailDateIconColor(visualDateTone, theme)} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.bareDateLabel,
                theme.typography.tabularNums,
                {
                  color: isDueTodayOrOverdue ? theme.colors.todayFlag : theme.colors.foreground,
                  fontWeight: isDueTodayOrOverdue ? "600" : "500",
                },
              ]}
            >
              {dateLabel}
            </Text>
          </View>
          {!isCompleted ? (
            <MobileChip
              label={t("mobile.daily.deferTomorrow")}
              tone="accent"
              onPress={() => onDeferTomorrow(task)}
            />
          ) : null}
        </View>
      </View>

      <View style={styles.section}>
        <Text maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={sectionLabelStyle}>
          {t("mobile.library.taskPriority")}
        </Text>
        <View style={styles.chipsRow}>
          {PRIORITY_CHOICES.map((priority) => {
            const normalizedCurrent = task.node.priority === "none" ? null : (task.node.priority ?? null);
            const selected = normalizedCurrent === priority;
            const shortKey = resolveTaskPriorityLabelKey(priority);
            return (
              <MobileChip
                key={priority ?? "none"}
                label={shortKey ? t(shortKey) : t("tasks.priorityShortNone")}
                selected={selected}
                tone={priority === "p1" ? "destructive" : "default"}
                icon={
                  priority ? (
                    <FlagIcon size={14} color={resolvePriorityFlagColor(priority, selected, theme)} />
                  ) : undefined
                }
                onPress={() => onChangePriority(task, priority)}
              />
            );
          })}
        </View>
      </View>
    </>
  );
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

function TaskDetailDocLinkCard({
  eyebrow,
  title,
  icon,
  testID,
  onPress,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly icon: React.ReactNode;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
}): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${eyebrow}: ${title}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.docLinkCard,
        {
          backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.subtleSurface,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      {icon}
      <View style={styles.docLinkText}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={{
            fontSize: theme.typography.caption.fontSize,
            lineHeight: theme.typography.caption.lineHeight,
            color: theme.colors.mutedForeground,
          }}
        >
          {eyebrow}
        </Text>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
          style={{
            fontSize: theme.typography.rowTitle.fontSize,
            lineHeight: theme.typography.rowTitle.lineHeight,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {title}
        </Text>
      </View>
      <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
    </Pressable>
  );
}

export function TaskDetailSheet({
  task,
  sourceDocTitle,
  visible,
  onClose,
  onToggleDone,
  onDeferTomorrow,
  onChangePriority,
  onOpenDocument,
}: TaskDetailSheetProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (!task) {
    return (
      <MobileBottomSheet visible={false} onClose={onClose} detent="tall" title={t("mobile.library.taskDetailTitle")}>
        <View />
      </MobileBottomSheet>
    );
  }

  const todayIso = todayLocalDateString();
  const isCompleted = task.node.checked === true;
  const overdue = isTaskOverdue(task, todayIso);
  const docTitle = resolveDocumentDisplayTitle({ title: task.document.title }, t("document.untitledPlaceholder"));
  const sourceDocId =
    task.node.sourceDocId && task.node.sourceDocId !== task.document.id
      ? task.node.sourceDocId
      : null;
  const resolvedSourceTitle =
    sourceDocTitle?.trim() || t("inkadeArtifact.sourceKindDocument");
  const titleMarkdown = task.node.contentMarkdown || task.node.contentText;
  const noteMarkdown = task.node.noteMarkdown?.trim() ?? "";

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={t("mobile.library.taskDetailTitle")}
      testID="task-detail-sheet"
    >
      <View style={styles.body}>
        <View style={styles.titleSection}>
          <View style={styles.checkboxHit}>
            <MobileTaskCheckbox
              checked={isCompleted}
              overdue={overdue}
              accessibilityLabel={t("tasks.toggleTaskAria", {
                title: task.node.contentText || task.node.contentMarkdown,
              })}
              onPress={() => onToggleDone(task)}
            />
          </View>
          <View style={styles.titleWrap}>
            <NativeInlineMarkdown
              text={titleMarkdown}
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
          </View>
        </View>
        <TaskDetailDocLinkCard
          testID="task-detail-doc-link"
          eyebrow={t("mobile.threads.openLinkedDoc")}
          title={docTitle}
          icon={<DocumentTextIcon size={20} color={theme.colors.actionTint} />}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onOpenDocument(task.document.id);
          }}
        />
        {sourceDocId ? (
          <TaskDetailDocLinkCard
            testID="task-detail-source-doc-link"
            eyebrow={t("mirrorNode.openSourceDocLabel")}
            title={resolvedSourceTitle}
            icon={<LinkRoundIcon size={20} color={theme.colors.actionTint} />}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onClose();
              onOpenDocument(sourceDocId);
            }}
          />
        ) : null}
        <TaskDetailDueAndPriority
          task={task}
          todayIso={todayIso}
          isCompleted={isCompleted}
          onDeferTomorrow={onDeferTomorrow}
          onChangePriority={onChangePriority}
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
  titleWrap: { flex: 1, paddingTop: 2 },
  titleText: { fontWeight: "600" },
  docLinkCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  docLinkText: { flex: 1, gap: 2 },
  section: { gap: 8 },
  sectionLabel: { fontWeight: "600" },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  bareDateRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 2 },
  bareDateLabel: { fontSize: 14.5, lineHeight: 20 },
  notesCard: { padding: 14, minHeight: 72 },
});
