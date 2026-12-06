import {
  resolveDocumentDisplayTitle,
  type ArtifactSandboxTicket,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentSummary,
  type SendHighlightToAgentResult,
  type Space,
  type SpaceId,
  type SubmitArtifactCommentInput,
} from "@inkade/core";
import { isInboxArchivedDoc } from "./inbox-engine.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import { InlineTrackChangesViewer } from "@inkade/editor/core";
import {
  RichMarkdownComposer,
  type RichMarkdownComposerHandle,
} from "@inkade/editor/composer";
import { ArticleReader } from "@inkade/editor/reader";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import {
  Badge,
  Button,
  DocumentKindIcon,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
  SpaceIcon,
  Textarea,
} from "@inkade/ui";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { TrackChangesSkeleton } from "../shell/ViewSkeletons.tsx";
import type { UnifiedInboxItem } from "./types.ts";

export interface InboxDocumentDetailProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "digest" | "clip" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly detailPending: boolean;
  readonly reviewRevisionsPending: boolean;
  readonly latestReviewRevision: DocumentRevision | null;
  readonly previousReviewRevision: DocumentRevision | null;
  readonly hasReviewDiff: boolean;
  readonly spaces: readonly Space[];
  readonly targetSpaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly inboxSpaceId: SpaceId;
  readonly effectiveTheme: "light" | "dark";
  readonly metaControls: React.ReactNode;
  readonly moveMenuOpen: boolean;
  readonly onMoveMenuOpenChange: (open: boolean) => void;
  readonly shortcutsAllowed: boolean;
  readonly applyReviewPending: boolean;
  readonly markReadPending: boolean;
  readonly archiveOutPending: boolean;
  readonly convertPending: boolean;
  readonly trashPending: boolean;
  readonly quickUpdatePending?: boolean | undefined;
  readonly triageNotePending?: boolean | undefined;
  readonly undoBatchPending?: boolean | undefined;
  readonly rollbackConflictPrompt?:
    | {
        readonly batchId: AuditBatchId;
        readonly conflicts: readonly BatchRollbackConflict[];
      }
    | null
    | undefined;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenWikilink: (target: string) => void;
  readonly onDispatchTarget: (target: DispatchAdeTarget) => void;
  readonly onApplyReview: (doc: DocumentRecord, resolvedMarkdown: string) => void;
  readonly onMarkRead: (docId: DocumentId) => void;
  readonly onUndoBatch?: ((batchId: AuditBatchId, force?: boolean) => void) | undefined;
  readonly onDismissRollbackConflict?: (() => void) | undefined;
  readonly onArchiveOut: (doc: DocumentSummary) => void;
  readonly onMoveToSpace: (doc: DocumentSummary, spaceId: SpaceId) => void;
  readonly onConvertToArticle: (doc: DocumentSummary) => void;
  readonly onSaveQuickEdit?:
    | ((
        doc: DocumentRecord,
        patch: { readonly title: string; readonly contentMarkdown: string },
      ) => Promise<void>)
    | undefined;
  readonly onSaveTriageNote?:
    | ((doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>)
    | undefined;
  readonly onTrash: (docId: DocumentId) => void;
  readonly onIssueArtifactTicket?:
    | ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>)
    | undefined;
  readonly onSubmitArtifactComment?:
    | ((
        artifactId: DocumentArtifactId,
        input: SubmitArtifactCommentInput,
      ) => Promise<SendHighlightToAgentResult>)
    | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

function InboxMoveToSpaceMenu({
  doc,
  targetSpaces,
  moveMenuOpen,
  onMoveMenuOpenChange,
  onMoveToSpace,
}: {
  readonly doc: DocumentSummary;
  readonly targetSpaces: readonly Space[];
  readonly moveMenuOpen: boolean;
  readonly onMoveMenuOpenChange: (open: boolean) => void;
  readonly onMoveToSpace: (doc: DocumentSummary, spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Menu onOpenChange={onMoveMenuOpenChange} open={moveMenuOpen}>
      <MenuTrigger
        render={
          <Button
            aria-label={t("inbox.moveToSpace")}
            size="xs"
            title={t("inbox.moveToSpace")}
            variant="ghost"
          />
        }
      >
        <MoveToFolderIcon />
        <span className="hidden 2xl:inline">{t("inbox.moveToSpace")}</span>
        <Kbd className="hidden 2xl:inline-flex">M</Kbd>
      </MenuTrigger>
      <MenuPopup align="start">
        {targetSpaces.map((s, idx) => (
          <MenuItem key={s.id} onClick={() => onMoveToSpace(doc, s.id)}>
            <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
            <span>{s.name}</span>
            {idx < 6 && <Kbd className="ml-auto font-mono text-[10px]">{idx + 1}</Kbd>}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function InboxTriageQuickNoteSection({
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
  const [draft, setDraft] = useState(savedNote);
  const [justSaved, setJustSaved] = useState(false);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const draftRef = useRef(savedNote);
  const savedNoteRef = useRef(savedNote);
  const docRef = useRef(doc);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSaveRef = useRef(onSaveTriageNote);

  savedNoteRef.current = savedNote;
  docRef.current = doc;
  onSaveRef.current = onSaveTriageNote;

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
        setJustSaved(true);
        if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = setTimeout(() => setJustSaved(false), 1800);
      })
      .catch(() => {});
  };

  useEffect(() => {
    setDraft(savedNote);
    draftRef.current = savedNote;
    setJustSaved(false);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (savedBadgeTimerRef.current) {
        clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = null;
      }
    };
  }, [doc.id, savedNote]);

  if (!onSaveTriageNote && !savedNote.trim()) {
    return null;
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
        {onSaveTriageNote ? (
          pending ? (
            <span className="text-[11px] text-muted-foreground">{t("tasks.detailAutoSaving")}</span>
          ) : justSaved ? (
            <span className="text-[11px] text-success-text">{t("tasks.detailAutoSaved")}</span>
          ) : null
        ) : null}
      </div>
      <RichMarkdownComposer
        ariaLabel={t("inbox.triageNoteTitle")}
        minRows={2}
        onBlur={flushNote}
        onChange={(next) => {
          setDraft(next);
          draftRef.current = next;
          if (!onSaveRef.current) return;
          if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = setTimeout(() => {
            debounceTimerRef.current = null;
            flushNote();
          }, 500);
        }}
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

function InboxInlineQuickEditPanel({
  fullDoc,
  spaces,
  allDocs,
  pending,
  onSave,
  onCancel,
}: {
  readonly fullDoc: DocumentRecord;
  readonly spaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly pending: boolean;
  readonly onSave: (patch: { readonly title: string; readonly contentMarkdown: string }) => void;
  readonly onCancel: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [titleDraft, setTitleDraft] = useState(fullDoc.title);
  const [bodyDraft, setBodyDraft] = useState(fullDoc.contentMarkdown);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-testid="inbox-inline-quick-edit"
    >
      <Textarea
        aria-label={t("inbox.quickEditTitlePlaceholder")}
        className="min-h-0 resize-none border-0 bg-transparent px-0 py-0 text-base font-semibold leading-snug shadow-none [field-sizing:content] focus-visible:ring-0"
        onChange={(e) => setTitleDraft(e.target.value.replace(/\r?\n/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            composerRef.current?.focus();
          }
        }}
        placeholder={t("inbox.quickEditTitlePlaceholder")}
        rows={1}
        value={titleDraft}
      />
      <div className="border-t border-[var(--inkade-divider)] pt-2">
        <RichMarkdownComposer
          ariaLabel={t("inbox.quickEdit")}
          minRows={6}
          onCancel={onCancel}
          onChange={setBodyDraft}
          onSubmit={() => {
            const latestBody = composerRef.current?.flushMarkdown() ?? bodyDraft;
            onSave({ title: titleDraft.trim(), contentMarkdown: latestBody });
          }}
          preset="composer"
          ref={composerRef}
          spaces={spaces}
          testId="inbox-inline-quick-edit-composer"
          value={bodyDraft}
          variant="borderless"
          workspaceDocs={allDocs}
        />
      </div>
      <div className="flex items-center justify-end gap-1.5 border-t border-[var(--inkade-divider)] pt-2.5">
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">
          {t("common.cancel")}
        </Button>
        <Button
          disabled={pending}
          loading={pending}
          onClick={() => {
            const latestBody = composerRef.current?.flushMarkdown() ?? bodyDraft;
            onSave({ title: titleDraft.trim(), contentMarkdown: latestBody });
          }}
          size="xs"
          type="button"
          variant="default"
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

export function InboxDocumentDetail({
  item,
  fullDoc,
  detailPending,
  reviewRevisionsPending,
  latestReviewRevision,
  previousReviewRevision,
  hasReviewDiff,
  spaces,
  targetSpaces,
  allDocs,
  inboxSpaceId,
  effectiveTheme,
  metaControls,
  moveMenuOpen,
  onMoveMenuOpenChange,
  shortcutsAllowed,
  applyReviewPending,
  markReadPending,
  archiveOutPending,
  convertPending,
  trashPending,
  quickUpdatePending = false,
  triageNotePending = false,
  undoBatchPending,
  rollbackConflictPrompt,
  onBackToQueue,
  onOpenDocument,
  onOpenWikilink,
  onDispatchTarget,
  onApplyReview,
  onMarkRead,
  onUndoBatch,
  onDismissRollbackConflict,
  onArchiveOut,
  onMoveToSpace,
  onConvertToArticle,
  onSaveQuickEdit,
  onSaveTriageNote,
  onTrash,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
}: InboxDocumentDetailProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const [inlineEditing, setInlineEditing] = useState(false);

  useEffect(() => {
    setInlineEditing(false);
  }, [item.doc.id]);

  if (item.kind === "digest") {
    const doc = item.doc;
    const canAlsoArchiveClip =
      !isInboxArchivedDoc(doc) && (doc.spaceId === inboxSpaceId || doc.kind === "clip");
    const activeBatchConflict =
      item.batchId &&
      rollbackConflictPrompt?.batchId === item.batchId &&
      rollbackConflictPrompt.conflicts.length > 0
        ? rollbackConflictPrompt
        : null;
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex min-h-11 sm:h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-1.5 sm:py-0">
          <div className="flex min-w-0 items-center gap-2">
            <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
              <ArrowLeftIcon />
              {t("inbox.backToQueue")}
            </Button>
            <DocumentKindIcon kind={doc.kind} size="xs" />
            <span className="truncate text-sm font-medium text-foreground">
              {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
            </span>
            <Badge className="font-mono" size="sm" variant="outline">
              {t("common.version", { version: doc.version })}
            </Badge>
            <Badge size="sm" variant="info">
              {t("inbox.kindDigest")}
            </Badge>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {metaControls}
            <InboxMoveToSpaceMenu
              doc={doc}
              moveMenuOpen={moveMenuOpen}
              onMoveMenuOpenChange={onMoveMenuOpenChange}
              onMoveToSpace={onMoveToSpace}
              targetSpaces={targetSpaces}
            />
            {fullDoc && fullDoc.kind !== "outline" && onSaveQuickEdit && (
              <Button
                aria-label={t("inbox.quickEdit")}
                aria-pressed={inlineEditing}
                onClick={() => setInlineEditing((prev) => !prev)}
                size="xs"
                title={t("inbox.quickEdit")}
                variant={inlineEditing ? "secondary" : "ghost"}
              >
                <DocumentTextIcon />
                <span className="hidden 2xl:inline">{t("inbox.quickEdit")}</span>
              </Button>
            )}
            {item.batchId && onUndoBatch && (
              <Button
                aria-label={t("inbox.undoBatch")}
                loading={Boolean(undoBatchPending)}
                onClick={() => item.batchId && onUndoBatch(item.batchId)}
                size="xs"
                title={t("inbox.undoBatch")}
                variant="ghost"
              >
                <RotateAnticlockwiseIcon />
                <span className="hidden 2xl:inline">{t("inbox.undoBatch")}</span>
              </Button>
            )}
            {canAlsoArchiveClip && (
              <Button
                aria-label={t("inbox.archiveOut")}
                loading={archiveOutPending}
                onClick={() => onArchiveOut(doc)}
                size="xs"
                title={t("inbox.archiveOut")}
                variant="ghost"
              >
                <ArchiveIcon />
                <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
                <Kbd className="hidden 2xl:inline-flex">E</Kbd>
              </Button>
            )}
            <Button
              aria-label={t("reviewCenter.markReadAndNext")}
              loading={markReadPending}
              onClick={() => onMarkRead(doc.id)}
              size="xs"
              title={t("reviewCenter.markReadAndNext")}
              variant="secondary"
            >
              <CheckIcon />
              <span className="hidden lg:inline">{t("reviewCenter.markReadAndNext")}</span>
            </Button>
            <Button
              className="shrink-0 whitespace-nowrap"
              data-testid="inbox-open-full-doc-btn"
              onClick={() => onOpenDocument(doc.id)}
              size="xs"
              variant="ghost"
            >
              <span>{t("inbox.openFullDoc")}</span>
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1" scrollFade>
          <div
            className={
              hasReviewDiff
                ? "mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 lg:px-8"
                : "mx-auto flex w-full max-w-[72ch] flex-col gap-6 px-4 py-6 lg:px-8"
            }
          >
            {activeBatchConflict && onUndoBatch && (
              <div
                className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-xs"
                data-slot="inbox-undo-batch-conflict"
              >
                <div className="flex items-start gap-2 text-warning-text">
                  <DangerTriangleIcon className="mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-semibold">{t("inbox.undoBatchConflictTitle")}</p>
                    <p className="text-muted-foreground">{t("inbox.undoBatchConflictDesc")}</p>
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {activeBatchConflict.conflicts.map((conflict) => (
                        <li key={conflict.documentId}>
                          {conflict.documentTitle || conflict.documentId}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <Button
                    onClick={() => onDismissRollbackConflict?.()}
                    size="xs"
                    variant="outline"
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    loading={Boolean(undoBatchPending)}
                    onClick={() => onUndoBatch(activeBatchConflict.batchId, true)}
                    size="xs"
                    variant="default"
                  >
                    {t("inbox.undoBatchForceConfirm")}
                  </Button>
                </div>
              </div>
            )}
            {reviewRevisionsPending || (doc.kind !== "outline" && detailPending) ? (
              <TrackChangesSkeleton />
            ) : hasReviewDiff && previousReviewRevision && fullDoc ? (
              <InlineTrackChangesViewer
                applying={applyReviewPending}
                changeSummary={
                  latestReviewRevision?.changeSummary === "Initial version"
                    ? t("inbox.initialVersion")
                    : latestReviewRevision?.changeSummary
                }
                enableKeyboardShortcuts={hasReviewDiff && shortcutsAllowed}
                navigationKeys="brackets"
                newLabel={t("document.agentVersionLabel", { version: fullDoc.version })}
                newMarkdown={fullDoc.contentMarkdown}
                oldLabel={t("common.version", { version: previousReviewRevision.version })}
                oldMarkdown={previousReviewRevision.contentMarkdown}
                onApplyResolvedMarkdown={(resolved) => onApplyReview(fullDoc, resolved)}
              />
            ) : (
              <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-4 text-xs text-muted-foreground">
                {latestReviewRevision?.changeSummary || item.batchSummary ? (
                  <p className="font-medium text-foreground">
                    {latestReviewRevision?.changeSummary === "Initial version"
                      ? t("inbox.initialVersion")
                      : (latestReviewRevision?.changeSummary ??
                        formatLocalizedBriefingSummary(item.batchSummary, item.batchSummary ?? "", t))}
                  </p>
                ) : null}
                <p>{t("reviewCenter.noDiffPreviewHint")}</p>
              </div>
            )}

            <InboxTriageQuickNoteSection
              allDocs={allDocs}
              doc={doc}
              fullDoc={fullDoc}
              onSaveTriageNote={onSaveTriageNote}
              pending={triageNotePending}
              spaces={spaces}
            />

            {inlineEditing && fullDoc && fullDoc.kind !== "outline" && onSaveQuickEdit ? (
              <InboxInlineQuickEditPanel
                allDocs={allDocs}
                fullDoc={fullDoc}
                onCancel={() => setInlineEditing(false)}
                onSave={(patch) => {
                  void onSaveQuickEdit(fullDoc, patch)
                    .then(() => setInlineEditing(false))
                    .catch(() => {});
                }}
                pending={quickUpdatePending}
                spaces={spaces}
              />
            ) : fullDoc ? (
              <ArticleReader
                agentActions={{
                  onAskAgent: (anchor) =>
                    onDispatchTarget({
                      documentId: fullDoc.id,
                      documentTitle: fullDoc.title,
                      selectionAnchor: anchor,
                      excerpt: anchor.quote,
                      defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
                    }),
                  onMarkAgentUpdateRead: () => onMarkRead(fullDoc.id),
                  onViewDiff: () => onOpenDocument(fullDoc.id),
                }}
                artifactActions={{
                  onIssueArtifactTicket,
                  onSubmitArtifactComment,
                }}
                document={{ ...fullDoc, unreadAgentUpdate: false }}
                enableKeyboardNav={false}
                navigationActions={{
                  onOpenSecuritySettings,
                  onOpenWikilink,
                }}
                showMarginaliaRail={false}
                showToc={false}
                spaces={spaces}
                theme={effectiveTheme}
                workspaceDocs={allDocs}
              />
            ) : (
              <TrackChangesSkeleton />
            )}
          </div>
        </ScrollArea>
      </div>
    );
  }

  const clipDoc = item.doc;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>

          <InboxMoveToSpaceMenu
            doc={clipDoc}
            moveMenuOpen={moveMenuOpen}
            onMoveMenuOpenChange={onMoveMenuOpenChange}
            onMoveToSpace={onMoveToSpace}
            targetSpaces={targetSpaces}
          />
          {fullDoc && fullDoc.kind !== "outline" && onSaveQuickEdit && (
            <Button
              aria-label={t("inbox.quickEdit")}
              aria-pressed={inlineEditing}
              onClick={() => setInlineEditing((prev) => !prev)}
              size="xs"
              title={t("inbox.quickEdit")}
              variant={inlineEditing ? "secondary" : "ghost"}
            >
              <DocumentTextIcon />
              <span className="hidden 2xl:inline">{t("inbox.quickEdit")}</span>
            </Button>
          )}

          <Button
            aria-label={t("inbox.convertToArticle")}
            loading={convertPending}
            onClick={() => onConvertToArticle(clipDoc)}
            size="xs"
            title={t("inbox.convertToArticle")}
            variant="secondary"
          >
            <FileTextIcon />
            <span className="hidden lg:inline">{t("inbox.convertToArticle")}</span>
            <Kbd className="hidden 2xl:inline-flex">A</Kbd>
          </Button>

          <Button
            aria-label={t("inbox.dispatchAde")}
            onClick={() =>
              onDispatchTarget({
                documentId: clipDoc.id,
                documentTitle: clipDoc.title,
                excerpt: clipDoc.excerpt || fullDoc?.contentText.slice(0, 260) || "",
              })
            }
            size="xs"
            title={t("inbox.dispatchAde")}
            variant="ghost"
          >
            <PlaneIcon />
            <span className="hidden 2xl:inline">{t("inbox.dispatchAde")}</span>
            <Kbd className="hidden 2xl:inline-flex">D</Kbd>
          </Button>

          <Button
            aria-label={t("inbox.archiveOut")}
            loading={archiveOutPending}
            onClick={() => onArchiveOut(clipDoc)}
            size="xs"
            title={t("inbox.archiveOut")}
            variant="ghost"
          >
            <ArchiveIcon />
            <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
            <Kbd className="hidden 2xl:inline-flex">E</Kbd>
          </Button>

          {metaControls}

          <Button
            aria-label={t("inbox.trashAria")}
            loading={trashPending}
            onClick={() => onTrash(clipDoc.id)}
            size="xs"
            variant="ghost"
          >
            <TrashBinMinimalisticIcon className="text-muted-foreground hover:text-destructive-text" />
            <Kbd className="hidden 2xl:inline-flex">⌫</Kbd>
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {clipDoc.sourceUrl && (
            <Button
              aria-label={t("inbox.sourceOriginal")}
              render={<a href={clipDoc.sourceUrl} rel="noreferrer noopener" target="_blank" />}
              size="xs"
              title={t("inbox.sourceOriginal")}
              variant="ghost"
            >
              <SquareTopDownIcon />
              <span className="hidden 2xl:inline">{t("inbox.sourceOriginal")}</span>
            </Button>
          )}
          <Button
            className="shrink-0 whitespace-nowrap"
            data-testid="inbox-open-full-doc-btn"
            onClick={() => onOpenDocument(clipDoc.id)}
            size="xs"
            variant="ghost"
          >
            <span>{t("inbox.openFullDoc")}</span>
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="mx-auto flex w-full max-w-[72ch] flex-col gap-4 px-4 py-6 lg:px-8">
          <InboxTriageQuickNoteSection
            allDocs={allDocs}
            doc={clipDoc}
            fullDoc={fullDoc}
            onSaveTriageNote={onSaveTriageNote}
            pending={triageNotePending}
            spaces={spaces}
          />
          {inlineEditing && fullDoc && fullDoc.kind !== "outline" && onSaveQuickEdit ? (
            <InboxInlineQuickEditPanel
              allDocs={allDocs}
              fullDoc={fullDoc}
              onCancel={() => setInlineEditing(false)}
              onSave={(patch) => {
                void onSaveQuickEdit(fullDoc, patch)
                  .then(() => setInlineEditing(false))
                  .catch(() => {});
              }}
              pending={quickUpdatePending}
              spaces={spaces}
            />
          ) : fullDoc ? (
            <ArticleReader
              agentActions={{
                onAskAgent: (anchor) =>
                  onDispatchTarget({
                    documentId: fullDoc.id,
                    documentTitle: fullDoc.title,
                    selectionAnchor: anchor,
                    excerpt: anchor.quote,
                    defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
                  }),
                onMarkAgentUpdateRead: () => onMarkRead(fullDoc.id),
                onViewDiff: () => onOpenDocument(clipDoc.id),
              }}
              artifactActions={{
                onIssueArtifactTicket,
                onSubmitArtifactComment,
              }}
              document={fullDoc}
              enableKeyboardNav={false}
              navigationActions={{
                onOpenSecuritySettings,
                onOpenWikilink,
              }}
              showMarginaliaRail={false}
              showToc={false}
              spaces={spaces}
              theme={effectiveTheme}
              workspaceDocs={allDocs}
            />
          ) : (
            <TrackChangesSkeleton />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
