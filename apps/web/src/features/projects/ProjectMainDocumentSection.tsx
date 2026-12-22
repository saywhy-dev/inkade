import type { DocumentId, DocumentRecord, ProjectRecord } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocument,
  useLocalFirstSaveDocumentContent,
} from "@inkade/sdk/react";
import { Button, Skeleton, cn, useSaveFlushHandler } from "@inkade/ui";
import { ArrowUpRightIcon, FileTextIcon, PanelRightOpenIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface ProjectMainDocumentSectionProps {
  readonly project: ProjectRecord;
  readonly readonly: boolean;
  readonly creating: boolean;
  readonly flushRef?: React.MutableRefObject<(() => Promise<void>) | null> | undefined;
  readonly onCreateMainDocument: () => void;
  readonly onBindDocument: (documentId: DocumentId) => void;
}

/**
 * The project campaign "thinking surface": an inline, editable project main document.
 * If the project has no `descriptionDocId` yet we offer one-click creation instead of
 * forcing the user to go to the Library first.
 */
export function ProjectMainDocumentSection({
  project,
  readonly,
  creating,
  flushRef,
  onCreateMainDocument,
  onBindDocument,
}: ProjectMainDocumentSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const localSaveContent = useLocalFirstSaveDocumentContent();
  const docQuery = useInkadeDocument(project.descriptionDocId ?? undefined);
  const doc = docQuery.data;
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const draftRef = useRef("");
  const savedContentRef = useRef("");
  const docRef = useRef<DocumentRecord | null>(null);
  const dirtyRef = useRef(false);
  const syncedDocIdRef = useRef<DocumentId | null>(null);
  const saveInFlightRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const saveDraftRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    docRef.current = doc ?? null;
    if (!doc) {
      syncedDocIdRef.current = null;
      dirtyRef.current = false;
      draftRef.current = "";
      savedContentRef.current = "";
      setDraft("");
      return;
    }
    if (syncedDocIdRef.current !== doc.id || !dirtyRef.current) {
      syncedDocIdRef.current = doc.id;
      dirtyRef.current = false;
      draftRef.current = doc.contentMarkdown;
      savedContentRef.current = doc.contentMarkdown;
      setDraft(doc.contentMarkdown);
    }
  }, [doc]);

  const handleDraftChange = useCallback((next: string): void => {
    draftRef.current = next;
    const currentDoc = docRef.current;
    dirtyRef.current = currentDoc ? next !== savedContentRef.current : next.length > 0;
    setDraft(next);
  }, []);

  const saveDraft = useCallback(async (): Promise<void> => {
    const currentDoc = docRef.current;
    if (!currentDoc || readonly) return;
    if (saveInFlightRef.current) {
      pendingSaveRef.current = true;
      return;
    }
    const contentToSave = draftRef.current;
    if (contentToSave === savedContentRef.current) {
      dirtyRef.current = false;
      pendingSaveRef.current = false;
      return;
    }
    saveInFlightRef.current = true;
    pendingSaveRef.current = false;
    setSaving(true);
    let saveCompleted = false;
    try {
      const res = await localSaveContent.mutateAsync({
        documentId: currentDoc.id,
        contentMarkdown: contentToSave,
        baseVersion: currentDoc.version,
        immediate: true,
      });
      const updated = res.document;
      savedContentRef.current = contentToSave;
      dirtyRef.current = draftRef.current !== contentToSave;
      if (updated && typeof updated === "object" && "version" in updated) {
        docRef.current = updated;
        syncedDocIdRef.current = updated.id;
      }
      if (res.mutationId === null) {
        const refetched = await docQuery.refetch();
        if (refetched.data && refetched.data.id === currentDoc.id) {
          docRef.current = refetched.data;
        }
      }
      saveCompleted = true;
      inkadeNotifier.success(t("document.saved"));
    } catch (err) {
      inkadeNotifier.error(t("document.saveFailed"), err);
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
      const shouldResend =
        !readonly &&
        (saveCompleted || pendingSaveRef.current) &&
        draftRef.current !== savedContentRef.current;
      pendingSaveRef.current = false;
      if (shouldResend) void saveDraftRef.current();
    }
  }, [docQuery, localSaveContent, readonly, t]);

  useLayoutEffect(() => {
    saveDraftRef.current = saveDraft;
  }, [saveDraft]);

  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = async () => {
      if (dirtyRef.current) await saveDraftRef.current();
    };
    return () => {
      flushRef.current = null;
    };
  }, [flushRef]);

  useSaveFlushHandler(() => {
    void saveDraftRef.current();
  }, Boolean(doc) && !readonly);

  return (
    <section className="flex flex-col gap-2.5" data-testid="project-main-document-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileTextIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">{t("projects.mainDocumentTitle")}</h2>
          {saving ? <span className="text-[11px] text-muted-foreground">{t("tasks.detailAutoSaving")}</span> : null}
        </div>
        {doc ? (
          <div className="flex items-center gap-1.5">
            <Button onClick={() => navigation.openSidePeek(doc.id)} size="xs" type="button" variant="ghost">
              <PanelRightOpenIcon className="size-3.5" />
              <span>{t("document.openInSidePeek")}</span>
            </Button>
            <Button onClick={() => navigation.openDocument(doc.id)} size="xs" type="button" variant="outline">
              <span>{t("common.contextOpen")}</span>
              <ArrowUpRightIcon className="size-3" />
            </Button>
          </div>
        ) : null}
      </div>

      {!project.descriptionDocId ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <p>{t("projects.mainDocumentEmptyDesc")}</p>
          {!readonly ? (
            <Button disabled={creating} loading={creating} onClick={onCreateMainDocument} size="xs" type="button" variant="outline">
              <PlusIcon className="size-3.5" />
              <span>{t("projects.mainDocumentCreate")}</span>
            </Button>
          ) : null}
        </div>
      ) : doc ? (
        <div className={cn("min-w-0", readonly && "pointer-events-none opacity-80")} data-testid="project-main-document-body">
          <RichMarkdownComposer
            ariaLabel={t("projects.mainDocumentTitle")}
            minRows={6}
            onBlur={() => void saveDraft()}
            onChange={handleDraftChange}
            preset="composer"
            testId="project-main-document-composer"
            value={draft}
          />
        </div>
      ) : (
        <div aria-busy="true" className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-5 w-32" />
          <Button onClick={() => onBindDocument(project.descriptionDocId!)} size="xs" type="button" variant="outline">
            {t("projects.mainDocumentRebind")}
          </Button>
        </div>
      )}
    </section>
  );
}
