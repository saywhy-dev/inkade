import {
  PERMISSION_RANK,
  resolveAllowedSpaceIds,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWhoami } from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  resolveUserFacingError,
  SelectTrigger,
  SelectValue,
  ThinkingIndicator,
} from "@inkade/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  checkCardDuplicatesAndRelated,
  executeCardSplitDecisions,
  extractCardCandidatesFromMarkdown,
  type CardSplitCandidate,
  type CardSplitDecision,
  type CardSplitDecisionKind,
  type CardSplitExecutionSummary,
  type CardSplitMatchHint,
} from "./document-card-split.ts";

export interface DocumentCardSplitDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sourceDoc: Pick<DocumentRecord, "id" | "title" | "spaceId" | "contentMarkdown">;
  readonly spaces: readonly Space[];
  readonly onCompleted?: ((summary: CardSplitExecutionSummary) => void) | undefined;
}

function buildInitialDecisions(
  candidates: readonly CardSplitCandidate[],
): Record<string, CardSplitDecision> {
  const map: Record<string, CardSplitDecision> = {};
  for (const cand of candidates) {
    map[cand.id] = { action: "create" };
  }
  return map;
}

type CardSplitOutcomeStatus = CardSplitExecutionSummary["outcomes"][number]["status"];

const CARD_SPLIT_OUTCOME_LABEL_KEYS: Readonly<
  Record<
    CardSplitOutcomeStatus,
    | "editor.cardSplitMergeConflict"
    | "editor.cardSplitAlreadyMerged"
    | "document.cardSplitOutcomeCreated"
    | "document.cardSplitOutcomeMerged"
    | "common.cardSplitOutcomeSkipped"
    | "common.cardSplitOutcomeFailed"
  >
> = {
  created: "document.cardSplitOutcomeCreated",
  merged: "document.cardSplitOutcomeMerged",
  already_merged: "editor.cardSplitAlreadyMerged",
  conflict: "editor.cardSplitMergeConflict",
  skipped: "common.cardSplitOutcomeSkipped",
  failed: "common.cardSplitOutcomeFailed",
};

function resolveOutcomeLabel(
  status: CardSplitOutcomeStatus,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  return t(CARD_SPLIT_OUTCOME_LABEL_KEYS[status]);
}

function resolveDecisionActionLabelKey(
  mode: CardSplitDecisionKind,
): "editor.cardSplitActionSkip" | "editor.cardSplitActionCreate" | "editor.cardSplitActionMerge" {
  if (mode === "skip") return "editor.cardSplitActionSkip";
  if (mode === "create") return "editor.cardSplitActionCreate";
  return "editor.cardSplitActionMerge";
}

function CardSplitResultBanner({
  summary,
}: {
  readonly summary: CardSplitExecutionSummary;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <InlineCallout
      className="flex flex-col items-stretch gap-2"
      testId="card-split-result-summary"
      tone={summary.failedCount > 0 ? "warning" : "info"}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span>{t("editor.cardSplitResultTitle")}</span>
        <Badge size="sm" variant="secondary">
          {t("editor.cardSplitSummaryCreated", { count: summary.createdCount })}
        </Badge>
        <Badge size="sm" variant="secondary">
          {t("editor.cardSplitSummaryMerged", { count: summary.mergedCount })}
        </Badge>
        <Badge size="sm" variant="outline">
          {t("editor.cardSplitSummarySkipped", { count: summary.skippedCount })}
        </Badge>
        {summary.failedCount > 0 && (
          <Badge size="sm" variant="destructive">
            {t("editor.cardSplitSummaryFailed", { count: summary.failedCount })}
          </Badge>
        )}
      </div>
      <ul className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        {summary.outcomes.map((outcome) => (
          <li className="flex flex-col gap-0.5" key={outcome.candidateId}>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">{outcome.title}</span>
              <span className="shrink-0 font-mono">
                {resolveOutcomeLabel(outcome.status, t)}
                {outcome.status === "created" || outcome.status === "merged"
                  ? ` · ${t("editor.cardSplitBacklinkBadge")}`
                  : null}
              </span>
            </div>
            {outcome.error ? (
              <span className="break-words text-[10px] text-destructive-text">{outcome.error}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </InlineCallout>
  );
}

function filterWritableSpaces(
  spaces: readonly Space[],
  scope: TokenScope | undefined,
): readonly Space[] {
  if (!scope) return [];
  if (PERMISSION_RANK[scope.permission] < PERMISSION_RANK.write) return [];
  const allowed = resolveAllowedSpaceIds(scope, spaces);
  if (allowed === "*") return spaces;
  return spaces.filter((space) => allowed.has(space.id));
}

const CARD_SPLIT_SEARCH_CONCURRENCY = 4;
const EMPTY_CARD_SPLIT_HINTS: readonly CardSplitMatchHint[] = [];

interface CardSplitSearchTaskResult {
  readonly candidateId: string;
  readonly hints?: readonly CardSplitMatchHint[];
  readonly error?: unknown;
}

async function runBoundedCardSplitSearch(params: {
  readonly candidates: readonly CardSplitCandidate[];
  readonly client: NonNullable<ReturnType<typeof useOptionalInkadeSdkContext>>["client"];
  readonly sourceDocId: DocumentId;
  readonly signal: AbortSignal;
}): Promise<CardSplitSearchTaskResult[]> {
  const results: Array<CardSplitSearchTaskResult | undefined> = [];
  let cursor = 0;
  const workerCount = Math.min(CARD_SPLIT_SEARCH_CONCURRENCY, params.candidates.length);
  const runWorker = async (): Promise<void> => {
    while (cursor < params.candidates.length) {
      const index = cursor;
      cursor += 1;
      const candidate = params.candidates[index];
      if (!candidate) continue;
      try {
        const hints = await checkCardDuplicatesAndRelated({
          client: params.client,
          candidate,
          sourceDocId: params.sourceDocId,
          signal: params.signal,
        });
        results[index] = { candidateId: candidate.id, hints };
      } catch (error) {
        results[index] = { candidateId: candidate.id, error };
      }
    }
  };
  const workers: Array<Promise<void>> = [];
  for (let index = 0; index < workerCount; index += 1) {
    workers.push(runWorker());
  }
  await Promise.all(workers);
  return results.filter((result): result is CardSplitSearchTaskResult => result !== undefined);
}

export function DocumentCardSplitDialog({
  open,
  onOpenChange,
  sourceDoc,
  spaces,
  onCompleted,
}: DocumentCardSplitDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const whoamiQuery = useInkadeWhoami({ enabled: open });
  const writableSpaces = useMemo(
    () => filterWritableSpaces(spaces, whoamiQuery.data?.scope),
    [spaces, whoamiQuery.data?.scope],
  );
  const [targetSpaceId, setTargetSpaceId] = useState<SpaceId>(sourceDoc.spaceId);
  const [hintsById, setHintsById] = useState<Record<string, readonly CardSplitMatchHint[]>>({});
  const [checking, setChecking] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, CardSplitDecision>>({});
  const [executing, setExecuting] = useState(false);
  const executingRef = useRef(false);
  const [summary, setSummary] = useState<CardSplitExecutionSummary | null>(null);
  const lastResetKeyRef = useRef<string | null>(null);
  const resetKey = `${sourceDoc.id}:${open ? "open" : "closed"}`;
  const scopeReady =
    Boolean(whoamiQuery.data?.scope) && !whoamiQuery.isPending && !whoamiQuery.isError;

  const candidates = useMemo(
    () =>
      open
        ? extractCardCandidatesFromMarkdown({
            sourceDocId: sourceDoc.id,
            sourceDocTitle: sourceDoc.title,
            markdown: sourceDoc.contentMarkdown,
          })
        : [],
    [open, sourceDoc.contentMarkdown, sourceDoc.id, sourceDoc.title],
  );

  useEffect(() => {
    if (!open) {
      lastResetKeyRef.current = null;
      return;
    }
    if (lastResetKeyRef.current === resetKey) return;
    lastResetKeyRef.current = resetKey;
    setTargetSpaceId(sourceDoc.spaceId);
    setSummary(null);
    setExecuteError(null);
    setSearchError(null);
    setChecking(false);
    setDecisions(buildInitialDecisions(candidates));
    setHintsById({});
  }, [candidates, open, resetKey, sourceDoc.spaceId]);

  useEffect(() => {
    if (!open) return;
    const client = sdkCtx?.client;
    if (!client || candidates.length === 0) {
      setChecking(false);
      setSearchError(null);
      return;
    }

    const controller = new AbortController();
    setChecking(true);
    setSearchError(null);
    void (async () => {
      try {
        const results = await runBoundedCardSplitSearch({
          candidates,
          client,
          sourceDocId: sourceDoc.id,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const next: Record<string, readonly CardSplitMatchHint[]> = {};
        let firstError: unknown = null;
        for (const result of results) {
          if (result.hints) next[result.candidateId] = result.hints;
          else if (result.error !== undefined && firstError === null) firstError = result.error;
        }
        setHintsById(next);
        if (firstError !== null) {
          setSearchError(resolveUserFacingError(firstError).description);
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    })();

    return () => controller.abort();
  }, [candidates, open, sdkCtx?.client, sourceDoc.id]);

  useEffect(() => {
    if (!open) return;
    const firstWritable = writableSpaces[0];
    if (!firstWritable) return;
    if (!writableSpaces.some((space) => space.id === targetSpaceId)) {
      const nextSpace = writableSpaces.some((space) => space.id === sourceDoc.spaceId)
        ? sourceDoc.spaceId
        : firstWritable.id;
      setTargetSpaceId(nextSpace);
    }
  }, [open, sourceDoc.spaceId, targetSpaceId, writableSpaces]);

  const setCardAction = (candidateId: string, action: CardSplitDecisionKind): void => {
    const hints = hintsById[candidateId];
    const defaultMergeTarget = hints ? hints[0]?.documentId : undefined;
    setDecisions((prev) => {
      const existingTarget = prev[candidateId]?.targetDocumentId;
      const targetDocumentId = existingTarget ?? defaultMergeTarget;
      return {
        ...prev,
        [candidateId]: {
          action,
          ...(action === "merge" ? { targetDocumentId } : {}),
        },
      };
    });
  };

  const setCardMergeTarget = (candidateId: string, targetDocumentId: DocumentId): void => {
    setDecisions((prev) => ({
      ...prev,
      [candidateId]: { action: "merge", targetDocumentId },
    }));
  };

  const canCreateInTarget =
    scopeReady &&
    writableSpaces.length > 0 &&
    writableSpaces.some((space) => space.id === targetSpaceId);

  const actionableCount = candidates.filter((cand) => {
    const decision = decisions[cand.id];
    if (!decision || decision.action === "skip") return false;
    if (decision.action === "create") return canCreateInTarget;
    if (decision.action === "merge" && !decision.targetDocumentId) return false;
    return true;
  }).length;

  const handleExecute = async (): Promise<void> => {
    const client = sdkCtx?.client;
    if (!client || !scopeReady || executingRef.current || executing || actionableCount === 0) return;
    executingRef.current = true;
    setExecuting(true);
    setExecuteError(null);
    try {
      const result = await executeCardSplitDecisions({
        client,
        sourceDoc,
        targetSpaceId,
        candidates,
        decisions,
        sourceLabel: t("common.cardSplitSourceLabel"),
        untitledLabel: t("common.untitled"),
      });
      setSummary(result);
      if (result.failedCount > 0) {
        const failedOutcome = result.outcomes.find((outcome) => outcome.status === "failed");
        const title = t("common.cardSplitExecuteFailed");
        setExecuteError(
          failedOutcome?.error ? `${title}: ${failedOutcome.error}` : title,
        );
        inkadeNotifier.error(title, failedOutcome?.error);
      }
      onCompleted?.(result);
    } catch (error) {
      const resolved = resolveUserFacingError(error, { isWriteOperation: true });
      setExecuteError(resolved.description);
      inkadeNotifier.error(t("common.cardSplitExecuteFailed"), error);
    } finally {
      executingRef.current = false;
      setExecuting(false);
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-2xl" data-testid="card-split-dialog">
        <DialogHeader>
          <DialogTitle>{t("editor.cardSplitDialogTitle")}</DialogTitle>
          <DialogDescription>{t("editor.cardSplitDialogDesc")}</DialogDescription>
        </DialogHeader>

        <DialogPanel className="flex flex-col gap-3">
          <InlineCallout tone="info">
            <span className="text-xs">{t("editor.cardSplitSourceNotice")}</span>
          </InlineCallout>

          {scopeReady && writableSpaces.length === 0 ? (
            <InlineCallout testId="card-split-readonly-notice" tone="warning">
              <span className="text-xs">{t("document.cardSplitNoWritableSpace")}</span>
            </InlineCallout>
          ) : null}

          {writableSpaces.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-foreground">
                {t("editor.cardSplitTargetSpaceLabel")}
              </span>
              <Select
                onValueChange={(next) => {
                  if (typeof next === "string" && next.length > 0) {
                    setTargetSpaceId(next);
                  }
                }}
                value={targetSpaceId}
              >
                <SelectTrigger className="w-48" data-testid="card-split-space-select" size="sm">
                  <SelectValue>
                    {writableSpaces.find((s) => s.id === targetSpaceId)?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {writableSpaces.map((space) => (
                    <SelectItem key={space.id} value={space.id}>
                      {space.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {checking && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <ThinkingIndicator size="sm" />
                  {t("editor.cardSplitCheckingDuplicates")}
                </span>
              )}
            </div>
          )}

          {summary && <CardSplitResultBanner summary={summary} />}
          {searchError ? (
            <InlineCallout testId="card-split-search-error" tone="warning">
              <div className="flex flex-col gap-0.5 text-xs">
                <span className="font-medium">{t("common.cardSplitSearchFailed")}</span>
                <span className="text-[11px] text-muted-foreground">{searchError}</span>
              </div>
            </InlineCallout>
          ) : null}
          {executeError ? (
            <InlineCallout testId="card-split-execute-error" tone="danger">
              <span className="text-xs">{executeError}</span>
            </InlineCallout>
          ) : null}

          {candidates.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("editor.cardSplitNoCandidates")}
            </p>
          ) : (
            <ScrollArea className="max-h-96" lockAxis="x" viewportClassName="max-h-96">
              <div className="flex flex-col gap-2.5 pr-2">
                {candidates.map((candidate) => {
                  const candidateHints = hintsById[candidate.id];
                  const hints: readonly CardSplitMatchHint[] = candidateHints ?? EMPTY_CARD_SPLIT_HINTS;
                  const duplicateCount = hints.filter((h) => h.isDuplicate).length;
                  const relatedCount = hints.length - duplicateCount;
                  const existingDecision = decisions[candidate.id];
                  const decision: CardSplitDecision = existingDecision
                    ? existingDecision
                    : { action: "create" };
                  const selectedMergeTitle = decision.targetDocumentId
                    ? hints.find((hint) => hint.documentId === decision.targetDocumentId)?.title
                    : undefined;

                  return (
                    <div
                      className="flex flex-col gap-2 rounded-md border border-border/70 bg-card p-3"
                      data-testid={`card-split-item-${candidate.id}`}
                      key={candidate.id}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {candidate.title}
                            </span>
                            {duplicateCount > 0 && (
                              <Badge
                                data-testid={`card-split-dup-badge-${candidate.id}`}
                                size="sm"
                                variant="warning"
                              >
                                {t("editor.cardSplitDuplicateWarning", { count: duplicateCount })}
                              </Badge>
                            )}
                            {relatedCount > 0 && (
                              <Badge size="sm" variant="outline">
                                {t("editor.cardSplitRelatedHint", { count: relatedCount })}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                            <InkadeInlineMarkdown compact interactive={false} text={candidate.bodyMarkdown} />
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(["skip", "create", "merge"] as const).map((mode) => {
                          const labelKey = resolveDecisionActionLabelKey(mode);
                          return (
                            <Button
                              data-testid={`card-split-action-${candidate.id}-${mode}`}
                              disabled={
                                (mode === "merge" && hints.length === 0) ||
                                (mode === "create" && scopeReady && !canCreateInTarget)
                              }
                              key={mode}
                              onClick={() => setCardAction(candidate.id, mode)}
                              size="xs"
                              type="button"
                              variant={decision.action === mode ? "default" : "outline"}
                            >
                              {t(labelKey)}
                            </Button>
                          );
                        })}
                        {decision.action === "merge" && hints.length > 0 && (
                          <Select
                            onValueChange={(next) => {
                              if (typeof next === "string" && next.length > 0) {
                                setCardMergeTarget(candidate.id, next as DocumentId);
                              }
                            }}
                            value={decision.targetDocumentId === undefined ? "" : decision.targetDocumentId}
                          >
                            <SelectTrigger
                              aria-label={t("editor.cardSplitMergeTargetLabel")}
                              className="max-w-xs"
                              data-testid={`card-split-merge-select-${candidate.id}`}
                              size="sm"
                            >
                              <SelectValue>
                                {selectedMergeTitle
                                  ? selectedMergeTitle
                                  : t("editor.cardSplitMergePlaceholder")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {hints.map((hint) => (
                                <SelectItem key={hint.documentId} value={hint.documentId}>
                                  {hint.title}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="ghost">
            {t("common.close")}
          </Button>
          <Button
            data-testid="card-split-execute-btn"
            disabled={executing || !scopeReady || actionableCount === 0}
            loading={executing}
            onClick={() => {
              void handleExecute();
            }}
            size="sm"
            type="button"
          >
            {executing
              ? t("editor.cardSplitExecuting")
              : t("editor.cardSplitExecuteAction", { count: actionableCount })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
