import type { DocumentId, DocumentSummary, OutlineNodeId, Space } from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";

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
