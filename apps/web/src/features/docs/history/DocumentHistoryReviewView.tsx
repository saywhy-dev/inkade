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
} from "@inkade/ui";
import { GitDiffIcon, LockIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { HistoryReviewCanvasBody } from "./HistoryReviewCanvasBody.tsx";
import { useHistoryReviewMutations } from "./useHistoryReviewMutations.ts";
import { useHistoryReviewState } from "./useHistoryReviewState.ts";
import { SectionChangeMinibar } from "./SectionChangeMinibar.tsx";
import { VersionTimelinePanel } from "./VersionTimelinePanel.tsx";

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
  const contentRef = useRef<HTMLDivElement>(null);
  const [activeHunkId, setActiveHunkId] = useState<string | null>(null);
  const [pendingHistoricalApply, setPendingHistoricalApply] = useState<string | null>(null);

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
      changeSummary: `Review apply: v${history.selection.fromVersion} → v${history.selection.toVersion}`,
      expectedVersion: doc.version,
      markdown: resolvedMarkdown,
    });
  }, [doc.version, history.selection.fromVersion, history.selection.toVersion, mutations.applyMarkdownMutation]);

  const handleApplyResolved = useCallback((resolvedMarkdown: string): void => {
    if (doc.kind === "outline" || isReadOnly) return;
    if (history.selection.toVersion < doc.version) {
      setPendingHistoricalApply(resolvedMarkdown);
      return;
    }
    commitResolvedMarkdown(resolvedMarkdown);
  }, [commitResolvedMarkdown, doc.kind, doc.version, history.selection.toVersion, isReadOnly]);

  const handleRestore = useCallback((version: number): void => {
    mutations.restoreRevisionMutation.mutate(version);
  }, [mutations.restoreRevisionMutation]);

  const isOutline = doc.kind === "outline";
  const canCompare = history.selection.fromVersion !== history.selection.toVersion;
  const diffData = history.diffQuery.data?.diff;
  const snapshotMarkdown =
    history.toRevision?.contentMarkdown ??
    history.fromRevision?.contentMarkdown ??
    (history.selection.toVersion === doc.version ? doc.contentMarkdown : undefined);

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background" data-slot="document-history-review">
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

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,14rem)] overflow-hidden">
        <VersionTimelinePanel
          currentVersion={history.currentVersion}
          fromVersion={history.selection.fromVersion}
          hasMoreRevisions={history.hasMoreRevisions}
          loadingMoreRevisions={history.loadingMoreRevisions}
          onCompareCurrent={history.compareWithCurrent}
          onLoadMoreRevisions={() => void history.loadMoreRevisions()}
          onSelectFrom={history.setFromVersion}
          onSelectTo={history.setToVersion}
          pending={history.revisionsPending || history.requestPending}
          revisions={history.revisions}
          toVersion={history.selection.toVersion}
        />

        <div className="min-h-0 min-w-0 overflow-y-auto px-4 py-3" ref={contentRef}>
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
        </div>

        <SectionChangeMinibar
          activeHunkId={activeHunkId}
          onJumpToHunk={jumpToHunk}
          onNextChange={() => navigateChange(1)}
          onPrevChange={() => navigateChange(-1)}
          stats={stats}
        />
      </div>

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
