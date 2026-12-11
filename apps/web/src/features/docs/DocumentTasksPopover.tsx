import type { DocumentRecord, WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeTasks,
  useOptionalInkadeSdkContext,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { ArrowUpRightIcon, CheckSquareIcon, PlusIcon } from "@inkade/ui/icons";
import { QueryClientContext, useMutation, useQueryClient } from "@tanstack/react-query";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useContext, useEffect, useState } from "react";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  resolveTaskDisplayTitle,
} from "../shared/task-presenters.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

const EMPTY_TASKS: readonly WorkspaceTaskItem[] = [];

export interface DocumentTasksPopoverProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly onTasksPresenceChange?: ((hasTasks: boolean) => void) | undefined;
}

function resolveLinkedTaskScheduleLabel(
  item: WorkspaceTaskItem,
  todayStr: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string | null {
  if (item.node.scheduledDate) {
    return item.node.scheduledDate === todayStr
      ? t("tasks.todayBadge")
      : item.node.scheduledDate;
  }
  if (item.node.dueDate) {
    return t("tasks.dueBadge", { date: item.node.dueDate });
  }
  return null;
}

function LinkedTaskRow({
  item,
  todayStr,
  isReadOnly,
  pending,
  onToggle,
}: {
  readonly item: WorkspaceTaskItem;
  readonly todayStr: string;
  readonly isReadOnly: boolean;
  readonly pending: boolean;
  readonly onToggle: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const checked = item.node.checked === true;
  const title = resolveTaskDisplayTitle(item.node, t("common.untitled"));
  const priority = item.node.priority ?? "none";
  const scheduleLabel = resolveLinkedTaskScheduleLabel(item, todayStr, t);

  return (
    <div
      className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-muted/50"
      data-testid={`doc-linked-task-row-${item.node.id}`}
    >
      <Checkbox
        aria-label={t("tasks.toggleTaskAria", { title })}
        checked={checked}
        className="mt-0.5 shrink-0"
        disabled={isReadOnly || pending}
        onCheckedChange={(next) => onToggle(item, Boolean(next))}
      />
      <div className="min-w-0 flex-1">
        <p className={cn("break-words leading-snug text-foreground", checked && "text-muted-foreground line-through")}>
          {title}
        </p>
        {priority !== "none" || scheduleLabel ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {priority !== "none" ? (
              <Badge
                className={cn("h-4 px-1.5 text-[10px]", getTaskPriorityStyle(priority).pillClass)}
                size="sm"
              >
                {t(getTaskPriorityLabelKey(priority, true))}
              </Badge>
            ) : null}
            {scheduleLabel ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                {scheduleLabel}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function useDocumentLinkedTaskMutations(params: {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly onQuickAdded: () => void;
}) {
  const { doc, isReadOnly, todayStr, onQuickAdded } = params;
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  const toggleMutation = useMutation({
    networkMode: "always",
    mutationFn: async (vars: { readonly item: WorkspaceTaskItem; readonly nextChecked: boolean }) => {
      if (isReadOnly || !sdkCtx?.client) throw new Error("Read-only or client unavailable");
      const targetId = vars.item.taskId ?? vars.item.node.id;
      return sdkCtx.client.tasks.update(targetId, { checked: vars.nextChecked });
    },
    onSuccess: () => {
      void Promise.all([
        ...inkadeInvalidations.taskChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, { documentId: doc.id }),
      ]);
    },
    onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
  });

  const quickAddMutation = useMutation({
    mutationFn: async (title: string) => {
      if (isReadOnly || !sdkCtx?.client) throw new Error("Read-only or client unavailable");
      return sdkCtx.client.tasks.create({
        title,
        spaceId: doc.spaceId,
        sourceDocId: doc.id,
        parseQuickSyntax: true,
        referenceDate: todayStr,
      });
    },
    onSuccess: () => {
      onQuickAdded();
      void Promise.all([
        ...inkadeInvalidations.taskChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, { documentId: doc.id }),
      ]);
      inkadeNotifier.success(t("document.linkedTaskCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err),
  });

  return { canMutate: !isReadOnly && Boolean(sdkCtx?.client), toggleMutation, quickAddMutation };
}

function DocumentTasksPopoverPanel({
  tasks,
  doneCount,
  totalCount,
  todayStr,
  canMutate,
  togglePending,
  quickAddPending,
  quickAddDraft,
  hasRouter,
  onQuickAddDraftChange,
  onQuickAddSubmit,
  onToggleTask,
  onOpenTasksView,
}: {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly doneCount: number;
  readonly totalCount: number;
  readonly todayStr: string;
  readonly canMutate: boolean;
  readonly togglePending: boolean;
  readonly quickAddPending: boolean;
  readonly quickAddDraft: string;
  readonly hasRouter: boolean;
  readonly onQuickAddDraftChange: (value: string) => void;
  readonly onQuickAddSubmit: (event: React.FormEvent) => void;
  readonly onToggleTask: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onOpenTasksView: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <PopoverPopup
      align="start"
      className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2.5 p-3"
      collisionPadding={12}
      data-testid="doc-tasks-popover"
      sideOffset={6}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">
            {t("document.linkedTasksTitle")}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {doneCount}/{totalCount}
          </span>
        </div>
        {hasRouter ? (
          <Button
            className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            data-testid="doc-tasks-open-view-btn"
            onClick={onOpenTasksView}
            size="xs"
            type="button"
            variant="ghost"
          >
            <span>{t("nav.tasks")}</span>
            <ArrowUpRightIcon className="size-3" />
          </Button>
        ) : null}
      </div>

      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto pr-0.5">
        {tasks.map((item) => (
          <LinkedTaskRow
            isReadOnly={!canMutate}
            item={item}
            key={item.taskId ?? item.node.id}
            onToggle={onToggleTask}
            pending={togglePending}
            todayStr={todayStr}
          />
        ))}
      </div>

      {canMutate ? (
        <form className="flex items-center gap-1.5 border-t border-border/50 pt-2" onSubmit={onQuickAddSubmit}>
          <Input
            aria-label={t("tasks.quickAddPlaceholderCompact")}
            className="min-w-0 flex-1"
            data-testid="doc-tasks-quick-add-input"
            disabled={quickAddPending}
            onChange={(e) => onQuickAddDraftChange(e.target.value)}
            placeholder={t("tasks.quickAddPlaceholderCompact")}
            size="sm"
            type="text"
            value={quickAddDraft}
          />
          <Button
            aria-label={t("tasks.quickAddSubmit")}
            data-testid="doc-tasks-quick-add-submit"
            disabled={!quickAddDraft.trim() || quickAddPending}
            loading={quickAddPending}
            size="xs"
            type="submit"
            variant="secondary"
          >
            <PlusIcon className="size-3" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        </form>
      ) : null}
    </PopoverPopup>
  );
}

function ConnectedDocumentTasksPopover({
  doc,
  isReadOnly,
  onTasksPresenceChange,
}: DocumentTasksPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const [open, setOpen] = useState(false);
  const [quickAddDraft, setQuickAddDraft] = useState("");
  const todayStr = getTodayDailyDate();

  const tasksQuery = useInkadeTasks({ docId: doc.id, status: "all", limit: 100 });
  const tasks = tasksQuery.data ?? EMPTY_TASKS;

  useEffect(() => {
    onTasksPresenceChange?.(tasks.length > 0);
  }, [onTasksPresenceChange, tasks.length]);

  const { canMutate, toggleMutation, quickAddMutation } = useDocumentLinkedTaskMutations({
    doc,
    isReadOnly,
    todayStr,
    onQuickAdded: () => setQuickAddDraft(""),
  });

  if (tasks.length === 0) return null;

  const doneCount = tasks.filter((item) => item.node.checked === true).length;
  const totalCount = tasks.length;
  const allDone = doneCount === totalCount;

  const handleQuickAddSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    const trimmed = quickAddDraft.trim();
    if (!trimmed || quickAddMutation.isPending) return;
    quickAddMutation.mutate(trimmed);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <button
            aria-label={t("document.linkedTasksCount", { count: totalCount })}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-muted/55 px-2 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted"
            data-testid="doc-meta-tasks-pill"
            title={t("document.linkedTasksTitle")}
            type="button"
          />
        }
      >
        <CheckSquareIcon className={cn("size-3", allDone ? "text-success" : "text-muted-foreground")} />
        <span className="font-mono tabular-nums">
          {doneCount}/{totalCount}
        </span>
      </PopoverTrigger>
      <DocumentTasksPopoverPanel
        canMutate={canMutate}
        doneCount={doneCount}
        hasRouter={Boolean(router)}
        onOpenTasksView={() => {
          setOpen(false);
          if (router) void router.navigate({ to: "/tasks", search: { space: doc.spaceId } });
        }}
        onQuickAddDraftChange={setQuickAddDraft}
        onQuickAddSubmit={handleQuickAddSubmit}
        onToggleTask={(item, nextChecked) => toggleMutation.mutate({ item, nextChecked })}
        quickAddDraft={quickAddDraft}
        quickAddPending={quickAddMutation.isPending}
        tasks={tasks}
        todayStr={todayStr}
        togglePending={toggleMutation.isPending}
        totalCount={totalCount}
      />
    </Popover>
  );
}

/**
 * Quiet Document Hero linked-tasks progress pill (`☑ done/total`) and interactive popover.
 * Safely returns `null` when mounted outside `<InkadeSdkProvider>` / `<QueryClientProvider>` or when 0 tasks link to the document.
 */
export function DocumentTasksPopover(props: DocumentTasksPopoverProps): React.ReactElement | null {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useContext(QueryClientContext);

  if (!queryClient || (!sdkCtx?.client && !syncCtx?.replicaStore)) {
    return null;
  }

  return <ConnectedDocumentTasksPopover {...props} />;
}
