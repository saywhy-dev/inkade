import { parseIsoToLocalCalendarDate, parseQuickTaskSyntax, type DocumentRecord, type UpdateTaskInput, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { isOfflineOrNetworkFailure, useInkadeTasks, useLocalFirstMarkdownTaskPatch, useLocalFirstOutlineBatch, useOptionalInkadeSdkContext, useOptionalSyncEngine } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { Badge, Button, Checkbox, cn, Input, Popover, PopoverPopup, PopoverTrigger, toastManager } from "@inkade/ui";
import { ArrowUpRightIcon, CheckSquareIcon, PlusIcon } from "@inkade/ui/icons";
import type { QueryClient } from "@tanstack/react-query";
import { QueryClientContext, useMutation, useQueryClient } from "@tanstack/react-query";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useContext, useEffect, useState } from "react";
import { getTaskPriorityLabelKey, getTaskPriorityStyle, resolveTaskDisplayTitle } from "../shared/task-presenters.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { applyTaskPatchToNode, buildMarkdownTaskSelector, buildOutlineNodeUpdateOp, isMarkdownTaskNodeOrItem, patchTasksQueryCaches, runTaskMutationOnlineWithLocalFirstFallback } from "../tasks/tasks-local-first-helpers.ts";

const EMPTY_TASKS: readonly WorkspaceTaskItem[] = [];

function notifyOfflineInfo(message: string): void {
  toastManager.add({ title: message, type: "info", timeout: 4000 });
}

function isPopoverOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return Boolean(engine && engine.getState().online === false) || (typeof navigator !== "undefined" && navigator.onLine === false);
}

async function patchTaskLocalFirst(params: {
  readonly item: WorkspaceTaskItem;
  readonly patch: UpdateTaskInput;
  readonly queryClient: QueryClient;
  readonly patchMarkdown: ReturnType<typeof useLocalFirstMarkdownTaskPatch>["mutateAsync"];
  readonly patchOutline: ReturnType<typeof useLocalFirstOutlineBatch>["mutateAsync"];
}): Promise<{ readonly localOnly: true }> {
  const { item, patch, queryClient, patchMarkdown, patchOutline } = params;
  const targetId = item.taskId ?? item.node.id;
  if (isMarkdownTaskNodeOrItem(item.node, item)) {
    await patchMarkdown({ documentId: item.document.id, selector: buildMarkdownTaskSelector(item.node, item), patch, taskId: targetId });
  } else {
    await patchOutline({
      documentId: item.document.id,
      ...(item.document.dailyDate ? { dailyDate: item.document.dailyDate } : {}),
      operations: [buildOutlineNodeUpdateOp(item.node.id, patch)],
    });
  }
  patchTasksQueryCaches(queryClient, (entry) =>
    entry.node.id === item.node.id || entry.taskId === targetId ? { ...entry, node: applyTaskPatchToNode(entry.node, patch) } : entry,
  );
  return { localOnly: true };
}

async function createOutlineTaskLocalFirst(params: {
  readonly doc: DocumentRecord;
  readonly rawTitle: string;
  readonly todayStr: string;
  readonly queryClient: QueryClient;
  readonly createBatch: ReturnType<typeof useLocalFirstOutlineBatch>["mutateAsync"];
}): Promise<{ readonly localOnly: true; readonly guardedOffline: false }> {
  const { doc, rawTitle, todayStr, queryClient, createBatch } = params;
  const parsed = parseQuickTaskSyntax(rawTitle, parseIsoToLocalCalendarDate(todayStr));
  const contentMarkdown = parsed.title.trim() || rawTitle.trim();
  const tempId = `tmp_doc_task_${Date.now().toString(36)}`;
  const res = await createBatch({
    documentId: doc.id,
    ...(doc.dailyDate ? { dailyDate: doc.dailyDate } : {}),
    operations: [{
      op: "create", tempId, contentMarkdown, checked: false,
      scheduledDate: parsed.scheduledDate ?? doc.dailyDate ?? null,
      ...(parsed.scheduledSlot ? { scheduledSlot: parsed.scheduledSlot } : {}),
      ...(parsed.scheduledStartMin !== undefined ? { scheduledStartMin: parsed.scheduledStartMin } : {}),
      ...(parsed.priority ? { priority: parsed.priority } : {}),
      ...(parsed.dueDate !== undefined ? { dueDate: parsed.dueDate } : {}),
    }],
  });
  const createdId = res.tempIdMap[tempId];
  const node = (createdId ? res.nodes.find((n) => n.id === createdId) : undefined) ?? res.nodes.find((n) => n.contentMarkdown === contentMarkdown);
  if (node) {
    const item: WorkspaceTaskItem = {
      sourceEngine: "outline", taskId: node.id, node, bindings: [],
      document: { id: doc.id, title: doc.title, kind: doc.kind, spaceId: doc.spaceId, dailyDate: doc.dailyDate ?? null, tags: doc.tags },
    };
    queryClient.setQueryData<readonly WorkspaceTaskItem[]>(inkadeQueryKeys.tasks({ docId: doc.id, status: "all", limit: 100 }), (prev) => [...(prev ?? []), item]);
  }
  return { localOnly: true, guardedOffline: false };
}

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
    <div className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-muted/50" data-testid={`doc-linked-task-row-${item.node.id}`}>
      <Checkbox aria-label={t("tasks.toggleTaskAria", { title })} checked={checked} className="mt-0.5 shrink-0" disabled={isReadOnly || pending} onCheckedChange={(next) => onToggle(item, Boolean(next))} />
      <div className="min-w-0 flex-1">
        <p className={cn("break-words leading-snug text-foreground", checked && "text-muted-foreground line-through")}>{title}</p>
        {priority !== "none" || scheduleLabel ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {priority !== "none" ? <Badge className={cn("h-4 px-1.5 text-[10px]", getTaskPriorityStyle(priority).pillClass)} size="sm">{t(getTaskPriorityLabelKey(priority, true))}</Badge> : null}
            {scheduleLabel ? <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">{scheduleLabel}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function useLinkedTaskToggleMutation(doc: DocumentRecord, isReadOnly: boolean) {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const localMarkdownTaskPatch = useLocalFirstMarkdownTaskPatch();
  const localOutlineBatch = useLocalFirstOutlineBatch();

  return useMutation({
    networkMode: "always",
    mutationFn: async (vars: { readonly item: WorkspaceTaskItem; readonly nextChecked: boolean }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const engine = syncCtx?.engine ?? null;
      const client = sdkCtx?.client ?? null;
      const targetId = vars.item.taskId ?? vars.item.node.id;
      const patch: UpdateTaskInput = { checked: vars.nextChecked, completed: vars.nextChecked };
      const runLocalFirst = () => patchTaskLocalFirst({
        item: vars.item, patch, queryClient,
        patchMarkdown: localMarkdownTaskPatch.mutateAsync, patchOutline: localOutlineBatch.mutateAsync,
      });

      if (!engine && isPopoverOfflineNow(null)) {
        notifyOfflineInfo(t("auth.offlineModeDescription"));
        return { localOnly: true as const };
      }
      if (!client) {
        if (!engine) throw new Error("Client and sync engine unavailable");
        return runLocalFirst();
      }
      return runTaskMutationOnlineWithLocalFirstFallback<{ readonly localOnly: boolean }>({
        engine,
        runOnline: async () => { await client.tasks.update(targetId, { checked: vars.nextChecked }); return { localOnly: false }; },
        runLocalFirst,
      });
    },
    onSuccess: (res) => {
      if (res.localOnly) return;
      void Promise.all([...inkadeInvalidations.taskChanged(queryClient), ...inkadeInvalidations.documentChanged(queryClient, { documentId: doc.id })]);
    },
    onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
  });
}

function useLinkedTaskQuickAddMutation(params: {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly onQuickAdded: () => void;
}) {
  const { doc, isReadOnly, todayStr, onQuickAdded } = params;
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const engine = syncCtx?.engine ?? null;
  const canCreateOutlineOffline = doc.kind === "outline" && Boolean(engine);
  const offlineQuickAddBlocked = isPopoverOfflineNow(engine) && !canCreateOutlineOffline;

  const quickAddMutation = useMutation({
    networkMode: "always",
    mutationFn: async (title: string) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const fallbackOrGuard = async () => {
        if (canCreateOutlineOffline) {
          return createOutlineTaskLocalFirst({ doc, rawTitle: title, todayStr, queryClient, createBatch: localOutlineBatch.mutateAsync });
        }
        notifyOfflineInfo(t("tasks.quickAddOfflineUnavailable"));
        return { localOnly: true as const, guardedOffline: true as const };
      };
      if (isPopoverOfflineNow(engine)) return fallbackOrGuard();
      if (!sdkCtx?.client) {
        if (canCreateOutlineOffline) return fallbackOrGuard();
        throw new Error("Client unavailable");
      }
      try {
        await sdkCtx.client.tasks.create({ title, spaceId: doc.spaceId, sourceDocId: doc.id, parseQuickSyntax: true, referenceDate: todayStr });
        return { localOnly: false as const, guardedOffline: false as const };
      } catch (err) {
        if (isOfflineOrNetworkFailure(err, engine)) return fallbackOrGuard();
        throw err;
      }
    },
    onSuccess: (res) => {
      if (res.guardedOffline) return;
      onQuickAdded();
      if (res.localOnly) { inkadeNotifier.success(t("desktop.offlineQueuedStatus")); return; }
      void Promise.all([...inkadeInvalidations.taskChanged(queryClient), ...inkadeInvalidations.documentChanged(queryClient, { documentId: doc.id })]);
      inkadeNotifier.success(t("document.linkedTaskCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err),
  });

  return { offlineQuickAddBlocked, quickAddMutation };
}

interface DocumentTasksPopoverPanelProps {
  readonly tasks: readonly WorkspaceTaskItem[];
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
  readonly onToggleTask: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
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
        {p.tasks.map((item) => (
          <LinkedTaskRow isReadOnly={!p.canMutate} item={item} key={item.taskId ?? item.node.id} onToggle={p.onToggleTask} pending={p.togglePending} todayStr={p.todayStr} />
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

function ConnectedDocumentTasksPopover({ doc, isReadOnly, onTasksPresenceChange }: DocumentTasksPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const [open, setOpen] = useState(false);
  const [quickAddDraft, setQuickAddDraft] = useState("");
  const todayStr = getTodayDailyDate();
  const tasksQuery = useInkadeTasks({ docId: doc.id, status: "all", limit: 100 });
  const tasks = tasksQuery.data ?? EMPTY_TASKS;

  useEffect(() => {
    onTasksPresenceChange?.(tasks.length > 0);
  }, [onTasksPresenceChange, tasks.length]);

  const toggleMutation = useLinkedTaskToggleMutation(doc, isReadOnly);
  const { offlineQuickAddBlocked, quickAddMutation } = useLinkedTaskQuickAddMutation({
    doc, isReadOnly, todayStr, onQuickAdded: () => setQuickAddDraft(""),
  });
  const canMutate = !isReadOnly && (Boolean(sdkCtx?.client) || Boolean(syncCtx?.engine));

  if (tasks.length === 0) return null;

  const doneCount = tasks.filter((item) => item.node.checked === true).length;
  const totalCount = tasks.length;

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
        canMutate={canMutate} doneCount={doneCount} hasRouter={Boolean(router)} offlineQuickAddBlocked={offlineQuickAddBlocked}
        onOpenTasksView={() => { setOpen(false); if (router) void router.navigate({ to: "/tasks", search: { space: doc.spaceId } }); }}
        onQuickAddDraftChange={setQuickAddDraft} onQuickAddSubmit={handleQuickAddSubmit}
        onToggleTask={(item, nextChecked) => toggleMutation.mutate({ item, nextChecked })}
        quickAddDraft={quickAddDraft} quickAddPending={quickAddMutation.isPending}
        tasks={tasks} todayStr={todayStr} togglePending={toggleMutation.isPending} totalCount={totalCount}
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
