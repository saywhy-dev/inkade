import {
  todayLocalDateString,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { MobileActionButton } from "../../components/MobileShellPrimitives.tsx";
import { MobileBottomSheet, MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { computeTomorrowIsoDate, resolveTaskPriorityLabelKey } from "./task-helpers.ts";

export interface TaskCreateSheetProps {
  readonly visible: boolean;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly defaultSpaceId?: SpaceId | null | undefined;
  readonly defaultProjectId?: ProjectId | null | undefined;
  readonly isSubmitting: boolean;
  readonly onClose: () => void;
  readonly onCreate: (input: {
    readonly title: string;
    readonly descriptionMarkdown: string;
    readonly spaceId: SpaceId;
    readonly projectId: ProjectId | null;
    readonly scheduledDate: string | null;
    readonly priority: TaskPriority;
  }) => Promise<boolean>;
}

const CREATE_PRIORITY_CHOICES: readonly TaskPriority[] = ["none", "p1", "p2", "p3", "p4"];

function TaskCreateSpaceAndProjectFields({
  spaces,
  projects,
  resolvedSpaceId,
  projectId,
  sectionLabelStyle,
  onSelectSpace,
  onSelectProject,
}: {
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly resolvedSpaceId: SpaceId | null;
  readonly projectId: ProjectId | null;
  readonly sectionLabelStyle: StyleProp<TextStyle>;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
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
                label={t("tasks.noProjectOption")}
                selected={projectId === null}
                onPress={() => onSelectProject(null)}
              />
              {projects.map((proj) => (
                <MobileChip
                  key={proj.id}
                  label={`${proj.keyPrefix} · ${proj.name}`}
                  selected={projectId === proj.id}
                  onPress={() => onSelectProject(proj.id)}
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
                tone={prio === "p1" ? "destructive" : "default"}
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
  placeholderColor,
  cursorColor,
  inputStyle,
  onChangeTitle,
  onChangeDescription,
}: {
  readonly title: string;
  readonly description: string;
  readonly placeholderColor: string;
  readonly cursorColor: string;
  readonly inputStyle: StyleProp<TextStyle>;
  readonly onChangeTitle: (value: string) => void;
  readonly onChangeDescription: (value: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <TextInput
        testID="task-create-title-input"
        value={title}
        onChangeText={onChangeTitle}
        placeholder={t("mobile.tasks.titlePlaceholder")}
        placeholderTextColor={placeholderColor}
        cursorColor={cursorColor}
        returnKeyType="next"
        style={inputStyle}
      />

      <TextInput
        testID="task-create-description-input"
        value={description}
        onChangeText={onChangeDescription}
        placeholder={t("mobile.tasks.descriptionPlaceholder")}
        placeholderTextColor={placeholderColor}
        cursorColor={cursorColor}
        multiline
        style={[inputStyle, styles.notesInput]}
      />
    </>
  );
}

export function TaskCreateSheet({
  visible,
  spaces,
  projects,
  defaultSpaceId,
  defaultProjectId,
  isSubmitting,
  onClose,
  onCreate,
}: TaskCreateSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [spaceId, setSpaceId] = useState<SpaceId | null>(defaultSpaceId ?? spaces[0]?.id ?? null);
  const [projectId, setProjectId] = useState<ProjectId | null>(defaultProjectId ?? null);
  const [scheduledDate, setScheduledDate] = useState<string | null>(todayLocalDateString());
  const [priority, setPriority] = useState<TaskPriority>("none");

  useEffect(() => {
    if (!visible) return;
    setSpaceId(defaultSpaceId ?? spaces[0]?.id ?? null);
    setProjectId(defaultProjectId ?? null);
  }, [defaultProjectId, defaultSpaceId, spaces, visible]);

  const todayIso = todayLocalDateString();
  const tomorrowIso = computeTomorrowIsoDate(todayIso);
  const resolvedSpaceId = spaceId ?? spaces[0]?.id ?? null;

  const handleSubmit = async (): Promise<void> => {
    const cleanTitle = title.trim();
    if (!cleanTitle || !resolvedSpaceId || isSubmitting) return;
    try {
      const ok = await onCreate({
        title: cleanTitle,
        descriptionMarkdown: description.trim(),
        spaceId: resolvedSpaceId,
        projectId,
        scheduledDate,
        priority,
      });
      if (ok) {
        setTitle("");
        setDescription("");
        setPriority("none");
        onClose();
      }
    } catch {
      // Creation failure is surfaced by the caller's toast handler.
    }
  };

  const inputStyle = [
    styles.input,
    {
      color: theme.colors.foreground,
      backgroundColor: theme.colors.subtleSurface,
      borderColor: theme.colors.surfaceRim,
      borderRadius: theme.radii.control,
    },
  ];
  const sectionLabelStyle = [styles.label, { color: theme.colors.mutedForeground }];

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
          placeholderColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          inputStyle={inputStyle}
          onChangeTitle={setTitle}
          onChangeDescription={setDescription}
        />

        <TaskCreateSpaceAndProjectFields
          spaces={spaces}
          projects={projects}
          resolvedSpaceId={resolvedSpaceId}
          projectId={projectId}
          sectionLabelStyle={sectionLabelStyle}
          onSelectSpace={setSpaceId}
          onSelectProject={setProjectId}
        />

        <TaskCreateScheduleAndPriorityFields
          todayIso={todayIso}
          tomorrowIso={tomorrowIso}
          scheduledDate={scheduledDate}
          priority={priority}
          sectionLabelStyle={sectionLabelStyle}
          onSelectSchedule={setScheduledDate}
          onSelectPriority={setPriority}
        />

        <MobileActionButton
          variant="primary"
          minHeight={48}
          disabled={isSubmitting || title.trim().length === 0 || !resolvedSpaceId}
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
  input: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15.5,
    lineHeight: 20,
  },
  notesInput: { minHeight: 78, textAlignVertical: "top" },
  section: { gap: 6 },
  label: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  chipsRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
});
