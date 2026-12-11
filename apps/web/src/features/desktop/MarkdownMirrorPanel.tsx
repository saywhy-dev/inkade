import {
  createScheduledMarkdownMirror,
  type MarkdownMirrorRunResult,
} from "@inkade/desktop/bridge";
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
import { useCallback, useEffect, useState } from "react";

export type MarkdownMirrorIntervalMinutes = "5" | "15" | "30" | "60";

export interface MarkdownMirrorConfigState {
  readonly enabled: boolean;
  readonly intervalMinutes: MarkdownMirrorIntervalMinutes;
  readonly targetDir: string;
}

export interface MarkdownMirrorPanelProps {
  readonly bare?: boolean | undefined;
  readonly initialEnabled?: boolean | undefined;
  readonly initialIntervalMinutes?: MarkdownMirrorIntervalMinutes | undefined;
  readonly initialTargetDir?: string | undefined;
  readonly initialLastMirroredAt?: string | null | undefined;
  readonly onRunMirrorNow: (input: { readonly targetDir: string }) => Promise<MarkdownMirrorRunResult>;
  readonly onConfigChange?: ((config: MarkdownMirrorConfigState) => void) | undefined;
}

const MS_PER_MINUTE = 60_000;

function isValidIntervalMinutes(value: string): value is MarkdownMirrorIntervalMinutes {
  return value === "5" || value === "15" || value === "30" || value === "60";
}

function resolveIntervalLabel(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  minutes: MarkdownMirrorIntervalMinutes,
): string {
  switch (minutes) {
    case "5": return t("desktop.mirrorInterval5m");
    case "15": return t("desktop.mirrorInterval15m");
    case "30": return t("desktop.mirrorInterval30m");
    case "60": return t("desktop.mirrorInterval60m");
  }
}

function useMarkdownMirrorController(props: MarkdownMirrorPanelProps) {
  const [config, setConfig] = useState<MarkdownMirrorConfigState>({
    enabled: props.initialEnabled ?? false,
    intervalMinutes: props.initialIntervalMinutes ?? "15",
    targetDir: props.initialTargetDir ?? "",
  });
  const [runState, setRunState] = useState<{
    readonly lastMirroredAt: string | null;
    readonly lastResult: MarkdownMirrorRunResult | null;
    readonly running: boolean;
    readonly errorMessage: string | null;
  }>({ lastMirroredAt: props.initialLastMirroredAt ?? null, lastResult: null, running: false, errorMessage: null });

  const onRunMirrorNow = props.onRunMirrorNow;
  const executeMirror = useCallback(async (): Promise<MarkdownMirrorRunResult> => {
    const trimmedDir = config.targetDir.trim();
    setRunState((prev) => ({ ...prev, running: true, errorMessage: null }));
    try {
      const mirrorResult = await onRunMirrorNow({ targetDir: trimmedDir });
      setRunState((prev) => ({ ...prev, lastMirroredAt: mirrorResult.mirroredAt, lastResult: mirrorResult }));
      return mirrorResult;
    } catch (error) {
      setRunState((prev) => ({ ...prev, errorMessage: error instanceof Error ? error.message : String(error) }));
      throw error;
    } finally {
      setRunState((prev) => ({ ...prev, running: false }));
    }
  }, [config.targetDir, onRunMirrorNow]);

  useEffect(() => {
    if (!config.enabled || !config.targetDir.trim()) return;
    const intervalMs = Number.parseInt(config.intervalMinutes, 10) * MS_PER_MINUTE;
    const scheduler = createScheduledMarkdownMirror({
      intervalMs,
      runMirror: executeMirror,
      onError: (error) => setRunState((prev) => ({ ...prev, errorMessage: error instanceof Error ? error.message : String(error) })),
    });
    scheduler.start();
    return () => scheduler.stop();
  }, [config.enabled, config.intervalMinutes, config.targetDir, executeMirror]);

  const updateConfig = (patch: Partial<MarkdownMirrorConfigState>): void => {
    const next: MarkdownMirrorConfigState = { ...config, ...patch };
    setConfig(next);
    props.onConfigChange?.(next);
  };

  return { config, runState, updateConfig, executeMirror };
}

export function MarkdownMirrorPanel(props: MarkdownMirrorPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { config, runState, updateConfig, executeMirror } = useMarkdownMirrorController(props);

  const handleManualMirror = (): void => {
    if (!config.targetDir.trim() || runState.running) return;
    void executeMirror().catch(() => { /* stored in runState.errorMessage */ });
  };

  const mirrorSwitchRow = (
    <SettingRow
      className={props.bare ? undefined : "px-0 py-0 sm:px-0"}
      description={t("desktop.mirrorEnableDescription")}
      title={t("desktop.mirrorEnableLabel")}
    >
      <Switch aria-label={t("desktop.mirrorEnableLabel")} checked={config.enabled} data-testid="mirror-enable-switch" onCheckedChange={(checked) => updateConfig({ enabled: Boolean(checked) })} />
    </SettingRow>
  );

  const mirrorIntervalRow = (
    <SettingRow
      className={props.bare ? undefined : "px-0 py-0 sm:px-0"}
      title={t("desktop.mirrorIntervalLabel")}
    >
      <Select onValueChange={(value) => { if (value && isValidIntervalMinutes(value)) updateConfig({ intervalMinutes: value }); }} value={config.intervalMinutes}>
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
  );

  const directoryAndStatusControls = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <FolderIcon className="size-4 text-muted-foreground" />
        <div className="min-w-64 flex-1">
          <Input aria-label={t("desktop.mirrorTargetDirLabel")} onChange={(e) => updateConfig({ targetDir: e.target.value })} placeholder={t("desktop.mirrorTargetDirPlaceholder")} value={config.targetDir} />
        </div>
        <Button data-testid="mirror-run-now-btn" disabled={runState.running || !config.targetDir.trim()} onClick={handleManualMirror} size="sm">
          <RefreshIcon className="size-3.5" />
          <span>{runState.running ? t("desktop.mirrorRunningAction") : t("desktop.mirrorRunNowAction")}</span>
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-1.5" data-testid="mirror-last-run">
          <ClockIcon className="size-3.5" />
          <span>{runState.lastMirroredAt ? t("desktop.mirrorLastRunLabel", { timestamp: runState.lastMirroredAt }) : t("desktop.mirrorNeverRun")}</span>
        </div>
        {runState.lastResult ? (
          <span data-testid="mirror-stats-summary">
            {t("desktop.mirrorStatsSummary", { count: runState.lastResult.documentCount, written: runState.lastResult.writtenFiles.length, skipped: runState.lastResult.skippedFiles.length })}
          </span>
        ) : null}
      </div>
      {runState.errorMessage ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="mirror-error-callout" tone="danger">
          {t("desktop.statusErrorPrefix", { message: runState.errorMessage })}
        </InlineCallout>
      ) : null}
    </>
  );

  if (props.bare) {
    return (
      <div className="divide-y divide-border/70" data-testid="desktop-markdown-mirror-panel">
        {mirrorSwitchRow}
        {mirrorIntervalRow}
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
          {directoryAndStatusControls}
        </div>
      </div>
    );
  }

  return (
    <Card data-testid="desktop-markdown-mirror-panel">
      <CardHeader>
        <div className="flex items-center gap-2">
          <FileTextIcon className="size-4 text-muted-foreground" />
          <CardTitle>{t("desktop.mirrorTitle")}</CardTitle>
        </div>
        <CardDescription>{t("desktop.mirrorSubtitle")}</CardDescription>
      </CardHeader>
      <CardPanel className="space-y-4">
        {mirrorSwitchRow}
        {mirrorIntervalRow}
        {directoryAndStatusControls}
      </CardPanel>
    </Card>
  );
}
