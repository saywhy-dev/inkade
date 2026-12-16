import type { DocumentId, DocumentRecord, DocumentSummary, Space } from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, useSaveFlushHandler } from "@inkade/ui";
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
  const snapshotsByIdRef = useRef(
    new Map<DocumentId, { readonly doc: DocumentSummary; readonly savedNote: string }>(),
  );
  const pendingDraftByDocRef = useRef(new Map<DocumentId, string>());
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSaveRef = useRef(onSaveTriageNote);

  useLayoutEffect(() => {
    draftRef.current = draft;
    savedNoteRef.current = savedNote;
    docRef.current = doc;
    snapshotsByIdRef.current.set(doc.id, { doc, savedNote });
    onSaveRef.current = onSaveTriageNote;
  }, [doc, draft, onSaveTriageNote, savedNote]);

  const flushNoteRef = useRef<(targetDocId?: DocumentId) => void>(() => undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    const activeDocId = doc.id;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // React does not dispatch `blur` on unmount or doc switch: flush using the captured docId
      // snapshot so reusing the hook without `key={doc.id}` never writes an old draft to a new doc.
      if (debounceTimerRef.current) flushNoteRef.current(activeDocId);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      debounceTimerRef.current = null;
      savedBadgeTimerRef.current = null;
    };
  }, [doc.id]);

  const flushNote = (targetDocId: DocumentId = docRef.current.id): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const snapshot = snapshotsByIdRef.current.get(targetDocId);
    const pendingDraft = pendingDraftByDocRef.current.get(targetDocId);
    pendingDraftByDocRef.current.delete(targetDocId);
    const saveCb = onSaveRef.current;
    if (!saveCb) return;
    const isCurrentDoc = docRef.current.id === targetDocId;
    const targetDoc = isCurrentDoc ? docRef.current : snapshot?.doc;
    if (!targetDoc) return;
    const baseline = isCurrentDoc ? savedNoteRef.current : (snapshot?.savedNote ?? "");
    const rawDraft = isCurrentDoc
      ? (composerRef.current?.flushMarkdown() ?? pendingDraft ?? draftRef.current)
      : (pendingDraft ?? baseline);
    const latest = rawDraft.trim();
    if (latest === baseline.trim()) return;
    void saveCb(targetDoc, latest || null)
      .then(() => {
        if (!mountedRef.current || docRef.current.id !== targetDocId) return;
        setJustSaved(true);
        if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = setTimeout(() => setJustSaved(false), 1800);
      })
      .catch(() => undefined);
  };

  useLayoutEffect(() => {
    flushNoteRef.current = flushNote;
  });

  useSaveFlushHandler(() => flushNoteRef.current(), Boolean(onSaveTriageNote));

  const handleChange = (next: string): void => {
    const targetDocId = doc.id;
    snapshotsByIdRef.current.set(targetDocId, { doc, savedNote });
    pendingDraftByDocRef.current.set(targetDocId, next);
    setLocalEdit({ docId: targetDocId, base: savedNote, value: next });
    draftRef.current = next;
    if (!onSaveRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushNote(targetDocId);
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
  titleLabel,
  onSaveTriageNote,
}: {
  readonly doc: DocumentSummary;
  readonly fullDoc: DocumentRecord | null;
  readonly spaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly pending: boolean;
  readonly titleLabel?: string | undefined;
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
  const heading = titleLabel ?? t("inbox.triageNoteTitle");

  if (!onSaveTriageNote && !savedNote.trim()) return null;

  if (!hasContent && !expanded) {
    return (
      <div data-testid="inbox-triage-note-card">
        <Button
          className="w-full justify-start text-muted-foreground"
          data-testid="inbox-triage-note-expand"
          onClick={() => {
            setExpanded(true);
            window.requestAnimationFrame(() => composerRef.current?.focus());
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span>{t("inbox.addTriageNote")}</span>
        </Button>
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
          {heading}
        </span>
        <div className="flex items-center gap-2">
          {onSaveTriageNote ? (
            pending ? (
              <span className="text-[11px] text-muted-foreground">{t("tasks.detailAutoSaving")}</span>
            ) : justSaved ? (
              <span className="text-[11px] text-success-text">{t("tasks.detailAutoSaved")}</span>
            ) : null
          ) : null}
          {hasContent && onSaveTriageNote ? (
            <button
              className="cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              data-testid="inbox-triage-note-clear"
              disabled={pending}
              onClick={() => {
                handleChange("");
                void onSaveTriageNote(doc, null).catch(() => undefined);
              }}
              type="button"
            >
              {t("inbox.archiveNoteClear")}
            </button>
          ) : !hasContent ? (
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
        ariaLabel={heading}
        minRows={2}
        onBlur={() => flushNote()}
        onChange={handleChange}
        onSubmit={() => flushNote()}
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
