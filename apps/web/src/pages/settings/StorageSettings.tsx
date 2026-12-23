import { type AttachmentId, formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeEntityAttachments,
  useInkadeMutation,
  useInkadeStorageBuckets,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { ConfirmActionDialog, CopyButton, SettingsDisclosure, SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";
import { SettingsPanelStateShell } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { buildStorageMetricsSummary } from "./storage-metrics.ts";
import {
  StorageAttachmentsDisclosure,
  StorageQuotaGroup,
  StorageRuntimeTopologyCard,
} from "./storage/StorageCards.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

function useStorageSettingsData(onCleanupSuccess: () => void) {
  const { t } = useInkadeTranslation();
  const attachmentsQuery = useInkadeAttachments();
  const orphansQuery = useInkadeAttachments({ orphanOnly: true });
  const entityAttachmentsQuery = useInkadeEntityAttachments();
  const bucketsQuery = useInkadeStorageBuckets();

  const allAttachments = useMemo(() => attachmentsQuery.data ?? [], [attachmentsQuery.data]);
  const entityBindings = useMemo(
    () => entityAttachmentsQuery.data ?? [],
    [entityAttachmentsQuery.data],
  );
  const bindingByAttachmentId = useMemo(() => {
    const map = new Map<AttachmentId, (typeof entityBindings)[number]>();
    for (const binding of entityBindings) {
      if (binding.deletedAt) continue;
      if (!map.has(binding.attachmentId)) map.set(binding.attachmentId, binding);
    }
    return map;
  }, [entityBindings]);
  const orphanAttachments = useMemo(() => orphansQuery.data ?? [], [orphansQuery.data]);
  const orphanIdSet = useMemo(() => new Set(orphanAttachments.map((a) => a.id)), [orphanAttachments]);
  const metrics = useMemo(
    () => buildStorageMetricsSummary(allAttachments, orphanIdSet),
    [allAttachments, orphanIdSet],
  );
  const orphanBytes = useMemo(
    () => orphanAttachments.reduce((sum, item) => sum + item.byteSize, 0),
    [orphanAttachments],
  );
  const cleanupMutation = useInkadeMutation(
    {
      mutationFn: (client) =>
        client.attachments.cleanupOrphans(orphanAttachments.map((item) => item.id)),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.attachmentsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.entityAttachmentsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() }),
      ],
    },
    {
      onSuccess: (res) => {
        onCleanupSuccess();
        if (res.skippedCount > 0) {
          inkadeNotifier.success(
            t("settings.cleanupOrphansSkipped", {
              deleted: res.deletedCount,
              size: formatBytes(res.freedBytes),
              skipped: res.skippedCount,
            }),
          );
          return;
        }
        inkadeNotifier.success(
          t("settings.cleanupOrphansSuccess", {
            count: res.deletedCount,
            size: formatBytes(res.freedBytes),
          }),
        );
      },
      onError: (err) => inkadeNotifier.error(t("settings.cleanupOrphansFailed"), err),
    },
  );
  const bucketSegments = useStorageBucketSegments(bucketsQuery.data);
  const storageDiagnosticsText = useMemo(
    () =>
      JSON.stringify(
        {
          totalAttachments: metrics.totalCount,
          orphanAttachments: orphanAttachments.length,
          attachmentBytes: metrics.totalBytes,
          runtimeTopology: bucketsQuery.data?.runtimeTopology ?? null,
          buckets: bucketsQuery.data ?? null,
        },
        null,
        2,
      ),
    [bucketsQuery.data, metrics.totalBytes, metrics.totalCount, orphanAttachments.length],
  );

  return {
    allAttachments,
    orphanAttachments,
    orphanIdSet,
    bindingByAttachmentId,
    metrics,
    orphanBytes,
    cleanupMutation,
    bucketsData: bucketsQuery.data,
    bucketSegments,
    storageDiagnosticsText,
    attachmentsPending: attachmentsQuery.isPending,
    attachmentsError: attachmentsQuery.isError || orphansQuery.isError,
    attachmentsErrorObj: attachmentsQuery.error ?? orphansQuery.error,
    storageLoading: attachmentsQuery.isPending || bucketsQuery.isPending,
    storageError: attachmentsQuery.isError || orphansQuery.isError || bucketsQuery.isError,
    storageErrorObj: attachmentsQuery.error ?? orphansQuery.error ?? bucketsQuery.error,
    refetchStorage: () => {
      void attachmentsQuery.refetch();
      void orphansQuery.refetch();
      void bucketsQuery.refetch();
    },
  };
}

const STORAGE_ATTACHMENT_SETTING_IDS = ["cleanup-orphans", "storage-attachments"] as const;

function StorageOverviewView({
  showSectionHeader,
}: {
  readonly showSectionHeader: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canAdminStorage = capabilities.isUnrestrictedAdmin;
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const [filterMode, setFilterMode] = useState<"all" | "orphans">("all");
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [topologyOpen, setTopologyOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(
    highlightedSettingId === "cleanup-orphans" || highlightedSettingId === "storage-attachments",
  );
  const expandAttachments = useCallback(() => setAttachmentsOpen(true), []);

  useSettingsDisclosureAutoExpand(STORAGE_ATTACHMENT_SETTING_IDS, expandAttachments);

  const s = useStorageSettingsData(() => setConfirmCleanupOpen(false));
  const visibleAttachments = filterMode === "orphans" ? s.orphanAttachments : s.allAttachments;

  return (
    <div className="flex flex-col gap-6">
      {showSectionHeader ? (
        <SettingsSectionHeader
          actions={
            <CopyButton
              copiedLabel={t("settings.diagnosticsCopied")}
              label={t("settings.copyDiagnostics")}
              showLabel
              size="sm"
              value={s.storageDiagnosticsText}
              variant="outline"
            />
          }
          description={t("settings.storageDesc")}
          title={t("settings.storageTitle")}
        />
      ) : null}

      <SettingsGroup
        action={
          <CopyButton
            copiedLabel={t("settings.diagnosticsCopied")}
            label={t("settings.copyDiagnosticsBtn")}
            size="xs"
            value={s.storageDiagnosticsText}
            variant="ghost"
          />
        }
        description={t("settings.storageQuotaCardDesc")}
        title={t("settings.storageQuotaCardTitle")}
      >
        <SettingsPanelStateShell
          error={s.storageErrorObj}
          errorTestId="storage-panel-error"
          isError={s.storageError}
          isPending={s.storageLoading}
          onRetry={s.refetchStorage}
          skeleton={<SettingsGroupSkeleton rows={2} variant="account" />}
        >
          <StorageQuotaGroup
            bare
            bucketsData={s.bucketsData}
            bucketSegments={s.bucketSegments}
            canAdminStorage={canAdminStorage}
            cleanupPending={s.cleanupMutation.isPending}
            highlightedSettingId={highlightedSettingId}
            metrics={s.metrics}
            onOpenCleanupConfirm={() => {
              if (canAdminStorage) setConfirmCleanupOpen(true);
            }}
            onRegisterOrphansAnchor={(el) => registry?.registerSettingAnchor("cleanup-orphans", el)}
            orphanBytes={s.orphanBytes}
            orphanCount={s.orphanAttachments.length}
            storageDiagnosticsText={s.storageDiagnosticsText}
          />
        </SettingsPanelStateShell>
      </SettingsGroup>

      {s.bucketsData?.runtimeTopology ? (
        <SettingsDisclosure
          description={t("settings.storageTopologyDisclosureDesc")}
          onOpenChange={setTopologyOpen}
          open={topologyOpen}
          title={t("settings.storageTopologyDisclosureTitle")}
        >
          <div className="p-3 sm:p-4">
            <StorageRuntimeTopologyCard topology={s.bucketsData.runtimeTopology} />
          </div>
        </SettingsDisclosure>
      ) : null}

      <StorageAttachmentsDisclosure
        allCount={s.allAttachments.length}
        bindingByAttachmentId={s.bindingByAttachmentId}
        error={s.attachmentsErrorObj}
        filterMode={filterMode}
        isError={s.attachmentsError}
        isPending={s.attachmentsPending}
        onFilterModeChange={setFilterMode}
        onOpenChange={setAttachmentsOpen}
        onRetry={s.refetchStorage}
        open={attachmentsOpen}
        orphanCount={s.orphanAttachments.length}
        orphanIdSet={s.orphanIdSet}
        visibleAttachments={visibleAttachments}
      />

      <ConfirmActionDialog
        confirmLabel={t("settings.cleanupOrphansTitle")}
        description={`${t("settings.cleanupOrphansDesc", {
          count: s.orphanAttachments.length,
          size: formatBytes(s.orphanBytes),
        })} ${t("settings.cleanupOrphansImpactNote")}`}
        destructive
        onConfirm={() => s.cleanupMutation.mutate(undefined)}
        onOpenChange={setConfirmCleanupOpen}
        open={confirmCleanupOpen}
        pending={s.cleanupMutation.isPending}
        title={t("settings.cleanupOrphansTitle")}
      />
    </div>
  );
}

/** Section stack for merged Storage & Data pages; owns no standalone page header. */
export function StorageOverviewSections(): React.ReactElement {
  return <StorageOverviewView showSectionHeader={false} />;
}

export function StorageSettings(): React.ReactElement {
  return <StorageOverviewView showSectionHeader />;
}
