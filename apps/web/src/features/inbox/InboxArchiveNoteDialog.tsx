import { resolveDocumentDisplayTitle, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Textarea,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";

export interface InboxArchiveNoteDialogProps {
  readonly doc: DocumentSummary | null;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onSave: (doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>;
}

function InboxArchiveNoteDialogBody({
  doc,
  pending,
  onClose,
  onSave,
}: {
  readonly doc: DocumentSummary;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onSave: (doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const initialNote = doc.triage?.noteMarkdown ?? "";
  const [draft, setDraft] = useState(initialNote);
  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));

  const handleSubmit = async (): Promise<void> => {
    const trimmed = draft.trim();
    try {
      await onSave(doc, trimmed.length > 0 ? trimmed : null);
      onClose();
    } catch {
      // Error toast is already surfaced by saveTriageNoteMutation; keep dialog open so draft is preserved.
    }
  };

  return (
    <DialogPopup className="max-w-md" data-testid="inbox-archive-note-dialog">
      <DialogHeader>
        <DialogTitle>{t("inbox.archiveNoteDialogTitle")}</DialogTitle>
        <DialogDescription>{t("inbox.archiveNoteDialogDesc", { title })}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <Textarea
          aria-label={t("inbox.retentionNoteTitle")}
          autoFocus
          data-testid="inbox-archive-note-input"
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t("inbox.triageNotePlaceholder")}
          rows={3}
          value={draft}
        />
      </DialogPanel>
      <DialogFooter>
        {initialNote.trim().length > 0 ? (
          <Button
            className="mr-auto"
            data-testid="inbox-archive-note-clear"
            disabled={pending}
            onClick={() => {
              void onSave(doc, null)
                .then(onClose)
                .catch(() => undefined);
            }}
            size="sm"
            variant="ghost"
          >
            {t("inbox.archiveNoteClear")}
          </Button>
        ) : null}
        <Button disabled={pending} onClick={onClose} size="sm" type="button" variant="outline">
          {t("common.cancel")}
        </Button>
        <Button
          data-testid="inbox-archive-note-save"
          disabled={pending}
          loading={pending}
          onClick={() => void handleSubmit()}
          size="sm"
        >
          {t("inbox.archiveNoteSave")}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

export function InboxArchiveNoteDialog({
  doc,
  pending,
  onClose,
  onSave,
}: InboxArchiveNoteDialogProps): React.ReactElement {
  return (
    <Dialog onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }} open={doc !== null}>
      {doc ? (
        <InboxArchiveNoteDialogBody
          doc={doc}
          key={doc.id}
          onClose={onClose}
          onSave={onSave}
          pending={pending}
        />
      ) : null}
    </Dialog>
  );
}
