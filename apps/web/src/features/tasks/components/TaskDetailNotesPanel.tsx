import type { DocumentId, DocumentSummary, Space, TaskId } from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";

export function TaskDetailNotesPanel({
  taskId,
  readonly,
  noteDraft,
  spaces,
  workspaceDocs,
  noteComposerRef,
  onChangeNote,
  onBlurNote,
  onOpenDocument,
}: {
  readonly taskId: TaskId;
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
    <div className="flex shrink-0 flex-col gap-2">
      {readonly ? (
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
          docId={taskId}
          key={`task-note-${taskId}`}
          minRows={5}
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
