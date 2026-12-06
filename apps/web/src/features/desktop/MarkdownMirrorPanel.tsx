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
import {
  AlertCircleIcon,
  ClockIcon,
  FileTextIcon,
  FolderIcon,
  RefreshIcon,
} from "@inkade/ui/icons";
import { useCallback, useEffect, useState } from "react";

export type MarkdownMirrorIntervalMinutes = "5" | "15" | "30" | "60";

export interface MarkdownMirrorConfigState {
  readonly enabled: boolean;
  readonly intervalMinutes: MarkdownMirrorIntervalMinutes;
  readonly targetDir: string;
}

export interface MarkdownMirrorPanelProps {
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

/**
 * Settings panel controlling the Desktop Scheduled Pure-Markdown Escape Mirror.
 */
export function MarkdownMirrorPanel(props: MarkdownMirrorPanelProps) {
  const { t } = useInkadeTranslation();
  const [enabled, setEnabled] = useState(props.initialEnabled ?? false);
  const [intervalMinutes, setIntervalMinutes] = useState<MarkdownMirrorIntervalMinutes>(
    props.initialIntervalMinutes ?? "15",
  );
  const [targetDir, setTargetDir] = useState(props.initialTargetDir ?? "");
  const [lastMirroredAt, setLastMirroredAt] = useState<string | null>(
    props.initialLastMirroredAt ?? null,
  );
  const [lastResult, setLastResult] = useState<MarkdownMirrorRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onRunMirrorNow = props.onRunMirrorNow;

  const executeMirror = useCallback(async (): Promise<MarkdownMirrorRunResult> => {
    const trimmedDir = targetDir.trim();
    setRunning(true);
    setErrorMessage(null);
    try {
      const mirrorResult = await onRunMirrorNow({ targetDir: trimmedDir });
      setLastMirroredAt(mirrorResult.mirroredAt);
      setLastResult(mirrorResult);
      return mirrorResult;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      setRunning(false);
    }
  }, [targetDir, onRunMirrorNow]);

  useEffect(() => {
    if (!enabled || !targetDir.trim()) {
      return;
    }
    const intervalMs = Number.parseInt(intervalMinutes, 10) * MS_PER_MINUTE;
    const scheduler = createScheduledMarkdownMirror({
      intervalMs,
      runMirror: executeMirror,
      onError: (error) => {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      },
    });
    scheduler.start();
    return () => {
      scheduler.stop();
    };
  }, [enabled, intervalMinutes, targetDir, executeMirror]);

  const emitConfig = (next: MarkdownMirrorConfigState): void => {
    props.onConfigChange?.(next);
  };

  const intervalLabel = (minutes: MarkdownMirrorIntervalMinutes): string => {
    switch (minutes) {
      case "5":
        return t("desktop.mirrorInterval5m");
      case "15":
        return t("desktop.mirrorInterval15m");
      case "30":
        return t("desktop.mirrorInterval30m");
      case "60":
        return t("desktop.mirrorInterval60m");
    }
  };

  const handleManualMirror = (): void => {
    if (!targetDir.trim() || running) return;
    void executeMirror().catch(() => {
      // Error state is already stored in `errorMessage` by `executeMirror`.
    });
  };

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
        <SettingRow
          description={t("desktop.mirrorEnableDescription")}
          title={t("desktop.mirrorEnableLabel")}
        >
          <Switch
            aria-label={t("desktop.mirrorEnableLabel")}
            checked={enabled}
            data-testid="mirror-enable-switch"
            onCheckedChange={(checked) => {
              const nextEnabled = Boolean(checked);
              setEnabled(nextEnabled);
              emitConfig({
                enabled: nextEnabled,
                intervalMinutes,
                targetDir,
              });
            }}
          />
        </SettingRow>

        <SettingRow title={t("desktop.mirrorIntervalLabel")}>
          <Select
            onValueChange={(value) => {
              if (!value || !isValidIntervalMinutes(value)) return;
              setIntervalMinutes(value);
              emitConfig({
                enabled,
                intervalMinutes: value,
                targetDir,
              });
            }}
            value={intervalMinutes}
          >
            <SelectTrigger aria-label={t("desktop.mirrorIntervalLabel")} size="sm">
              <SelectValue>{intervalLabel(intervalMinutes)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="5">{t("desktop.mirrorInterval5m")}</SelectItem>
              <SelectItem value="15">{t("desktop.mirrorInterval15m")}</SelectItem>
              <SelectItem value="30">{t("desktop.mirrorInterval30m")}</SelectItem>
              <SelectItem value="60">{t("desktop.mirrorInterval60m")}</SelectItem>
            </SelectPopup>
          </Select>
        </SettingRow>

        <div className="flex flex-wrap items-center gap-2">
          <FolderIcon className="size-4 text-muted-foreground" />
          <div className="min-w-64 flex-1">
            <Input
              aria-label={t("desktop.mirrorTargetDirLabel")}
              onChange={(event) => {
                const nextDir = event.target.value;
                setTargetDir(nextDir);
                emitConfig({
                  enabled,
                  intervalMinutes,
                  targetDir: nextDir,
                });
              }}
              placeholder={t("desktop.mirrorTargetDirPlaceholder")}
              value={targetDir}
            />
          </div>
          <Button
            data-testid="mirror-run-now-btn"
            disabled={running || !targetDir.trim()}
            onClick={handleManualMirror}
            size="sm"
          >
            <RefreshIcon className="size-3.5" />
            <span>{running ? t("desktop.mirrorRunningAction") : t("desktop.mirrorRunNowAction")}</span>
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5" data-testid="mirror-last-run">
            <ClockIcon className="size-3.5" />
            <span>
              {lastMirroredAt
                ? t("desktop.mirrorLastRunLabel", { timestamp: lastMirroredAt })
                : t("desktop.mirrorNeverRun")}
            </span>
          </div>
          {lastResult ? (
            <span data-testid="mirror-stats-summary">
              {t("desktop.mirrorStatsSummary", {
                count: lastResult.documentCount,
                written: lastResult.writtenFiles.length,
                skipped: lastResult.skippedFiles.length,
              })}
            </span>
          ) : null}
        </div>

        {errorMessage ? (
          <InlineCallout
            icon={<AlertCircleIcon className="size-4" />}
            testId="mirror-error-callout"
            tone="danger"
          >
            {t("desktop.statusErrorPrefix", { message: errorMessage })}
          </InlineCallout>
        ) : null}
      </CardPanel>
    </Card>
  );
}
