import type { MarkdownMirrorConfigState, MarkdownMirrorIntervalMinutes } from "./mirror-config.ts";
import type { MirrorSchedulerSupport, MirrorSchedulerSummary } from "./mirror-scheduler-runtime.ts";
import type { WebMirrorExportMode } from "../../pages/settings/backup/desktop-mirror-adapter.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  InlineCallout,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  Switch,
} from "@inkade/ui";
import { AlertCircleIcon, ClockIcon, FileTextIcon, FolderIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";

export interface MarkdownMirrorExportStatus {
  readonly mode: WebMirrorExportMode;
  readonly seq: number;
  readonly documentCount: number;
  readonly fileCount: number;
  readonly exportedAt: string;
  readonly changed: boolean;
}

export interface MarkdownMirrorPanelProps {
  readonly bare?: boolean | undefined;
  readonly support: MirrorSchedulerSupport;
  readonly config: MarkdownMirrorConfigState;
  readonly lastMirroredAt?: string | null | undefined;
  readonly lastSummary?: MirrorSchedulerSummary | null | undefined;
  readonly conflictCount?: number | undefined;
  readonly running?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly exporting?: boolean | undefined;
  readonly lastExport?: MarkdownMirrorExportStatus | null | undefined;
  readonly onConfigChange?: ((config: MarkdownMirrorConfigState) => void) | undefined;
  readonly onRunMirrorNow?: (() => void) | undefined;
  readonly onExportSnapshot?: ((mode: WebMirrorExportMode) => void) | undefined;
}

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

function isValidIntervalMinutes(value: string): value is MarkdownMirrorIntervalMinutes {
  return value === "5" || value === "15" || value === "30" || value === "60";
}

function resolveIntervalLabel(t: Translate, minutes: MarkdownMirrorIntervalMinutes): string {
  switch (minutes) {
    case "5": return t("desktop.mirrorInterval5m");
    case "15": return t("desktop.mirrorInterval15m");
    case "30": return t("desktop.mirrorInterval30m");
    case "60": return t("desktop.mirrorInterval60m");
  }
}

interface MirrorStatusLineProps {
  readonly support: MirrorSchedulerSupport;
  readonly lastMirroredAt: string | null;
  readonly lastSummary: MirrorSchedulerSummary | null;
  readonly lastExport: MarkdownMirrorExportStatus | null;
}

function MirrorStatusLine(props: MirrorStatusLineProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = props.support === "desktop";
  const summary = props.lastSummary;
  const lastExport = props.lastExport;
  const lastRunLabel = isDesktop
    ? props.lastMirroredAt
      ? t("desktop.mirrorLastRunLabel", { timestamp: props.lastMirroredAt })
      : t("desktop.mirrorNeverRun")
    : lastExport
      ? t("desktop.mirrorWebExportLastRun", {
          timestamp: lastExport.exportedAt,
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

function MirrorHonestyNotice(props: {
  readonly support: MirrorSchedulerSupport;
  readonly conflictCount: number;
  readonly errorMessage: string | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = props.support === "desktop";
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

function MirrorConfigRows(props: {
  readonly bare: boolean;
  readonly config: MarkdownMirrorConfigState;
  readonly onConfigChange?: ((config: MarkdownMirrorConfigState) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const config = props.config;
  return (
    <>
      <SettingRow
        className={props.bare ? undefined : "px-0 py-0 sm:px-0"}
        description={t("desktop.mirrorEnableDescription")}
        title={t("desktop.mirrorEnableLabel")}
      >
        <Switch
          aria-label={t("desktop.mirrorEnableLabel")}
          checked={config.enabled}
          data-testid="mirror-enable-switch"
          onCheckedChange={(checked) => props.onConfigChange?.({ ...config, enabled: Boolean(checked) })}
        />
      </SettingRow>
      <SettingRow
        className={props.bare ? undefined : "px-0 py-0 sm:px-0"}
        title={t("desktop.mirrorIntervalLabel")}
      >
        <Select
          onValueChange={(value) => {
            if (value && isValidIntervalMinutes(value)) {
              props.onConfigChange?.({ ...config, intervalMinutes: value });
            }
          }}
          value={config.intervalMinutes}
        >
          <SelectTrigger aria-label={t("desktop.mirrorIntervalLabel")} size="sm">
            <SelectValue>{resolveIntervalLabel(t, config.intervalMinutes)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="5">{t("desktop.mirrorInterval5m")}</SelectItem>
            <SelectItem value="15">{t("desktop.mirrorInterval15m")}</SelectItem>
            <SelectItem value="30">{t("desktop.mirrorInterval30m")}</SelectItem>
            <SelectItem value="60">{t("desktop.mirrorInterval60m")}</SelectItem>
          </SelectPopup>
        </Select>
      </SettingRow>
    </>
  );
}

function MirrorTargetDirRow(props: {
  readonly config: MarkdownMirrorConfigState;
  readonly running: boolean;
  readonly onConfigChange?: ((config: MarkdownMirrorConfigState) => void) | undefined;
  readonly onRunMirrorNow?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const config = props.config;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FolderIcon className="size-4 text-muted-foreground" />
      <div className="min-w-64 flex-1">
        <Input
          aria-label={t("desktop.mirrorTargetDirLabel")}
          onChange={(event) => props.onConfigChange?.({ ...config, targetDir: event.target.value })}
          placeholder={t("desktop.mirrorTargetDirPlaceholder")}
          value={config.targetDir}
        />
      </div>
      <Button
        data-testid="mirror-run-now-btn"
        disabled={props.running || !config.targetDir.trim()}
        onClick={props.onRunMirrorNow}
        size="sm"
      >
        <RefreshIcon className="size-3.5" />
        <span>{props.running ? t("desktop.mirrorRunningAction") : t("desktop.mirrorRunNowAction")}</span>
      </Button>
    </div>
  );
}

function MirrorWebExportActions(props: {
  readonly exporting: boolean;
  readonly onExportSnapshot?: ((mode: WebMirrorExportMode) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        data-testid="mirror-export-full-btn"
        disabled={props.exporting}
        onClick={() => props.onExportSnapshot?.("full")}
        size="sm"
      >
        <FileTextIcon className="size-3.5" />
        <span>{props.exporting ? t("desktop.mirrorWebExportingAction") : t("desktop.mirrorWebExportFullAction")}</span>
      </Button>
      <Button
        data-testid="mirror-export-incremental-btn"
        disabled={props.exporting}
        onClick={() => props.onExportSnapshot?.("incremental")}
        size="sm"
        variant="outline"
      >
        <span>{t("desktop.mirrorWebExportIncrementalAction")}</span>
      </Button>
    </div>
  );
}

/**
 * Presentational mirror panel. Scheduling lives in the app-level runtime, so unmounting this
 * component can never stop a configured desktop mirror.
 */
export function MarkdownMirrorPanel(props: MarkdownMirrorPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = props.support === "desktop";
  const bare = props.bare === true;

  const body = isDesktop ? (
    <>
      <MirrorConfigRows
        bare={bare}
        config={props.config}
        onConfigChange={props.onConfigChange}
      />
      <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
        <MirrorTargetDirRow
          config={props.config}
          onConfigChange={props.onConfigChange}
          onRunMirrorNow={props.onRunMirrorNow}
          running={props.running === true}
        />
        <MirrorStatusLine
          lastExport={props.lastExport ?? null}
          lastMirroredAt={props.lastMirroredAt ?? null}
          lastSummary={props.lastSummary ?? null}
          support={props.support}
        />
        <MirrorHonestyNotice
          conflictCount={props.conflictCount ?? 0}
          errorMessage={props.errorMessage ?? null}
          support={props.support}
        />
      </div>
    </>
  ) : (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <MirrorWebExportActions
        exporting={props.exporting === true}
        onExportSnapshot={props.onExportSnapshot}
      />
      <MirrorStatusLine
        lastExport={props.lastExport ?? null}
        lastMirroredAt={props.lastMirroredAt ?? null}
        lastSummary={props.lastSummary ?? null}
        support={props.support}
      />
      <MirrorHonestyNotice
        conflictCount={props.conflictCount ?? 0}
        errorMessage={props.errorMessage ?? null}
        support={props.support}
      />
    </div>
  );

  if (bare) {
    return (
      <div className="divide-y divide-border/70" data-testid="desktop-markdown-mirror-panel">
        {body}
      </div>
    );
  }

  return (
    <Card data-testid="desktop-markdown-mirror-panel">
      <CardHeader>
        <div className="flex items-center gap-2">
          <FileTextIcon className="size-4 text-muted-foreground" />
          <CardTitle>{isDesktop ? t("desktop.mirrorTitle") : t("desktop.mirrorWebTitle")}</CardTitle>
        </div>
        <CardDescription>
          {isDesktop ? t("desktop.mirrorSubtitle") : t("desktop.mirrorWebSubtitle")}
        </CardDescription>
      </CardHeader>
      <CardPanel className="space-y-4">{body}</CardPanel>
    </Card>
  );
}
