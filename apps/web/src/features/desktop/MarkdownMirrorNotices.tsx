import type { WebMirrorExportMode } from "../../pages/settings/backup/desktop-mirror-adapter.ts";
import {
  MIRROR_SCHEDULER_SUPPORTS,
  type MirrorSchedulerSupport,
  type MirrorSchedulerSummary,
} from "./mirror-scheduler-runtime.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout } from "@inkade/ui";
import { AlertCircleIcon, ClockIcon, FileTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../shell/dates.ts";

export interface MarkdownMirrorExportStatus {
  readonly mode: WebMirrorExportMode;
  readonly seq: number;
  readonly documentCount: number;
  readonly fileCount: number;
  readonly exportedAt: string;
  readonly changed: boolean;
}

interface MirrorStatusLineProps {
  readonly support: MirrorSchedulerSupport;
  readonly lastMirroredAt: string | null;
  readonly lastSummary: MirrorSchedulerSummary | null;
  readonly lastExport: MarkdownMirrorExportStatus | null;
}

export function MirrorStatusLine(props: MirrorStatusLineProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = props.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop;
  const summary = props.lastSummary;
  const lastExport = props.lastExport;
  const lastRunLabel = isDesktop
    ? props.lastMirroredAt
      ? t("desktop.mirrorLastRunLabel", {
          timestamp: formatTimestamp(props.lastMirroredAt, { variant: "local-full" }),
        })
      : t("desktop.mirrorNeverRun")
    : lastExport
      ? t("desktop.mirrorWebExportLastRun", {
          timestamp: formatTimestamp(lastExport.exportedAt, { variant: "local-full" }),
          seq: lastExport.seq,
        })
      : t("desktop.mirrorWebExportNever");

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5" data-testid="mirror-last-run">
        <ClockIcon className="size-3.5" />
        <span>{lastRunLabel}</span>
      </div>
      {isDesktop && summary ? (
        <span data-testid="mirror-stats-summary">
          {t("desktop.mirrorStatsSummary", {
            count: summary.documentCount,
            written: summary.written,
            skipped: summary.skipped,
            removed: summary.removed,
          })}
        </span>
      ) : null}
      {!isDesktop && lastExport ? (
        <span data-testid="mirror-stats-summary">
          {lastExport.changed
            ? t("desktop.mirrorWebExportSummary", {
                count: lastExport.documentCount,
                files: lastExport.fileCount,
              })
            : t("desktop.mirrorWebExportNoChangeSummary")}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Escape hatch first, knobs second: the very first thing a desktop user should see is the plain
 * promise that notes stay readable outside Inkade, with one button to turn it on.
 */
export function MirrorEscapeHatch({
  enabled,
  onEnable,
}: {
  readonly enabled: boolean;
  readonly onEnable: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/30 px-3.5 py-3"
      data-testid="mirror-escape-hatch"
      data-enabled={enabled ? "true" : "false"}
    >
      <div className="flex items-start gap-2">
        <FileTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-foreground">
            {enabled ? t("desktop.mirrorEscapeEnabledTitle") : t("desktop.mirrorEscapeTitle")}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {t("desktop.mirrorEscapeDesc")}
          </p>
        </div>
        {enabled ? null : (
          <Button data-testid="mirror-escape-enable-btn" onClick={onEnable} size="xs" variant="secondary">
            <span>{t("desktop.mirrorEscapeEnableAction")}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

export function MirrorHonestyNotice(props: {
  readonly support: MirrorSchedulerSupport;
  readonly conflictCount: number;
  readonly errorMessage: string | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = props.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop;
  return (
    <>
      {!isDesktop ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="mirror-web-notice" tone="warning">
          {t("desktop.mirrorWebUnsupportedNotice")}
        </InlineCallout>
      ) : null}
      {!isDesktop ? (
        <p className="text-xs text-muted-foreground" data-testid="mirror-web-attachments-note">
          {t("desktop.mirrorWebAttachmentsNote")}
        </p>
      ) : null}
      {isDesktop ? (
        <p className="text-xs text-muted-foreground" data-testid="mirror-desktop-scheduler-note">
          {t("desktop.mirrorDesktopSchedulerNote")}
        </p>
      ) : null}
      {isDesktop && props.conflictCount > 0 ? (
        <InlineCallout
          icon={<AlertCircleIcon className="size-4" />}
          testId="mirror-conflict-callout"
          tone="warning"
        >
          {t("desktop.mirrorConflictCallout", { count: props.conflictCount })}
        </InlineCallout>
      ) : null}
      {props.errorMessage ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="mirror-error-callout" tone="danger">
          {t("desktop.statusErrorPrefix", { message: props.errorMessage })}
        </InlineCallout>
      ) : null}
    </>
  );
}
