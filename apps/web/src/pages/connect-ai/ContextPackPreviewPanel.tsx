import { isCustomEntityType } from "@inkade/core";
import {
  formatContextPackEntityKey,
  type ContextPack,
  type EntityRef,
  type RenderedContextPack,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CopyButton, InlineCallout, cn } from "@inkade/ui";
import type React from "react";

type RenderedContextPackEntry = RenderedContextPack["breakdown"][number];

function PackBudgetMeter({
  totalTokens,
  budgetTokens,
  truncated,
  omittedCount,
}: {
  readonly totalTokens: number;
  readonly budgetTokens: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pct = Math.min(100, Math.round((totalTokens / Math.max(1, budgetTokens)) * 100));

  return (
    <div className="flex flex-col gap-1" data-testid="context-pack-budget-meter">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            pct >= 90 ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{t("connect.packBudgetPercent", { percent: pct })}</span>
        {truncated ? (
          <Badge size="sm" variant="warning">
            {t("connect.previewTruncated", { omitted: omittedCount })}
          </Badge>
        ) : null}
      </div>
    </div>
  );
}

function PackBreakdownList({
  pack,
  entries,
  isAdmin,
  onToggleEntityMode,
}: {
  readonly pack: ContextPack;
  readonly entries: readonly RenderedContextPackEntry[];
  readonly isAdmin: boolean;
  readonly onToggleEntityMode: (
    pack: ContextPack,
    target: EntityRef,
    action: "pin" | "summary" | "exclude" | "restore",
  ) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pinnedKeys = new Set(
    (pack.rules.pinnedEntities ?? []).map((ref) => formatContextPackEntityKey(ref)),
  );

  return (
    <div
      className="flex max-h-44 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 px-2.5"
      data-testid="context-pack-breakdown-list"
    >
      {entries.map((entry) => {
        const entryKey = formatContextPackEntityKey(entry.target);
        const isPinned = pinnedKeys.has(entryKey);
        const isSummaryOnly = entry.status === "summary_only";
        const isExcluded =
          entry.status === "excluded" ||
          entry.status === "excluded_by_trust" ||
          entry.status === "excluded_by_scope";
        const isTruncated = entry.status === "truncated";

        return (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 py-1.5 text-[11px]",
              (isExcluded || isTruncated) && "opacity-65",
            )}
            key={entryKey}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Badge size="sm" variant="outline">
                {t(
                  isCustomEntityType(entry.target.entityType)
                    ? "common.customEntityLabel"
                    : `entities.${entry.target.entityType}`,
                )}
              </Badge>
              <span className="max-w-44 truncate font-medium text-foreground">{entry.title}</span>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {t("connect.packTokensShort", { count: entry.tokens })}
              </span>
              {entry.hop === 1 ? <Badge size="sm" variant="outline">{t("connect.packHop1Badge")}</Badge> : null}
              {isPinned ? <Badge size="sm" variant="success">{t("connect.previewPinnedBadge")}</Badge> : null}
              {isSummaryOnly ? <Badge size="sm" variant="info">{t("connect.packStatusSummaryOnly")}</Badge> : null}
              {isTruncated ? <Badge size="sm" variant="outline">{t("connect.previewTruncatedDocBadge")}</Badge> : null}
              {entry.status === "excluded" ? <Badge size="sm" variant="secondary">{t("connect.packStatusExcluded")}</Badge> : null}
              {entry.status === "excluded_by_trust" ? <Badge size="sm" variant="warning">{t("connect.packStatusExcludedTrust")}</Badge> : null}
              {entry.status === "excluded_by_scope" ? <Badge size="sm" variant="secondary">{t("connect.packStatusExcludedScope")}</Badge> : null}
            </div>

            {isAdmin ? (
              <div className="flex shrink-0 items-center gap-1">
                {!isExcluded ? (
                  <>
                    <button
                      className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => onToggleEntityMode(pack, entry.target, "pin")}
                      type="button"
                    >
                      {isPinned ? t("connect.packUnpinDoc") : t("connect.packPinDoc")}
                    </button>
                    <button
                      className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => onToggleEntityMode(pack, entry.target, "summary")}
                      type="button"
                    >
                      {isSummaryOnly ? t("connect.packFullDoc") : t("connect.packSummaryOnlyDoc")}
                    </button>
                    <button
                      className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-destructive-text"
                      onClick={() => onToggleEntityMode(pack, entry.target, "exclude")}
                      type="button"
                    >
                      {t("connect.packExcludeDoc")}
                    </button>
                  </>
                ) : entry.status === "excluded" ? (
                  <button
                    className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-muted"
                    onClick={() => onToggleEntityMode(pack, entry.target, "restore")}
                    type="button"
                  >
                    {t("connect.packRestoreDoc")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function ContextPackPreviewPanel({
  isFetching,
  isError = false,
  onRetry,
  data,
  isAdmin,
  onToggleEntityMode,
}: {
  readonly isFetching: boolean;
  readonly isError?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly data: RenderedContextPack | null | undefined;
  readonly isAdmin: boolean;
  readonly onToggleEntityMode: (
    pack: ContextPack,
    target: EntityRef,
    action: "pin" | "summary" | "exclude" | "restore",
  ) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border/70 bg-background/70 p-3.5"
      data-testid="context-pack-preview"
    >
      {isFetching ? <p className="text-xs text-muted-foreground">{t("connect.previewLoading")}</p> : null}
      {!isFetching && isError ? (
        <InlineCallout
          actions={
            onRetry ? (
              <Button
                data-testid="context-pack-preview-retry-btn"
                onClick={onRetry}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("common.retry")}
              </Button>
            ) : null
          }
          role="alert"
          testId="context-pack-preview-error"
          tone="danger"
        >
          {t("connect.previewLoadFailed")}
        </InlineCallout>
      ) : null}
      {!isFetching && !isError && data ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-foreground tabular-nums">
              {t("connect.previewHeading", {
                tokens: data.totalTokens,
                budget: data.budgetTokens,
              })}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <CopyButton
                copiedLabel={t("connect.packCopiedMarkdownToast")}
                data-testid="pack-copy-markdown-btn"
                label={t("connect.packCopyMarkdownBtn")}
                showLabel
                size="xs"
                value={data.renderedMarkdown}
                variant="outline"
              />
              <CopyButton
                copiedLabel={t("connect.copiedUriToast", { uri: data.uri })}
                data-testid="pack-copy-mcp-btn"
                label={t("connect.copyUriBtn")}
                showLabel
                size="xs"
                value={data.uri}
                variant="ghost"
              />
            </div>
          </div>

          <PackBudgetMeter
            budgetTokens={data.budgetTokens}
            omittedCount={data.omittedCount}
            totalTokens={data.totalTokens}
            truncated={data.truncated}
          />

          {data.breakdown.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("connect.previewEmptyDocs")}</p>
          ) : (
            <>
              <PackBreakdownList
                entries={data.breakdown}
                isAdmin={isAdmin}
                onToggleEntityMode={onToggleEntityMode}
                pack={data.pack}
              />
              <pre
                aria-label={t("connect.packsTitle")}
                className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/35 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-foreground"
              >
                {data.renderedMarkdown}
              </pre>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
