"use client";

import type { RevisionDiffHunk, RevisionDiffResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  ChatPlusIcon,
  CheckIcon,
  CloseIcon,
  GitDiffIcon,
  RotateCcwIcon,
  SendIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  CodeDiff,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  GridDisclosure,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";

export interface DiffViewerProps {
  readonly diff: RevisionDiffResult;
  readonly oldLabel?: string | undefined;
  readonly newLabel?: string | undefined;
  readonly defaultMode?: "unified" | "split" | undefined;
  readonly changeSummary?: string | null | undefined;
  readonly onSwitchToInline?: (() => void) | undefined;
  readonly hunkDecisions?: Readonly<Record<number, "pending" | "accepted" | "rejected">> | undefined;
  readonly onAcceptHunk?: ((hunkIndex: number, hunk: RevisionDiffHunk) => void) | undefined;
  readonly onRejectHunk?: ((hunkIndex: number, hunk: RevisionDiffHunk) => void) | undefined;
  readonly onCommentReworkHunk?: ((hunkIndex: number, hunk: RevisionDiffHunk, comment: string) => void) | undefined;
  readonly onRestore?: (() => void) | undefined;
  readonly restoring?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly hunkAnchorIds?: ReadonlyArray<readonly string[]> | undefined;
  readonly className?: string | undefined;
}

function DiffHunkReworkForm({
  isOpen,
  reworkText,
  onReworkTextChange,
  onCancel,
  onSubmit,
}: {
  readonly isOpen: boolean;
  readonly reworkText: string;
  readonly onReworkTextChange: (value: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <GridDisclosure open={isOpen}>
      <form
        className="flex items-center gap-2 border-b bg-muted/20 px-3 py-2 font-sans"
        key={isOpen ? "diff-rework-open" : "diff-rework-closed"}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <Input
          autoFocus={isOpen}
          className="flex-1"
          onChange={(e) => onReworkTextChange(e.target.value)}
          placeholder={t("diff.reworkPlaceholder")}
          size="sm"
          value={reworkText}
        />
        <Button onClick={onCancel} size="sm" type="button" variant="ghost">
          {t("common.cancel")}
        </Button>
        <Button size="sm" type="submit">
          <SendIcon />
          {t("diff.sendRework")}
        </Button>
      </form>
    </GridDisclosure>
  );
}

export function DiffViewer({
  diff,
  oldLabel,
  newLabel,
  defaultMode = "unified",
  changeSummary,
  onSwitchToInline,
  hunkDecisions,
  onAcceptHunk,
  onRejectHunk,
  onCommentReworkHunk,
  onRestore,
  restoring = false,
  onClose,
  hunkAnchorIds,
  className,
}: DiffViewerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [mode, setMode] = useState<"unified" | "split">(() => {
    if (defaultMode === "split" && typeof window !== "undefined" && window.innerWidth < 640) {
      return "unified";
    }
    return defaultMode;
  });
  const [commentingIdx, setCommentingIdx] = useState<number | null>(null);
  const [reworkText, setReworkText] = useState("");
  const resolvedOldLabel = oldLabel ?? t("diff.defaultOldLabel");
  const resolvedNewLabel = newLabel ?? t("diff.defaultNewLabel");

  useEffect(() => {
    setCommentingIdx(null);
    setReworkText("");
    setMode(
      defaultMode === "split" && typeof window !== "undefined" && window.innerWidth < 640
        ? "unified"
        : defaultMode,
    );
  }, [defaultMode, diff]);

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-[var(--shadow-card)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono text-muted-foreground">{resolvedOldLabel}</span>
          <span className="text-muted-foreground/60">→</span>
          <span className="font-mono font-medium text-foreground">{resolvedNewLabel}</span>
          <div className="flex items-center gap-1">
            <Badge size="sm" variant="success">
              +{diff.additions}
            </Badge>
            <Badge size="sm" variant="error">
              -{diff.deletions}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSwitchToInline && (
            <Button onClick={onSwitchToInline} size="xs" variant="outline">
              <SparklesIcon />
              {t("reader.inlineSuggestions")}
            </Button>
          )}

          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => setMode("unified")}
              pressed={mode === "unified"}
            >
              {t("diff.unified")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setMode("split")}
              pressed={mode === "split"}
            >
              {t("diff.split")}
            </SegmentedControlItem>
          </SegmentedControl>

          {onRestore && (
            <Button
              loading={restoring}
              onClick={onRestore}
              size="xs"
              variant="outline"
            >
              <RotateCcwIcon />
              {t("diff.restoreVersion")}
            </Button>
          )}
          {onClose && (
            <Button
              aria-label={t("diff.closeComparison")}
              onClick={onClose}
              size="xs"
              variant="ghost"
            >
              <CloseIcon />
              {t("diff.closeComparison")}
            </Button>
          )}
        </div>
      </div>

      {changeSummary && (
        <div className="flex items-start gap-2 border-b bg-brand-subtle/35 px-3 py-2 text-xs">
          <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <span className="font-semibold text-primary">{t("diff.agentSummaryLabel")}: </span>
            <span>{changeSummary}</span>
          </div>
        </div>
      )}

      {diff.hunks.length === 0 ? (
        <Empty className="py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <GitDiffIcon />
            </EmptyMedia>
            <EmptyTitle>{t("diff.noChangesTitle")}</EmptyTitle>
            <EmptyDescription>{t("diff.noChangesDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto font-mono text-xs leading-relaxed">
          {diff.hunks.map((hunk, hunkIdx) => {
            const decision = hunkDecisions?.[hunkIdx] ?? "pending";
            const isCommenting = commentingIdx === hunkIdx;
            const anchors = hunkAnchorIds?.[hunkIdx];
            const primaryAnchorId = anchors?.[0] ?? `hunk-${hunkIdx + 1}`;
            const extraAnchorIds = anchors ? anchors.slice(1) : [];
            return (
              <div
                className="border-b last:border-b-0"
                data-hunk-id={primaryAnchorId}
                key={`${hunk.oldStart}-${hunk.newStart}-${hunkIdx}`}
              >
                <div className="relative flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1 text-[11px] text-muted-foreground">
                  {extraAnchorIds.map((anchorId) => (
                    <span
                      aria-hidden="true"
                      className="sr-only"
                      data-hunk-id={anchorId}
                      key={anchorId}
                    />
                  ))}
                  <span>{`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`}</span>

                  {(onAcceptHunk || onRejectHunk || onCommentReworkHunk) && (
                    <div className="flex items-center gap-1 font-sans">
                      {onAcceptHunk && (
                        <Button
                          aria-pressed={decision === "accepted"}
                          onClick={() => onAcceptHunk(hunkIdx, hunk)}
                          size="xs"
                          variant={decision === "accepted" ? "default" : "ghost"}
                        >
                          <CheckIcon />
                          {t("diff.acceptHunk")}
                        </Button>
                      )}
                      {onRejectHunk && (
                        <Button
                          aria-pressed={decision === "rejected"}
                          onClick={() => onRejectHunk(hunkIdx, hunk)}
                          size="xs"
                          variant={decision === "rejected" ? "destructive" : "ghost"}
                        >
                          <CloseIcon />
                          {t("diff.rejectHunk")}
                        </Button>
                      )}
                      {onCommentReworkHunk && (
                        <Button
                          aria-pressed={isCommenting}
                          onClick={() => {
                            setCommentingIdx(isCommenting ? null : hunkIdx);
                            setReworkText("");
                          }}
                          size="xs"
                          variant="ghost"
                        >
                          <ChatPlusIcon />
                          {t("diff.commentRework")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {onCommentReworkHunk && (
                  <DiffHunkReworkForm
                    isOpen={isCommenting}
                    onCancel={() => {
                      setCommentingIdx(null);
                      setReworkText("");
                    }}
                    onReworkTextChange={setReworkText}
                    onSubmit={() => {
                      const trimmed = reworkText.trim();
                      if (!trimmed) return;
                      onCommentReworkHunk(hunkIdx, hunk, trimmed);
                      setCommentingIdx(null);
                      setReworkText("");
                    }}
                    reworkText={reworkText}
                  />
                )}

                <CodeDiff
                  className="rounded-none border-0 shadow-none"
                  diffStyle={mode}
                  header={false}
                  newText={hunk.lines
                    .filter((line) => line.startsWith(" ") || line.startsWith("+"))
                    .map((line) => line.slice(1))
                    .join("\n")}
                  oldText={hunk.lines
                    .filter((line) => line.startsWith(" ") || line.startsWith("-"))
                    .map((line) => line.slice(1))
                    .join("\n")}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
