import type { DocumentRecord, DocumentSummary, Space } from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function useInboxTriageNoteDraft(
  doc: DocumentSummary,
  savedNote: string,
  onSaveTriageNote?: (doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>,
) {
  const [localEdit, setLocalEdit] = useState<{
    readonly docId: string;
    readonly base: string;
    readonly value: string;
  } | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  const draft =
    localEdit && localEdit.docId === doc.id && localEdit.base === savedNote ? localEdit.value : savedNote;

  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const draftRef = useRef(draft);
  const savedNoteRef = useRef(savedNote);
  const docRef = useRef(doc);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSaveRef = useRef(onSaveTriageNote);

  useLayoutEffect(() => {
    draftRef.current = draft;
    savedNoteRef.current = savedNote;
    docRef.current = doc;
    onSaveRef.current = onSaveTriageNote;
  }, [doc, draft, onSaveTriageNote, savedNote]);

  const flushNoteRef = useRef<() => void>(() => undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // React does not dispatch `blur` on unmount: without flushing here the last 500 ms of a
      // private triage note is silently dropped when the pane is replaced or the route changes.
      if (debounceTimerRef.current) flushNoteRef.current();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      debounceTimerRef.current = null;
      savedBadgeTimerRef.current = null;
    };
  }, [doc.id]);

  const flushNote = (): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const saveCb = onSaveRef.current;
    if (!saveCb) return;
    const latest = (composerRef.current?.flushMarkdown() ?? draftRef.current).trim();
    if (latest === savedNoteRef.current.trim()) return;
    void saveCb(docRef.current, latest || null)
      .then(() => {
        if (!mountedRef.current) return;
        setJustSaved(true);
        if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = setTimeout(() => setJustSaved(false), 1800);
      })
      .catch(() => undefined);
  };

  useLayoutEffect(() => {
    flushNoteRef.current = flushNote;
  });

  const handleChange = (next: string): void => {
    setLocalEdit({ docId: doc.id, base: savedNote, value: next });
    draftRef.current = next;
    if (!onSaveRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushNote();
    }, 500);
  };

  return { composerRef, draft, justSaved, flushNote, handleChange };
}

export function InboxTriageQuickNoteSection({
  doc,
  fullDoc,
  spaces,
  allDocs,
  pending,
  onSaveTriageNote,
}: {
  readonly doc: DocumentSummary;
  readonly fullDoc: DocumentRecord | null;
  readonly spaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly pending: boolean;
  readonly onSaveTriageNote?:
    | ((doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>)
    | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const savedNote = fullDoc?.triage?.noteMarkdown ?? doc.triage?.noteMarkdown ?? "";
  const [expanded, setExpanded] = useState(false);
  const { composerRef, draft, justSaved, flushNote, handleChange } = useInboxTriageNoteDraft(
    doc,
    savedNote,
    onSaveTriageNote,
  );
  const hasContent = savedNote.trim().length > 0 || draft.trim().length > 0;

  if (!onSaveTriageNote && !savedNote.trim()) return null;

  if (!hasContent && !expanded) {
    return (
      <div data-testid="inbox-triage-note-card">
        <button
          className="inline-flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-muted/10 px-3 py-2 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-muted/30 hover:text-foreground"
          data-testid="inbox-triage-note-expand"
          onClick={() => {
            setExpanded(true);
            window.requestAnimationFrame(() => composerRef.current?.focus());
          }}
          type="button"
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span>{t("inbox.addTriageNote")}</span>
        </button>
      </div>
    );
  }

  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3"
      data-testid="inbox-triage-note-card"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("inbox.triageNoteTitle")}
        </span>
        <div className="flex items-center gap-2">
          {onSaveTriageNote ? (
            pending ? (
              <span className="text-[11px] text-muted-foreground">{t("tasks.detailAutoSaving")}</span>
            ) : justSaved ? (
              <span className="text-[11px] text-success-text">{t("tasks.detailAutoSaved")}</span>
            ) : null
          ) : null}
          {!hasContent ? (
            <button
              className="cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => setExpanded(false)}
              type="button"
            >
              {t("inbox.collapseTriageNote")}
            </button>
          ) : null}
        </div>
      </div>
      <RichMarkdownComposer
        ariaLabel={t("inbox.triageNoteTitle")}
        minRows={2}
        onBlur={flushNote}
        onChange={handleChange}
        onSubmit={flushNote}
        placeholder={t("inbox.triageNotePlaceholder")}
        preset="inline"
        readOnly={!onSaveTriageNote}
        ref={composerRef}
        showFooterHint={false}
        spaces={spaces}
        testId="inbox-triage-note-composer"
        value={draft}
        workspaceDocs={allDocs}
      />
    </section>
  );
}
