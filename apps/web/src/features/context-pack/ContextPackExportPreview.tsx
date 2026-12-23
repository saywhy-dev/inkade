import type { AdhocContextPackRender } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, InlineCallout, Skeleton, cn } from "@inkade/ui";
import { AlertTriangleIcon, LayersIcon } from "@inkade/ui/icons";
import type React from "react";

function ScopeCountChips({ scope }: { readonly scope: AdhocContextPackRender["scopeSummary"] }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="context-pack-export-scope">
      <Badge size="sm" variant="outline">{t("connect.packExportScopeSpaces", { count: scope.spaceCount })}</Badge>
      <Badge size="sm" variant="outline">{t("connect.packExportScopeDocuments", { count: scope.documentCount })}</Badge>
      <Badge size="sm" variant="outline">{t("connect.packExportScopeTasks", { count: scope.taskCount })}</Badge>
      <Badge size="sm" variant="outline">{t("connect.packExportScopeHighlights", { count: scope.highlightCount })}</Badge>
    </div>
  );
}

function TokenBudgetReadout({ data }: { readonly data: AdhocContextPackRender }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pct = Math.min(100, Math.round((data.totalTokens / Math.max(1, data.budgetTokens)) * 100));
  const countingLabel =
    data.tokenCountingMode === "bpe"
      ? t("connect.packExportCountingBpe")
      : t("connect.packExportCountingEstimate");

  return (
    <div className="flex flex-col gap-1.5" data-testid="context-pack-export-budget">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums" data-testid="context-pack-export-token-readout">
          {t("connect.packExportBudgetValue", { budget: data.budgetTokens, used: data.totalTokens })}
        </span>
        <span className="rounded bg-muted px-1.5 py-0.5" data-testid="context-pack-export-counting-mode">
          {countingLabel}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full transition-[width]", pct >= 90 ? "bg-warning" : "bg-primary")}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function TruncationWarning({ data }: { readonly data: AdhocContextPackRender }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!data.truncated) return null;
  return (
    <InlineCallout
      className="items-start px-2.5 py-2"
      icon={<AlertTriangleIcon className="mt-0.5 text-warning" />}
      role="status"
      testId="context-pack-export-truncated"
      title={t("connect.packExportTruncatedTitle")}
      tone="warning"
    >
      <span className="text-muted-foreground">
        {t("connect.packExportTruncatedDesc", { count: data.omittedCount })}
      </span>
    </InlineCallout>
  );
}

export interface ContextPackExportPreviewProps {
  readonly data: AdhocContextPackRender | null | undefined;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly permissionDenied?: boolean | undefined;
  readonly note?: string | undefined;
  readonly offlineFallbackMarkdown?: string | undefined;
  readonly markdown: string;
}

/** Honest render readout: real scope counts, token water level, counting mode, truncation, preview. */
export function ContextPackExportPreview({
  data,
  isFetching,
  isError,
  permissionDenied = false,
  note,
  offlineFallbackMarkdown,
  markdown,
}: ContextPackExportPreviewProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isError && permissionDenied) {
    return (
      <div
        className="rounded-md border border-destructive-border bg-destructive-subtle px-2.5 py-2 text-xs text-destructive-text"
        data-testid="context-pack-export-error"
      >
        <p className="font-medium">{t("settings.contextPackExportDeniedTitle")}</p>
        <p className="mt-1 text-[11px] opacity-90">{t("settings.contextPackExportDeniedDesc")}</p>
      </div>
    );
  }

  if (isError && offlineFallbackMarkdown) {
    return (
      <div className="flex flex-col gap-2.5" data-testid="context-pack-export-offline-fallback">
        <InlineCallout
          className="items-start px-2.5 py-2"
          icon={<AlertTriangleIcon className="mt-0.5 text-warning" />}
          role="status"
          testId="context-pack-export-offline-notice"
          tone="warning"
        >
          {t("connect.packExportOfflineFallbackNotice")}
        </InlineCallout>
        <pre
          aria-label={t("connect.packExportPreviewHeading")}
          className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/35 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-foreground"
          data-testid="context-pack-export-markdown"
        >
          {markdown}
        </pre>
      </div>
    );
  }

  if (isError) {
    return (
      <div
        className="rounded-md border border-destructive-border bg-destructive-subtle px-2.5 py-2 text-xs text-destructive-text"
        data-testid="context-pack-export-error"
      >
        <p>{t("connect.packExportLoadFailed")}</p>
        <p className="mt-1 text-[11px] opacity-90">{t("connect.packExportServerUnavailableOffline")}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-2" data-testid="context-pack-export-loading">
        {isFetching ? <p className="text-xs text-muted-foreground">{t("connect.packExportLoading")}</p> : null}
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="context-pack-export-preview">
      <div className="flex flex-wrap items-center gap-1.5">
        <LayersIcon className="size-3.5 text-muted-foreground" />
        <ScopeCountChips scope={data.scopeSummary} />
        {isFetching ? <span className="text-[11px] text-muted-foreground">{t("connect.packExportLoading")}</span> : null}
      </div>
      {note ? (
        <p className="text-[11px] text-muted-foreground" data-testid="context-pack-export-note">{note}</p>
      ) : null}
      <TokenBudgetReadout data={data} />
      <TruncationWarning data={data} />
      {data.includedCount === 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="context-pack-export-empty">
          {t("connect.packExportEmpty")}
        </p>
      ) : (
        <pre
          aria-label={t("connect.packExportPreviewHeading")}
          className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/35 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-foreground"
          data-testid="context-pack-export-markdown"
        >
          {markdown}
        </pre>
      )}
    </div>
  );
}
