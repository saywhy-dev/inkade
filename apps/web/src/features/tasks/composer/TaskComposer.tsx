import { TASKS_QUICK_ADD_PRESETS, type TaskCreateContextDefaults } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Input,
  isInsideInkadeOverlay,
} from "@inkade/ui";
import { ArrowUpRightIcon, CalendarIcon, FilePlusIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { SchedulePresetPicker } from "../../shell/pickers/SchedulePresetPicker.tsx";
import {
  resolveSharedSchedulePreset,
  type SharedSchedulePresetId,
} from "../../shell/pickers/schedule-presets-shared.ts";
import { formatTaskComposerTimeRange } from "./task-composer-intent.ts";
import {
  TASK_COMPOSER_CONTROL_SIZES,
  useTaskComposerState,
  type TaskComposerExpandPayload,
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
  readonly showExpandButton?: boolean | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  readonly inputTestId?: string | undefined;
  readonly formTestId?: string | undefined;
  readonly submitTestId?: string | undefined;
  readonly expandTestId?: string | undefined;
  readonly className?: string | undefined;
  readonly onSubmit: (payload: TaskComposerSubmitPayload) => void | Promise<void>;
  readonly onExpandToQuickCapture?: ((payload: TaskComposerExpandPayload) => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly onEmptyOutsideBlur?: (() => void) | undefined;
}

const TASK_COMPOSER_PRESET_IDS: readonly SharedSchedulePresetId[] = [
  TASKS_QUICK_ADD_PRESETS.byKey.Today,
  TASKS_QUICK_ADD_PRESETS.byKey.Tonight,
  TASKS_QUICK_ADD_PRESETS.byKey.Tomorrow,
  TASKS_QUICK_ADD_PRESETS.byKey.Anytime,
];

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
  const activePreset: SharedSchedulePresetId | null =
    value === null
      ? "anytime"
      : TASK_COMPOSER_PRESET_IDS.find(
          (id) => id !== "tonight" && resolveSharedSchedulePreset(id, referenceDate).scheduledDate === value,
        ) ?? null;
  return (
    <SchedulePresetPicker
      align="start"
      ariaLabel={t("taskComposer.schedulePillAria")}
      onSelect={(_preset, resolved) =>
        onSelect({ scheduledDate: resolved.scheduledDate, scheduledSlot: resolved.scheduledSlot })
      }
      presetIds={TASK_COMPOSER_PRESET_IDS}
      referenceDate={referenceDate}
      side="top"
      trigger={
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
      value={activePreset}
    />
  );
}

function LockedTimePill({ label }: { readonly label: string }): React.ReactElement {
  return (
    <Badge className="w-fit font-mono tabular-nums" size="default" variant="info">
      {label}
    </Badge>
  );
}

function TaskComposerNotesField({
  variant,
  placeholder,
  disabled,
  composer,
}: {
  readonly variant: TaskComposerVariant;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly composer: ReturnType<typeof useTaskComposerState>;
}): React.ReactElement {
  return (
    <div className="border-t border-border/40 pt-2">
      <RichMarkdownComposer
        ariaLabel={placeholder}
        autoFocus
        maxHeightClassName={variant === "inline" ? "max-h-36" : "max-h-48"}
        minRows={2}
        onCancel={composer.handleNotesCancel}
        onChange={composer.setDescription}
        onSubmit={({ markdown }) => composer.handleSubmit(undefined, markdown)}
        placeholder={placeholder}
        preset="composer"
        readOnly={disabled}
        ref={composer.notesComposerRef}
        surfaceClassName="text-[12.5px] leading-[1.55]"
        testId="task-composer-notes"
        value={composer.description}
        variant="borderless"
      />
    </div>
  );
}

function TaskComposerTitleField({
  inputSize,
  placeholder,
  titleHint,
  autoFocus,
  disabled,
  showFocusUnderline,
  prominent,
  inputTestId,
  value,
  inputRef,
  onChange,
  onKeyDown,
}: {
  readonly inputSize: TaskComposerSize;
  readonly placeholder: string;
  readonly titleHint: string;
  readonly autoFocus: boolean;
  readonly disabled: boolean;
  readonly showFocusUnderline: boolean;
  readonly prominent: boolean;
  readonly inputTestId?: string | undefined;
  readonly value: string;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}): React.ReactElement {
  let titleHeightClass = "h-8 text-sm";
  if (inputSize === "xs") {
    titleHeightClass = "h-6 text-xs";
  } else if (inputSize === "sm") {
    titleHeightClass = prominent ? "h-7 text-sm" : "h-7 text-[13px]";
  }
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 px-1 transition-colors",
        showFocusUnderline && "border-b border-transparent focus-within:border-[var(--border-focus)]",
        titleHeightClass,
      )}
      data-size={inputSize}
      data-slot="task-composer-title-field"
    >
      <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        aria-label={placeholder}
        autoFocus={autoFocus}
        className={cn(
          "flex-1 text-foreground placeholder:text-muted-foreground/75 disabled:cursor-not-allowed disabled:opacity-50",
          prominent && "font-medium placeholder:font-normal",
        )}
        data-testid={inputTestId}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        ref={inputRef}
        title={titleHint}
        type="text"
        unstyled
        value={value}
      />
    </div>
  );
}

function TaskComposerActions({
  variant,
  controls,
  composer,
  disabled,
  isPending,
  showExpandButton,
  showCancel,
  expandTestId,
  submitTestId,
  cancelLabel,
  submitLabel,
  onCancel,
  onExpandToQuickCapture,
}: {
  readonly variant: TaskComposerVariant;
  readonly controls: (typeof TASK_COMPOSER_CONTROL_SIZES)[TaskComposerSize];
  readonly composer: ReturnType<typeof useTaskComposerState>;
  readonly disabled: boolean;
  readonly isPending: boolean;
  readonly showExpandButton: boolean;
  readonly showCancel: boolean;
  readonly expandTestId: string;
  readonly submitTestId?: string | undefined;
  readonly cancelLabel: string;
  readonly submitLabel: string;
  readonly onCancel?: (() => void) | undefined;
  readonly onExpandToQuickCapture?: ((payload: TaskComposerExpandPayload) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  const handleExpandClick = (): void => {
    const expandPayload = composer.buildExpandPayload();
    if (onExpandToQuickCapture) {
      onExpandToQuickCapture(expandPayload);
      composer.reset();
      return;
    }
    if (variant === "popover") onCancel?.();
    useWorkspaceShellStore.getState().openQuickCapture(expandPayload.prefill);
    composer.reset();
  };

  return (
    <div className={cn("flex shrink-0 items-center gap-1.5", variant !== "inline" && "justify-end")}>
      {showExpandButton ? (
        <Button
          aria-label={t("desktop.expandToQuickCapture")}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          data-testid={expandTestId}
          disabled={disabled}
          onClick={handleExpandClick}
          size={controls.iconButton}
          title={t("desktop.expandToQuickCapture")}
          type="button"
          variant="ghost"
        >
          <ArrowUpRightIcon className="size-3.5" />
        </Button>
      ) : null}
      {showCancel && onCancel ? (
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
          {cancelLabel}
        </Button>
      ) : null}
      <Button
        data-testid={submitTestId}
        disabled={!composer.canSubmit}
        loading={isPending || composer.isSubmitting}
        size={controls.button}
        type="submit"
        variant={variant === "inline" ? "default" : "secondary"}
      >
        <PlusIcon className="size-3.5" />
        <span>{submitLabel}</span>
      </Button>
    </div>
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
    showNotesToggle = true,
    showDatePill = variant !== "modal",
    showExpandButton = variant !== "modal",
    inputRef,
    inputTestId,
    formTestId,
    submitTestId,
    expandTestId = "task-composer-expand-btn",
    className,
    onSubmit,
    onExpandToQuickCapture,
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
    <TaskComposerTitleField
      autoFocus={autoFocus}
      disabled={disabled}
      inputRef={composer.inputRef}
      inputSize={size}
      inputTestId={inputTestId}
      onChange={composer.setRawText}
      onKeyDown={composer.handleTitleKeyDown}
      placeholder={resolvedPlaceholder}
      prominent={variant !== "inline"}
      showFocusUnderline={variant === "inline" && !composer.notesOpen}
      titleHint={t("tasks.quickSyntaxHint")}
      value={composer.rawText}
    />
  );

  const actions = (
    <TaskComposerActions
      cancelLabel={resolvedCancelLabel}
      composer={composer}
      controls={controls}
      disabled={disabled}
      expandTestId={expandTestId}
      isPending={isPending}
      onCancel={onCancel}
      onExpandToQuickCapture={onExpandToQuickCapture}
      showCancel={showCancel}
      showExpandButton={showExpandButton}
      submitLabel={resolvedSubmitLabel}
      submitTestId={submitTestId}
      variant={variant}
    />
  );

  const notesToggle = showNotesToggle ? (
    <Button
      aria-expanded={composer.notesOpen}
      aria-label={t("tasks.quickAddNoteToggle")}
      className={cn(
        "shrink-0 text-muted-foreground hover:text-foreground",
        composer.notesOpen && "bg-accent text-foreground",
      )}
      onClick={composer.toggleNotes}
      size={controls.iconButton}
      title={t("tasks.quickAddNoteToggle")}
      type="button"
      variant="ghost"
    >
      <FilePlusIcon className="size-3.5" />
    </Button>
  ) : null;

  const notesField = notesSlot ?? (
    <TaskComposerNotesField
      composer={composer}
      disabled={disabled}
      placeholder={notesPlaceholder ?? t("tasks.quickAddNotePlaceholder")}
      variant={variant}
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

  if (variant === "popover") {
    const hasLeadingMeta = Boolean(resolvedLockedTimeLabel) || showContextRow;
    return (
      <form
        className={cn("flex flex-col gap-2", className)}
        data-testid={formTestId}
        noValidate
        onSubmit={composer.handleSubmit}
      >
        <div className="flex flex-col gap-1.5">
          {titleField}
          {tokenChips}
        </div>
        {composer.notesOpen ? notesField : null}
        {children}
        {attachmentsSlot}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {hasLeadingMeta ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {resolvedLockedTimeLabel ? <LockedTimePill label={resolvedLockedTimeLabel} /> : null}
              {showContextRow ? contextControls : null}
            </div>
          ) : (
            <span />
          )}
          {actions}
        </div>
      </form>
    );
  }

  return (
    <form
      className={cn("flex flex-col gap-2.5", className)}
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
