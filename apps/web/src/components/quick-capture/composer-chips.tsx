import {
  DOCUMENT_KINDS,
  TASK_PRIORITIES,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  StatusDot,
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
import { useWatch } from "react-hook-form";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
} from "../../features/shared/task-presenters.ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { ProjectPicker } from "../../features/shell/pickers/ProjectPicker.tsx";
import { SchedulePresetPicker } from "../../features/shell/pickers/SchedulePresetPicker.tsx";
import {
  resolveSharedSchedulePreset,
  SHARED_SCHEDULE_PRESET_META,
  type SharedSchedulePresetId,
} from "../../features/shell/pickers/schedule-presets-shared.ts";
import { SpacePicker } from "../../features/shell/pickers/SpacePicker.tsx";
import { TaskPriorityPicker } from "../../features/shell/pickers/TaskPriorityPicker.tsx";
import { useQuickCaptureActions, useQuickCaptureDraft } from "./quick-capture-context.tsx";
import {
  NOTE_CAPTURE_DESTINATIONS,
  type QuickCaptureDestination,
} from "./quick-capture-types.ts";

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

  return (
    <ProjectPicker
      align="start"
      ariaLabel={t("entities.project")}
      onChange={(nextProjectId) => {
        let projectIdValue = "";
        if (nextProjectId) projectIdValue = nextProjectId;
        draft.form.setValue("projectId", projectIdValue, { shouldDirty: true });
      }}
      onSpaceChange={(nextSpaceId) => {
        draft.form.setValue("spaceId", nextSpaceId, { shouldDirty: true });
      }}
      placeholder={t("entities.project")}
      projects={draft.activeProjects}
      searchMode="auto"
      side="top"
      spaceId={draft.spaceId}
      testId="quick-capture-project-picker"
      value={selectedProject?.id ?? null}
    />
  );
}

export function ScheduleChip(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const unscheduled = useWatch({ control: draft.form.control, name: "unscheduled" });
  const referenceDate = getTodayDailyDate();
  const activePreset = useMemo<SharedSchedulePresetId | null>(() => {
    if (!draft.scheduledDate) return unscheduled ? "anytime" : null;
    const match = SHARED_SCHEDULE_PRESET_META.find((item) => {
      const resolved = resolveSharedSchedulePreset(item.id, referenceDate);
      let nextDate = "";
      if (resolved.scheduledDate) nextDate = resolved.scheduledDate;
      let nextSlot = "";
      if (resolved.scheduledSlot) nextSlot = resolved.scheduledSlot;
      return nextDate === draft.scheduledDate && nextSlot === draft.scheduledSlot;
    });
    return match ? match.id : null;
  }, [draft.scheduledDate, draft.scheduledSlot, referenceDate, unscheduled]);
  const activeMeta = activePreset
    ? SHARED_SCHEDULE_PRESET_META.find((item) => item.id === activePreset)
    : undefined;
  const label = activeMeta
    ? t(activeMeta.labelKey)
    : draft.scheduledDate || t("composer.scheduleChip");

  return (
    <SchedulePresetPicker
      align="start"
      ariaLabel={t("composer.scheduleChip")}
      onSelect={(_preset, resolved) => {
        let nextDate = "";
        if (resolved.scheduledDate) nextDate = resolved.scheduledDate;
        let nextSlot: "" | NonNullable<typeof resolved.scheduledSlot> = "";
        if (resolved.scheduledSlot) nextSlot = resolved.scheduledSlot;
        draft.form.setValue("scheduledDate", nextDate, { shouldDirty: true });
        draft.form.setValue("scheduledSlot", nextSlot, { shouldDirty: true });
        draft.form.setValue("unscheduled", !nextDate, { shouldDirty: true });
      }}
      referenceDate={referenceDate}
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
  const priorityStyle = active ? getTaskPriorityStyle(draft.priority) : null;
  return (
    <TaskPriorityPicker
      align="start"
      ariaLabel={t("composer.priorityChip")}
      mode="popover"
      onChange={(priority) => draft.form.setValue("priority", priority, { shouldDirty: true })}
      searchMode="never"
      side="top"
      trigger={
        <Button aria-label={t("composer.priorityChip")} size="xs" type="button" variant={active ? "secondary" : "outline"}>
          {priorityStyle ? (
            <StatusDot className={priorityStyle.dotClass} size="xs" />
          ) : (
            <FlagIcon className="size-3" />
          )}
          <span className="max-w-28 truncate">
            {active ? t(getTaskPriorityLabelKey(draft.priority, false)) : t("composer.priorityChip")}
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
