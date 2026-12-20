import type { MarkdownMirrorConfigState, MarkdownMirrorIntervalMinutes } from "./mirror-config.ts";
import {
  MIRROR_SCHEDULER_SUPPORTS,
  type MirrorSchedulerSupport,
  type MirrorSchedulerSummary,
} from "./mirror-scheduler-runtime.ts";
import type { WebMirrorExportMode } from "../../pages/settings/backup/desktop-mirror-adapter.ts";
import { pickDesktopDirectory, supportsNativeDirectoryPicker } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  Switch,
} from "@inkade/ui";
import { FileTextIcon, FolderIcon, FolderTreeIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { registerPickedMirrorHandle } from "./mirror-desktop-runner.ts";
import {
  MirrorEscapeHatch,
  MirrorHonestyNotice,
  MirrorStatusLine,
  type MarkdownMirrorExportStatus,
} from "./MarkdownMirrorNotices.tsx";

export type { MarkdownMirrorExportStatus };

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
  const canPickDirectory = supportsNativeDirectoryPicker();

  const handlePickDirectory = async (): Promise<void> => {
    try {
      const picked = await pickDesktopDirectory({
        title: t("desktop.mirrorTargetDirLabel"),
        ...(config.targetDir.trim().startsWith("/") ? { defaultPath: config.targetDir.trim() } : {}),
      });
      if (!picked) return;
      registerPickedMirrorHandle(picked.path, picked.handle);
      props.onConfigChange?.({ ...config, targetDir: picked.path });
    } catch (error) {
      inkadeNotifier.error(t("desktop.mirrorPickDirFailed"), error);
    }
  };

  const trimmedTargetDir = config.targetDir.trim();

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <FolderIcon className="size-4 text-muted-foreground" />
        <div
          aria-label={t("desktop.mirrorTargetDirLabel")}
          className="flex h-8 min-w-64 flex-1 items-center rounded-md border border-border bg-muted/40 px-2.5 text-xs text-foreground"
          data-testid="mirror-target-dir-display"
          title={trimmedTargetDir || undefined}
        >
          <span
            className={
              trimmedTargetDir ? "truncate font-mono" : "truncate text-muted-foreground"
            }
          >
            {trimmedTargetDir || t("desktop.mirrorTargetDirPlaceholder")}
          </span>
        </div>
        {canPickDirectory ? (
          <Button data-testid="mirror-choose-dir-btn" onClick={() => void handlePickDirectory()} size="sm" variant="outline">
            <FolderTreeIcon className="size-3.5" />
            <span>{t("desktop.mirrorChooseDirAction")}</span>
          </Button>
        ) : null}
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
      {canPickDirectory ? null : (
        <p className="text-[11px] text-muted-foreground" data-testid="mirror-choose-dir-unavailable">
          {t("desktop.mirrorChooseDirHint")}
        </p>
      )}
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
  const isDesktop = props.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop;
  const bare = props.bare === true;

  const body = isDesktop ? (
    <>
      <div className="px-4 py-3.5 sm:px-5">
        <MirrorEscapeHatch
          enabled={props.config.enabled}
          onEnable={() => props.onConfigChange?.({ ...props.config, enabled: true })}
        />
      </div>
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
