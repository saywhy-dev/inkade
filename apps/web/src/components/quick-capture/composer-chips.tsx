import {
  DOCUMENT_KINDS,
  TASK_PRIORITIES,
  type ProjectId,
  type SpaceId,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import {
  CalendarIcon,
  CheckIcon,
  FileTextIcon,
  FlagIcon,
  FolderKanbanIcon,
  InboxIcon,
  LayoutFreeformIcon,
  TextSquareIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { EntityPickerPopover } from "../../features/shell/EntityPickerPopover.tsx";
import { SpacePicker } from "../../features/shell/pickers/SpacePicker.tsx";
import { useQuickCaptureActions, useQuickCaptureDraft } from "./quick-capture-context.tsx";
import {
  type ComposerSchedulePresetId,
  NOTE_CAPTURE_DESTINATIONS,
  type QuickCaptureDestination,
  resolveSchedulePreset,
} from "./quick-capture-types.ts";

const SCHEDULE_PRESET_LABEL_KEYS = {
  today: "tasks.whenToday",
  tonight: "tasks.whenTonight",
  tomorrow: "tasks.whenTomorrow",
  this_week: "composer.whenThisWeek",
  anytime: "tasks.whenAnytime",
} as const;

const PRIORITY_LABEL_KEYS = {
  p1: "tasks.priorityP1",
  p2: "tasks.priorityP2",
  p3: "tasks.priorityP3",
  p4: "tasks.priorityP4",
  none: "common.none",
} as const;

export function ComposerChip({
  icon,
  label,
  active = false,
  ariaPressed,
  onClick,
  title,
  testId,
}: {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly active?: boolean | undefined;
  readonly ariaPressed?: boolean | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly title?: string | undefined;
  readonly testId?: string | undefined;
}): React.ReactElement {
  return (
    <Button
      aria-pressed={ariaPressed}
      data-testid={testId}
      onClick={onClick}
      size="xs"
      title={title}
      type="button"
      variant={active ? "secondary" : "ghost"}
    >
      <span className="[&_svg]:size-3">{icon}</span>
      <span className="max-w-32 truncate">{label}</span>
    </Button>
  );
}

export function DestinationChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const isToday = draft.targetDailyDate === getTodayDailyDate();
  const dailyLabel = isToday ? t("composer.destDaily") : draft.targetDailyDate;
  const labelByDest: Record<QuickCaptureDestination, string> = {
    inbox: t("composer.destInbox"),
    space: t("composer.destSpace"),
    daily: dailyLabel,
  };
  const iconByDest: Record<QuickCaptureDestination, React.ReactElement> = {
    inbox: <InboxIcon className="size-3" />,
    space: <FolderKanbanIcon className="size-3" />,
    daily: <CalendarIcon className="size-3" />,
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("composer.destinationChipAria")}
            data-testid="quick-capture-destination-picker"
            size="xs"
            type="button"
            variant="outline"
          >
            {iconByDest[draft.destination]}
            <span className="max-w-28 truncate">{labelByDest[draft.destination]}</span>
          </Button>
        }
      />
      <MenuPopup align="start" side="top">
        {NOTE_CAPTURE_DESTINATIONS.map((dest) => (
          <MenuItem
            data-destination={dest}
            data-testid={`quick-capture-dest-${dest}`}
            key={dest}
            onClick={() => actions.selectDestination(dest)}
          >
            {iconByDest[dest]}
            <span className="flex-1">{labelByDest[dest]}</span>
            {draft.destination === dest ? <CheckIcon className="size-3.5 text-primary" /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function SpaceChip({ selectedSpaceId }: { readonly selectedSpaceId: SpaceId }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  if (draft.activeSpaces.length === 0) return null;
  return (
    <SpacePicker
      align="start"
      ariaLabel={t("dialogs.ingestTargetSpaceLabel")}
      onChange={(val) => {
        draft.form.setValue("spaceId", val, { shouldDirty: true });
        const selectedProject = draft.activeProjects.find((p) => p.id === draft.projectId);
        if (selectedProject && selectedProject.spaceId !== val) {
          draft.form.setValue("projectId", "", { shouldDirty: true });
        }
      }}
      side="top"
      spaces={draft.activeSpaces}
      testId="quick-capture-space-picker"
      value={selectedSpaceId}
    />
  );
}

export function ProjectChip(): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  if (draft.activeProjects.length === 0) return null;
  const selectedProject = draft.activeProjects.find((p) => p.id === draft.projectId) ?? null;
  const spaceProjects = draft.activeProjects.filter((p) => p.spaceId === draft.spaceId);

  return (
    <EntityPickerPopover<ProjectId>
      align="start"
      onChange={(val) => {
        const nextProjectId = val === draft.projectId ? "" : val;
        draft.form.setValue("projectId", nextProjectId, { shouldDirty: true });
        const nextProject = draft.activeProjects.find((p) => p.id === nextProjectId);
        if (nextProject) {
          draft.form.setValue("spaceId", nextProject.spaceId, { shouldDirty: true });
        }
      }}
      options={spaceProjects.map((project) => ({
        value: project.id,
        label: project.name,
        description: project.keyPrefix,
        icon: <FolderKanbanIcon className="size-3.5 text-muted-foreground" />,
      }))}
      side="top"
      trigger={
        <Button
          aria-label={t("entities.project")}
          data-testid="quick-capture-project-picker"
          size="xs"
          type="button"
          variant={selectedProject ? "secondary" : "outline"}
        >
          <FolderKanbanIcon className="size-3" />
          <span className="max-w-28 truncate">
            {selectedProject ? selectedProject.name : t("entities.project")}
          </span>
        </Button>
      }
      value={selectedProject?.id ?? null}
    />
  );
}

export function ScheduleChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const activePreset = useMemo<ComposerSchedulePresetId | null>(() => {
    if (!draft.scheduledDate) return null;
    const match = (Object.keys(SCHEDULE_PRESET_LABEL_KEYS) as ComposerSchedulePresetId[]).find((preset) => {
      const resolved = resolveSchedulePreset(preset);
      return resolved.scheduledDate === draft.scheduledDate && resolved.scheduledSlot === draft.scheduledSlot;
    });
    return match ?? null;
  }, [draft.scheduledDate, draft.scheduledSlot]);
  const label = activePreset
    ? t(SCHEDULE_PRESET_LABEL_KEYS[activePreset])
    : draft.scheduledDate || t("composer.scheduleChip");

  return (
    <EntityPickerPopover<ComposerSchedulePresetId>
      align="start"
      onChange={(preset) => {
        const resolved = resolveSchedulePreset(preset);
        draft.form.setValue("scheduledDate", resolved.scheduledDate, { shouldDirty: true });
        draft.form.setValue("scheduledSlot", resolved.scheduledSlot, { shouldDirty: true });
      }}
      options={(Object.keys(SCHEDULE_PRESET_LABEL_KEYS) as ComposerSchedulePresetId[]).map((preset) => ({
        value: preset,
        label: t(SCHEDULE_PRESET_LABEL_KEYS[preset]),
        description: resolveSchedulePreset(preset).scheduledDate || undefined,
      }))}
      side="top"
      trigger={
        <Button aria-label={t("composer.scheduleChip")} size="xs" type="button" variant={activePreset ? "secondary" : "outline"}>
          <CalendarIcon className="size-3" />
          <span className="max-w-28 truncate">{label}</span>
        </Button>
      }
      value={activePreset}
    />
  );
}

export function PriorityChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const active = draft.priority !== TASK_PRIORITIES.byKey.None;
  return (
    <EntityPickerPopover<TaskPriority>
      align="start"
      onChange={(priority) => draft.form.setValue("priority", priority, { shouldDirty: true })}
      options={TASK_PRIORITIES.values.map((priority) => ({
        value: priority,
        label: t(PRIORITY_LABEL_KEYS[priority]),
      }))}
      side="top"
      trigger={
        <Button aria-label={t("composer.priorityChip")} size="xs" type="button" variant={active ? "secondary" : "outline"}>
          <FlagIcon className="size-3" />
          <span className="max-w-28 truncate">
            {active ? t(PRIORITY_LABEL_KEYS[draft.priority]) : t("composer.priorityChip")}
          </span>
        </Button>
      }
      value={draft.priority}
    />
  );
}

export function DocKindChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const isOutline = draft.docKind === DOCUMENT_KINDS.byKey.Outline;
  return (
    <Button
      aria-label={t("composer.docKindChip")}
      onClick={() => draft.form.setValue("docKind", isOutline ? "article" : "outline", { shouldDirty: true })}
      size="xs"
      type="button"
      variant={isOutline ? "secondary" : "outline"}
    >
      {isOutline ? <LayoutFreeformIcon className="size-3" /> : <TextSquareIcon className="size-3" />}
      <span>{isOutline ? t("common.kindOutline") : t("common.kindArticle")}</span>
    </Button>
  );
}

export function TemplateChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  if (draft.composerTemplates.length === 0) {
    return <ComposerChip icon={<FileTextIcon />} label={t("composer.templateChip")} />;
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button aria-label={t("composer.templateChip")} size="xs" type="button" variant="outline">
            <FileTextIcon className="size-3" />
            <span className="max-w-28 truncate">{t("composer.templateChip")}</span>
          </Button>
        }
      />
      <MenuPopup align="start" side="top">
        {draft.composerTemplates.map((template) => (
          <MenuItem
            data-testid={`composer-template-${template.id}`}
            key={template.id}
            onClick={() => actions.applyTemplate(template.id)}
          >
            <FileTextIcon />
            <span className="min-w-0 flex-1 truncate">{template.name}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
