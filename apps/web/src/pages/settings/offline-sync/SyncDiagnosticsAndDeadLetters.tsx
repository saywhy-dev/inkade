import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord, SyncDiagnosticEntry } from "@inkade/sync-engine";
import {
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, ChevronDownIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { runSyncCallback, type OfflineSyncControlProps } from "../../../features/sync/index.ts";

export function SyncDeadLettersCard({
  deadLetters,
  syncProps,
}: {
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly syncProps: OfflineSyncControlProps | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  if (deadLetters.length === 0) return null;

  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <SettingsGroup description={t("sync.settingsDeadLettersDesc")}>
        <CollapsibleTrigger
          render={
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40 sm:px-5"
              data-testid="sync-dead-letters-toggle"
              type="button"
            />
          }
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangleIcon className="size-4 text-destructive-text" />
            <span>{t("sync.settingsDeadLettersTitle", { count: deadLetters.length })}</span>
          </span>
          <ChevronDownIcon
            className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="divide-y divide-border/70 border-t border-border/60">
      {deadLetters.map((item) => {
        const itemBusy = syncProps?.busyDeadLetterId === item.mutationId;
        return (
          <SettingRow
            badge={<Badge size="sm" variant="destructive">{item.errorCode}</Badge>}
            description={
              <span className="flex flex-col gap-0.5">
                <span className="break-words">{item.errorMessage}</span>
                <span className="text-[11px] text-muted-foreground">
                  {formatTimestamp(item.failedAt, { variant: "short" })}
                </span>
              </span>
            }
            key={item.mutationId}
            title={
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <AlertTriangleIcon className="size-3.5 text-destructive-text" />
                <span>{item.op.kind}</span>
              </span>
            }
          >
            <div className="flex shrink-0 items-center gap-1.5">
              {syncProps?.onRetryDeadLetter ? (
                <Button
                  disabled={itemBusy}
                  loading={itemBusy}
                  onClick={() => runSyncCallback(() => syncProps.onRetryDeadLetter?.(item.mutationId), t("common.unknownError"))}
                  size="xs" variant="outline"
                >
                  <RotateCcwIcon className="size-3.5" /><span>{t("sync.settingsDeadLetterRetry")}</span>
                </Button>
              ) : null}
              {syncProps?.onDiscardDeadLetter ? (
                <Button
                  disabled={itemBusy}
                  onClick={() => runSyncCallback(() => syncProps.onDiscardDeadLetter?.(item.mutationId), t("common.unknownError"))}
                  size="xs" variant="ghost"
                >
                  <TrashIcon className="size-3.5" /><span>{t("sync.settingsDeadLetterDiscard")}</span>
                </Button>
              ) : null}
            </div>
          </SettingRow>
        );
      })}
        </CollapsibleContent>
      </SettingsGroup>
    </Collapsible>
  );
}

export function SyncDiagnosticsCard({
  latestDiagnostics,
  diagnosticsPlainText,
  syncDiagnosticsJson,
}: {
  readonly latestDiagnostics: readonly SyncDiagnosticEntry[];
  readonly diagnosticsPlainText: string;
  readonly syncDiagnosticsJson: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsGroup title={t("sync.settingsDiagnosticsTitle")}>
      <SettingRow
        description={t("sync.settingsDiagnosticsDesc")}
        layout="vertical"
        title={
          <div className="flex w-full items-center justify-between gap-2">
            <span>{t("sync.settingsDiagnosticsTitle")}</span>
            <CopyButton
              copiedLabel={t("settings.diagnosticsCopied")}
              label={t("settings.syncCopyDiagnostics")}
              showLabel size="xs" value={syncDiagnosticsJson} variant="outline"
            />
          </div>
        }
      >
        {latestDiagnostics.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("sync.settingsDiagnosticsEmpty")}</p>
        ) : (
          <pre
            aria-label={t("sync.settingsDiagnosticsTitle")}
            className="max-h-64 overflow-y-auto overflow-x-auto rounded-lg border border-border/70 bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
            data-testid="sync-diagnostics-log"
            tabIndex={0}
          >
            {diagnosticsPlainText}
          </pre>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}
