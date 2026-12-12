import {
  extractWikilinks,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, DocumentKindIcon, Drawer, DrawerPanel, DrawerPopup } from "@inkade/ui";
import { Link2Icon, SidebarRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { TaskDetailCommentsSection } from "./components/TaskDetailCommentsSection.tsx";
import { TaskDetailHeader } from "./components/TaskDetailHeader.tsx";
import { TaskDetailLinksAndProperties } from "./components/TaskDetailLinksAndProperties.tsx";
import { TaskDetailNotesPanel } from "./components/TaskDetailNotesPanel.tsx";
import { TaskDetailPropertyStrip } from "./components/TaskDetailPropertyStrip.tsx";
import { TaskDetailSubtasksSection } from "./components/TaskDetailSubtasksSection.tsx";
import { TaskDetailTrackingSection } from "./components/TaskDetailTrackingSection.tsx";
import { TaskDualTrackSection } from "./components/TaskDualTrackSection.tsx";
import { useTaskDraftAutosave } from "./hooks/useTaskDraftAutosave.ts";

export interface TaskDetailDrawerProps {
  readonly task: TaskRecord | null;
  readonly open: boolean;
  readonly todayDate: string;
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
          surfaceClassName="min-h-7"
          testId="task-detail-title-composer"
          value={titleDraft}
          variant="borderless"
          workspaceDocs={workspaceDocs}
        />
      )}
    </div>
  );
}

export function TaskDetailDrawer(props: TaskDetailDrawerProps): React.ReactElement {
  const {
    task, open, todayDate, readonly = false, pending = false, deleting = false,
    convertingNoteToDoc = false, space, spaces = [], project, projects = [],
    workflowState, workflowStates = [], members = [], subtasks = [], bindings = [], workspaceDocs = [],
    onOpenChange, onSave, onToggleComplete, onDispatchAde, onOpenBinding,
    onDelete, onJumpToContext, onConvertNoteToDoc, onOpenDocument, onSelectSubtask,
  } = props;
  const navigation = useAppNavigation();
  const noteComposerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const autosave = useTaskDraftAutosave({
    task, open, todayDate, readonly, onSave, onDelete, onConvertNoteToDoc,
    onClose: () => onOpenChange(false),
  });
  const linkedDocs = useMemo(
    () => collectLinkedWorkspaceDocs([autosave.titleDraft, autosave.noteDraft], workspaceDocs),
    [autosave.noteDraft, autosave.titleDraft, workspaceDocs],
  );

  const handleDrawerOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      autosave.flushPendingTextEdits();
      autosave.resetSaveIndicator();
    }
    onOpenChange(nextOpen);
  };

  if (!task) {
    return (
      <Drawer onOpenChange={handleDrawerOpenChange} open={false} side="right">
        <DrawerPopup side="right" />
      </Drawer>
    );
  }

  const openLinkedDoc = (docId: DocumentId): void => {
    autosave.flushPendingTextEdits();
    onOpenDocument?.(docId);
    navigation.openDocument(docId);
  };
  const openDocInSidePeek = (docId: DocumentId): void => {
    autosave.flushPendingTextEdits();
    useWorkspaceShellStore.getState().openSidePeek(docId);
  };

  return (
    <Drawer onOpenChange={handleDrawerOpenChange} open={open} side="right">
      <DrawerPopup className="min-w-0 max-sm:w-full max-sm:max-w-full sm:max-w-[540px]" showCloseButton side="right">
        <TaskDetailHeader
          canConvertNote={Boolean(onConvertNoteToDoc && autosave.noteDraft.trim().length > 0)}
          confirmingDelete={autosave.confirmingDelete} convertingNoteToDoc={convertingNoteToDoc} deleting={deleting}
          onBeforeNavigate={autosave.flushPendingTextEdits} onCancelDelete={autosave.cancelDelete}
          onConfirmDelete={autosave.handleConfirmDelete} onConvertNoteToDoc={onConvertNoteToDoc ? autosave.handleConvertNote : undefined}
          onDispatchAde={onDispatchAde} onJumpToContext={onJumpToContext} onRequestDelete={onDelete ? autosave.requestDelete : undefined}
          onRetrySave={autosave.flushPendingTextEdits} onToggleComplete={onToggleComplete} pending={pending}
          project={project} readonly={readonly} saveIndicator={autosave.saveIndicator} space={space} task={task} workflowState={workflowState}
        />
        <DrawerPanel className="flex min-w-0 flex-col gap-4 pt-4">
          {autosave.actionError && <p className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text" role="alert">{autosave.actionError}</p>}
          <TaskDetailTitleField onBlur={autosave.flushPendingTextEdits} onChange={autosave.updateTitleDraft} onFocusNote={() => noteComposerRef.current?.focus()} onOpenDocument={onOpenDocument} readonly={readonly} spaces={spaces} task={task} titleDraft={autosave.titleDraft} workspaceDocs={workspaceDocs} />
          <TaskDetailPropertyStrip
            durationDraft={autosave.durationDraft} dueDateDraft={autosave.dueDateDraft}
            onDeadlineChange={(nextDue) => autosave.applyDiscretePatch({ dueDate: nextDue || null })}
            onRecurrenceSelect={(rule) => autosave.applyDiscretePatch({ recurrenceRule: rule })}
            onScheduleChange={autosave.handleScheduleChange}
            onSelectPriority={(priority) => autosave.applyDiscretePatch({ priority })}
            onSelectProjectId={(projectId) => autosave.applyDiscretePatch({ projectId })}
            onSelectStatusId={(statusId) => autosave.applyDiscretePatch({ statusId })}
            priorityDraft={autosave.priorityDraft} projectIdDraft={autosave.projectIdDraft} projects={projects} readonly={readonly}
            recurrenceDraft={autosave.recurrenceDraft} scheduledDateDraft={autosave.scheduledDateDraft} startTimeDraft={autosave.startTimeDraft}
            statusIdDraft={autosave.statusIdDraft ?? task.statusId} task={task} todayDate={todayDate} workflowStates={workflowStates}
          />
          <TaskDualTrackSection assigneeIdDraft={autosave.assigneeIdDraft} bindings={bindings} members={members} onOpenBinding={onOpenBinding} onUpdateAssignee={(assigneeId) => autosave.applyDiscretePatch({ assigneeId })} readonly={readonly} task={task} />
          <TaskLinkedDocumentsStrip linkedDocs={linkedDocs} onOpen={openLinkedDoc} onSidePeek={openDocInSidePeek} />
          <TaskDetailNotesPanel noteComposerRef={noteComposerRef} noteDraft={autosave.noteDraft} onBlurNote={autosave.flushPendingTextEdits} onChangeNote={(md) => autosave.updateNoteDraft(md)} onOpenDocument={onOpenDocument} readonly={readonly} spaces={spaces} taskId={task.id} workspaceDocs={workspaceDocs} />
          <TaskDetailSubtasksSection fallbackSubtasks={subtasks} onSelectSubtask={onSelectSubtask} readonly={readonly} task={task} />
          <TaskDetailTrackingSection readonly={readonly} task={task} />
          <TaskDetailLinksAndProperties onOpenDocument={openLinkedDoc} onUpdateProperties={(properties) => autosave.applyDiscretePatch({ properties })} readonly={readonly} task={task} workspaceDocs={workspaceDocs} />
          <TaskDetailCommentsSection bindings={bindings} readonly={readonly} task={task} />
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
