import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  CopyButton,
  DangerZone,
  HoldConfirmButton,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  Skeleton,
} from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { SsdRoundIcon } from "@solar-icons/react/linear/ssd-round";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { BucketMeter, type BucketMeterSegment } from "./BucketMeter.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { deleteIndexedDbByName, type OfflineStorageSnapshot, readLocalStorageSnapshot } from "./sync/offline-storage.ts";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

const OFFLINE_SNAPSHOT_QUERY_KEY = ["settings", "offline-storage-snapshot"] as const;
const EMPTY_STORAGE_SNAPSHOT: OfflineStorageSnapshot = {
  supported: false,
  usage: 0,
  quota: 0,
  dbNames: null,
};

export function OfflineSyncSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);

  const snapshotQuery = useQuery({
    queryKey: OFFLINE_SNAPSHOT_QUERY_KEY,
    queryFn: readLocalStorageSnapshot,
    staleTime: 10_000,
  });

  const snapshot = snapshotQuery.data ?? EMPTY_STORAGE_SNAPSHOT;

  const bucketsQuery = useQuery({
    ...inkadeQueries.storageBuckets(client),
    retry: false,
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      const next = await readLocalStorageSnapshot();
      queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
      return next;
    },
    onSuccess: (next) => {
      if (typeof globalThis.indexedDB === "undefined") {
        setVerifyMessage(t("settings.syncVerifyUnavailable"));
        return;
      }
      const count = next.dbNames?.length ?? 0;
      setVerifyMessage(t("settings.syncVerifyResult", { count }));
      inkadeNotifier.success(t("settings.syncVerifyOkToast"));
    },
    onError: () => {
      setVerifyMessage(t("settings.syncVerifyUnavailable"));
    },
  });

  const clearMutation = useMutation({
    mutationFn: async () => {
      const current = await readLocalStorageSnapshot();
      const targets = current.dbNames ?? [];
      await Promise.all(targets.map((name) => deleteIndexedDbByName(name)));
      const next = await readLocalStorageSnapshot();
      queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
      return targets.length;
    },
    onSuccess: (clearedCount) => {
      setVerifyMessage(null);
      inkadeNotifier.success(t("settings.syncClearSuccessToast", { count: clearedCount }));
    },
    onError: (err) => inkadeNotifier.error(t("settings.syncClearFailedToast"), err),
  });

  const usagePercent =
    snapshot.quota > 0
      ? Math.min(100, Math.max(0, Math.round((snapshot.usage / snapshot.quota) * 1000) / 10))
      : 0;

  const fallbackSyncSegments = useMemo<readonly BucketMeterSegment[]>(
    () =>
      snapshot.usage > 0
        ? [
            {
              id: "browser-sync",
              label: t("settings.syncDbCountLabel"),
              value: snapshot.usage,
              tone: "primary",
            },
          ]
        : [],
    [snapshot.usage, t],
  );
  const syncBucketSegments = useStorageBucketSegments(bucketsQuery.data, fallbackSyncSegments);
  const bucketMeterCapacity = bucketsQuery.data?.quotaLimitBytes ?? snapshot.quota;

  const syncDiagnosticsText = useMemo(
    () =>
      JSON.stringify(
        {
          browserQuotaSupported: snapshot.supported,
          browserUsageBytes: snapshot.usage,
          browserQuotaBytes: snapshot.quota,
          yjsDatabaseCount: snapshot.dbNames?.length ?? null,
          workspaceBuckets: bucketsQuery.data ?? null,
        },
        null,
        2,
      ),
    [bucketsQuery.data, snapshot],
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionSyncDesc")}
        title={t("settings.sectionSyncLabel")}
      />

      <SettingsGroup>
        <SettingRow
          description={t("settings.syncQuotaDesc")}
          highlighted={highlightedSettingId === "sync-quota"}
          layout="vertical"
          settingId="sync-quota"
          title={t("settings.syncQuotaTitle")}
        >
          {snapshotQuery.isPending ? (
            <div aria-busy="true" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-4 w-24" />
              </div>
              <Skeleton className="h-2 w-full rounded-full" />
            </div>
          ) : !snapshot.supported ? (
            <p className="text-xs text-muted-foreground">{t("settings.syncQuotaUnavailable")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <SsdRoundIcon className="size-3.5 text-muted-foreground" />
                  <span>
                    {t("settings.syncQuotaSummary", {
                      used: formatBytes(snapshot.usage),
                      quota: formatBytes(snapshot.quota),
                      percent: usagePercent,
                    })}
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <DatabaseIcon className="size-3.5" />
                    <span>
                      {snapshot.dbNames !== null
                        ? t("settings.syncDbCountValue", { count: snapshot.dbNames.length })
                        : t("settings.syncDbCountUnsupported")}
                    </span>
                  </span>
                  <CopyButton
                    copiedLabel={t("settings.diagnosticsCopied")}
                    label={t("settings.syncCopyDiagnostics")}
                    showLabel
                    size="xs"
                    value={syncDiagnosticsText}
                    variant="outline"
                  />
                </div>
              </div>
              <BucketMeter
                ariaLabel={t("settings.bucketMeterAria")}
                capacity={bucketMeterCapacity}
                formatValue={(bytes) => formatBytes(bytes)}
                highWatermarkRatio={0.85}
                scaleMode="auto"
                segments={syncBucketSegments}
              />
            </div>
          )}
        </SettingRow>

        <SettingRow
          description={t("settings.syncVerifyDesc")}
          layout="vertical"
          title={t("settings.syncVerifyTitle")}
        >
          <div className="flex justify-end">
            <Button
              loading={verifyMutation.isPending}
              onClick={() => verifyMutation.mutate()}
              size="sm"
              variant="outline"
            >
              <ShieldCheckIcon />
              <span>{t("settings.syncVerifyAction")}</span>
            </Button>
          </div>
          {verifyMessage ? (
            <div
              className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success-text"
              role="status"
            >
              <CheckCircleIcon className="size-4 shrink-0" />
              <span>{verifyMessage}</span>
            </div>
          ) : null}
        </SettingRow>
      </SettingsGroup>

      <DangerZone>
        <SettingRow
          description={t("settings.syncClearDesc")}
          highlighted={highlightedSettingId === "sync-clear-cache"}
          settingId="sync-clear-cache"
          title={t("settings.syncClearTitle")}
        >
          <HoldConfirmButton
            disabled={clearMutation.isPending}
            holdingLabel={t("settings.holdingToClearCache")}
            onConfirm={() => clearMutation.mutate()}
            size="sm"
          >
            {t("settings.holdToClearCache")}
          </HoldConfirmButton>
        </SettingRow>
      </DangerZone>
    </div>
  );
}
