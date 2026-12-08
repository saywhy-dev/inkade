import { computeRevisionDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { AutoMergeReviewRecord } from "@inkade/sync-engine";
import { Badge, Button, cn } from "@inkade/ui";
import {
  AlertTriangleIcon,
  CheckIcon,
  GitDiffIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../shell/dates.ts";
import { runSyncCallback } from "./sync-presenters.ts";
import type {
  AutoMergeReviewBannerProps,
  OrphanedHighlightBadgeProps,
} from "./types.ts";

function resolveDiffLineClass(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) {
    return "border-l-2 border-success bg-success/10 text-success-text";
  }
  if (line.startsWith("-") && !line.startsWith("---")) {
    return "border-l-2 border-destructive bg-destructive/10 text-destructive-text";
  }
  return "text-muted-foreground";
}

function AutoMergeDiffViewer({
  diff,
}: {
  readonly diff: ReturnType<typeof computeRevisionDiff>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="border-t border-border/70 bg-card/80 px-3.5 py-2.5"
      data-testid="auto-merge-diff-viewer"
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <Badge size="sm" variant="outline">
          {t("sync.mergeDiffStats", {
            additions: diff.additions,
            deletions: diff.deletions,
          })}
        </Badge>
      </div>
      {diff.hunks.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("sync.mergeDiffNoChanges")}</p>
      ) : (
        <div className="max-h-72 overflow-y-auto overflow-x-auto rounded-md border border-border/70 bg-background font-mono text-xs">
          {diff.hunks.map((hunk, hunkIdx) => (
            <div
              className="border-b border-border/50 last:border-b-0"
              key={`${hunk.oldStart}-${hunk.newStart}-${hunkIdx}`}
            >
              <div className="bg-muted/50 px-2.5 py-1 text-[11px] text-muted-foreground">
                <code>{`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`}</code>
              </div>
              {hunk.lines.map((line, lineIdx) => (
                <div
                  className={cn(
                    "whitespace-pre-wrap break-words px-2.5 py-0.5 leading-relaxed",
                    resolveDiffLineClass(line),
                  )}
                  key={`${hunkIdx}-${lineIdx}`}
                >
                  {line}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface AutoMergeReviewItemProps {
  readonly review: AutoMergeReviewRecord;
  readonly defaultDiffOpen: boolean;
  readonly rollingBack: boolean;
  readonly dismissing: boolean;
  readonly onRollback: (reviewId: string) => void | Promise<void>;
  readonly onDismiss: (reviewId: string) => void | Promise<void>;
}

function AutoMergeReviewItem({
  review,
  defaultDiffOpen,
  rollingBack,
  dismissing,
  onRollback,
  onDismiss,
}: AutoMergeReviewItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [diffOpen, setDiffOpen] = useState(defaultDiffOpen);

  const diff = useMemo(
    () =>
      diffOpen
        ? computeRevisionDiff(review.baseContentMarkdown, review.mergedContentMarkdown)
        : null,
    [diffOpen, review.baseContentMarkdown, review.mergedContentMarkdown],
  );

  const orphanedCount = review.orphanedHighlightIds.length;
  const mergedTimeLabel = formatTimestamp(review.mergedAt, { variant: "short" });

  return (
    <section
      aria-label={t("sync.mergeBannerTitle")}
      className="overflow-hidden rounded-lg border border-info/35 bg-info/5 text-foreground"
      data-review-id={review.id}
      data-testid="auto-merge-review-banner"
      role="status"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
          <GitDiffIcon className="size-4 shrink-0 text-info-text" />
          <span className="font-semibold text-foreground">
            {t("sync.mergeBannerTitle")}
          </span>
          <Badge size="sm" variant="info">
            {t("sync.mergeVersionTransition", {
              baseVersion: review.baseVersion,
              mergedVersion: review.mergedVersion,
            })}
          </Badge>
          {mergedTimeLabel ? (
            <span className="text-[11px] text-muted-foreground">
              {t("sync.mergeMergedAt", { time: mergedTimeLabel })}
            </span>
          ) : null}
          {orphanedCount > 0 ? (
            <Badge
              data-testid="merge-orphaned-highlights-badge"
              size="sm"
              variant="warning"
            >
              <AlertTriangleIcon className="size-3" />
              <span>{t("sync.mergeOrphanedHighlightsBadge", { count: orphanedCount })}</span>
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            aria-expanded={diffOpen}
            onClick={() => setDiffOpen((prev) => !prev)}
            size="xs"
            variant="outline"
          >
            <GitDiffIcon className="size-3.5" />
            <span>{diffOpen ? t("sync.mergeHideDiff") : t("sync.mergeViewDiff")}</span>
          </Button>
          <Button
            disabled={rollingBack || dismissing}
            loading={rollingBack}
            onClick={() =>
              runSyncCallback(() => onRollback(review.id), t("common.unknownError"))
            }
            size="xs"
            variant="outline"
          >
            <RotateCcwIcon className="size-3.5" />
            <span>{t("sync.mergeRollback")}</span>
          </Button>
          <Button
            disabled={rollingBack || dismissing}
            loading={dismissing}
            onClick={() =>
              runSyncCallback(() => onDismiss(review.id), t("common.unknownError"))
            }
            size="xs"
            variant="ghost"
          >
            <CheckIcon className="size-3.5" />
            <span>{t("sync.mergeDismiss")}</span>
          </Button>
        </div>
      </div>

      {orphanedCount > 0 ? (
        <div
          className="flex items-center gap-2 border-t border-warning/30 bg-warning/10 px-3.5 py-2 text-xs text-warning-text"
          data-testid="merge-orphaned-highlights-hint"
        >
          <AlertTriangleIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {t("sync.mergeOrphanedHighlightsHint")}
          </span>
        </div>
      ) : null}

      {diffOpen && diff ? <AutoMergeDiffViewer diff={diff} /> : null}
    </section>
  );
}

/**
 * Persistent top-of-document banner displaying automatic offline merges with expandable line-level
 * diff, rollback, dismiss, and orphaned-highlight guidance (never a fleeting toast).
 */
export function AutoMergeReviewBanner({
  reviews,
  rollingBackReviewId = null,
  dismissingReviewId = null,
  defaultDiffOpen = false,
  onRollback,
  onDismiss,
  className,
}: AutoMergeReviewBannerProps): React.ReactElement | null {
  const activeReviews = useMemo(
    () => reviews.filter((review) => !review.dismissed),
    [reviews],
  );

  if (activeReviews.length === 0) {
    return null;
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {activeReviews.map((review) => (
        <AutoMergeReviewItem
          defaultDiffOpen={defaultDiffOpen}
          dismissing={dismissingReviewId === review.id}
          key={review.id}
          onDismiss={onDismiss}
          onRollback={onRollback}
          review={review}
          rollingBack={rollingBackReviewId === review.id}
        />
      ))}
    </div>
  );
}

/**
 * Compact semantic badge rendered next to highlights whose anchorStatus became "orphaned"
 * after a 3-way offline auto-merge.
 */
export function OrphanedHighlightBadge({
  className,
}: OrphanedHighlightBadgeProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tooltip = t("sync.orphanedHighlightTooltip");

  return (
    <Badge
      aria-label={tooltip}
      className={cn("shrink-0", className)}
      data-testid="orphaned-highlight-badge"
      size="sm"
      title={tooltip}
      variant="warning"
    >
      <AlertTriangleIcon className="size-3" />
      <span>{t("sync.orphanedHighlightBadge")}</span>
    </Badge>
  );
}
