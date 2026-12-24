"use client";

import { buildInlineReviewModel, reconstructMarkdownFromSuggestions } from "@inkade/core/pure";
import { computeRevisionDiff } from "@inkade/core/editor-lite";
import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  RevisionDiffHunk,
  SuggestionDecision,
  SuggestionHunk,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { GitDiffIcon, SparklesIcon } from "@inkade/ui/icons";
import { cn, LiveRegion, useAppShortcut, useLiveAnnounce } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  createInkadeMarkdownUrlTransform,
  createInkadeRehypePlugins,
  createInkadeRemarkPlugins,
} from "../markdown-pipeline.ts";
import {
  applyHunkDecisionWithHistory,
  findNextReviewHunkIndex,
  type ReviewSessionState,
  undoLastHunkDecision,
} from "./review-session.ts";
import { ReviewHeaderBar, ReviewKeyboardLegend } from "./ReviewHeaderBar.tsx";
import { ReviewViewModeBar } from "./ReviewViewModeBar.tsx";
import {
  SuggestionHunkCard,
  type SuggestionViewMode,
} from "./SuggestionHunkCard.tsx";
import { DiffViewer } from "./DiffViewer.tsx";

const REVIEW_REMARK_PLUGINS = createInkadeRemarkPlugins({
  includeMath: true,
  includeInkadeSyntax: true,
});
const REVIEW_REHYPE_PLUGINS = createInkadeRehypePlugins({
  includeSlug: false,
  includeMath: true,
});
const REVIEW_URL_TRANSFORM = createInkadeMarkdownUrlTransform({
  allowInkadeSchemes: true,
});

export interface InlineTrackChangesViewerProps {
  readonly oldMarkdown: string;
  readonly newMarkdown: string;
  readonly oldLabel?: string | undefined;
  readonly newLabel?: string | undefined;
  readonly changeSummary?: string | null | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onApplyResolvedMarkdown?: ((resolvedMarkdown: string) => void) | undefined;
  readonly onCommentRework?: ((hunk: SuggestionHunk, comment: string) => void) | undefined;
  readonly onSwitchToCodeDiff?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly applying?: boolean | undefined;
  readonly enableKeyboardShortcuts?: boolean | undefined;
  readonly navigationKeys?: "jk" | "brackets" | undefined;
  readonly queuePosition?: number | undefined;
  readonly queueTotal?: number | undefined;
  readonly onPrevDocument?: (() => void) | undefined;
  readonly onNextDocument?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly defaultViewMode?: SuggestionViewMode | undefined;
  readonly applyLabel?: string | undefined;
}

function mapSuggestionAnchorsToSourceHunks(
  sourceHunks: readonly RevisionDiffHunk[],
  suggestionHunks: readonly SuggestionHunk[],
): ReadonlyArray<readonly string[]> {
  if (sourceHunks.length === 0) return [];
  const buckets: string[][] = sourceHunks.map(() => []);
  for (const sHunk of suggestionHunks) {
    let targetIdx = sourceHunks.findIndex((dHunk) => {
      const newEnd = dHunk.newStart + Math.max(1, dHunk.newLines) - 1;
      const oldEnd = dHunk.oldStart + Math.max(1, dHunk.oldLines) - 1;
      return (
        (sHunk.newStartLine >= dHunk.newStart && sHunk.newStartLine <= newEnd) ||
        (sHunk.oldStartLine >= dHunk.oldStart && sHunk.oldStartLine <= oldEnd)
      );
    });
    if (targetIdx < 0) {
      let bestDist = Number.POSITIVE_INFINITY;
      sourceHunks.forEach((dHunk, idx) => {
        const dist = Math.abs(dHunk.newStart - sHunk.newStartLine);
        if (dist < bestDist) {
          bestDist = dist;
          targetIdx = idx;
        }
      });
    }
    const bucket = buckets[targetIdx];
    if (bucket) bucket.push(sHunk.id);
  }
  return buckets.map((ids, idx) => (ids.length > 0 ? ids : [`hunk-${idx + 1}`]));
}

function hasDeletedTokens(hunks: readonly SuggestionHunk[]): boolean {
  return hunks.some((hunk) => hunk.tokens.some((token) => token.kind === "delete"));
}

export function InlineTrackChangesViewer({
  oldMarkdown,
  newMarkdown,
  oldLabel,
  newLabel,
  changeSummary,
  bindings,
  bridgeSessions,
  onApplyResolvedMarkdown,
  onCommentRework,
  onSwitchToCodeDiff,
  onClose,
  applying = false,
  enableKeyboardShortcuts = true,
  navigationKeys = "jk",
  queuePosition,
  queueTotal,
  onPrevDocument,
  onNextDocument,
  className,
  overlayOwnerId,
  defaultViewMode = "annotated",
  applyLabel,
}: InlineTrackChangesViewerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { message: liveMessage, politeness: livePoliteness, seq: liveSeq, announce } = useLiveAnnounce();
  const [reviewState, setReviewState] = useState<ReviewSessionState>({
    decisions: {},
    activeIndex: 0,
    history: [],
  });
  const reviewStateRef = useRef<ReviewSessionState>(reviewState);
  useLayoutEffect(() => {
    reviewStateRef.current = reviewState;
  });
  const [viewMode, setViewMode] = useState<SuggestionViewMode>(defaultViewMode);
  const [deletedExpanded, setDeletedExpanded] = useState(false);
  const [commentingHunkId, setCommentingHunkId] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const hunkRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const { segments, hunks } = useMemo(
    () => buildInlineReviewModel(oldMarkdown, newMarkdown),
    [oldMarkdown, newMarkdown],
  );
  const sourceDiff = useMemo(
    () => (viewMode === "source" ? computeRevisionDiff(oldMarkdown, newMarkdown) : null),
    [newMarkdown, oldMarkdown, viewMode],
  );

  useEffect(() => {
    setReviewState({ decisions: {}, activeIndex: 0, history: [] });
    setViewMode(defaultViewMode);
    setCommentingHunkId(null);
    setCommentDraft("");
  }, [oldMarkdown, newMarkdown, defaultViewMode]);

  const decisions = reviewState.decisions;
  const activeHunkIndex =
    hunks.length === 0 ? 0 : Math.max(0, Math.min(hunks.length - 1, reviewState.activeIndex));

  const pendingCount = useMemo(
    () => hunks.filter((h) => (decisions[h.id] ?? "pending") === "pending").length,
    [hunks, decisions],
  );

  const scrollHunkIntoView = useCallback((hunkId: string | undefined): void => {
    if (!hunkId) return;
    const el = hunkRefs.current.get(hunkId);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  const setHunkDecision = useCallback(
    (hunkId: string, decision: SuggestionDecision): void => {
      const idx = hunks.findIndex((h) => h.id === hunkId);
      const safeIdx = idx >= 0 ? idx : 0;
      setReviewState((prev) =>
        applyHunkDecisionWithHistory(prev, hunkId, safeIdx, decision, hunks),
      );
      if (decision === "accepted") {
        announce(t("reader.hunkAcceptedAnnouncement", { index: safeIdx + 1 }));
      } else if (decision === "rejected") {
        announce(t("reader.hunkRejectedAnnouncement", { index: safeIdx + 1 }));
      }
    },
    [announce, hunks, t],
  );

  const handleUndoLast = useCallback((): void => {
    if (reviewStateRef.current.history.length === 0) return;
    setReviewState((prev) => {
      const next = undoLastHunkDecision(prev);
      const targetHunk = hunks[next.activeIndex];
      scrollHunkIntoView(targetHunk?.id);
      return next;
    });
    announce(t("reader.hunkUndoneAnnouncement"));
  }, [announce, hunks, scrollHunkIntoView, t]);

  const onReviewKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const lower = event.key.toLowerCase();
      const isNextHunk = navigationKeys === "brackets" ? event.key === "]" : lower === "j";
      const isPrevHunk = navigationKeys === "brackets" ? event.key === "[" : lower === "k";

      if (isNextHunk || isPrevHunk) {
        event.preventDefault();
        const direction = isNextHunk ? 1 : -1;
        setReviewState((prev) => {
          const nextIdx = findNextReviewHunkIndex(hunks, prev.decisions, prev.activeIndex, direction);
          scrollHunkIntoView(hunks[nextIdx]?.id);
          return { ...prev, activeIndex: nextIdx };
        });
      } else if (lower === "y" || lower === "n") {
        event.preventDefault();
        const decision: SuggestionDecision = lower === "y" ? "accepted" : "rejected";
        const current = reviewStateRef.current;
        const idx = Math.max(0, Math.min(hunks.length - 1, current.activeIndex));
        const target = hunks[idx];
        if (!target) return;
        setReviewState((prev) => {
          const safeIdx = Math.max(0, Math.min(hunks.length - 1, prev.activeIndex));
          const activeTarget = hunks[safeIdx];
          if (!activeTarget) return prev;
          const next = applyHunkDecisionWithHistory(prev, activeTarget.id, safeIdx, decision, hunks);
          scrollHunkIntoView(hunks[next.activeIndex]?.id);
          return next;
        });
        announce(
          t(
            decision === "accepted"
              ? "reader.hunkAcceptedAnnouncement"
              : "reader.hunkRejectedAnnouncement",
            { index: idx + 1 },
          ),
        );
      } else if (lower === "z") {
        event.preventDefault();
        handleUndoLast();
      }
    },
    [announce, handleUndoLast, hunks, navigationKeys, scrollHunkIntoView, t],
  );

  useAppShortcut({
    enabled: enableKeyboardShortcuts && hunks.length > 0,
    ignoreTargets: "text-editable",
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    shouldHandle: (event) => !event.metaKey && !event.ctrlKey && !event.altKey,
    onKeyDown: onReviewKeyDown,
  });

  const applyAllDecisions = (targetDecision: Exclude<SuggestionDecision, "pending">): void => {
    if (hunks.length === 0) return;
    const hasChanges = hunks.some(
      (h) => (reviewStateRef.current.decisions[h.id] ?? "pending") !== targetDecision,
    );
    if (!hasChanges) return;
    setReviewState((prev) => {
      const changes = hunks
        .filter((h) => (prev.decisions[h.id] ?? "pending") !== targetDecision)
        .map((h) => ({
          hunkId: h.id,
          prevDecision: prev.decisions[h.id] ?? ("pending" as const),
        }));
      if (changes.length === 0) return prev;
      const next: Record<string, SuggestionDecision> = { ...prev.decisions };
      for (const h of hunks) next[h.id] = targetDecision;
      const firstChange = changes[0];
      if (!firstChange) return prev;
      return {
        decisions: next,
        activeIndex: prev.activeIndex,
        history: [
          ...prev.history,
          {
            hunkId: firstChange.hunkId,
            prevDecision: firstChange.prevDecision,
            prevIndex: prev.activeIndex,
            changes,
          },
        ],
      };
    });
    announce(
      t(
        targetDecision === "accepted"
          ? "reader.hunkAllAcceptedAnnouncement"
          : "reader.hunkAllRejectedAnnouncement",
        { count: hunks.length },
      ),
    );
  };

  const handleApply = (): void => {
    if (pendingCount > 0) return;
    const resolved = reconstructMarkdownFromSuggestions(segments, decisions, "new");
    onApplyResolvedMarkdown?.(resolved);
  };

  const handleSendComment = (hunk: SuggestionHunk): void => {
    const trimmed = commentDraft.trim();
    if (!trimmed) return;
    onCommentRework?.(hunk, trimmed);
    setCommentingHunkId(null);
    setCommentDraft("");
  };

  const sourceHunkAnchorIds = useMemo(
    () => (sourceDiff ? mapSuggestionAnchorsToSourceHunks(sourceDiff.hunks, hunks) : undefined),
    [hunks, sourceDiff],
  );

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-[var(--shadow-card)]",
        className,
      )}
      data-slot="inline-track-changes-viewer"
      data-view-mode={viewMode}
    >
      <ReviewHeaderBar
        applying={applying}
        applyLabel={applyLabel}
        hasApplyHandler={Boolean(onApplyResolvedMarkdown)}
        hasHistory={reviewState.history.length > 0}
        hunksCount={hunks.length}
        newLabel={newLabel}
        oldLabel={oldLabel}
        onAcceptAll={() => applyAllDecisions("accepted")}
        onApply={handleApply}
        onClose={onClose}
        onNextDocument={onNextDocument}
        onPrevDocument={onPrevDocument}
        onRejectAll={() => applyAllDecisions("rejected")}
        onSwitchToCodeDiff={onSwitchToCodeDiff}
        onUndo={handleUndoLast}
        pendingCount={pendingCount}
        queuePosition={queuePosition}
        queueTotal={queueTotal}
      />

      <ReviewViewModeBar
        deletedExpanded={deletedExpanded}
        hasDeletions={hasDeletedTokens(hunks)}
        hasHunks={hunks.length > 0}
        mode={viewMode}
        onModeChange={setViewMode}
        onToggleDeletedExpanded={() => setDeletedExpanded((prev) => !prev)}
      />

      {changeSummary && (
        <div className="flex items-start gap-2 border-b bg-brand-subtle/40 px-4 py-2 text-xs text-foreground">
          <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <span className="font-semibold text-primary">{t("diff.agentSummaryLabel")}: </span>
            <span>{changeSummary}</span>
          </div>
        </div>
      )}

      {hunks.length === 0 ? (
        <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
          <GitDiffIcon className="size-4" />
          <span>{t("diff.noChangesDesc")}</span>
        </div>
      ) : viewMode === "clean" ? (
        <div className="inkade-prose mx-auto w-full max-w-[var(--inkade-measure-default)] px-6 py-5" data-slot="review-clean-draft">
          {segments.map((seg, idx) => {
            if (seg.type === "unchanged") {
              return (
                <Markdown
                  key={`clean-unchanged-${idx}`}
                  rehypePlugins={REVIEW_REHYPE_PLUGINS}
                  remarkPlugins={REVIEW_REMARK_PLUGINS}
                  urlTransform={REVIEW_URL_TRANSFORM}
                >
                  {seg.text}
                </Markdown>
              );
            }
            const { hunk } = seg;
            const decision = decisions[hunk.id] ?? "pending";
            const chosen = decision === "rejected" ? hunk.oldText : hunk.newText;
            return (
              <div
                data-hunk-decision={decision}
                data-hunk-id={hunk.id}
                key={hunk.id}
              >
                {chosen.trim().length > 0 ? (
                  <Markdown
                    rehypePlugins={REVIEW_REHYPE_PLUGINS}
                    remarkPlugins={REVIEW_REMARK_PLUGINS}
                    urlTransform={REVIEW_URL_TRANSFORM}
                  >
                    {chosen}
                  </Markdown>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : viewMode === "source" && sourceDiff ? (
        <div className="p-3" data-slot="review-source-diff">
          <DiffViewer
            changeSummary={null}
            diff={sourceDiff}
            hunkAnchorIds={sourceHunkAnchorIds}
            newLabel={newLabel}
            oldLabel={oldLabel}
          />
        </div>
      ) : (
        <div className="inkade-prose mx-auto w-full max-w-[var(--inkade-measure-default)] px-6 py-5">
          {segments.map((seg, idx) => {
            if (seg.type === "unchanged") {
              return (
                <div className="my-2 opacity-90" key={`unchanged-${idx}`}>
                  <Markdown
                    rehypePlugins={REVIEW_REHYPE_PLUGINS}
                    remarkPlugins={REVIEW_REMARK_PLUGINS}
                    urlTransform={REVIEW_URL_TRANSFORM}
                  >
                    {seg.text}
                  </Markdown>
                </div>
              );
            }

            const { hunk } = seg;
            const decision = decisions[hunk.id] ?? "pending";
            const isCommenting = commentingHunkId === hunk.id;

            return (
              <SuggestionHunkCard
                bindings={bindings}
                commentDraft={commentDraft}
                decision={decision}
                deletedExpanded={deletedExpanded}
                hasCommentHandler={Boolean(onCommentRework)}
                hunk={hunk}
                isActive={hunk.index === activeHunkIndex}
                isCommenting={isCommenting}
                key={hunk.id}
                onCommentDraftChange={setCommentDraft}
                onDecision={(next) => setHunkDecision(hunk.id, next)}
                onSelect={() => setReviewState((prev) => ({ ...prev, activeIndex: hunk.index }))}
                onSubmitComment={() => handleSendComment(hunk)}
                onToggleComment={() => {
                  setCommentingHunkId(isCommenting ? null : hunk.id);
                  setCommentDraft("");
                }}
                onToggleDeleted={() => setDeletedExpanded((prev) => !prev)}
                onlineBridgeSessions={bridgeSessions}
                setCardRef={(el) => {
                  if (el) hunkRefs.current.set(hunk.id, el);
                  else hunkRefs.current.delete(hunk.id);
                }}
                viewMode={viewMode}
              />
            );
          })}
        </div>
      )}

      {enableKeyboardShortcuts && hunks.length > 0 && (
        <ReviewKeyboardLegend navigationKeys={navigationKeys} />
      )}
      <LiveRegion
        announcementKey={liveSeq}
        message={liveMessage}
        politeness={livePoliteness}
        testId="track-changes-live-region"
      />
    </div>
  );
}
