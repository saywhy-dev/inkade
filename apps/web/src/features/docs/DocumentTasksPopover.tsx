import {
  asTaskId,
  type DocumentRecord,
  type EntityLinkRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeEntityLinks,
  useInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
  useOptionalInkadeSdkContext,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { Badge, Button, Checkbox, cn, Input, Popover, PopoverPopup, PopoverTrigger, toastManager } from "@inkade/ui";
import { ArrowUpRightIcon, CheckSquareIcon, PlusIcon } from "@inkade/ui/icons";
import { QueryClientContext, useMutation } from "@tanstack/react-query";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useContext, useEffect, useMemo, useState } from "react";
import { getTaskPriorityLabelKey, getTaskPriorityStyle } from "../shared/task-presenters.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

const EMPTY_TASKS: readonly TaskRecord[] = [];
const EMPTY_LINKS: readonly EntityLinkRecord[] = [];
const EMPTY_STATES: readonly WorkflowStateRecord[] = [];

function notifyOfflineInfo(message: string): void {
  toastManager.add({ title: message, type: "info", timeout: 4000 });
}

function isPopoverOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return Boolean(engine && engine.getState().online === false) || (typeof navigator !== "undefined" && navigator.onLine === false);
}

export interface DocumentTasksPopoverProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly onTasksPresenceChange?: ((hasTasks: boolean) => void) | undefined;
}

function resolveLinkedTaskScheduleLabel(
  task: TaskRecord,
  todayStr: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string | null {
  if (task.scheduledDate) {
    return task.scheduledDate === todayStr ? t("tasks.todayBadge") : task.scheduledDate;
  }
  if (task.dueDate) {
    return t("tasks.dueBadge", { date: task.dueDate });
  }
  return null;
}

function isTaskCompleted(
  task: TaskRecord,
  stateById: ReadonlyMap<string, WorkflowStateRecord>,
): boolean {
  return task.completedAt !== null || stateById.get(task.statusId)?.category === "completed";
}

function LinkedTaskRow({
  task,
  checked,
  todayStr,
  isReadOnly,
  pending,
  onToggle,
}: {
  readonly task: TaskRecord;
  readonly checked: boolean;
  readonly todayStr: string;
  readonly isReadOnly: boolean;
  readonly pending: boolean;
  readonly onToggle: (task: TaskRecord, nextChecked: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const title = task.title.trim() || t("common.untitled");
  const scheduleLabel = resolveLinkedTaskScheduleLabel(task, todayStr, t);

  return (
    <div className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-muted/50" data-testid={`doc-linked-task-row-${task.id}`}>
      <Checkbox aria-label={t("tasks.toggleTaskAria", { title })} checked={checked} className="mt-0.5 shrink-0" disabled={isReadOnly || pending} onCheckedChange={(next) => onToggle(task, Boolean(next))} />
      <div className="min-w-0 flex-1">
        <p className={cn("break-words leading-snug text-foreground", checked && "text-muted-foreground line-through")}>{title}</p>
        {task.priority !== "none" || scheduleLabel ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {task.priority !== "none" ? (
              <Badge className={cn("h-4 px-1.5 text-[10px]", getTaskPriorityStyle(task.priority).pillClass)} size="sm">
                {t(getTaskPriorityLabelKey(task.priority, true))}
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

interface DocumentTasksPopoverPanelProps {
  readonly tasks: readonly TaskRecord[];
  readonly stateById: ReadonlyMap<string, WorkflowStateRecord>;
  readonly doneCount: number;
  readonly totalCount: number;
  readonly todayStr: string;
  readonly canMutate: boolean;
  readonly offlineQuickAddBlocked: boolean;
  readonly togglePending: boolean;
  readonly quickAddPending: boolean;
  readonly quickAddDraft: string;
  readonly hasRouter: boolean;
  readonly onQuickAddDraftChange: (value: string) => void;
  readonly onQuickAddSubmit: (event: React.FormEvent) => void;
  readonly onToggleTask: (task: TaskRecord, nextChecked: boolean) => void;
  readonly onOpenTasksView: () => void;
}

function DocumentTasksPopoverPanel(p: DocumentTasksPopoverPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <PopoverPopup align="start" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2.5 p-3" collisionPadding={12} data-testid="doc-tasks-popover" sideOffset={6}>
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">{t("document.linkedTasksTitle")}</span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{p.doneCount}/{p.totalCount}</span>
        </div>
        {p.hasRouter ? (
          <Button className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground" data-testid="doc-tasks-open-view-btn" onClick={p.onOpenTasksView} size="xs" type="button" variant="ghost">
            <span>{t("nav.tasks")}</span>
            <ArrowUpRightIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto pr-0.5">
        {p.tasks.map((task) => (
          <LinkedTaskRow
            checked={isTaskCompleted(task, p.stateById)}
            isReadOnly={!p.canMutate}
            key={task.id}
            onToggle={p.onToggleTask}
            pending={p.togglePending}
            task={task}
            todayStr={p.todayStr}
          />
        ))}
      </div>
      {p.canMutate ? (
        <div className="flex flex-col gap-1.5 border-t border-border/50 pt-2">
          <form className="flex items-center gap-1.5" onSubmit={p.onQuickAddSubmit}>
            <Input aria-label={t("tasks.quickAddPlaceholderCompact")} className="min-w-0 flex-1" data-testid="doc-tasks-quick-add-input" disabled={p.quickAddPending || p.offlineQuickAddBlocked} onChange={(e) => p.onQuickAddDraftChange(e.target.value)} placeholder={t("tasks.quickAddPlaceholderCompact")} size="sm" type="text" value={p.quickAddDraft} />
            <Button aria-label={t("tasks.quickAddSubmit")} data-testid="doc-tasks-quick-add-submit" disabled={!p.quickAddDraft.trim() || p.quickAddPending || p.offlineQuickAddBlocked} loading={p.quickAddPending} size="xs" type="submit" variant="secondary">
              <PlusIcon className="size-3" />
              <span>{t("tasks.quickAddSubmit")}</span>
            </Button>
          </form>
          {p.offlineQuickAddBlocked ? <p className="text-[11px] leading-snug text-muted-foreground" data-testid="doc-tasks-offline-hint">{t("tasks.quickAddOfflineUnavailable")}</p> : null}
        </div>
      ) : null}
    </PopoverPopup>
  );
}

function useLinkedDocumentTasksData(
  doc: DocumentRecord,
  isReadOnly: boolean,
  todayStr: string,
  onClearQuickAdd: () => void,
) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const localTasks = useLocalFirstTaskMutations();
  const inboundLinksQuery = useInkadeEntityLinks({ dstType: "document", dstId: doc.id });
  const outboundLinksQuery = useInkadeEntityLinks({ srcType: "document", srcId: doc.id });
  const tasksQuery = useInkadeTasks({ spaceId: doc.spaceId, includeCompleted: true, limit: 200 });
  const statesQuery = useInkadeWorkflowStates();
  const stateById = useMemo(() => new Map((statesQuery.data ?? EMPTY_STATES).map((s) => [s.id, s])), [statesQuery.data]);

  const linkedTasks = useMemo(() => {
    const linkedIds = new Set<string>();
    for (const link of inboundLinksQuery.data ?? EMPTY_LINKS) {
      if (link.srcType === "task" && link.dstId === doc.id) linkedIds.add(link.srcId);
    }
    for (const link of outboundLinksQuery.data ?? EMPTY_LINKS) {
      if (link.dstType === "task" && link.dstId && link.srcId === doc.id) linkedIds.add(link.dstId);
    }
    if (linkedIds.size === 0) return EMPTY_TASKS;
    return (tasksQuery.data ?? EMPTY_TASKS).filter((task) => task.trashedAt === null && linkedIds.has(task.id));
  }, [doc.id, inboundLinksQuery.data, outboundLinksQuery.data, tasksQuery.data]);

  const toggleMutation = useMutation({
    networkMode: "always",
    mutationFn: async (vars: { readonly task: TaskRecord; readonly nextChecked: boolean }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return localTasks.complete.mutateAsync({ taskId: vars.task.id, completed: vars.nextChecked, baseVersion: vars.task.version });
    },
    onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
  });

  const engine = syncCtx?.engine ?? null;
  const offlineQuickAddBlocked = isPopoverOfflineNow(engine) && !engine;
  const quickAddMutation = useMutation({
    networkMode: "always",
    mutationFn: async (title: string) => {
      if (isReadOnly) throw new Error("Read-only mode");
      if (isPopoverOfflineNow(engine) && !engine) { notifyOfflineInfo(t("tasks.quickAddOfflineUnavailable")); return { guardedOffline: true as const }; }
      await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: doc.id,
        relationKind: "derived_from",
        input: { spaceId: doc.spaceId, title, parseQuickSyntax: true, referenceDate: todayStr },
      });
      return { guardedOffline: false as const };
    },
    onSuccess: (res) => {
      if (res.guardedOffline) return;
      onClearQuickAdd();
      inkadeNotifier.success(isPopoverOfflineNow(engine) ? t("desktop.offlineQueuedStatus") : t("document.linkedTaskCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err),
  });
  return { stateById, linkedTasks, toggleMutation, quickAddMutation, offlineQuickAddBlocked };
}

function ConnectedDocumentTasksPopover({ doc, isReadOnly, onTasksPresenceChange }: DocumentTasksPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const [open, setOpen] = useState(false);
  const [quickAddDraft, setQuickAddDraft] = useState("");
  const todayStr = getTodayDailyDate();
  const { stateById, linkedTasks, toggleMutation, quickAddMutation, offlineQuickAddBlocked } =
    useLinkedDocumentTasksData(doc, isReadOnly, todayStr, () => setQuickAddDraft(""));

  useEffect(() => {
    onTasksPresenceChange?.(linkedTasks.length > 0);
  }, [linkedTasks.length, onTasksPresenceChange]);

  const canMutate = !isReadOnly && (Boolean(sdkCtx?.client) || Boolean(syncCtx?.engine));
  if (linkedTasks.length === 0) return null;

  const doneCount = linkedTasks.filter((task) => isTaskCompleted(task, stateById)).length;
  const totalCount = linkedTasks.length;

  const handleQuickAddSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (offlineQuickAddBlocked) { notifyOfflineInfo(t("tasks.quickAddOfflineUnavailable")); return; }
    const trimmed = quickAddDraft.trim();
    if (!trimmed || quickAddMutation.isPending) return;
    quickAddMutation.mutate(trimmed);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={<button aria-label={`${t("document.linkedTasksTitle")} ${doneCount}/${totalCount}`} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-muted/55 px-2 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted" data-testid="doc-meta-tasks-pill" title={t("document.linkedTasksTitle")} type="button" />}>
        <CheckSquareIcon className={cn("size-3", doneCount === totalCount ? "text-success" : "text-muted-foreground")} />
        <span className="font-mono tabular-nums">{doneCount}/{totalCount}</span>
      </PopoverTrigger>
      <DocumentTasksPopoverPanel
        canMutate={canMutate}
        doneCount={doneCount}
        hasRouter={Boolean(router)}
        offlineQuickAddBlocked={offlineQuickAddBlocked}
        onOpenTasksView={() => { setOpen(false); if (router) void router.navigate({ to: "/tasks", search: { space: doc.spaceId } }); }}
        onQuickAddDraftChange={setQuickAddDraft}
        onQuickAddSubmit={handleQuickAddSubmit}
        onToggleTask={(task, nextChecked) => toggleMutation.mutate({ task: { ...task, id: asTaskId(task.id) }, nextChecked })}
        quickAddDraft={quickAddDraft}
        quickAddPending={quickAddMutation.isPending}
        stateById={stateById}
        tasks={linkedTasks}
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
