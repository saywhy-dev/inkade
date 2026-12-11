import {
  asTaskTargetId,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type HighlightId,
  type OutlineNodeId,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeHighlights, useInkadeMutation } from "@inkade/sdk/react";
import { Button, DocumentKindIcon } from "@inkade/ui";
import {
  ArrowUpRightIcon,
  HighlighterIcon,
  ListCheckIcon,
  SidebarRightIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { TaskSubtasksList } from "./TaskSubtasksList.tsx";

export function extractFallbackHighlightQuote(markdown?: string | null): string {
  if (!markdown) return "";
  const quoteLines: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(">")) {
      if (quoteLines.length > 0) break;
      continue;
    }
    quoteLines.push(trimmed.replace(/^>\s?/, ""));
  }
  return quoteLines.join(" ").trim();
}

export function TaskSourceProvenanceCard({
  sourceDocId,
  sourceHighlightId,
  fallbackTitle,
  fallbackQuote,
  workspaceDocs,
  open,
  onJump,
  onSidePeek,
}: {
  readonly sourceDocId?: DocumentId | null | undefined;
  readonly sourceHighlightId?: HighlightId | null | undefined;
  readonly fallbackTitle: string;
  readonly fallbackQuote: string;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly open: boolean;
  readonly onJump: () => void;
  readonly onSidePeek: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const highlightsQuery = useInkadeHighlights(open && sourceDocId && sourceHighlightId ? sourceDocId : undefined);
  if (!sourceDocId && !sourceHighlightId) return null;

  const sourceDoc = sourceDocId ? workspaceDocs.find((d) => d.id === sourceDocId) : undefined;
  const sourceTitle = sourceDoc
    ? resolveDocumentDisplayTitle(sourceDoc, t("common.untitled"))
    : (fallbackTitle || t("common.untitled"));
  const matchedHighlight = sourceHighlightId ? highlightsQuery.data?.find((h) => h.id === sourceHighlightId) : undefined;
  const quoteText = matchedHighlight?.quote?.trim() || fallbackQuote;

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/25 p-2.5 text-xs" data-testid="task-detail-source-provenance">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <HighlighterIcon className="size-3.5 shrink-0 text-amber-500" />
          {sourceDoc && <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={sourceDoc.kind} size="xs" />}
          <span className="truncate">{sourceTitle}</span>
        </div>
        {sourceDocId && (
          <div className="flex shrink-0 items-center gap-1">
            <Button aria-label={t("document.openInSidePeek")} data-testid="task-source-side-peek" onClick={onSidePeek} size="icon-xs" title={t("document.openInSidePeek")} type="button" variant="ghost">
              <SidebarRightIcon className="size-3.5" />
            </Button>
            <Button className="gap-1" data-testid="task-source-jump" onClick={onJump} size="xs" type="button" variant="outline">
              <span>{sourceHighlightId ? t("reader.jumpToHighlight") : t("reader.openDocumentAction")}</span>
              <ArrowUpRightIcon className="size-3" />
            </Button>
          </div>
        )}
      </div>
      {quoteText && <blockquote className="line-clamp-3 border-l-2 border-amber-500/60 pl-2 text-xs italic text-muted-foreground">{quoteText}</blockquote>}
    </div>
  );
}

export function TaskDetailSubtasksSection({
  subtasks,
  readonly,
  onExternalToggle,
}: {
  readonly subtasks: NonNullable<WorkspaceTaskItem["subtasks"]>;
  readonly readonly: boolean;
  readonly onExternalToggle?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void | Promise<unknown>) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [checkedOverrides, setCheckedOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const toggleSubtaskMutation = useInkadeMutation(
    {
      mutationFn: (client, vars: { readonly subtaskId: OutlineNodeId; readonly nextChecked: boolean }) =>
        client.tasks.update(asTaskTargetId(vars.subtaskId), { checked: vars.nextChecked }),
      onSuccessInvalidate: ({ queryClient }) => [...inkadeInvalidations.taskChanged(queryClient)],
    },
    {
      onError: (err, vars) => {
        setCheckedOverrides((prev) => {
          const next = { ...prev };
          delete next[vars.subtaskId];
          return next;
        });
        inkadeNotifier.error(t("tasks.toggleFailed"), err);
      },
    },
  );

  const resolved = subtasks.map((sub) => ({ ...sub, checked: checkedOverrides[sub.id] ?? sub.checked }));
  const doneCount = resolved.filter((sub) => sub.checked).length;

  return (
    <div className="flex flex-col gap-1.5" data-testid="task-detail-subtasks">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ListCheckIcon className="size-3.5" />
        <span>{t("tasks.subtasksProgress", { done: doneCount, total: resolved.length })}</span>
      </div>
      <TaskSubtasksList
        onToggleSubtask={(subtaskId, nextChecked) => {
          setCheckedOverrides((prev) => ({ ...prev, [subtaskId]: nextChecked }));
          if (onExternalToggle) void onExternalToggle(subtaskId, nextChecked);
          else toggleSubtaskMutation.mutate({ subtaskId, nextChecked });
        }}
        readonly={readonly}
        subtasks={resolved}
      />
    </div>
  );
}

export function TaskDetailNotesPanel({
  docId,
  nodeId,
  isMarkdownEngine,
  readonly,
  noteDraft,
  spaces,
  workspaceDocs,
  noteComposerRef,
  onChangeNote,
  onBlurNote,
  onOpenDocument,
}: {
  readonly docId: DocumentId;
  readonly nodeId: OutlineNodeId;
  readonly isMarkdownEngine: boolean;
  readonly readonly: boolean;
  readonly noteDraft: string;
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly noteComposerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly onChangeNote: (md: string) => void;
  readonly onBlurNote: () => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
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
          docId={docId}
          key={`task-note-${nodeId}`}
          minRows={6}
          onBlur={onBlurNote}
          onChange={onChangeNote}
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
  );
}
