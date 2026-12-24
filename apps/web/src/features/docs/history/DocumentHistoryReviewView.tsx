import type { DocumentId, DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  GridDisclosure,
  INKADE_BREAKPOINTS,
  ScrollArea,
} from "@inkade/ui";
import { ChevronDownIcon, ClockIcon, GitDiffIcon, ListTreeIcon, LockIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { hasActiveOverlayInDom, isImeEvent } from "../../../lib/shortcuts.ts";
import { HistoryReviewCanvasBody } from "./HistoryReviewCanvasBody.tsx";
import { useHistoryReviewMutations } from "./useHistoryReviewMutations.ts";
import { useHistoryReviewState } from "./useHistoryReviewState.ts";
import { SectionChangeMinibar } from "./SectionChangeMinibar.tsx";
import { VersionTimelinePanel } from "./VersionTimelinePanel.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface DocumentHistoryReviewViewProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly reviewRequest: { readonly documentId: DocumentId; readonly version: number; readonly seq: number } | null;
  readonly overlayOwnerId?: string | undefined;
  readonly onClearReviewRequest: () => void;
  readonly onClose: () => void;
}

function scrollToHunk(container: HTMLElement | null, hunkId: string): void {
  if (!container) return;
  const target = container.querySelector<HTMLElement>(`[data-hunk-id="${hunkId}"]`);
  target?.scrollIntoView({ block: "center", behavior: "smooth" });
}

export function DocumentHistoryReviewView({
  doc,
  isReadOnly,
  reviewRequest,
  overlayOwnerId,
  onClearReviewRequest,
  onClose,
}: DocumentHistoryReviewViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [activeHunkId, setActiveHunkId] = useState<string | null>(null);
  const [pendingHistoricalApply, setPendingHistoricalApply] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : INKADE_BREAKPOINTS.lg,
  );
  const [timelineDrawerOpen, setTimelineDrawerOpen] = useState(false);
  const [sectionsDrawerOpen, setSectionsDrawerOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeEvent(event) ||
        pendingHistoricalApply !== null ||
        hasActiveOverlayInDom()
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, pendingHistoricalApply]);

  useEffect(() => {
    const syncViewport = (): void => {
      if (typeof window !== "undefined") setViewportWidth(window.innerWidth);
    };
    syncViewport();
    if (typeof window !== "undefined") {
      window.addEventListener("resize", syncViewport);
    }
    const el = rootRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      const measured = el.getBoundingClientRect().width;
      setContainerWidth(measured > 0 ? measured : null);
      observer = new ResizeObserver((entries) => {
        const nextWidth = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
        setContainerWidth(nextWidth > 0 ? nextWidth : null);
      });
      observer.observe(el);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", syncViewport);
      }
      observer?.disconnect();
    };
  }, []);

  const isCompactLayout =
    containerWidth !== null
      ? containerWidth < INKADE_BREAKPOINTS.lg
      : viewportWidth > 0 && viewportWidth < INKADE_BREAKPOINTS.lg;

  const history = useHistoryReviewState(doc, doc.id, reviewRequest, onClearReviewRequest);
  const mutations = useHistoryReviewMutations({ documentId: doc.id, doc, onWritebackSuccess: onClose });
  const { hunks, stats } = history.sectionModel;
  const firstHunkId = hunks[0]?.id ?? null;

  useEffect(() => {
    if (!firstHunkId) {
      if (activeHunkId !== null) setActiveHunkId(null);
      return;
    }
    if (activeHunkId === null || !hunks.some((h) => h.id === activeHunkId)) {
      setActiveHunkId(firstHunkId);
    }
  }, [activeHunkId, firstHunkId, hunks]);

  const jumpToHunk = useCallback((hunkId: string): void => {
    setActiveHunkId(hunkId);
    scrollToHunk(contentRef.current, hunkId);
  }, []);

  const navigateChange = useCallback((direction: 1 | -1): void => {
    if (hunks.length === 0) return;
    const current = hunks.findIndex((hunk) => hunk.id === activeHunkId);
    const next = (current + direction + hunks.length) % hunks.length;
    jumpToHunk(hunks[next]?.id ?? "");
  }, [activeHunkId, hunks, jumpToHunk]);

  const commitResolvedMarkdown = useCallback((resolvedMarkdown: string): void => {
    mutations.applyMarkdownMutation.mutate({
      changeSummary: (
        t as unknown as (key: string, options?: Readonly<Record<string, unknown>>) => string
      )(
        "document.historyReviewApplySummary",
        {
          fromVersion: history.selection.fromVersion,
          toVersion: history.selection.toVersion,
        },
      ),
      expectedVersion: doc.version,
      markdown: resolvedMarkdown,
    });
  }, [doc.version, history.selection.fromVersion, history.selection.toVersion, mutations.applyMarkdownMutation, t]);

  const handleApplyResolved = useCallback((resolvedMarkdown: string): void => {
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline || isReadOnly) return;
    if (history.selection.toVersion < doc.version) {
      setPendingHistoricalApply(resolvedMarkdown);
      return;
    }
    commitResolvedMarkdown(resolvedMarkdown);
  }, [commitResolvedMarkdown, doc.kind, doc.version, history.selection.toVersion, isReadOnly]);

  const handleRestore = useCallback((version: number): void => {
    mutations.restoreRevisionMutation.mutate(version);
  }, [mutations.restoreRevisionMutation]);

  const isOutline = doc.kind === DOCUMENT_KINDS.byKey.Outline;
  const canCompare = history.selection.fromVersion !== history.selection.toVersion;
  const diffData = history.diffQuery.data?.diff;
  const snapshotMarkdown =
    history.toRevision?.contentMarkdown ??
    history.fromRevision?.contentMarkdown ??
    (history.selection.toVersion === doc.version ? doc.contentMarkdown : undefined);

  const diffCanvasNode = (
    <ScrollArea
      className="min-h-0 min-w-0 flex-1"
      data-slot="history-review-diff-scroll"
      data-testid="history-review-diff-scroll"
      lockAxis="x"
      scrollbarGutter="auto"
      viewportClassName="overflow-y-auto px-4 py-3"
      viewportRef={contentRef}
    >
      <HistoryReviewCanvasBody
        applying={mutations.applyMarkdownMutation.isPending}
        canCompare={canCompare}
        currentVersion={doc.version}
        diff={diffData}
        fromRevision={history.fromRevision}
        fromVersion={history.selection.fromVersion}
        isOutline={isOutline}
        isReadOnly={isReadOnly}
        isSyntheticCurrentTo={history.isSyntheticCurrentTo}
        onApplyResolved={handleApplyResolved}
        onRestore={handleRestore}
        overlayOwnerId={overlayOwnerId}
        pending={history.revisionsPending || history.requestPending}
        restoring={mutations.restoreRevisionMutation.isPending}
        snapshotMarkdown={snapshotMarkdown}
        toRevision={history.toRevision}
        toVersion={history.selection.toVersion}
      />
    </ScrollArea>
  );

  const timelinePanelProps = {
    currentVersion: history.currentVersion,
    fromVersion: history.selection.fromVersion,
    hasMoreRevisions: history.hasMoreRevisions,
    loadingMoreRevisions: history.loadingMoreRevisions,
    onCompareCurrent: history.compareWithCurrent,
    onLoadMoreRevisions: () => void history.loadMoreRevisions(),
    onSelectFrom: history.setFromVersion,
    onSelectTo: history.setToVersion,
    pending: history.revisionsPending || history.requestPending,
    revisions: history.revisions,
    toVersion: history.selection.toVersion,
  };

  const minibarProps = {
    activeHunkId,
    onJumpToHunk: (hunkId: string) => {
      jumpToHunk(hunkId);
      if (isCompactLayout) setSectionsDrawerOpen(false);
    },
    onNextChange: () => navigateChange(1),
    onPrevChange: () => navigateChange(-1),
    stats,
  };

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-background"
      data-compact-layout={isCompactLayout ? "true" : "false"}
      data-slot="document-history-review"
      ref={rootRef}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2">
        <div className="flex items-center gap-2">
          <GitDiffIcon className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">{t("diff.historyReviewTitle")}</h2>
          {isOutline && (
            <Badge size="sm" variant="warning">
              <LockIcon className="size-3" />
              {t("diff.outlineSnapshotReadOnly")}
            </Badge>
          )}
        </div>
        <Button onClick={onClose} size="xs" variant="ghost">{t("diff.closeComparison")}</Button>
      </div>

      {isCompactLayout ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="history-review-compact-shell">
          <div
            className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/20 px-3 py-1.5"
            data-testid="history-review-compact-bar"
          >
            <Button
              aria-expanded={timelineDrawerOpen}
              data-testid="history-review-toggle-timeline"
              onClick={() => {
                setTimelineDrawerOpen((prev) => !prev);
                setSectionsDrawerOpen(false);
              }}
              size="xs"
              variant={timelineDrawerOpen ? "secondary" : "outline"}
            >
              <ClockIcon className="size-3.5" />
              <span>{t("diff.versionTimeline")}</span>
              <Badge size="sm" variant="secondary">
                {t("common.version", { version: history.selection.fromVersion })}
              </Badge>
              <span aria-hidden="true">→</span>
              <Badge size="sm" variant="secondary">
                {t("common.version", { version: history.selection.toVersion })}
              </Badge>
              <ChevronDownIcon className={timelineDrawerOpen ? "size-3 rotate-180 transition-transform" : "size-3 transition-transform"} />
            </Button>
            <Button
              aria-expanded={sectionsDrawerOpen}
              data-testid="history-review-toggle-sections"
              onClick={() => {
                setSectionsDrawerOpen((prev) => !prev);
                setTimelineDrawerOpen(false);
              }}
              size="xs"
              variant={sectionsDrawerOpen ? "secondary" : "outline"}
            >
              <ListTreeIcon className="size-3.5" />
              <span>{t("diff.sectionChanges")}</span>
              <Badge size="sm" variant="secondary">{stats.length}</Badge>
              <ChevronDownIcon className={sectionsDrawerOpen ? "size-3 rotate-180 transition-transform" : "size-3 transition-transform"} />
            </Button>
          </div>
          <GridDisclosure open={timelineDrawerOpen}>
            <div className="max-h-64 overflow-hidden border-b border-border/70">
              <VersionTimelinePanel
                {...timelinePanelProps}
                className="h-64 border-r-0"
              />
            </div>
          </GridDisclosure>
          <GridDisclosure open={sectionsDrawerOpen}>
            <div className="max-h-60 overflow-hidden border-b border-border/70">
              <SectionChangeMinibar
                {...minibarProps}
                className="h-60 border-l-0"
              />
            </div>
          </GridDisclosure>
          {diffCanvasNode}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,14rem)] overflow-hidden">
          <VersionTimelinePanel {...timelinePanelProps} />
          {diffCanvasNode}
          <SectionChangeMinibar {...minibarProps} />
        </div>
      )}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingHistoricalApply(null);
        }}
        open={pendingHistoricalApply !== null}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("diff.historicalApplyConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("diff.historicalApplyConfirmDesc", {
                fromVersion: history.selection.fromVersion,
                toVersion: history.selection.toVersion,
                currentVersion: doc.version,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button onClick={() => setPendingHistoricalApply(null)} variant="outline">
              {t("common.cancel")}
            </Button>
            <Button
              loading={mutations.applyMarkdownMutation.isPending}
              onClick={() => {
                if (pendingHistoricalApply === null) return;
                const resolved = pendingHistoricalApply;
                setPendingHistoricalApply(null);
                commitResolvedMarkdown(resolved);
              }}
              variant="destructive"
            >
              {t("diff.historicalApplyConfirmAction")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
