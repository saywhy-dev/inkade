import { useInkadeTranslation } from "@inkade/i18n";
import type { OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import { Badge, Button, DialogDescription, DialogHeader, DialogTitle } from "@inkade/ui";
import { AlertTriangleIcon, ChevronLeftIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { getDocumentKindLabel } from "../shell/document-kind-ui-registry.ts";
import type { ConflictDiffSummary, ConflictDocumentIdentity } from "./types.ts";

export type ConflictMutationRecord = OutboxMutationRecord & {
  readonly conflictDetail: SyncConflictDetail;
};

interface ConflictResolutionHeaderProps {
  readonly detail: SyncConflictDetail;
  readonly identity?: ConflictDocumentIdentity | undefined;
  readonly localizedReason: string;
  readonly activeIndex: number;
  readonly totalCount: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}

/**
 * Readable conflict identity: document title plus space (so two identically titled documents stay
 * distinguishable). Raw ids never appear here — they live in the collapsible technical details.
 */
function ConflictIdentitySummary({
  identity,
}: {
  readonly identity?: ConflictDocumentIdentity | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const title = identity?.title ?? t("sync.conflictUntitledDocument");
  const kindLabel = identity?.kind ? getDocumentKindLabel(identity.kind, t) : null;
  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
      data-testid="conflict-document-identity"
    >
      <span className="min-w-0 truncate font-medium text-foreground" data-testid="conflict-document-title">
        {title}
      </span>
      {kindLabel ? (
        <Badge size="sm" variant="outline">
          {kindLabel}
        </Badge>
      ) : null}
      <span className="text-muted-foreground" data-testid="conflict-document-space">
        {t("sync.conflictSpaceLabel", {
          space: identity?.spaceName ?? t("sync.conflictUnknownSpace"),
        })}
      </span>
    </span>
  );
}

export function ConflictResolutionHeader({
  detail,
  identity,
  localizedReason,
  activeIndex,
  totalCount,
  onPrev,
  onNext,
}: ConflictResolutionHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <DialogHeader className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangleIcon className="size-4 shrink-0 text-warning-text" />
          <DialogTitle className="truncate">{t("sync.conflictDrawerTitle")}</DialogTitle>
          <Badge data-testid="conflict-counter-badge" size="sm" variant="warning">
            {t("sync.conflictCounter", { current: activeIndex + 1, total: totalCount })}
          </Badge>
        </div>
        {totalCount > 1 ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              aria-label={t("sync.conflictPrevAria")}
              disabled={activeIndex <= 0}
              onClick={onPrev}
              size="icon-xs"
              variant="outline"
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("sync.conflictNextAria")}
              disabled={activeIndex >= totalCount - 1}
              onClick={onNext}
              size="icon-xs"
              variant="outline"
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>
      <DialogDescription className="flex flex-col gap-1 break-words text-xs">
        <ConflictIdentitySummary identity={identity} />
        <span>
          {t("sync.conflictVersionsMeta", {
            baseVersion: detail.baseVersion,
            serverVersion: detail.serverVersion,
          })}
        </span>
        <span className="text-warning-text">
          {t("sync.conflictReasonPrefix", { reason: localizedReason })}
        </span>
      </DialogDescription>
    </DialogHeader>
  );
}

export function ConflictComparisonGrid({
  detail,
  localContentOverride,
  serverContentOverride,
}: {
  readonly detail: SyncConflictDetail;
  readonly localContentOverride?: string | undefined;
  readonly serverContentOverride?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"
      data-testid="conflict-comparison-grid"
    >
      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {t("sync.conflictYourDraft")}
          </span>
          <Badge size="sm" variant="info">
            {t("sync.conflictVersionBadge", { version: detail.baseVersion })}
          </Badge>
        </header>
        <pre className="max-h-72 min-w-0 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-foreground">
          {localContentOverride ?? detail.localContentMarkdown}
        </pre>
      </section>

      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {t("sync.conflictServerVersion")}
          </span>
          <Badge size="sm" variant="secondary">
            {t("sync.conflictVersionBadge", { version: detail.serverVersion })}
          </Badge>
        </header>
        <pre className="max-h-72 min-w-0 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-foreground">
          {serverContentOverride ?? detail.serverContentMarkdown}
        </pre>
      </section>
    </div>
  );
}

export function ConflictDiffSummaryLine({
  summary,
}: {
  readonly summary?: ConflictDiffSummary | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!summary) return null;
  const unchanged = summary.additions === 0 && summary.deletions === 0;
  return (
    <span className="text-[11px] text-muted-foreground" data-testid="conflict-diff-summary">
      {unchanged
        ? t("sync.conflictDiffSummaryNone")
        : t("sync.conflictDiffSummary", {
            sections: summary.changedSections,
            additions: summary.additions,
            deletions: summary.deletions,
          })}
    </span>
  );
}

/** Collapsed internal identifiers: available for support/debugging, never primary copy. */
export function ConflictTechnicalDetails({
  conflict,
}: {
  readonly conflict: ConflictMutationRecord;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const detail = conflict.conflictDetail;
  return (
    <details className="rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5" data-testid="conflict-technical-details">
      <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
        {t("sync.conflictTechnicalDetails")}
      </summary>
      <dl className="mt-1.5 grid grid-cols-1 gap-x-3 gap-y-0.5 font-mono text-[11px] text-muted-foreground sm:grid-cols-[auto_1fr]">
        <dt>{t("sync.conflictTechnicalDocument")}</dt>
        <dd className="min-w-0 break-all">{detail.entityId}</dd>
        <dt>{t("sync.conflictTechnicalMutation")}</dt>
        <dd className="min-w-0 break-all">{conflict.mutationId}</dd>
        {detail.nodeId ? (
          <>
            <dt>{t("sync.conflictTechnicalNode")}</dt>
            <dd className="min-w-0 break-all">{detail.nodeId}</dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}
