import {
  TASK_PRIORITIES,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjectMilestones } from "@inkade/client-runtime";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import {
  MobileBottomSheet,
  MobileButton,
  MobileChip,
  MobileInput,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { TaskQuickSyntaxStrip } from "./TaskQuickSyntaxStrip.tsx";
import {
  computeTomorrowIsoDate,
  resolveDeviceTimeZone,
  resolveTaskPriorityLabelKey,
} from "./task-helpers.ts";
import {
  appendDismissedTokenId,
  buildTaskQuickSyntaxPreview,
  type MobileTaskCreateInput,
} from "./task-quick-syntax.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

export interface TaskCreateSheetProps {
  readonly visible: boolean;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly defaultSpaceId?: SpaceId | null | undefined;
  readonly defaultProjectId?: ProjectId | null | undefined;
  readonly defaultScheduledDate?: string | null | undefined;
  readonly defaultScheduledStartMin?: number | null | undefined;
  readonly defaultDurationMin?: number | null | undefined;
  readonly isSubmitting: boolean;
  readonly onClose: () => void;
  readonly onCreate: (input: MobileTaskCreateInput) => Promise<boolean>;
}

const CREATE_PRIORITY_CHOICES: readonly TaskPriority[] = [
  TASK_PRIORITIES.byKey.None,
  TASK_PRIORITIES.byKey.P1,
  TASK_PRIORITIES.byKey.P2,
  TASK_PRIORITIES.byKey.P3,
  TASK_PRIORITIES.byKey.P4,
];

function TaskCreateSpaceAndProjectFields({
  spaces,
  projects,
  milestones,
  resolvedSpaceId,
  projectId,
  milestoneId,
  sectionLabelStyle,
  onSelectSpace,
  onSelectProject,
  onSelectMilestone,
}: {
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly milestones: readonly ProjectMilestoneRecord[];
  readonly resolvedSpaceId: SpaceId | null;
  readonly projectId: ProjectId | null;
  readonly milestoneId: ProjectMilestoneId | null;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
  readonly onSelectMilestone: (milestoneId: ProjectMilestoneId | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {spaces.length > 1 ? (
        <View style={styles.section}>
          <Text style={sectionLabelStyle}>{t("mobile.tasks.spaceLabel")}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.chipsRow}>
              {spaces.map((space) => (
                <MobileChip
                  key={space.id}
                  testID={`task-create-space-${space.id}`}
                  label={space.name}
                  selected={resolvedSpaceId === space.id}
                  onPress={() => onSelectSpace(space.id)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}

      {projects.length > 0 ? (
        <View style={styles.section}>
          <Text style={sectionLabelStyle}>{t("tasks.projectLabel")}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.chipsRow}>
              <MobileChip
                testID="task-create-project-none"
                label={t("tasks.noProjectOption")}
                selected={projectId === null}
                onPress={() => onSelectProject(null)}
              />
              {projects.map((proj) => (
                <MobileChip
                  key={proj.id}
                  testID={`task-create-project-${proj.id}`}
                  label={`${proj.keyPrefix} · ${proj.name}`}
                  selected={projectId === proj.id}
                  onPress={() => onSelectProject(proj.id)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}

      {projectId !== null && milestones.length > 0 ? (
        <View style={styles.section}>
          <Text style={sectionLabelStyle}>{t("tasks.milestoneLabel")}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.chipsRow}>
              <MobileChip
                testID="task-create-milestone-none"
                label={t("tasks.noMilestoneOption")}
                selected={milestoneId === null}
                onPress={() => onSelectMilestone(null)}
              />
              {milestones.map((ms) => (
                <MobileChip
                  key={ms.id}
                  testID={`task-create-milestone-${ms.id}`}
                  label={ms.name}
                  selected={milestoneId === ms.id}
                  onPress={() => onSelectMilestone(ms.id)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}
    </>
  );
}

function TaskCreateScheduleAndPriorityFields({
  todayIso,
  tomorrowIso,
  scheduledDate,
  priority,
  sectionLabelStyle,
  onSelectSchedule,
  onSelectPriority,
}: {
  readonly todayIso: string;
  readonly tomorrowIso: string;
  readonly scheduledDate: string | null;
  readonly priority: TaskPriority;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onSelectSchedule: (date: string | null) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <View style={styles.section}>
        <Text style={sectionLabelStyle}>{t("mobile.tasks.scheduleLabel")}</Text>
        <View style={styles.chipsWrap}>
          <MobileChip
            label={t("mobile.daily.today")}
            selected={scheduledDate === todayIso}
            onPress={() => onSelectSchedule(todayIso)}
          />
          <MobileChip
            label={t("mobile.daily.tomorrow")}
            selected={scheduledDate === tomorrowIso}
            onPress={() => onSelectSchedule(tomorrowIso)}
          />
          <MobileChip
            label={t("mobile.library.tasksNoDate")}
            selected={scheduledDate === null}
            onPress={() => onSelectSchedule(null)}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={sectionLabelStyle}>{t("mobile.library.taskPriority")}</Text>
        <View style={styles.chipsWrap}>
          {CREATE_PRIORITY_CHOICES.map((prio) => {
            const shortKey = resolveTaskPriorityLabelKey(prio);
            return (
              <MobileChip
                key={prio}
                label={shortKey ? t(shortKey) : t("tasks.priorityShortNone")}
                selected={priority === prio}
                tone={prio === TASK_PRIORITIES.byKey.P1 ? "destructive" : "default"}
                onPress={() => onSelectPriority(prio)}
              />
            );
          })}
        </View>
      </View>
    </>
  );
}

function TaskCreateTextInputs({
  title,
  description,
  showDescription,
  onToggleMoreOptions,
  titleAccessory,
  onChangeTitle,
  onChangeDescription,
}: {
  readonly title: string;
  readonly description: string;
  readonly showDescription: boolean;
  readonly onToggleMoreOptions: () => void;
  readonly titleAccessory?: React.ReactNode;
  readonly onChangeTitle: (value: string) => void;
  readonly onChangeDescription: (value: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <MobileInput
        testID="task-create-title-input"
        value={title}
        onChangeText={onChangeTitle}
        placeholder={t("mobile.tasks.titlePlaceholder")}
        returnKeyType="next"
      />

      {titleAccessory}

      {showDescription ? (
        <MobileInput
          testID="task-create-description-input"
          value={description}
          onChangeText={onChangeDescription}
          placeholder={t("mobile.tasks.descriptionPlaceholder")}
          multiline
        />
      ) : (
        <View style={styles.moreRow}>
          <MobileChip
            testID="task-create-more-options-btn"
            label={t("mobile.tasks.moreOptions")}
            onPress={onToggleMoreOptions}
          />
        </View>
      )}
    </>
  );
}

export function TaskCreateSheet({
  visible,
  spaces,
  projects,
  defaultSpaceId,
  defaultProjectId,
  defaultScheduledDate,
  defaultScheduledStartMin,
  defaultDurationMin,
  isSubmitting,
  onClose,
  onCreate,
}: TaskCreateSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [spaceId, setSpaceId] = useState<SpaceId | null>(defaultSpaceId ?? spaces[0]?.id ?? null);
  const [projectId, setProjectId] = useState<ProjectId | null>(() => {
    const initialSpaceId = defaultSpaceId ?? spaces[0]?.id ?? null;
    if (!defaultProjectId || !initialSpaceId) return null;
    return projects.some((p) => p.id === defaultProjectId && p.spaceId === initialSpaceId)
      ? defaultProjectId
      : null;
  });
  const [milestoneId, setMilestoneId] = useState<ProjectMilestoneId | null>(null);
  // `undefined` = no explicit pick yet (inherited context / quick syntax wins); `null` = Anytime.
  const [scheduledDateOverride, setScheduledDateOverride] = useState<string | null | undefined>(
    undefined,
  );
  const [priorityOverride, setPriorityOverride] = useState<TaskPriority | null>(null);
  const [dismissedTokenIds, setDismissedTokenIds] = useState<readonly string[]>([]);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const prevVisibleRef = useRef(visible);
  const submitInFlightRef = useRef(false);

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!visible || wasVisible) return;
    const nextSpaceId = defaultSpaceId ?? spaces[0]?.id ?? null;
    const matchingProject = defaultProjectId
      ? (projects.find((p) => p.id === defaultProjectId && p.spaceId === nextSpaceId) ?? null)
      : null;
    setSpaceId(nextSpaceId);
    setProjectId(matchingProject?.id ?? null);
    setMilestoneId(null);
    setTitle("");
    setDescription("");
    setScheduledDateOverride(undefined);
    setPriorityOverride(null);
    setDismissedTokenIds([]);
    setMoreExpanded(false);
    submitInFlightRef.current = false;
  }, [defaultProjectId, defaultSpaceId, projects, spaces, visible]);

  const todayIso = useTodayLocalIso();
  const tomorrowIso = computeTomorrowIsoDate(todayIso);
  const resolvedSpaceId = spaceId ?? spaces[0]?.id ?? null;
  const spaceProjects = useMemo(
    () =>
      resolvedSpaceId
        ? projects.filter((proj) => proj.spaceId === resolvedSpaceId)
        : projects,
    [projects, resolvedSpaceId],
  );
  const milestonesQuery = useInkadeProjectMilestones(projectId ?? undefined, {
    enabled: visible && Boolean(projectId),
  });
  const projectMilestones = useMemo<readonly ProjectMilestoneRecord[]>(
    () => (projectId ? (milestonesQuery.data ?? []) : []),
    [milestonesQuery.data, projectId],
  );

  useEffect(() => {
    if (!milestoneId) return;
    if (!projectId) {
      setMilestoneId(null);
      return;
    }
    if (!milestonesQuery.isPending && !projectMilestones.some((ms) => ms.id === milestoneId)) {
      setMilestoneId(null);
    }
  }, [milestoneId, milestonesQuery.isPending, projectId, projectMilestones]);

  const handleSelectSpace = (nextSpaceId: SpaceId): void => {
    if (nextSpaceId === resolvedSpaceId) return;
    setSpaceId(nextSpaceId);
    setProjectId(null);
    setMilestoneId(null);
  };

  const handleSelectProject = (nextProjectId: ProjectId | null): void => {
    setProjectId(nextProjectId);
    setMilestoneId(null);
  };

  const contextDefaults = useMemo<Partial<TaskCreateContextDefaults>>(
    () => ({
      ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
      projectId,
      scheduledDate: defaultScheduledDate ?? todayIso,
      ...(defaultScheduledStartMin !== null && defaultScheduledStartMin !== undefined
        ? {
            scheduledStartMin: defaultScheduledStartMin,
            durationMin: defaultDurationMin ?? 30,
          }
        : {}),
    }),
    [
      defaultDurationMin,
      defaultScheduledDate,
      defaultScheduledStartMin,
      projectId,
      resolvedSpaceId,
      todayIso,
    ],
  );

  // Explicit chip picks override text syntax; untouched chips let `resolveTaskCreateIntent`
  // apply the live quick-syntax tokens on top of the inherited context.
  const explicitOverrides = useMemo<Partial<TaskCreateContextDefaults>>(
    () => ({
      ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
      projectId,
      ...(scheduledDateOverride !== undefined
        ? { scheduledDate: scheduledDateOverride }
        : {}),
      ...(priorityOverride !== null ? { priority: priorityOverride } : {}),
    }),
    [priorityOverride, projectId, resolvedSpaceId, scheduledDateOverride],
  );

  const preview = useMemo(
    () =>
      buildTaskQuickSyntaxPreview({
        rawTitle: title,
        referenceDate: todayIso,
        contextDefaults,
        explicitOverrides,
        dismissedTokenIds,
      }),
    [contextDefaults, dismissedTokenIds, explicitOverrides, title, todayIso],
  );

  const dismissSyntaxChip = (tokenId: string): void => {
    setDismissedTokenIds((current) => appendDismissedTokenId(current, tokenId));
  };

  const handleSubmit = async (): Promise<void> => {
    const cleanTitle = preview.title.trim();
    if (!cleanTitle || !resolvedSpaceId || isSubmitting || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    try {
      const ok = await onCreate({
        title: cleanTitle,
        descriptionMarkdown: description.trim(),
        spaceId: resolvedSpaceId,
        projectId: preview.fields.projectId ?? null,
        milestoneId,
        priority: preview.fields.priority,
        scheduledDate: preview.fields.scheduledDate,
        scheduledSlot: preview.fields.scheduledSlot,
        scheduledStartMin: preview.fields.scheduledStartMin,
        durationMin: preview.fields.durationMin,
        dueDate: preview.fields.dueDate,
        dueTimeMin: preview.fields.dueTimeMin,
        timezone: resolveDeviceTimeZone(),
        recurrenceRule: preview.fields.recurrenceRule,
        tags: preview.fields.tags,
      });
      if (ok) {
        setTitle("");
        setDescription("");
        setMilestoneId(null);
        setScheduledDateOverride(undefined);
        setPriorityOverride(null);
        setDismissedTokenIds([]);
        setMoreExpanded(false);
        onClose();
      }
    } catch {
      // Creation failure is surfaced by the caller's toast handler.
    } finally {
      submitInFlightRef.current = false;
    }
  };

  const sectionLabelStyle = [styles.label, { color: theme.colors.mutedForeground }];

  // Empty composer advertises the syntax; parsed tokens replace it with dismissible chips.
  let titleAccessory: React.ReactNode = null;
  if (preview.chips.length > 0) {
    titleAccessory = (
      <TaskQuickSyntaxStrip
        chips={preview.chips}
        todayIso={todayIso}
        tomorrowIso={tomorrowIso}
        onDismiss={dismissSyntaxChip}
      />
    );
  } else if (title.trim().length === 0) {
    titleAccessory = (
      <Text
        testID="task-create-syntax-hint"
        maxFontSizeMultiplier={1.2}
        style={[styles.syntaxHint, { color: theme.colors.mutedForeground }]}
      >
        {t("tasks.quickSyntaxHint")}
      </Text>
    );
  }

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="task-create-sheet"
      title={t("mobile.tasks.createTitle")}
    >
      <View style={styles.form}>
        <TaskCreateTextInputs
          title={title}
          description={description}
          showDescription={moreExpanded || description.trim().length > 0}
          onToggleMoreOptions={() => setMoreExpanded(true)}
          titleAccessory={titleAccessory}
          onChangeTitle={setTitle}
          onChangeDescription={setDescription}
        />

        <TaskCreateSpaceAndProjectFields
          spaces={spaces}
          projects={spaceProjects}
          milestones={projectMilestones}
          resolvedSpaceId={resolvedSpaceId}
          projectId={projectId}
          milestoneId={milestoneId}
          sectionLabelStyle={sectionLabelStyle}
          onSelectSpace={handleSelectSpace}
          onSelectProject={handleSelectProject}
          onSelectMilestone={setMilestoneId}
        />

        <TaskCreateScheduleAndPriorityFields
          todayIso={todayIso}
          tomorrowIso={tomorrowIso}
          scheduledDate={preview.fields.scheduledDate}
          priority={preview.fields.priority}
          sectionLabelStyle={sectionLabelStyle}
          onSelectSchedule={setScheduledDateOverride}
          onSelectPriority={setPriorityOverride}
        />

        <MobileButton
          variant="primary"
          size="lg"
          minHeight={48}
          disabled={isSubmitting || preview.title.trim().length === 0 || !resolvedSpaceId}
          loading={isSubmitting}
          label={t("common.create")}
          onPress={() => void handleSubmit()}
        />
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: 14, paddingBottom: 20 },
  section: { gap: 6 },
  label: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  syntaxHint: { fontSize: 12, lineHeight: 16, paddingHorizontal: 2 },
  chipsRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  moreRow: { flexDirection: "row", alignItems: "center" },
});
