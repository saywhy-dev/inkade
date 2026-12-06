import {
  analyzeTaskTiming,
  formatScheduledStartMin,
  isValidTaskRecurrenceRule,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  TASK_DURATION_MINUTES,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type Space,
  type TaskPriority,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { InkadeInlineMarkdown, InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DatePicker,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SpaceIcon,
  TimePicker,
} from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatTaskDurationLabel,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  TASK_PRIORITY_STYLES,
} from "../kanban/task-styles.ts";
import { resolveItemScheduledDate } from "./TaskItemCard.tsx";

const AUTOSAVE_DEBOUNCE_MS = 450;

export interface TaskDetailDrawerProps {
  readonly item: WorkspaceTaskItem | null;
  readonly open: boolean;
  readonly todayDate: string;
  readonly readonly?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly deleting?: boolean | undefined;
  readonly convertingNoteToDoc?: boolean | undefined;
  readonly space?: Space | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly workspaceDocs?: readonly DocumentSummary[] | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (item: WorkspaceTaskItem, patch: UpdateTaskInput) => void | Promise<void>;
  readonly onToggleComplete?: ((item: WorkspaceTaskItem, nextChecked: boolean) => void) | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onDelete?: ((item: WorkspaceTaskItem) => void | Promise<void>) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertNoteToDoc?:
    | ((item: WorkspaceTaskItem, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

function resolveInitialTitleMarkdown(item: WorkspaceTaskItem): string {
  return item.node.contentMarkdown || item.node.contentText || "";
}

function isPresetRecurrenceRule(rule: string): boolean {
  return (TASK_RECURRENCE_RULES as readonly string[]).includes(rule);
}

/**
 * Modern document-feel Side Peek drawer (Linear × Things 3 × Notion):
 * - Preserves `contentMarkdown` losslessly via inline borderless `RichMarkdownComposer`
 * - Zero explicit Save button: debounced/blur/close text auto-save + instant discrete property saves
 * - Compact property pill strip with skin-aware `DatePicker` / `TimePicker` and tucked RRULE disclosure
 */
export function TaskDetailDrawer({
  item,
  open,
  todayDate,
  readonly = false,
  pending = false,
  deleting = false,
  convertingNoteToDoc = false,
  space,
  spaces = [],
  workspaceDocs = [],
  onOpenChange,
  onSave,
  onToggleComplete,
  onDispatchAde,
  onOpenBinding,
  onDelete,
  onJumpToContext,
  onConvertNoteToDoc,
  onOpenDocument,
}: TaskDetailDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const [titleDraft, setTitleDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [priorityDraft, setPriorityDraft] = useState<TaskPriority>("none");
  const [scheduledDateDraft, setScheduledDateDraft] = useState("");
  const [startTimeDraft, setStartTimeDraft] = useState("");
  const [durationDraft, setDurationDraft] = useState<number | null>(null);
  const [dueDateDraft, setDueDateDraft] = useState("");
  const [recurrenceDraft, setRecurrenceDraft] = useState("");
  const [customRruleDraft, setCustomRruleDraft] = useState("");
  const [customRruleOpen, setCustomRruleOpen] = useState(false);
  const [recurrenceError, setRecurrenceError] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);
  const [recurrenceMenuOpen, setRecurrenceMenuOpen] = useState(false);
  const [saveIndicator, setSaveIndicator] = useState<"idle" | "saving" | "saved">("idle");

  const noteComposerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const activeItemRef = useRef<WorkspaceTaskItem | null>(null);
  const titleDraftRef = useRef("");
  const noteDraftRef = useRef("");
  const titleDirtyRef = useRef(false);
  const noteDirtyRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const markSavedSoon = useCallback((): void => {
    setSaveIndicator("saved");
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    savedFadeTimerRef.current = setTimeout(() => {
      setSaveIndicator("idle");
    }, 2000);
  }, []);

  const commitPatch = useCallback(
    async (
      targetItem: WorkspaceTaskItem,
      patch: UpdateTaskInput,
      onRollback?: () => void,
    ): Promise<void> => {
      if (readonly || Object.keys(patch).length === 0) return;
      setSaveIndicator("saving");
      try {
        await onSaveRef.current(targetItem, patch);
        markSavedSoon();
      } catch {
        onRollback?.();
        setSaveIndicator("idle");
      }
    },
    [markSavedSoon, readonly],
  );

  const flushPendingTextEdits = useCallback((): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const current = activeItemRef.current;
    if (!current || readonly) return;

    const isMd =
      current.sourceEngine === "markdown" ||
      current.document.kind === "article" ||
      current.document.kind === "clip";

    const patch: {
      title?: string;
      contentMarkdown?: string;
      noteMarkdown?: string;
    } = {};
    if (titleDirtyRef.current) {
      const nextTitle = titleDraftRef.current.trim();
      titleDirtyRef.current = false;
      if (nextTitle) {
        patch.title = nextTitle;
        patch.contentMarkdown = nextTitle;
      }
    }
    if (noteDirtyRef.current && !isMd) {
      const nextNote = noteDraftRef.current;
      noteDirtyRef.current = false;
      patch.noteMarkdown = nextNote;
    }
    if (Object.keys(patch).length > 0) {
      void commitPatch(current, patch);
    }
  }, [commitPatch, readonly]);

  const scheduleTextAutosave = useCallback((): void => {
    if (readonly) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushPendingTextEdits();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [flushPendingTextEdits, readonly]);

  const activeNodeId = item?.node.id ?? null;
  useEffect(() => {
    if (!item || !open) {
      flushPendingTextEdits();
      activeItemRef.current = null;
      return;
    }

    const switchingTask = activeItemRef.current?.node.id !== item.node.id;
    if (switchingTask) {
      flushPendingTextEdits();
      setConfirmingDelete(false);
      setPriorityMenuOpen(false);
      setScheduleMenuOpen(false);
      setRecurrenceMenuOpen(false);
      setSaveIndicator("idle");

      const initTitle = resolveInitialTitleMarkdown(item);
      const initNote = item.node.noteMarkdown ?? "";
      setTitleDraft(initTitle);
      setNoteDraft(initNote);
      titleDraftRef.current = initTitle;
      noteDraftRef.current = initNote;
      titleDirtyRef.current = false;
      noteDirtyRef.current = false;
    }

    activeItemRef.current = item;
    setPriorityDraft(item.node.priority ?? "none");
    setScheduledDateDraft(resolveItemScheduledDate(item) ?? "");
    setStartTimeDraft(
      item.node.scheduledStartMin !== null && item.node.scheduledStartMin !== undefined
        ? formatScheduledStartMin(item.node.scheduledStartMin)
        : "",
    );
    setDurationDraft(item.node.durationMin ?? null);
    setDueDateDraft(item.node.dueDate ?? "");
    const rule = item.node.recurrenceRule ?? "";
    setRecurrenceDraft(rule);
    setCustomRruleDraft(rule);
    setCustomRruleOpen(Boolean(rule && !isPresetRecurrenceRule(rule)));
    setRecurrenceError(false);
  }, [activeNodeId, flushPendingTextEdits, item, open]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    };
  }, []);

  const handleDrawerOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      flushPendingTextEdits();
    }
    onOpenChange(nextOpen);
  };

  if (!item) {
    return (
      <Drawer onOpenChange={handleDrawerOpenChange} open={false} side="right">
        <DrawerPopup side="right" />
      </Drawer>
    );
  }

  const isMarkdownEngine =
    item.sourceEngine === "markdown" ||
    item.document.kind === "article" ||
    item.document.kind === "clip";
  const sourceKind =
    item.document.kind ?? (isMarkdownEngine ? "article" : "outline");
  const sourceBadgeKey =
    sourceKind === "clip"
      ? "tasks.sourceBadgeClip"
      : sourceKind === "article"
        ? "tasks.sourceBadgeArticle"
        : "tasks.sourceBadgeOutline";

  const timing = analyzeTaskTiming(
    {
      checked: item.node.checked,
      scheduledDate: scheduledDateDraft || null,
      dueDate: dueDateDraft || null,
    },
    todayDate,
  );

  const handleScheduleChange = (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }): void => {
    const nextTime = next.time !== undefined ? next.time : startTimeDraft;
    const parsedStartMin = nextTime ? parseScheduledTimeHm(nextTime) : null;
    const rawDate = next.date !== undefined ? next.date : scheduledDateDraft;
    const nextDate = rawDate || (parsedStartMin !== null ? todayDate : "");
    const nextDuration = next.duration !== undefined ? next.duration : durationDraft;

    const prevDate = scheduledDateDraft;
    const prevTime = startTimeDraft;
    const prevDuration = durationDraft;

    setScheduledDateDraft(nextDate);
    setStartTimeDraft(nextDate ? nextTime : "");
    setDurationDraft(nextDuration);

    void commitPatch(
      item,
      {
        scheduledDate: nextDate || null,
        scheduledStartMin: nextDate ? parsedStartMin : null,
        scheduledSlot:
          parsedStartMin !== null
            ? slotForScheduledStartMin(parsedStartMin)
            : nextDate
              ? (item.node.scheduledSlot ?? null)
              : null,
        durationMin: nextDuration,
      },
      () => {
        setScheduledDateDraft(prevDate);
        setStartTimeDraft(prevTime);
        setDurationDraft(prevDuration);
      },
    );
  };

  const handleSelectPriority = (priority: TaskPriority): void => {
    const prevPriority = priorityDraft;
    setPriorityDraft(priority);
    setPriorityMenuOpen(false);
    void commitPatch(item, { priority }, () => {
      setPriorityDraft(prevPriority);
    });
  };

  const handleDeadlineChange = (nextDue: string): void => {
    const prevDue = dueDateDraft;
    setDueDateDraft(nextDue);
    void commitPatch(item, { dueDate: nextDue || null }, () => {
      setDueDateDraft(prevDue);
    });
  };

  const handleRecurrenceSelect = (nextRule: string): void => {
    const trimmed = nextRule.trim();
    if (trimmed && !isValidTaskRecurrenceRule(trimmed)) {
      setRecurrenceError(true);
      return;
    }
    const prevRecurrence = recurrenceDraft;
    const prevCustom = customRruleDraft;
    setRecurrenceError(false);
    setRecurrenceDraft(trimmed);
    setCustomRruleDraft(trimmed);
    void commitPatch(item, { recurrenceRule: trimmed || null }, () => {
      setRecurrenceDraft(prevRecurrence);
      setCustomRruleDraft(prevCustom);
    });
  };

  const priorityStyle = TASK_PRIORITY_STYLES[priorityDraft];
  const scheduleSummary = [
    scheduledDateDraft,
    startTimeDraft,
    durationDraft ? formatTaskDurationLabel(durationDraft, t) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const recurrenceSummary = recurrenceDraft
    ? isPresetRecurrenceRule(recurrenceDraft)
      ? t(getTaskRecurrenceLabelKey(recurrenceDraft as (typeof TASK_RECURRENCE_RULES)[number]))
      : recurrenceDraft
    : "";

  return (
    <Drawer onOpenChange={handleDrawerOpenChange} open={open} side="right">
      <DrawerPopup className="sm:max-w-[500px]" showCloseButton side="right">
        <DrawerHeader className="border-b border-[var(--inkade-divider)] pb-3">
          <div className="flex min-w-0 items-center justify-between gap-2 pr-7">
            <div className="flex min-w-0 items-center gap-2">
              {onToggleComplete ? (
                <Checkbox
                  aria-label={t("tasks.detailTitle")}
                  checked={item.node.checked === true}
                  disabled={readonly}
                  onCheckedChange={(checked) => onToggleComplete(item, Boolean(checked))}
                />
              ) : null}
              <DrawerTitle className="sr-only">{t("tasks.detailTitle")}</DrawerTitle>
              <Badge size="sm" variant="secondary">
                {t(sourceBadgeKey)}
              </Badge>
              {space ? (
                <span className="hidden min-w-0 items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
                  <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                  <span className="max-w-20 truncate">{space.name}</span>
                </span>
              ) : null}
              {onJumpToContext ? (
                <button
                  className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  onClick={() => {
                    flushPendingTextEdits();
                    onJumpToContext(item);
                  }}
                  title={t("tasks.jumpToContext")}
                  type="button"
                >
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="max-w-36 truncate">{item.document.title}</span>
                  <ArrowRightIcon className="size-3 shrink-0 opacity-70" />
                </button>
              ) : (
                <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="max-w-36 truncate">{item.document.title}</span>
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {(pending || saveIndicator === "saving") ? (
                <span
                  className="text-[11px] text-muted-foreground"
                  data-testid="task-detail-save-indicator"
                >
                  {t("tasks.detailAutoSaving")}
                </span>
              ) : saveIndicator === "saved" ? (
                <span
                  className="text-[11px] text-success-text"
                  data-testid="task-detail-save-indicator"
                >
                  {t("tasks.detailAutoSaved")}
                </span>
              ) : null}

              {!readonly && (onConvertNoteToDoc || onDispatchAde || (!isMarkdownEngine && onDelete)) ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        aria-label={t("tasks.detailMoreActionsAria")}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      />
                    }
                  >
                    <MenuDotsIcon className="size-4" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {!isMarkdownEngine && onConvertNoteToDoc && noteDraft.trim().length > 0 ? (
                      <MenuItem
                        data-testid="task-convert-note-to-doc-btn"
                        disabled={convertingNoteToDoc}
                        onClick={() => {
                          flushPendingTextEdits();
                          void onConvertNoteToDoc(item, noteDraft)
                            .then((nextNote) => {
                              if (typeof nextNote === "string") {
                                setNoteDraft(nextNote);
                                noteDraftRef.current = nextNote;
                                noteDirtyRef.current = false;
                              }
                            })
                            .catch(() => {});
                        }}
                      >
                        <FileTextIcon />
                        <span>{t("tasks.convertNoteToDoc")}</span>
                      </MenuItem>
                    ) : null}
                    {onDispatchAde ? (
                      <MenuItem onClick={() => onDispatchAde(item)}>
                        <PlaneIcon />
                        <span>{t("document.dispatchAde")}</span>
                      </MenuItem>
                    ) : null}
                    {!isMarkdownEngine && onDelete ? (
                      <>
                        {(onDispatchAde || (onConvertNoteToDoc && noteDraft.trim().length > 0)) ? (
                          <MenuSeparator />
                        ) : null}
                        <MenuItem
                          data-testid="task-detail-delete-btn"
                          onClick={() => setConfirmingDelete(true)}
                          variant="destructive"
                        >
                          <TrashBinMinimalisticIcon />
                          <span>{t("tasks.deleteTask")}</span>
                        </MenuItem>
                      </>
                    ) : null}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </div>

          {confirmingDelete && !readonly && !isMarkdownEngine && onDelete ? (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs">
              <span className="font-medium text-destructive-text">{t("tasks.deleteTask")}</span>
              <div className="flex items-center gap-1.5">
                <Button
                  disabled={deleting}
                  onClick={() => setConfirmingDelete(false)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  data-testid="task-detail-delete-confirm-btn"
                  disabled={deleting}
                  loading={deleting}
                  onClick={() => {
                    void (async () => {
                      try {
                        await onDelete(item);
                        setConfirmingDelete(false);
                        onOpenChange(false);
                      } catch {
                        // Caller mutation handles error toast
                      }
                    })();
                  }}
                  size="xs"
                  type="button"
                  variant="destructive"
                >
                  {t("tasks.deleteTaskConfirm")}
                </Button>
              </div>
            </div>
          ) : null}
        </DrawerHeader>

        <DrawerPanel className="flex flex-col gap-4 pt-4">
          {/* Primary Borderless Inline Rich Title (lossless contentMarkdown) */}
          <div className="min-w-0">
            {readonly ? (
              <div className="text-base font-semibold leading-snug text-foreground">
                <InkadeInlineMarkdown text={titleDraft} />
              </div>
            ) : (
              <RichMarkdownComposer
                ariaLabel={t("tasks.detailTitleLabel")}
                docId={item.document.id}
                editorClassName="text-base font-semibold leading-snug text-foreground [&_p]:my-0"
                key={`task-title-${item.node.id}`}
                minRows={1}
                onBlur={() => flushPendingTextEdits()}
                onChange={(md) => {
                  const singleLine = md.replace(/\n+/g, " ");
                  setTitleDraft(singleLine);
                  titleDraftRef.current = singleLine;
                  titleDirtyRef.current = true;
                  scheduleTextAutosave();
                }}
                onOpenDocument={onOpenDocument}
                onSubmit={() => {
                  flushPendingTextEdits();
                  noteComposerRef.current?.focus();
                }}
                placeholder={t("tasks.detailTitlePlaceholder")}
                preset="inline"
                spaces={spaces}
                surfaceClassName="min-h-7"
                testId="task-detail-title-composer"
                value={titleDraft}
                variant="borderless"
                workspaceDocs={workspaceDocs}
              />
            )}
          </div>

          {/* Compact Property Pill Strip (click-to-edit popovers, instant auto-save) */}
          <div
            className="flex flex-wrap items-center gap-1.5 border-y border-[var(--inkade-divider)] py-2.5"
            data-testid="task-detail-property-strip"
          >
            {/* Priority Pill */}
            <Popover onOpenChange={setPriorityMenuOpen} open={priorityMenuOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("tasks.priorityLabel")}
                    className="h-7 gap-1.5 px-2 text-xs font-normal"
                    disabled={readonly}
                    size="xs"
                    type="button"
                    variant={priorityDraft !== "none" ? "secondary" : "outline"}
                  />
                }
              >
                {priorityDraft === "none" ? (
                  <FlagIcon className="size-3.5 text-muted-foreground" />
                ) : (
                  <span className={cn("size-2 shrink-0 rounded-full", priorityStyle.dotClass)} />
                )}
                <span>
                  {priorityDraft === "none"
                    ? t("tasks.priorityLabel")
                    : t(getTaskPriorityLabelKey(priorityDraft, true))}
                </span>
              </PopoverTrigger>
              <PopoverPopup align="start" className="w-40" viewportClassName="gap-0.5 p-1.5">
                {TASK_PRIORITIES.map((priority) => {
                  const active = priorityDraft === priority;
                  const style = TASK_PRIORITY_STYLES[priority];
                  return (
                    <Button
                      className="justify-start gap-2 text-xs"
                      key={priority}
                      onClick={() => handleSelectPriority(priority)}
                      size="xs"
                      type="button"
                      variant={active ? "secondary" : "ghost"}
                    >
                      <span className={cn("size-2 shrink-0 rounded-full", style.dotClass)} />
                      <span>
                        {priority === "none"
                          ? t("tasks.priorityShortNone")
                          : t(getTaskPriorityLabelKey(priority, true))}
                      </span>
                    </Button>
                  );
                })}
              </PopoverPopup>
            </Popover>

            {/* Schedule Pill (Date + Time + Duration Popover) */}
            <Popover onOpenChange={setScheduleMenuOpen} open={scheduleMenuOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("tasks.scheduleSectionTitle")}
                    className="h-7 gap-1.5 px-2 text-xs font-normal"
                    disabled={readonly}
                    size="xs"
                    type="button"
                    variant={scheduleSummary ? "secondary" : "outline"}
                  />
                }
              >
                <CalendarIcon className="size-3.5 text-muted-foreground" />
                <span className={cn("tabular-nums", scheduleSummary && "font-mono text-[11.5px]")}>
                  {scheduleSummary || t("tasks.scheduleSectionTitle")}
                </span>
              </PopoverTrigger>
              <PopoverPopup align="start" className="w-80" viewportClassName="gap-3 p-3">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarIcon className="size-3.5" />
                    <span>{t("tasks.scheduleSectionTitle")}</span>
                  </span>
                  {scheduledDateDraft ? (
                    <button
                      className="cursor-pointer text-[11px] hover:text-foreground"
                      onClick={() => handleScheduleChange({ date: "", time: "" })}
                      type="button"
                    >
                      {t("tasks.whenAnytime")}
                    </button>
                  ) : null}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <DatePicker
                    ariaLabel={t("tasks.scheduleSectionTitle")}
                    onChange={(nextDate) => handleScheduleChange({ date: nextDate })}
                    size="xs"
                    value={scheduledDateDraft}
                  />
                  <TimePicker
                    ariaLabel={t("tasks.startTimeLabel")}
                    onChange={(nextTime) => handleScheduleChange({ time: nextTime })}
                    size="xs"
                    value={startTimeDraft}
                  />
                </div>

                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
                  <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <ClockCircleIcon className="size-3" />
                      <span>{t("tasks.durationLabel")}</span>
                    </span>
                    {durationDraft !== null ? (
                      <button
                        className="cursor-pointer text-[10px] hover:text-foreground"
                        onClick={() => handleScheduleChange({ duration: null })}
                        type="button"
                      >
                        {t("tasks.durationClear")}
                      </button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {TASK_DURATION_MINUTES.map((mins) => {
                      const active = durationDraft === mins;
                      return (
                        <Button
                          className="font-mono tabular-nums"
                          key={mins}
                          onClick={() => handleScheduleChange({ duration: active ? null : mins })}
                          size="xs"
                          type="button"
                          variant={active ? "secondary" : "outline"}
                        >
                          {formatTaskDurationLabel(mins, t)}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              </PopoverPopup>
            </Popover>

            {/* Deadline DatePicker Pill */}
            <DatePicker
              ariaLabel={t("tasks.deadlineSectionTitle")}
              className="w-auto"
              disabled={readonly}
              onChange={handleDeadlineChange}
              placeholder={t("tasks.deadlineSectionTitle")}
              size="xs"
              value={dueDateDraft}
            />

            {dueDateDraft && timing.deadlineStatus !== "none" ? (
              <Badge
                size="sm"
                variant={
                  timing.deadlineStatus === "overdue"
                    ? "destructive"
                    : timing.deadlineStatus === "due_today"
                      ? "warning"
                      : "outline"
                }
              >
                {timing.deadlineStatus === "overdue" && timing.daysUntilDue !== null
                  ? t("tasks.dueOverdueDays", { days: Math.abs(timing.daysUntilDue) })
                  : timing.deadlineStatus === "due_today"
                    ? t("tasks.dueTodayBadge")
                    : timing.daysUntilDue !== null
                      ? t("tasks.dueInDays", { days: timing.daysUntilDue })
                      : dueDateDraft}
              </Badge>
            ) : null}

            {/* Recurrence Pill (tucks raw RRULE behind disclosure) */}
            <Popover onOpenChange={setRecurrenceMenuOpen} open={recurrenceMenuOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("tasks.recurrenceLabel")}
                    className="h-7 gap-1.5 px-2 text-xs font-normal"
                    disabled={readonly}
                    size="xs"
                    type="button"
                    variant={recurrenceSummary ? "secondary" : "outline"}
                  />
                }
              >
                <RepeatIcon className="size-3.5 text-muted-foreground" />
                <span className="max-w-28 truncate">
                  {recurrenceSummary || t("tasks.recurrenceLabel")}
                </span>
              </PopoverTrigger>
              <PopoverPopup align="start" className="w-64" viewportClassName="gap-2 p-2.5">
                <div className="flex flex-wrap gap-1">
                  <Button
                    onClick={() => {
                      handleRecurrenceSelect("");
                      setRecurrenceMenuOpen(false);
                    }}
                    size="xs"
                    type="button"
                    variant={!recurrenceDraft ? "secondary" : "ghost"}
                  >
                    {t("tasks.recurrenceNone")}
                  </Button>
                  {TASK_RECURRENCE_RULES.map((rule) => {
                    const active = recurrenceDraft === rule;
                    return (
                      <Button
                        key={rule}
                        onClick={() => {
                          handleRecurrenceSelect(active ? "" : rule);
                          setRecurrenceMenuOpen(false);
                        }}
                        size="xs"
                        type="button"
                        variant={active ? "secondary" : "ghost"}
                      >
                        {t(getTaskRecurrenceLabelKey(rule))}
                      </Button>
                    );
                  })}
                </div>

                <div className="border-t border-border/60 pt-2">
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => setCustomRruleOpen((prev) => !prev)}
                    type="button"
                  >
                    <AltArrowDownIcon
                      className={cn(
                        "size-3 transition-transform",
                        customRruleOpen && "rotate-180",
                      )}
                    />
                    <span>{t("tasks.detailRecurrenceToggle")}</span>
                  </button>
                  {customRruleOpen ? (
                    <div className="mt-1.5 flex flex-col gap-1">
                      <Input
                        aria-label={t("tasks.detailRecurrenceCustomLabel")}
                        className="font-mono text-xs"
                        onBlur={() => handleRecurrenceSelect(customRruleDraft)}
                        onChange={(e) => {
                          setCustomRruleDraft(e.target.value);
                          setRecurrenceError(false);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleRecurrenceSelect(customRruleDraft);
                          }
                        }}
                        placeholder={t("tasks.detailRecurrencePresetHint")}
                        size="sm"
                        value={customRruleDraft}
                      />
                      {recurrenceError ? (
                        <span className="text-[11px] text-destructive-text">
                          {t("tasks.detailRecurrencePresetHint")}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </PopoverPopup>
            </Popover>
          </div>

          {/* Bound ADE Thread Chips (mirrors left task row context) */}
          {item.bindings.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {item.bindings.map((binding) => (
                <AdeThreadChip binding={binding} key={binding.id} onOpenInAde={onOpenBinding} />
              ))}
            </div>
          ) : null}

          {/* Borderless Rich Notes Canvas */}
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {isMarkdownEngine ? (
              <p className="rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                {t("tasks.detailMarkdownNoteHint")}
              </p>
            ) : readonly ? (
              noteDraft.trim() ? (
                <div className="min-w-0 text-sm">
                  <InkadeRichText compact markdown={noteDraft} onOpenDocument={onOpenDocument} />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("tasks.detailNotesPlaceholder")}</p>
              )
            ) : (
              <RichMarkdownComposer
                ariaLabel={t("tasks.detailNotesLabel")}
                docId={item.document.id}
                key={`task-note-${item.node.id}`}
                minRows={6}
                onBlur={() => flushPendingTextEdits()}
                onChange={(md) => {
                  setNoteDraft(md);
                  noteDraftRef.current = md;
                  noteDirtyRef.current = true;
                  scheduleTextAutosave();
                }}
                onOpenDocument={onOpenDocument}
                placeholder={t("tasks.detailNotesPlaceholder")}
                preset="composer"
                ref={noteComposerRef}
                spaces={spaces}
                testId="task-detail-note-composer"
                value={noteDraft}
                variant="borderless"
                workspaceDocs={workspaceDocs}
              />
            )}
          </div>
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
