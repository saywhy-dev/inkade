import {
  asTaskId,
  CORE_ENTITY_TYPES,
  TASK_PRIORITIES,
  WORKFLOW_STATE_CATEGORIES,
  type DocumentRecord,
  type EntityLinkRecord,
  type TaskRecord,
  type WorkflowStateRecord,
  ENTITY_LINK_RELATION_KINDS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeEntityLinks,
  useInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { Badge, Button, Checkbox, cn, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import { ArrowUpRightIcon, CheckSquareIcon } from "@inkade/ui/icons";
import { QueryClientContext, useMutation } from "@tanstack/react-query";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useContext, useEffect, useMemo, useState } from "react";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import { getTaskPriorityLabelKey, getTaskPriorityStyle } from "../shared/task-presenters.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { QuickCapturePrefill } from "../../components/quick-capture/quick-capture-types.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { resolveTaskComposerIntent } from "../tasks/composer/task-composer-intent.ts";
import { TaskComposer } from "../tasks/composer/TaskComposer.tsx";
import type { TaskComposerExpandPayload } from "../tasks/composer/useTaskComposerState.ts";

const EMPTY_TASKS: readonly TaskRecord[] = [];
const EMPTY_LINKS: readonly EntityLinkRecord[] = [];
const EMPTY_STATES: readonly WorkflowStateRecord[] = [];

function notifyOfflineInfo(message: string): void {
  inkadeNotifier.info(message);
}

function isPopoverOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return isSyncOfflineNow(engine);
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
  return task.completedAt !== null || stateById.get(task.statusId)?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed;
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
      <div className="flex h-4 shrink-0 items-center">
        <Checkbox aria-label={t("tasks.toggleTaskAria", { title })} checked={checked} disabled={isReadOnly || pending} onCheckedChange={(next) => onToggle(task, Boolean(next))} />
      </div>
      <div className="min-w-0 flex-1">
        <p className={cn("break-words leading-snug text-foreground", checked && "text-muted-foreground line-through")}>{title}</p>
        {task.priority !== TASK_PRIORITIES.byKey.None || scheduleLabel ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {task.priority !== TASK_PRIORITIES.byKey.None ? (
              <Badge className={getTaskPriorityStyle(task.priority).pillClass} size="sm" variant="outline">
                {t(getTaskPriorityLabelKey(task.priority, true))}
              </Badge>
            ) : null}
            {scheduleLabel ? (
              <Badge className="tabular-nums text-muted-foreground" size="sm" variant="secondary">
                {scheduleLabel}
              </Badge>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface DocumentTasksPopoverPanelProps {
  readonly docSpaceId: DocumentRecord["spaceId"];
  readonly tasks: readonly TaskRecord[];
  readonly stateById: ReadonlyMap<string, WorkflowStateRecord>;
  readonly doneCount: number;
  readonly totalCount: number;
  readonly todayStr: string;
  readonly canMutate: boolean;
  readonly offlineQuickAddBlocked: boolean;
  readonly togglePending: boolean;
  readonly quickAddPending: boolean;
  readonly hasRouter: boolean;
  readonly referenceDate: string;
  readonly onQuickAddSubmit: (draft: {
    readonly rawText: string;
    readonly dismissedTokenIds: readonly string[];
    readonly descriptionMarkdown: string;
  }) => void;
  readonly onExpandToQuickCapture: (payload: TaskComposerExpandPayload) => void;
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
          <span className="text-[11px] tabular-nums text-muted-foreground">{p.doneCount}/{p.totalCount}</span>
        </div>
        {p.hasRouter ? (
          <Button className="gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground" data-testid="doc-tasks-open-view-btn" onClick={p.onOpenTasksView} size="xs" type="button" variant="ghost">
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
          <TaskComposer
            className="[&_[data-control-family=field][data-control=true]]:rounded-md"
            contextDefaults={{ spaceId: p.docSpaceId }}
            disabled={p.quickAddPending || p.offlineQuickAddBlocked}
            inputTestId="doc-tasks-quick-add-input"
            isPending={p.quickAddPending}
            onExpandToQuickCapture={p.onExpandToQuickCapture}
            onSubmit={(payload) => p.onQuickAddSubmit(payload)}
            placeholder={t("document.linkedTaskPlaceholder")}
            referenceDate={p.referenceDate}
            showDatePill={false}
            showNotesToggle={false}
            size="xs"
            submitTestId="doc-tasks-quick-add-submit"
            variant="popover"
          />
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
) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const localTasks = useLocalFirstTaskMutations();
  const inboundLinksQuery = useInkadeEntityLinks({ dstType: CORE_ENTITY_TYPES.byKey.Document, dstId: doc.id });
  const outboundLinksQuery = useInkadeEntityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Document, srcId: doc.id });
  const tasksQuery = useInkadeTasks({ includeCompleted: true, limit: 200 });
  const statesQuery = useInkadeWorkflowStates();
  const stateById = useMemo(() => new Map((statesQuery.data ?? EMPTY_STATES).map((s) => [s.id, s])), [statesQuery.data]);

  const linkedTasks = useMemo(() => {
    const linkedIds = new Set<string>();
    for (const link of inboundLinksQuery.data ?? EMPTY_LINKS) {
      if (link.srcType === CORE_ENTITY_TYPES.byKey.Task && link.dstId === doc.id) linkedIds.add(link.srcId);
    }
    for (const link of outboundLinksQuery.data ?? EMPTY_LINKS) {
      if (link.dstType === CORE_ENTITY_TYPES.byKey.Task && link.dstId && link.srcId === doc.id) linkedIds.add(link.dstId);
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
    mutationFn: async (draft: {
      readonly rawText: string;
      readonly dismissedTokenIds: readonly string[];
      readonly descriptionMarkdown: string;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      if (isPopoverOfflineNow(engine) && !engine) { notifyOfflineInfo(t("tasks.quickAddOfflineUnavailable")); return { guardedOffline: true as const }; }
      const intent = resolveTaskComposerIntent({
        rawText: draft.rawText,
        referenceDate: todayStr,
        contextDefaults: { spaceId: doc.spaceId },
        ...(draft.dismissedTokenIds.length > 0 ? { dismissedTokenIds: draft.dismissedTokenIds } : {}),
      });
      const fields = intent.fields;
      await localTasks.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: doc.id,
        sourceSpaceId: doc.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom,
        input: {
          spaceId: doc.spaceId,
          title: intent.title.trim() || draft.rawText.trim(),
          ...(draft.descriptionMarkdown.trim()
            ? { descriptionMarkdown: draft.descriptionMarkdown.trim() }
            : {}),
          scheduledDate: fields.scheduledDate,
          scheduledSlot: fields.scheduledSlot,
          scheduledStartMin: fields.scheduledStartMin,
          durationMin: fields.durationMin,
          dueDate: fields.dueDate,
          dueTimeMin: fields.dueTimeMin,
          priority: fields.priority,
          recurrenceRule: fields.recurrenceRule,
          ...(fields.tags.length > 0 ? { tags: [...fields.tags] } : {}),
          parseQuickSyntax: false,
          referenceDate: todayStr,
        },
      });
      return { guardedOffline: false as const };
    },
    onSuccess: (res) => {
      if (res.guardedOffline) return;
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
  const todayStr = getTodayDailyDate();
  const { stateById, linkedTasks, toggleMutation, quickAddMutation, offlineQuickAddBlocked } =
    useLinkedDocumentTasksData(doc, isReadOnly, todayStr);

  useEffect(() => {
    onTasksPresenceChange?.(linkedTasks.length > 0);
  }, [linkedTasks.length, onTasksPresenceChange]);

  const canMutate = !isReadOnly && (Boolean(sdkCtx?.client) || Boolean(syncCtx?.engine));
  if (linkedTasks.length === 0 && !canMutate) return null;

  const doneCount = linkedTasks.filter((task) => isTaskCompleted(task, stateById)).length;
  const totalCount = linkedTasks.length;
  const isEmpty = totalCount === 0;
  const triggerAriaLabel = isEmpty
    ? t("document.addLinkedTaskAction")
    : `${t("document.linkedTasksTitle")} ${doneCount}/${totalCount}`;

  const handleQuickAddSubmit = (draft: {
    readonly rawText: string;
    readonly dismissedTokenIds: readonly string[];
    readonly descriptionMarkdown: string;
  }): void => {
    if (offlineQuickAddBlocked) { notifyOfflineInfo(t("tasks.quickAddOfflineUnavailable")); return; }
    if (!draft.rawText.trim() || quickAddMutation.isPending) return;
    quickAddMutation.mutate(draft);
  };

  const handleExpandToQuickCapture = (payload: TaskComposerExpandPayload): void => {
    setOpen(false);
    const prefill: QuickCapturePrefill = {
      ...payload.prefill,
      spaceId: doc.spaceId,
      linkedDocumentId: doc.id,
    };
    useWorkspaceShellStore.getState().openQuickCapture(prefill);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={<Button aria-label={triggerAriaLabel} className={cn("rounded-[var(--nest-radius,var(--pill-radius))] px-2 text-xs", isEmpty ? "text-muted-foreground hover:text-foreground" : "text-foreground/85")} data-testid="doc-meta-tasks-pill" size="xs" title={t("document.linkedTasksTitle")} type="button" variant={isEmpty ? "ghost" : "secondary"} />}>
        <CheckSquareIcon className={cn("size-3", totalCount > 0 && doneCount === totalCount ? "text-success" : "text-muted-foreground")} />
        {isEmpty ? (
          <span>{t("document.addLinkedTaskAction")}</span>
        ) : (
          <span className="tabular-nums">{doneCount}/{totalCount}</span>
        )}
      </PopoverTrigger>
      <DocumentTasksPopoverPanel
        canMutate={canMutate}
        docSpaceId={doc.spaceId}
        doneCount={doneCount}
        hasRouter={Boolean(router)}
        offlineQuickAddBlocked={offlineQuickAddBlocked}
        onExpandToQuickCapture={handleExpandToQuickCapture}
        onOpenTasksView={() => { setOpen(false); if (router) void router.navigate({ to: "/tasks", search: { space: doc.spaceId } }); }}
        onQuickAddSubmit={handleQuickAddSubmit}
        onToggleTask={(task, nextChecked) => toggleMutation.mutate({ task: { ...task, id: asTaskId(task.id) }, nextChecked })}
        quickAddPending={quickAddMutation.isPending}
        referenceDate={todayStr}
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
 * Quiet Document Hero linked-tasks trigger (`Add task` ghost action when empty and editable;
 * `done/total` progress pill when tasks are linked) and interactive popover.
 * Safely returns `null` when mounted outside `<InkadeSdkProvider>` / `<QueryClientProvider>`,
 * or when read-only with 0 linked tasks.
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
