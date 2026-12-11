import {
  TASK_PRIORITIES,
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
  SpaceIcon,
} from "@inkade/ui";
import {
  CalendarIcon,
  FileTextIcon,
  FlagIcon,
  HashtagIcon,
  LayoutFreeformIcon,
  TextSquareIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { parseCaptureTags } from "../../features/capture/quick-capture-core.ts";
import { EntityPickerPopover } from "../../features/shell/EntityPickerPopover.tsx";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";
import {
  type ComposerSchedulePresetId,
  mergeTagText,
  resolveSchedulePreset,
} from "./quick-capture-presets.ts";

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

export function SpaceChip({ ingest, selectedSpaceId }: { readonly ingest: QuickCaptureIngest; readonly selectedSpaceId: SpaceId }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const selectedSpace = useMemo(
    () => ingest.activeSpaces.find((s) => s.id === selectedSpaceId) ?? null,
    [ingest.activeSpaces, selectedSpaceId],
  );
  if (ingest.activeSpaces.length === 0) return null;
  return (
    <EntityPickerPopover<SpaceId>
      align="start"
      onChange={(val) => ingest.form.setValue("spaceId", val, { shouldDirty: true })}
      options={ingest.activeSpaces.map((s) => ({
        value: s.id,
        label: s.name,
        icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" />,
      }))}
      side="top"
      trigger={
        <Button
          aria-label={t("dialogs.ingestTargetSpaceLabel")}
          data-testid="quick-capture-space-picker"
          size="xs"
          type="button"
          variant="outline"
        >
          {selectedSpace ? (
            <>
              <SpaceIcon color={selectedSpace.color} icon={selectedSpace.icon} size="xs" />
              <span className="max-w-28 truncate">{selectedSpace.name}</span>
            </>
          ) : (
            <span>{t("dialogs.ingestTargetSpaceLabel")}</span>
          )}
        </Button>
      }
      value={selectedSpaceId}
    />
  );
}

export function ScheduleChip({ ingest }: { readonly ingest: QuickCaptureIngest }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activePreset = useMemo<ComposerSchedulePresetId | null>(() => {
    if (!ingest.watchedScheduledDate) return null;
    const match = (Object.keys(SCHEDULE_PRESET_LABEL_KEYS) as ComposerSchedulePresetId[]).find((preset) => {
      const resolved = resolveSchedulePreset(preset);
      return resolved.scheduledDate === ingest.watchedScheduledDate && resolved.scheduledSlot === ingest.watchedScheduledSlot;
    });
    return match ?? null;
  }, [ingest.watchedScheduledDate, ingest.watchedScheduledSlot]);
  const label = activePreset
    ? t(SCHEDULE_PRESET_LABEL_KEYS[activePreset])
    : ingest.watchedScheduledDate || t("composer.scheduleChip");

  return (
    <EntityPickerPopover<ComposerSchedulePresetId>
      align="start"
      onChange={(preset) => {
        const resolved = resolveSchedulePreset(preset);
        ingest.form.setValue("scheduledDate", resolved.scheduledDate, { shouldDirty: true });
        ingest.form.setValue("scheduledSlot", resolved.scheduledSlot, { shouldDirty: true });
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

export function PriorityChip({ ingest }: { readonly ingest: QuickCaptureIngest }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const active = ingest.watchedPriority !== "none";
  return (
    <EntityPickerPopover<TaskPriority>
      align="start"
      onChange={(priority) => ingest.form.setValue("priority", priority, { shouldDirty: true })}
      options={TASK_PRIORITIES.map((priority) => ({
        value: priority,
        label: t(PRIORITY_LABEL_KEYS[priority]),
      }))}
      side="top"
      trigger={
        <Button aria-label={t("composer.priorityChip")} size="xs" type="button" variant={active ? "secondary" : "outline"}>
          <FlagIcon className="size-3" />
          <span className="max-w-28 truncate">
            {active ? t(PRIORITY_LABEL_KEYS[ingest.watchedPriority]) : t("composer.priorityChip")}
          </span>
        </Button>
      }
      value={ingest.watchedPriority}
    />
  );
}

export function DocKindChip({ ingest }: { readonly ingest: QuickCaptureIngest }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isOutline = ingest.watchedDocKind === "outline";
  return (
    <Button
      aria-label={t("composer.docKindChip")}
      onClick={() => ingest.form.setValue("docKind", isOutline ? "article" : "outline", { shouldDirty: true })}
      size="xs"
      type="button"
      variant={isOutline ? "secondary" : "outline"}
    >
      {isOutline ? <LayoutFreeformIcon className="size-3" /> : <TextSquareIcon className="size-3" />}
      <span>{isOutline ? t("common.kindOutline") : t("common.kindArticle")}</span>
    </Button>
  );
}

export function TemplateChip({ ingest }: { readonly ingest: QuickCaptureIngest }): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (ingest.composerTemplates.length === 0) {
    return (
      <ComposerChip icon={<FileTextIcon />} label={t("composer.templateChip")} />
    );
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
        {ingest.composerTemplates.map((template) => (
          <MenuItem
            data-testid={`composer-template-${template.id}`}
            key={template.id}
            onClick={() => ingest.applyTemplate(template.id)}
          >
            <FileTextIcon />
            <span className="min-w-0 flex-1 truncate">{template.name}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function TagsPickerChip({ ingest, tagOptions }: { readonly ingest: QuickCaptureIngest; readonly tagOptions: readonly string[] }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectedTags = useMemo(() => parseCaptureTags(ingest.watchedTagsText), [ingest.watchedTagsText]);
  return (
    <EntityPickerPopover<string>
      align="start"
      multiple
      onChange={(values) => ingest.form.setValue("tagsText", values.join(", "), { shouldDirty: true })}
      onCreateOption={(query) => {
        ingest.form.setValue("tagsText", mergeTagText(ingest.watchedTagsText, query), { shouldDirty: true });
      }}
      options={tagOptions.map((tag) => ({ value: tag, label: tag }))}
      side="top"
      trigger={
        <Button aria-label={t("composer.tagPickerChip")} size="xs" type="button" variant={selectedTags.length > 0 ? "secondary" : "outline"}>
          <HashtagIcon className="size-3" />
          <span className="max-w-28 truncate">
            {selectedTags.length > 0 ? t("composer.tagPickerChip") + ` · ${selectedTags.length}` : t("composer.tagPickerChip")}
          </span>
        </Button>
      }
      values={selectedTags}
    />
  );
}
