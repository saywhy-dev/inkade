import type { TaskCreateContextDefaults, TaskScheduleSlot } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Input,
  isInsideInkadeOverlay,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Textarea,
} from "@inkade/ui";
import { CalendarIcon, FilePlusIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { shiftDailyDate } from "../../shell/dates.ts";
import { formatTaskComposerTimeRange } from "./task-composer-intent.ts";
import {
  TASK_COMPOSER_CONTROL_SIZES,
  useTaskComposerState,
  type TaskComposerSize,
  type TaskComposerSubmitPayload,
} from "./useTaskComposerState.ts";
import { TaskComposerTokenChips } from "./TaskComposerTokenChips.tsx";

export type TaskComposerVariant = "inline" | "modal" | "popover";

export interface TaskComposerProps {
  readonly variant: TaskComposerVariant;
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly size?: TaskComposerSize | undefined;
  readonly placeholder?: string | undefined;
  readonly submitLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly notesPlaceholder?: string | undefined;
  readonly lockedTimeLabel?: string | undefined;
  /** Agenda slot / Document popover lock, rendered as `14:00 – 15:30 · 1h 30m`. */
  readonly lockedTime?: { readonly startMin: number; readonly durationMin: number | null } | undefined;
  readonly contextChips?: React.ReactNode;
  readonly attachmentsSlot?: React.ReactNode;
  readonly notesSlot?: React.ReactNode;
  readonly children?: React.ReactNode;
  readonly autoFocus?: boolean | undefined;
  readonly isPending?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly showCancel?: boolean | undefined;
  readonly showNotesToggle?: boolean | undefined;
  readonly showDatePill?: boolean | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  readonly inputTestId?: string | undefined;
  readonly formTestId?: string | undefined;
  readonly submitTestId?: string | undefined;
  readonly className?: string | undefined;
  readonly onSubmit: (payload: TaskComposerSubmitPayload) => void | Promise<void>;
  readonly onCancel?: (() => void) | undefined;
  readonly onEmptyOutsideBlur?: (() => void) | undefined;
}

const SCHEDULE_PRESET_KEYS = {
  today: "tasks.whenToday",
  tonight: "tasks.whenTonight",
  tomorrow: "tasks.whenTomorrow",
  anytime: "tasks.whenAnytime",
} as const;

type SchedulePresetId = keyof typeof SCHEDULE_PRESET_KEYS;

function resolveSchedulePreset(
  preset: SchedulePresetId,
  referenceDate: string,
): { readonly scheduledDate: string | null; readonly scheduledSlot: TaskScheduleSlot | null } {
  if (preset === "anytime") return { scheduledDate: null, scheduledSlot: null };
  if (preset === "tonight") return { scheduledDate: referenceDate, scheduledSlot: "evening" };
  if (preset === "tomorrow") {
    return { scheduledDate: shiftDailyDate(referenceDate, 1), scheduledSlot: null };
  }
  return { scheduledDate: referenceDate, scheduledSlot: null };
}

function TaskComposerSchedulePill({
  referenceDate,
  value,
  size,
  onSelect,
}: {
  readonly referenceDate: string;
  readonly value: string | null;
  readonly size: TaskComposerSize;
  readonly onSelect: (patch: Partial<TaskCreateContextDefaults>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const label =
    value === null ? t("tasks.whenAnytime") : value === referenceDate ? t("tasks.whenToday") : value;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("taskComposer.schedulePillAria")}
            className="shrink-0"
            size={TASK_COMPOSER_CONTROL_SIZES[size].button}
            type="button"
            variant="outline"
          >
            <CalendarIcon className="size-3.5" />
            <span className="max-w-28 truncate font-mono tabular-nums">{label}</span>
          </Button>
        }
      />
      <MenuPopup align="start" side="top">
        {(Object.keys(SCHEDULE_PRESET_KEYS) as SchedulePresetId[]).map((preset) => (
          <MenuItem key={preset} onClick={() => onSelect(resolveSchedulePreset(preset, referenceDate))}>
            <CalendarIcon />
            <span className="min-w-0 flex-1 truncate">{t(SCHEDULE_PRESET_KEYS[preset])}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function LockedTimePill({ label }: { readonly label: string }): React.ReactElement {
  return (
    <Badge className="w-fit font-mono tabular-nums" size="default" variant="info">
      {label}
    </Badge>
  );
}

/**
 * One shared task composer grammar across three form factors:
 *
 * - `inline` — single-row composer for Tasks lists, Board columns, Daily, Projects, Agenda rail.
 * - `popover` — anchored form for Agenda grid selections and Document task popovers.
 * - `modal` — full content area for Quick Capture task mode (notes + attachments slots).
 *
 * Every control derives from one size tier (`TASK_COMPOSER_CONTROL_SIZES`) so an input and its
 * buttons can never drift apart by 4px, and every variant shares the same keyboard contract and
 * dismissible NLP chip strip.
 */
export function TaskComposer(props: TaskComposerProps): React.ReactElement {
  const {
    variant,
    referenceDate,
    contextDefaults,
    size = "sm",
    placeholder,
    submitLabel,
    cancelLabel,
    notesPlaceholder,
    lockedTimeLabel,
    lockedTime,
    contextChips,
    attachmentsSlot,
    notesSlot,
    children,
    autoFocus = false,
    isPending = false,
    disabled = false,
    showCancel = variant !== "inline",
    showNotesToggle = variant !== "popover",
    showDatePill = variant !== "modal",
    inputRef,
    inputTestId,
    formTestId,
    submitTestId,
    className,
    onSubmit,
    onCancel,
    onEmptyOutsideBlur,
  } = props;
  const { t } = useInkadeTranslation();
  const controls = TASK_COMPOSER_CONTROL_SIZES[size];
  const composer = useTaskComposerState({
    referenceDate,
    ...(contextDefaults !== undefined ? { contextDefaults } : {}),
    isPending,
    disabled,
    onSubmit,
    ...(onCancel ? { onCancel } : {}),
    ...(inputRef ? { inputRef } : {}),
  });
  const resolvedPlaceholder = placeholder ?? t("tasks.quickAddPlaceholderCompact");
  const resolvedSubmitLabel = submitLabel ?? t("tasks.quickAddSubmit");
  const resolvedCancelLabel = cancelLabel ?? t("common.cancel");
  const showSchedulePill = showDatePill && contextDefaults?.scheduledDate !== undefined;
  const resolvedLockedTimeLabel =
    lockedTimeLabel ??
    (lockedTime ? formatTaskComposerTimeRange(lockedTime.startMin, lockedTime.durationMin, t) : undefined);
  const showContextRow = showSchedulePill || Boolean(contextChips) || showNotesToggle;

  const titleField = (
    <Input
      aria-label={resolvedPlaceholder}
      autoFocus={autoFocus}
      className="min-w-0 flex-1"
      data-testid={inputTestId}
      disabled={disabled}
      onChange={(event) => composer.setRawText(event.target.value)}
      onKeyDown={composer.handleTitleKeyDown}
      placeholder={resolvedPlaceholder}
      ref={composer.inputRef}
      size={controls.input}
      startAddon={<PlusIcon />}
      title={t("tasks.quickSyntaxHint")}
      value={composer.rawText}
    />
  );

  const cancelButton =
    showCancel && onCancel ? (
      <Button
        onClick={() => {
          if (composer.notesOpen) {
            composer.cancel();
            return;
          }
          onCancel();
        }}
        size={controls.button}
        type="button"
        variant="ghost"
      >
        {resolvedCancelLabel}
      </Button>
    ) : null;

  const submitButton = (
    <Button
      data-testid={submitTestId}
      disabled={!composer.canSubmit}
      loading={isPending || composer.isSubmitting}
      size={controls.button}
      type="submit"
      variant={variant === "inline" ? "default" : "secondary"}
    >
      <PlusIcon className="size-3.5" />
      <span>{resolvedSubmitLabel}</span>
    </Button>
  );

  const actions = (
    <div className={cn("flex shrink-0 items-center gap-1.5", variant !== "inline" && "justify-end")}>
      {cancelButton}
      {submitButton}
    </div>
  );

  const notesToggle = showNotesToggle ? (
    <Button
      aria-expanded={composer.notesOpen}
      aria-label={t("tasks.quickAddNoteToggle")}
      className="shrink-0"
      onClick={composer.toggleNotes}
      size={controls.iconButton}
      title={t("tasks.quickAddNoteToggle")}
      type="button"
      variant={composer.notesOpen ? "secondary" : "outline"}
    >
      <FilePlusIcon className="size-3.5" />
    </Button>
  ) : null;

  const notesField = notesSlot ?? (
    <Textarea
      aria-label={notesPlaceholder ?? t("tasks.quickAddNotePlaceholder")}
      className={cn("resize-none text-xs", variant === "inline" ? "min-h-12" : "min-h-16")}
      onChange={(event) => composer.setDescription(event.target.value)}
      onKeyDown={composer.handleDescriptionKeyDown}
      placeholder={notesPlaceholder ?? t("tasks.quickAddNotePlaceholder")}
      rows={variant === "inline" ? 2 : 3}
      size="sm"
      value={composer.description}
    />
  );

  const tokenChips = (
    <TaskComposerTokenChips
      dismissedTokenIds={composer.dismissedTokenIds}
      onDismiss={composer.dismissToken}
      onRestore={composer.restoreToken}
      tokens={composer.intent.tokens}
    />
  );

  const contextControls = (
    <>
      {showSchedulePill ? (
        <TaskComposerSchedulePill
          onSelect={(patch) => composer.patchOverrides(patch)}
          referenceDate={referenceDate}
          size={size}
          value={composer.intent.fields.scheduledDate}
        />
      ) : null}
      {contextChips}
      {notesToggle}
    </>
  );

  if (variant === "inline") {
    return (
      <form
        className={cn("flex min-w-0 flex-col gap-1.5", className)}
        data-testid={formTestId}
        noValidate
        onBlur={(event) => {
          if (!onEmptyOutsideBlur || composer.rawText.trim()) return;
          const next = event.relatedTarget;
          if (
            next instanceof Node &&
            !event.currentTarget.contains(next) &&
            !isInsideInkadeOverlay(next)
          ) {
            onEmptyOutsideBlur();
          }
        }}
        onSubmit={composer.handleSubmit}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {titleField}
          {resolvedLockedTimeLabel ? <LockedTimePill label={resolvedLockedTimeLabel} /> : null}
          {contextControls}
          {actions}
        </div>
        {tokenChips}
        {composer.notesOpen ? notesField : null}
      </form>
    );
  }

  return (
    <form
      className={cn("flex flex-col", variant === "popover" ? "gap-2" : "gap-2.5", className)}
      data-testid={formTestId}
      noValidate
      onSubmit={composer.handleSubmit}
    >
      <div className="flex flex-col gap-1.5">
        {titleField}
        {tokenChips}
      </div>
      {resolvedLockedTimeLabel ? <LockedTimePill label={resolvedLockedTimeLabel} /> : null}
      {showContextRow ? <div className="flex flex-wrap items-center gap-1.5">{contextControls}</div> : null}
      {composer.notesOpen ? notesField : null}
      {children}
      {attachmentsSlot}
      {actions}
    </form>
  );
}
