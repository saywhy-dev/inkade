import {
  PERMISSION_RANK,
  resolveAllowedSpaceIds,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWhoami, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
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
  SelectTrigger,
  SelectValue,
  ThinkingIndicator,
} from "@inkade/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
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

function resolveOutcomeLabel(
  status: CardSplitExecutionSummary["outcomes"][number]["status"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (status === "conflict") return t("editor.cardSplitMergeConflict");
  if (status === "already_merged") return t("editor.cardSplitAlreadyMerged");
  if (status === "created" || status === "merged") return t("editor.cardSplitBacklinkBadge");
  return status;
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
          <li className="flex items-center justify-between gap-2" key={outcome.candidateId}>
            <span className="truncate">{outcome.title}</span>
            <span className="shrink-0 font-mono">
              {resolveOutcomeLabel(outcome.status, t)}
            </span>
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
  if (!scope) return spaces;
  if (PERMISSION_RANK[scope.permission] < PERMISSION_RANK.write) return [];
  const allowed = resolveAllowedSpaceIds(scope, spaces);
  if (allowed === "*") return spaces;
  return spaces.filter((space) => allowed.has(space.id));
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
  const [decisions, setDecisions] = useState<Record<string, CardSplitDecision>>({});
  const [executing, setExecuting] = useState(false);
  const executingRef = useRef(false);
  const [summary, setSummary] = useState<CardSplitExecutionSummary | null>(null);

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
    if (!open) return;
    setTargetSpaceId(sourceDoc.spaceId);
    setSummary(null);
    setDecisions(buildInitialDecisions(candidates));
    setHintsById({});
    const client = sdkCtx?.client;
    if (!client || candidates.length === 0) return;

    const controller = new AbortController();
    setChecking(true);
    void (async () => {
      try {
        const entries = await Promise.all(
          candidates.map(async (candidate) => {
            const hints = await checkCardDuplicatesAndRelated({
              client,
              candidate,
              sourceDocId: sourceDoc.id,
              signal: controller.signal,
            });
            return [candidate.id, hints] as const;
          }),
        );
        if (!controller.signal.aborted) {
          const next: Record<string, readonly CardSplitMatchHint[]> = {};
          for (const [id, hints] of entries) {
            next[id] = hints;
          }
          setHintsById(next);
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    })();

    return () => controller.abort();
  }, [candidates, open, sdkCtx?.client, sourceDoc.id, sourceDoc.spaceId]);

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
      const targetDocumentId = existingTarget !== undefined ? existingTarget : defaultMergeTarget;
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
    spaces.length === 0 ||
    (writableSpaces.length > 0 && writableSpaces.some((s) => s.id === targetSpaceId));

  const actionableCount = candidates.filter((cand) => {
    const decision = decisions[cand.id];
    if (!decision || decision.action === "skip") return false;
    if (decision.action === "create") return canCreateInTarget;
    if (decision.action === "merge" && !decision.targetDocumentId) return false;
    return true;
  }).length;

  const handleExecute = async (): Promise<void> => {
    const client = sdkCtx?.client;
    if (!client || executingRef.current || executing || actionableCount === 0) return;
    executingRef.current = true;
    setExecuting(true);
    try {
      const result = await executeCardSplitDecisions({
        client,
        sourceDoc,
        targetSpaceId,
        candidates,
        decisions,
      });
      setSummary(result);
      onCompleted?.(result);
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

          {candidates.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("editor.cardSplitNoCandidates")}
            </p>
          ) : (
            <ScrollArea className="max-h-96" lockAxis="x" viewportClassName="max-h-96">
              <div className="flex flex-col gap-2.5 pr-2">
                {candidates.map((candidate) => {
                  const candidateHints = hintsById[candidate.id];
                  const hints: readonly CardSplitMatchHint[] = candidateHints ? candidateHints : [];
                  const duplicateCount = hints.filter((h) => h.isDuplicate).length;
                  const relatedCount = hints.length - duplicateCount;
                  const existingDecision = decisions[candidate.id];
                  const decision: CardSplitDecision = existingDecision
                    ? existingDecision
                    : { action: "create" };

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
                          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                            {candidate.bodyMarkdown}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(["skip", "create", "merge"] as const).map((mode) => {
                          const labelKey = resolveDecisionActionLabelKey(mode);
                          return (
                            <Button
                              data-testid={`card-split-action-${candidate.id}-${mode}`}
                              disabled={mode === "merge" && hints.length === 0}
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
                            value={decision.targetDocumentId ? decision.targetDocumentId : ""}
                          >
                            <SelectTrigger
                              aria-label={t("editor.cardSplitMergeTargetLabel")}
                              className="max-w-xs"
                              data-testid={`card-split-merge-select-${candidate.id}`}
                              size="sm"
                            >
                              <SelectValue>
                                {hints.find((h) => h.documentId === decision.targetDocumentId)?.title
                                  ? hints.find((h) => h.documentId === decision.targetDocumentId)?.title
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
            disabled={executing || actionableCount === 0}
            loading={executing}
            onClick={() => {
              void handleExecute().catch(() => {
                setExecuting(false);
              });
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
