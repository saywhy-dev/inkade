import {
  analyzeTaskTiming,
  formatScheduledStartMin,
  isValidTaskRecurrenceRule,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  TASK_DURATION_MINUTES,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  type DocumentId,
  type DocumentSummary,
  type Space,
  type TaskPriority,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Drawer,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Input,
  SpaceIcon,
} from "@inkade/ui";
import {
  formatTaskDurationLabel,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  TASK_PRIORITY_STYLES,
} from "../kanban/task-styles.ts";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useEffect, useState } from "react";
import { resolveItemScheduledDate } from "./TaskItemCard.tsx";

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
  readonly onDelete?: ((item: WorkspaceTaskItem) => void | Promise<void>) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertNoteToDoc?:
    | ((item: WorkspaceTaskItem, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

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
  const [recurrenceError, setRecurrenceError] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    setConfirmingDelete(false);
    if (!item || !open) return;
    setTitleDraft(item.node.contentText || item.node.contentMarkdown || "");
    setNoteDraft(item.node.noteMarkdown ?? "");
    setPriorityDraft(item.node.priority ?? "none");
    setScheduledDateDraft(resolveItemScheduledDate(item) ?? "");
    setStartTimeDraft(
      item.node.scheduledStartMin !== null && item.node.scheduledStartMin !== undefined
        ? formatScheduledStartMin(item.node.scheduledStartMin)
        : "",
    );
    setDurationDraft(item.node.durationMin ?? null);
    setDueDateDraft(item.node.dueDate ?? "");
    setRecurrenceDraft(item.node.recurrenceRule ?? "");
    setRecurrenceError(false);
  }, [item, open]);

  if (!item) {
    return (
      <Drawer onOpenChange={onOpenChange} open={false} side="right">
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

  const handleSave = async (): Promise<void> => {
    if (readonly || pending) return;
    const trimmedRule = recurrenceDraft.trim();
    if (trimmedRule && !isValidTaskRecurrenceRule(trimmedRule)) {
      setRecurrenceError(true);
      return;
    }
    setRecurrenceError(false);

    const parsedStartMin = startTimeDraft ? parseScheduledTimeHm(startTimeDraft) : null;
    const nextScheduledDate = scheduledDateDraft || (parsedStartMin !== null ? todayDate : null);

    try {
      await onSave(item, {
        ...(titleDraft.trim() ? { title: titleDraft.trim(), contentMarkdown: titleDraft.trim() } : {}),
        ...(!isMarkdownEngine ? { noteMarkdown: noteDraft } : {}),
        priority: priorityDraft,
        scheduledDate: nextScheduledDate,
        scheduledStartMin: nextScheduledDate === null ? null : parsedStartMin,
        scheduledSlot:
          parsedStartMin !== null
            ? slotForScheduledStartMin(parsedStartMin)
            : nextScheduledDate === null
              ? null
              : (item.node.scheduledSlot ?? null),
        durationMin: durationDraft,
        dueDate: dueDateDraft || null,
        recurrenceRule: trimmedRule || null,
      });
      onOpenChange(false);
    } catch {
      // Mutation onError shows feedback toast; keep drawer open so edits are preserved
    }
  };

  return (
    <Drawer onOpenChange={onOpenChange} open={open} side="right">
      <DrawerPopup side="right" showCloseButton>
        <DrawerHeader>
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <DrawerTitle>{t("tasks.detailTitle")}</DrawerTitle>
            <Badge size="sm" variant="secondary">
              {t(sourceBadgeKey)}
            </Badge>
            {dueDateDraft && timing.deadlineStatus !== "none" && (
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
            )}
          </div>
        </DrawerHeader>

        <DrawerPanel className="flex flex-col gap-4">
          {/* Title */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {t("tasks.detailTitleLabel")}
            </label>
            <Input
              disabled={readonly || pending}
              onChange={(e) => setTitleDraft(e.target.value)}
              size="sm"
              value={titleDraft}
            />
          </div>

          {/* Priority */}
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <FlagIcon className="size-3.5" />
              <span>{t("tasks.priorityLabel")}</span>
            </span>
            <div className="grid grid-cols-5 gap-1">
              {TASK_PRIORITIES.map((priority) => {
                const active = priorityDraft === priority;
                const style = TASK_PRIORITY_STYLES[priority];
                return (
                  <Button
                    className="px-1.5 text-xs"
                    disabled={readonly || pending}
                    key={priority}
                    onClick={() => setPriorityDraft(priority)}
                    size="xs"
                    variant={active ? "secondary" : "ghost"}
                  >
                    <span className={cn("size-2 shrink-0 rounded-full", style.dotClass)} />
                    <span className="truncate">
                      {priority === "none"
                        ? t("tasks.priorityShortNone")
                        : t(getTaskPriorityLabelKey(priority, true))}
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Schedule Date & Start Time */}
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span className="flex items-center gap-1">
                  <CalendarIcon className="size-3.5" />
                  <span>{t("tasks.scheduleSectionTitle")}</span>
                </span>
                {scheduledDateDraft && !readonly && (
                  <button
                    className="cursor-pointer text-[11px] hover:text-foreground"
                    onClick={() => {
                      setScheduledDateDraft("");
                      setStartTimeDraft("");
                    }}
                    type="button"
                  >
                    {t("tasks.whenAnytime")}
                  </button>
                )}
              </div>
              <Input
                aria-label={t("tasks.scheduleSectionTitle")}
                disabled={readonly || pending}
                onChange={(e) => setScheduledDateDraft(e.target.value)}
                size="sm"
                type="date"
                value={scheduledDateDraft}
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span className="flex items-center gap-1">
                  <ClockCircleIcon className="size-3.5" />
                  <span>{t("tasks.startTimeLabel")}</span>
                </span>
                {startTimeDraft && !readonly && (
                  <button
                    className="cursor-pointer text-[11px] hover:text-foreground"
                    onClick={() => setStartTimeDraft("")}
                    type="button"
                  >
                    {t("tasks.startTimeClear")}
                  </button>
                )}
              </div>
              <Input
                aria-label={t("tasks.startTimeLabel")}
                className="font-mono"
                disabled={readonly || pending}
                onChange={(e) => setStartTimeDraft(e.target.value)}
                size="sm"
                type="time"
                value={startTimeDraft}
              />
            </div>

            <div className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("tasks.durationLabel")}
              </span>
              <div className="grid grid-cols-6 gap-1">
                {TASK_DURATION_MINUTES.map((mins) => {
                  const active = durationDraft === mins;
                  return (
                    <Button
                      className="font-mono tabular-nums"
                      disabled={readonly || pending}
                      key={mins}
                      onClick={() => setDurationDraft(active ? null : mins)}
                      size="xs"
                      variant={active ? "secondary" : "outline"}
                    >
                      {formatTaskDurationLabel(mins, t)}
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Deadline */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>{t("tasks.deadlineSectionTitle")}</span>
              {dueDateDraft && !readonly && (
                <button
                  className="cursor-pointer text-[11px] hover:text-foreground"
                  onClick={() => setDueDateDraft("")}
                  type="button"
                >
                  {t("tasks.deadlineClear")}
                </button>
              )}
            </div>
            <Input
              aria-label={t("tasks.deadlineSectionTitle")}
              disabled={readonly || pending}
              onChange={(e) => setDueDateDraft(e.target.value)}
              size="sm"
              type="date"
              value={dueDateDraft}
            />
          </div>

          {/* Recurrence & Custom RRULE */}
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <RepeatIcon className="size-3.5" />
              <span>{t("tasks.recurrenceLabel")}</span>
            </span>
            <div className="flex flex-wrap gap-1">
              <Button
                className={!recurrenceDraft ? "border-border/80" : undefined}
                disabled={readonly || pending}
                onClick={() => {
                  setRecurrenceDraft("");
                  setRecurrenceError(false);
                }}
                size="xs"
                variant={!recurrenceDraft ? "secondary" : "outline"}
              >
                {t("tasks.recurrenceNone")}
              </Button>
              {TASK_RECURRENCE_RULES.map((rule) => {
                const active = recurrenceDraft === rule;
                return (
                  <Button
                    className={active ? "border-border/80" : undefined}
                    disabled={readonly || pending}
                    key={rule}
                    onClick={() => {
                      setRecurrenceDraft(active ? "" : rule);
                      setRecurrenceError(false);
                    }}
                    size="xs"
                    variant={active ? "secondary" : "outline"}
                  >
                    {t(getTaskRecurrenceLabelKey(rule))}
                  </Button>
                );
              })}
            </div>
            <Input
              aria-label={t("tasks.detailRecurrenceCustomLabel")}
              className="font-mono text-xs"
              disabled={readonly || pending}
              onChange={(e) => {
                setRecurrenceDraft(e.target.value);
                setRecurrenceError(false);
              }}
              placeholder={t("tasks.detailRecurrencePresetHint")}
              size="sm"
              value={recurrenceDraft}
            />
            {recurrenceError && (
              <span className="text-[11px] text-destructive">
                {t("tasks.detailRecurrencePresetHint")}
              </span>
            )}
          </div>

          {/* Notes */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-muted-foreground">
                {t("tasks.detailNotesLabel")}
              </label>
              {!readonly && !isMarkdownEngine && onConvertNoteToDoc && noteDraft.trim().length > 0 && (
                <Button
                  data-testid="task-convert-note-to-doc-btn"
                  disabled={pending || convertingNoteToDoc}
                  loading={convertingNoteToDoc}
                  onClick={() => {
                    void onConvertNoteToDoc(item, noteDraft).then((nextNote) => {
                      if (typeof nextNote === "string") {
                        setNoteDraft(nextNote);
                      }
                    });
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <FileTextIcon className="size-3.5" />
                  <span>{t("tasks.convertNoteToDoc")}</span>
                </Button>
              )}
            </div>
            {isMarkdownEngine ? (
              <p className="rounded-md border border-border/60 bg-muted/35 p-2.5 text-xs text-muted-foreground">
                {t("tasks.detailMarkdownNoteHint")}
              </p>
            ) : readonly ? (
              noteDraft.trim() ? (
                <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                  <InkadeRichText
                    compact
                    markdown={noteDraft}
                    onOpenDocument={onOpenDocument}
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("tasks.detailNotesPlaceholder")}</p>
              )
            ) : (
              <RichMarkdownComposer
                ariaLabel={t("tasks.detailNotesLabel")}
                minRows={3}
                onChange={setNoteDraft}
                onOpenDocument={onOpenDocument}
                placeholder={t("tasks.detailNotesPlaceholder")}
                preset="composer"
                readOnly={pending}
                spaces={spaces}
                testId="task-detail-note-composer"
                value={noteDraft}
                workspaceDocs={workspaceDocs}
              />
            )}
          </div>

          {/* Provenance Card */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 p-2.5 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              {space && (
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                  <span>{space.name}</span>
                </span>
              )}
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <FileTextIcon className="size-3.5 shrink-0" />
                <span className="truncate">{item.document.title}</span>
              </span>
            </div>
            {onJumpToContext && (
              <Button
                onClick={() => onJumpToContext(item)}
                size="xs"
                variant="outline"
              >
                <span>{t("tasks.jumpToContext")}</span>
                <ArrowRightIcon className="size-3" />
              </Button>
            )}
          </div>
        </DrawerPanel>

        <DrawerFooter>
          {!readonly && !isMarkdownEngine && onDelete && (
            <div className="mr-auto flex items-center gap-1.5">
              {confirmingDelete ? (
                <>
                  <Button
                    data-testid="task-detail-delete-confirm-btn"
                    disabled={pending || deleting}
                    loading={deleting}
                    onClick={() => {
                      void (async () => {
                        try {
                          await onDelete(item);
                          setConfirmingDelete(false);
                          onOpenChange(false);
                        } catch {
                          // Caller/mutation handles error toast and keeps drawer open
                        }
                      })();
                    }}
                    size="sm"
                    variant="destructive"
                  >
                    <TrashBinMinimalisticIcon className="size-3.5" />
                    <span>{t("tasks.deleteTaskConfirm")}</span>
                  </Button>
                  <Button
                    disabled={pending || deleting}
                    onClick={() => setConfirmingDelete(false)}
                    size="sm"
                    variant="ghost"
                  >
                    {t("common.cancel")}
                  </Button>
                </>
              ) : (
                <Button
                  data-testid="task-detail-delete-btn"
                  disabled={pending || deleting}
                  onClick={() => setConfirmingDelete(true)}
                  size="sm"
                  variant="destructive-outline"
                >
                  <TrashBinMinimalisticIcon className="size-3.5" />
                  <span>{t("tasks.deleteTask")}</span>
                </Button>
              )}
            </div>
          )}
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            {t("common.cancel")}
          </Button>
          {!readonly && (
            <Button
              disabled={!titleDraft.trim() || pending || deleting}
              onClick={() => void handleSave()}
              size="sm"
            >
              {t("tasks.detailSaveButton")}
            </Button>
          )}
        </DrawerFooter>
      </DrawerPopup>
    </Drawer>
  );
}
