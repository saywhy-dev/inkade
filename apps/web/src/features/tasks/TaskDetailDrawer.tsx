import {
  ACTION_SAFETY_POLICIES,
  DEFAULT_HOST_KIND,
  extractWikilinks,
  formatHostDisplayName,
  resolveDocumentDisplayTitle,
  resolveTaskActionContract,
  TASK_ACTION_CONTRACTS,
  type AdeKind,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type EntityCommentId,
  type ProjectRecord,
  type Space,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkflowStateRecord,
  type WorkspaceMember,
  BRIDGE_SESSION_STATUSES,
} from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDelegateTaskMutation,
  useInkadeBridgeSessions,
  useInkadeTask,
} from "@inkade/client-runtime";
import {
  Button,
  cn,
  ConfirmActionDialog,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DocumentKindIcon,
  Drawer,
  DrawerPanel,
  DrawerPopup,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  GridDisclosure,
  InlineCallout,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Skeleton,
  StatusDot,
  useSaveFlushHandler,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  HOST_BRAND_REGISTRY,
  Link2Icon,
  SidebarRightIcon,
  SlidersHorizontalIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAppNavigation,
  useOptionalRouterPeekLocation,
} from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { parseSidePeekDocParam } from "../shell/route-search.ts";
import { TaskDetailCommentsSection } from "./components/TaskDetailCommentsSection.tsx";
import { TaskDetailHeader } from "./components/TaskDetailHeader.tsx";
import { TaskDetailLinksAndProperties } from "./components/TaskDetailLinksAndProperties.tsx";
import { TaskDetailNotesPanel } from "./components/TaskDetailNotesPanel.tsx";
import { TaskDetailPropertyStrip } from "./components/TaskDetailPropertyStrip.tsx";
import { RecurrencePropertyPill, TaskMilestoneSelectorField } from "./components/TaskPropertyMoreGroup.tsx";
import { TaskDetailSubtasksSection } from "./components/TaskDetailSubtasksSection.tsx";
import { TaskTrackingChip } from "./components/TaskDetailTrackingSection.tsx";
import { TaskDualTrackSection } from "./components/TaskDualTrackSection.tsx";
import { useTaskDraftAutosave } from "./hooks/useTaskDraftAutosave.ts";

export interface TaskDetailDrawerProps {
  readonly task: TaskRecord | null;
  readonly parentTask?: TaskRecord | undefined;
  readonly open: boolean;
  readonly todayDate: string;
  readonly loading?: boolean | undefined;
  readonly unavailable?: boolean | undefined;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
  readonly onBackToSource?: (() => void) | undefined;
  readonly readonly?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly deleting?: boolean | undefined;
  readonly convertingNoteToDoc?: boolean | undefined;
  readonly space?: Space | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly members?: readonly WorkspaceMember[] | undefined;
  readonly membersLoaded?: boolean | undefined;
  readonly subtasks?: readonly TaskRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly workspaceDocs?: readonly DocumentSummary[] | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (task: TaskRecord, patch: UpdateTaskInput) => void | Promise<void>;
  readonly onToggleComplete?: ((task: TaskRecord, nextCompleted: boolean) => void) | undefined;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onDelete?: ((task: TaskRecord) => void | Promise<void>) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onConvertNoteToDoc?:
    | ((task: TaskRecord, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onSelectSubtask?: ((subtask: TaskRecord) => void) | undefined;
  readonly onSelectParentTask?: ((parentTaskId: TaskId) => void) | undefined;
  readonly finalFocus?: React.ComponentProps<typeof DrawerPopup>["finalFocus"] | undefined;
}

function collectLinkedWorkspaceDocs(
  texts: readonly string[],
  workspaceDocs: readonly DocumentSummary[],
): readonly DocumentSummary[] {
  if (workspaceDocs.length === 0) return [];
  const seen = new Set<string>();
  const matched: DocumentSummary[] = [];
  for (const text of texts) {
    if (!text.includes("[[")) continue;
    for (const link of extractWikilinks(text)) {
      const target = link.targetSlugOrTitle.trim();
      if (!target || target.startsWith("ade:")) continue;
      const doc = findWorkspaceDocByTarget(workspaceDocs, target, (d) => resolveDocumentDisplayTitle(d, ""));
      if (!doc || seen.has(doc.id)) continue;
      seen.add(doc.id);
      matched.push(doc);
    }
  }
  return matched;
}

function TaskLinkedDocumentsStrip({
  linkedDocs,
  onOpen,
  onSidePeek,
}: {
  readonly linkedDocs: readonly DocumentSummary[];
  readonly onOpen: (docId: DocumentId) => void;
  readonly onSidePeek: (docId: DocumentId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (linkedDocs.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="task-detail-linked-docs">
      <Link2Icon aria-label={t("inspector.outboundRelations")} className="size-3.5 shrink-0 text-muted-foreground" />
      {linkedDocs.map((doc) => (
        <div className="inline-flex max-w-full items-center gap-0.5 rounded-md border border-border/70 bg-muted/30 py-0.5 pr-1 pl-2 text-xs" key={doc.id}>
          <button className="flex min-w-0 cursor-pointer items-center gap-1 text-left text-foreground hover:underline" data-testid={`task-linked-doc-${doc.id}`} onClick={() => onOpen(doc.id)} type="button">
            <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={doc.kind} size="xs" />
            <span className="max-w-44 truncate">{resolveDocumentDisplayTitle(doc, t("common.untitled"))}</span>
          </button>
          <Button aria-label={t("document.openInSidePeek")} data-testid={`task-linked-doc-side-peek-${doc.id}`} onClick={() => onSidePeek(doc.id)} size="icon-xs" title={t("document.openInSidePeek")} type="button" variant="ghost">
            <SidebarRightIcon className="size-3" />
          </Button>
        </div>
      ))}
    </div>
  );
}

function TaskDetailTitleField({
  task,
  titleDraft,
  readonly,
  spaces,
  workspaceDocs,
  onBlur,
  onChange,
  onOpenDocument,
  onFocusNote,
}: {
  readonly task: TaskRecord;
  readonly titleDraft: string;
  readonly readonly: boolean;
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onBlur: () => void;
  readonly onChange: (nextTitle: string) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onFocusNote: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="min-w-0">
      {readonly ? (
        <div className="text-base font-semibold leading-snug text-foreground">
          <InkadeInlineMarkdown text={titleDraft} />
        </div>
      ) : (
        <RichMarkdownComposer
          ariaLabel={t("tasks.detailTitleLabel")}
          docId={task.id}
          editorClassName="text-base font-semibold leading-snug text-foreground [&_p]:my-0"
          key={`task-title-${task.id}`}
          minRows={1}
          onBlur={onBlur}
          onChange={(md) => onChange(md.replace(/\n+/g, " "))}
          onOpenDocument={onOpenDocument}
          onSubmit={() => {
            onBlur();
            onFocusNote();
          }}
          placeholder={t("tasks.detailTitlePlaceholder")}
          preset="inline"
          spaces={spaces}
          testId="task-detail-title-composer"
          value={titleDraft}
          variant="borderless"
          workspaceDocs={workspaceDocs}
        />
      )}
    </div>
  );
}

function TaskDetailDrawerBody({
  task,
  todayDate,
  readonly,
  projects,
  workflowStates,
  spaces,
  members,
  membersLoaded = false,
  subtasks,
  bindings,
  workspaceDocs,
  focusedCommentId,
  autosave,
  linkedDocs,
  noteComposerRef,
  blockedTaskId,
  onClearBlocked,
  onOpenChange,
  onOpenBinding,
  onSelectSubtask,
  openLinkedDoc,
  openDocInSidePeek,
}: {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly projects: readonly ProjectRecord[];
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly spaces: readonly Space[];
  readonly members: readonly WorkspaceMember[];
  readonly membersLoaded?: boolean | undefined;
  readonly subtasks: readonly TaskRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly focusedCommentId: EntityCommentId | null;
  readonly autosave: ReturnType<typeof useTaskDraftAutosave>;
  readonly linkedDocs: readonly DocumentSummary[];
  readonly noteComposerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly blockedTaskId: TaskId | null;
  readonly onClearBlocked: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onSelectSubtask?: ((subtask: TaskRecord) => void) | undefined;
  readonly openLinkedDoc: (docId: DocumentId) => void;
  readonly openDocInSidePeek: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [morePropertiesOpen, setMorePropertiesOpen] = useState(() =>
    Boolean(task.delegatedBindingId),
  );
  const morePropertiesSectionRef = useRef<HTMLElement | null>(null);
  // Progressive disclosure at the bottom of a scrollable drawer must reveal what it just opened:
  // without this the assignee / delegate row stays below the 390px viewport edge and is untappable.
  useEffect(() => {
    if (morePropertiesOpen) morePropertiesSectionRef.current?.scrollIntoView({ block: "nearest" });
  }, [morePropertiesOpen]);

  return (
    <DrawerPanel className="flex min-w-0 flex-col gap-4">
      {blockedTaskId !== null && blockedTaskId === task.id ? (
        <InlineCallout
          actions={
            <div className="flex flex-wrap items-center gap-1">
              <Button
                data-testid="task-close-copy-draft-btn"
                onClick={() => {
                  const payload = [autosave.titleDraft, autosave.noteDraft].filter(Boolean).join("\n\n");
                  void navigator.clipboard?.writeText(payload).then(
                    () => inkadeNotifier.success(t("entities.draftCopiedToast")),
                    () => undefined,
                  );
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("entities.copyDraftAction")}
              </Button>
              <Button
                onClick={() => {
                  autosave.discardPendingTextEdits();
                  autosave.resetSaveIndicator();
                  onClearBlocked();
                  onOpenChange(false);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("tasks.closeDiscardChanges")}
              </Button>
            </div>
          }
          className="flex-wrap justify-between px-2.5 py-1.5"
          role="alert"
          tone="danger"
        >
          {t("tasks.closeSaveFailedHint")}
        </InlineCallout>
      ) : null}
      {autosave.actionError ? (
        <InlineCallout className="px-2.5 py-1.5" role="alert" tone="danger">
          {autosave.actionError}
        </InlineCallout>
      ) : null}
      <TaskDetailTitleField onBlur={autosave.flushPendingTextEdits} onChange={autosave.updateTitleDraft} onFocusNote={() => noteComposerRef.current?.focus()} onOpenDocument={openLinkedDoc} readonly={readonly} spaces={spaces} task={task} titleDraft={autosave.titleDraft} workspaceDocs={workspaceDocs} />
      <TaskDetailPropertyStrip
        durationDraft={autosave.durationDraft} dueDateDraft={autosave.dueDateDraft}
        onDeadlineChange={(nextDue) => autosave.applyDiscretePatch({ dueDate: nextDue || null })}
        onRecurrenceSelect={(rule) => autosave.applyDiscretePatch({ recurrenceRule: rule })}
        onScheduleChange={autosave.handleScheduleChange}
        onSelectPriority={(priority) => autosave.applyDiscretePatch({ priority })}
        onSelectProjectId={(projectId) => autosave.applyDiscretePatch({ projectId })}
        onSelectStatusId={(statusId) => autosave.applyDiscretePatch({ statusId })}
        milestoneIdDraft={autosave.milestoneIdDraft} onSelectMilestone={(milestoneId) => autosave.applyDiscretePatch({ milestoneId })}
        priorityDraft={autosave.priorityDraft} projectIdDraft={autosave.projectIdDraft} projects={projects} readonly={readonly}
        recurrenceDraft={autosave.recurrenceDraft} scheduledDateDraft={autosave.scheduledDateDraft} showMoreGroup={false} startTimeDraft={autosave.startTimeDraft}
        statusIdDraft={autosave.statusIdDraft ?? task.statusId} task={task} todayDate={todayDate} workflowStates={workflowStates}
      />
      <TaskLinkedDocumentsStrip linkedDocs={linkedDocs} onOpen={openLinkedDoc} onSidePeek={openDocInSidePeek} />
      <TaskDetailNotesPanel noteComposerRef={noteComposerRef} noteDraft={autosave.noteDraft} onBlurNote={autosave.flushPendingTextEdits} onChangeNote={(md) => autosave.updateNoteDraft(md)} onOpenDocument={openLinkedDoc} readonly={readonly} spaces={spaces} taskId={task.id} workspaceDocs={workspaceDocs} />
      <TaskDetailSubtasksSection fallbackSubtasks={subtasks} onSelectSubtask={onSelectSubtask} readonly={readonly} task={task} />
      <TaskTrackingChip readonly={readonly} task={task} />
      <section className="flex flex-col gap-2" data-testid="task-more-properties-section" ref={morePropertiesSectionRef}>
        <Button
          aria-expanded={morePropertiesOpen}
          className="w-full justify-between gap-1.5"
          data-testid="task-more-properties-toggle"
          onClick={() => setMorePropertiesOpen((prev) => !prev)}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span className="inline-flex items-center gap-1.5">
            <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" />
            <span>{t("tasks.morePropertiesLabel")}</span>
          </span>
          <ChevronDownIcon className={cn("size-3.5 transition-transform", morePropertiesOpen && "rotate-180")} />
        </Button>
        <GridDisclosure duration="quick" open={morePropertiesOpen}>
          <div className="flex flex-col gap-3 pt-1" data-testid="task-more-properties-body">
            {!autosave.recurrenceDraft || (!autosave.milestoneIdDraft && autosave.projectIdDraft) ? (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="task-more-properties-schedule-row">
                {!autosave.recurrenceDraft ? (
                  <RecurrencePropertyPill
                    onRecurrenceSelect={(rule) => autosave.applyDiscretePatch({ recurrenceRule: rule })}
                    recurrenceDraft={autosave.recurrenceDraft}
                    readonly={readonly}
                    taskId={task.id}
                  />
                ) : null}
                {!autosave.milestoneIdDraft && autosave.projectIdDraft ? (
                  <TaskMilestoneSelectorField
                    milestoneIdDraft={autosave.milestoneIdDraft}
                    onSelectMilestone={(milestoneId) => autosave.applyDiscretePatch({ milestoneId })}
                    projectIdDraft={autosave.projectIdDraft}
                    readonly={readonly}
                  />
                ) : null}
              </div>
            ) : null}
            <TaskDualTrackSection assigneeIdDraft={autosave.assigneeIdDraft} bindings={bindings} members={members} membersLoaded={membersLoaded} onOpenBinding={onOpenBinding} onUpdateAssignee={(assigneeId) => autosave.applyDiscretePatch({ assigneeId })} readonly={readonly} task={task} />
            <TaskDetailLinksAndProperties onOpenDocument={openLinkedDoc} onUpdateProperties={(properties) => autosave.applyDiscretePatch({ properties })} readonly={readonly} spaces={spaces} task={task} workspaceDocs={workspaceDocs} />
          </div>
        </GridDisclosure>
      </section>
      <TaskDetailCommentsSection
        bindings={bindings}
        focusedCommentId={focusedCommentId}
        readonly={readonly}
        task={task}
      />
    </DrawerPanel>
  );
}

function TaskDelegateDialog({
  task,
  open,
  onOpenChange,
}: {
  readonly task: TaskRecord;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [adeKind, setAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const [prompt, setPrompt] = useState("");
  const [adeKindTouched, setAdeKindTouched] = useState(false);
  const bridgeSessionsQuery = useInkadeBridgeSessions({ status: BRIDGE_SESSION_STATUSES.byKey.Online }, { enabled: open });
  const onlineHostSet = useMemo(
    () =>
      new Set(
        bridgeSessionsQuery.data ? bridgeSessionsQuery.data.map((s) => s.adeKind) : [],
      ),
    [bridgeSessionsQuery.data],
  );
  const delegateMutation = useDelegateTaskMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("tasks.delegateStartedToast"));
      onOpenChange(false);
      setPrompt("");
    },
    onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err),
  });

  useEffect(() => {
    setPrompt("");
    setAdeKind(DEFAULT_HOST_KIND);
    setAdeKindTouched(false);
  }, [open, task.id]);

  useEffect(() => {
    if (!open || adeKindTouched) return;
    const firstOnlineHost = bridgeSessionsQuery.data?.[0]?.adeKind;
    if (firstOnlineHost && firstOnlineHost !== adeKind) {
      setAdeKind(firstOnlineHost);
    }
  }, [adeKind, adeKindTouched, bridgeSessionsQuery.data, open]);

  let offlineHint: string | null = null;
  if (!bridgeSessionsQuery.isPending && !bridgeSessionsQuery.isError) {
    if (onlineHostSet.size === 0) offlineHint = t("tasks.delegateNoOnlineHostHint");
    else if (!onlineHostSet.has(adeKind)) offlineHint = t("tasks.delegateHostOfflineHint");
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("tasks.delegateToAgentBtn")}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-2.5">
          <Select
            onValueChange={(v) => {
              if (!v) return;
              setAdeKindTouched(true);
              setAdeKind(v);
            }}
            value={adeKind}
          >
            <SelectTrigger data-testid="task-delegate-host-select" size="sm">
              <SelectValue>
                <span className="inline-flex items-center gap-1.5">
                  {onlineHostSet.has(adeKind) ? (
                    <StatusDot className="bg-success" size="xs" />
                  ) : null}
                  <span>{formatHostDisplayName(adeKind)}</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {HOST_BRAND_REGISTRY.map((host) => (
                <SelectItem key={host.canonicalKey} value={host.canonicalKey}>
                  <span className="inline-flex items-center gap-1.5">
                    {onlineHostSet.has(host.canonicalKey) ? (
                      <StatusDot className="bg-success" size="xs" />
                    ) : null}
                    <span>{formatHostDisplayName(host.canonicalKey)}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {offlineHint ? (
            <p
              className="text-[11px] text-muted-foreground"
              data-testid="task-delegate-host-offline-hint"
            >
              {offlineHint}
            </p>
          ) : null}
          <Input
            data-testid="task-delegate-prompt-input"
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("tasks.delegatePromptPlaceholder")}
            size="sm"
            value={prompt}
          />
          <div className="flex justify-end gap-1.5">
            <Button onClick={() => onOpenChange(false)} size="xs" type="button" variant="ghost">
              {t("common.cancel")}
            </Button>
            <Button
              data-testid="task-delegate-confirm-btn"
              disabled={
                bridgeSessionsQuery.isPending ||
                bridgeSessionsQuery.isError ||
                !onlineHostSet.has(adeKind)
              }
              loading={delegateMutation.isPending}
              onClick={() =>
                delegateMutation.mutate({
                  taskId: task.id,
                  input: {
                    adeKind,
                    title: task.title,
                    ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
                    expectedVersion: task.version,
                  },
                })
              }
              size="xs"
              type="button"
            >
              {t("tasks.delegateToAgentBtn")}
            </Button>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function TaskDetailDrawer(props: TaskDetailDrawerProps): React.ReactElement {
  const {
    task, parentTask: parentTaskProp, open, todayDate, loading = false, unavailable = false, focusedCommentId = null,
    onBackToSource, readonly = false, pending = false, deleting = false,
    convertingNoteToDoc = false, space, spaces = [], project, projects = [],
    workflowState, workflowStates = [], members = [], membersLoaded = false, subtasks = [], bindings = [], workspaceDocs = [],
    onOpenChange, onSave, onToggleComplete, onDispatchAde, onOpenBinding,
    onDelete, onJumpToContext, onConvertNoteToDoc, onOpenDocument, onSelectSubtask, onSelectParentTask,
    finalFocus,
  } = props;
  const navigation = useAppNavigation();
  const { peekRaw } = useOptionalRouterPeekLocation();
  const hasSidePeekOpen = parseSidePeekDocParam(peekRaw).status !== "none";
  const effectiveOpen = open && !hasSidePeekOpen;
  const { t } = useInkadeTranslation();
  const [blockedTaskId, setBlockedTaskId] = useState<TaskId | null>(null);
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [returnChain, setReturnChain] = useState<readonly TaskRecord[]>([]);
  const closingRef = useRef(false);
  const chainNavigationTargetRef = useRef<TaskId | null>(null);
  const noteComposerRef = useRef<RichMarkdownComposerHandle | null>(null);

  const currentTaskId = task?.id ?? null;
  useEffect(() => {
    if (!open) {
      chainNavigationTargetRef.current = null;
      setReturnChain([]);
      return;
    }
    if (
      chainNavigationTargetRef.current !== null &&
      chainNavigationTargetRef.current === currentTaskId
    ) {
      chainNavigationTargetRef.current = null;
      return;
    }
    chainNavigationTargetRef.current = null;
    setReturnChain([]);
  }, [currentTaskId, open]);
  const parentTaskId = task?.parentTaskId ?? null;
  const parentTaskQuery = useInkadeTask(
    parentTaskId && !parentTaskProp ? parentTaskId : undefined,
    { enabled: open && Boolean(parentTaskId && !parentTaskProp) },
  );
  const resolvedParentTask =
    parentTaskProp ??
    (parentTaskId && parentTaskQuery.data?.id === parentTaskId ? parentTaskQuery.data : undefined);
  const autosave = useTaskDraftAutosave({
    task, open, todayDate, readonly, onSave, onDelete, onConvertNoteToDoc,
    onClose: () => onOpenChange(false),
  });
  const linkedDocs = useMemo(
    () => collectLinkedWorkspaceDocs([autosave.titleDraft, autosave.noteDraft], workspaceDocs),
    [autosave.noteDraft, autosave.titleDraft, workspaceDocs],
  );

  const handleDrawerOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      setBlockedTaskId(null);
      onOpenChange(true);
      return;
    }
    if (closingRef.current) return;
    closingRef.current = true;
    const attemptedTaskId = task?.id ?? null;
    void autosave.flushPendingTextEditsBeforeClose().then(
      () => {
        closingRef.current = false;
        setBlockedTaskId(null);
        autosave.resetSaveIndicator();
        onOpenChange(false);
      },
      () => {
        // Keep the drawer open so the user's draft and the save error stay visible.
        closingRef.current = false;
        setBlockedTaskId(attemptedTaskId);
      },
    );
  };

  useSaveFlushHandler(
    () => autosave.flushPendingTextEdits(),
    open && !readonly && Boolean(task),
  );

  if (!task) {
    if (!open || (!loading && !unavailable)) {
      return (
        <Drawer onOpenChange={handleDrawerOpenChange} open={false} side="right">
          <DrawerPopup side="right" />
        </Drawer>
      );
    }
    return (
      <Drawer onOpenChange={handleDrawerOpenChange} open={effectiveOpen} side="right">
        <DrawerPopup className="min-w-0 max-sm:w-full max-sm:max-w-full sm:max-w-[540px]" showCloseButton side="right">
          <DrawerPanel className="flex min-w-0 flex-col gap-4">
            {loading ? (
              <div aria-busy="true" className="flex flex-col gap-5" data-testid="task-detail-loading">
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 pr-[var(--_popup-header-close-clearance,2.75rem)]">
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-5 w-16 rounded-md" />
                      <Skeleton className="h-5 w-20 rounded-full" />
                    </div>
                    <div className="flex items-center gap-1">
                      <Skeleton className="size-6 rounded-md" />
                      <Skeleton className="size-6 rounded-md" />
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 pt-1">
                    <Skeleton className="size-4 shrink-0 rounded-sm" />
                    <Skeleton className="h-6 w-3/4 rounded-md" />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 border-y border-border/50 py-3">
                  <Skeleton className="h-7 w-20 rounded-md" />
                  <Skeleton className="h-7 w-24 rounded-md" />
                  <Skeleton className="h-7 w-18 rounded-md" />
                  <Skeleton className="h-7 w-22 rounded-md" />
                </div>
                <div className="flex flex-col gap-2.5">
                  <Skeleton className="h-3.5 w-20" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-11/12" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="mt-2 h-16 w-full rounded-lg" />
                </div>
              </div>
            ) : (
              <Empty className="py-10" data-testid="task-detail-unavailable" density="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <AlertTriangleIcon className="text-warning-text" />
                  </EmptyMedia>
                  <EmptyTitle>{t("tasks.detailUnavailableTitle")}</EmptyTitle>
                  <EmptyDescription>{t("tasks.detailUnavailableDesc")}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    data-testid="task-detail-back-btn"
                    onClick={() => (onBackToSource ? onBackToSource() : onOpenChange(false))}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("tasks.detailBackToSource")}
                  </Button>
                </EmptyContent>
              </Empty>
            )}
          </DrawerPanel>
        </DrawerPopup>
      </Drawer>
    );
  }

  const openLinkedDoc = (docId: DocumentId): void => {
    autosave.flushPendingTextEdits();
    if (onOpenDocument) {
      onOpenDocument(docId);
      return;
    }
    navigation.openSidePeek(docId);
  };
  const openDocInSidePeek = (docId: DocumentId): void => {
    autosave.flushPendingTextEdits();
    navigation.openSidePeek(docId);
  };

  const handleSelectSubtaskWithChain = onSelectSubtask
    ? (subtask: TaskRecord): void => {
        chainNavigationTargetRef.current = subtask.id;
        setReturnChain((prev) => [...prev, task]);
        onSelectSubtask(subtask);
      }
    : undefined;

  const handleBackNavigation =
    returnChain.length > 0 && (onSelectParentTask || onSelectSubtask)
      ? (): void => {
          const previous = returnChain[returnChain.length - 1];
          setReturnChain((prev) => prev.slice(0, -1));
          if (!previous) return;
          chainNavigationTargetRef.current = previous.id;
          if (onSelectParentTask) onSelectParentTask(previous.id);
          else onSelectSubtask?.(previous);
        }
      : onBackToSource;

  return (
    <>
    <Drawer onOpenChange={handleDrawerOpenChange} open={effectiveOpen} side="right">
      <DrawerPopup className="min-w-0 max-sm:w-full max-sm:max-w-full sm:max-w-[540px]" finalFocus={finalFocus} showCloseButton side="right">
        <TaskDetailHeader
          canConvertNote={Boolean(onConvertNoteToDoc && autosave.noteDraft.trim().length > 0)}
          convertingNoteToDoc={convertingNoteToDoc}
          onBack={handleBackNavigation}
          onBeforeNavigate={autosave.flushPendingTextEdits}
          onConvertNoteToDoc={onConvertNoteToDoc ? autosave.handleConvertNote : undefined}
          onDispatchAde={onDispatchAde}
          onJumpToContext={onJumpToContext}
          onOpenParentTask={
            parentTaskId && (onSelectParentTask || (resolvedParentTask && onSelectSubtask))
              ? (pid) => {
                  if (onSelectParentTask) onSelectParentTask(pid);
                  else if (resolvedParentTask && onSelectSubtask) onSelectSubtask(resolvedParentTask);
                }
              : undefined
          }
          onOpenSpace={(spaceId) => navigation.openSpace(spaceId)}
          onRequestDelegate={!readonly && !task.delegatedBindingId ? () => setDelegateOpen(true) : undefined}
          onRequestDelete={onDelete ? autosave.requestDelete : undefined}
          onRetrySave={autosave.flushPendingTextEdits} onToggleComplete={onToggleComplete} parentTask={resolvedParentTask} pending={pending}
          project={project} readonly={readonly} saveIndicator={autosave.saveIndicator} space={space} task={task} workflowState={workflowState}
        />
        <TaskDetailDrawerBody
          autosave={autosave}
          bindings={bindings}
          blockedTaskId={blockedTaskId}
          focusedCommentId={focusedCommentId}
          key={task.id}
          linkedDocs={linkedDocs}
          members={members}
          membersLoaded={membersLoaded}
          noteComposerRef={noteComposerRef}
          onClearBlocked={() => setBlockedTaskId(null)}
          onOpenBinding={onOpenBinding}
          onOpenChange={onOpenChange}
          onSelectSubtask={handleSelectSubtaskWithChain}
          openDocInSidePeek={openDocInSidePeek}
          openLinkedDoc={openLinkedDoc}
          projects={projects}
          readonly={readonly}
          spaces={spaces}
          subtasks={subtasks}
          task={task}
          todayDate={todayDate}
          workflowStates={workflowStates}
          workspaceDocs={workspaceDocs}
        />
      </DrawerPopup>
    </Drawer>
      <TaskDelegateDialog
        onOpenChange={setDelegateOpen}
        open={delegateOpen && !readonly && !task.delegatedBindingId}
        task={task}
      />
      <ConfirmActionDialog
        confirmLabel={t("tasks.deleteTaskConfirm")}
        description={t("tasks.deleteTaskConfirmDesc")}
        destructive={
          ACTION_SAFETY_POLICIES[resolveTaskActionContract(TASK_ACTION_CONTRACTS.delete_task.id).safetyPolicyId]
            .destructive
        }
        onConfirm={autosave.handleConfirmDelete}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleting) autosave.cancelDelete();
        }}
        open={autosave.confirmingDelete}
        pending={deleting}
        testId="task-delete-confirm"
        title={t("tasks.deleteTask")}
      />
    </>
  );
}
