import type {
  AuditBatchId,
  SpaceId,
  WorkspaceHealthAction,
  WorkspaceHealthFinding,
  WorkspaceHealthIssueKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";

export interface HealthFindingKindMeta {
  readonly labelKey:
    | "healthAudit.kindDuplicate"
    | "healthAudit.kindStaleOrBroken"
    | "healthAudit.kindTopicToc";
  readonly badgeVariant: "warning" | "outline" | "secondary";
}

export const HEALTH_FINDING_KIND_META: Readonly<
  Record<WorkspaceHealthIssueKind, HealthFindingKindMeta>
> = {
  duplicate_docs: {
    labelKey: "healthAudit.kindDuplicate",
    badgeVariant: "warning",
  },
  broken_links_or_stale: {
    labelKey: "healthAudit.kindStaleOrBroken",
    badgeVariant: "outline",
  },
  topic_cluster_toc: {
    labelKey: "healthAudit.kindTopicToc",
    badgeVariant: "secondary",
  },
};

export const HEALTH_ACTION_LABEL_KEYS: Readonly<
  Record<
    WorkspaceHealthAction,
    | "healthAudit.actionMergeDuplicates"
    | "healthAudit.actionArchiveStale"
    | "healthAudit.actionCreateToc"
  >
> = {
  merge_duplicates: "healthAudit.actionMergeDuplicates",
  archive_stale: "healthAudit.actionArchiveStale",
  create_topic_toc: "healthAudit.actionCreateToc",
};

/** React Query scan, apply, and rollback orchestration for workspace health audit. */
export function useLibraryHealthAudit({
  open,
  spaceId,
}: {
  readonly open: boolean;
  readonly spaceId?: SpaceId | undefined;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [lastBatch, setLastBatch] = useState<{
    readonly batchId: AuditBatchId;
    readonly summary: string;
  } | null>(null);

  const auditQueryKey = [...inkadeQueryKeys.all, "health-audit", spaceId ?? "workspace"] as const;

  const scanQuery = useQuery({
    queryKey: auditQueryKey,
    queryFn: () =>
      client.maintenance.scanHealth({
        ...(spaceId ? { spaceId } : {}),
        staleDays: 90,
      }),
    enabled: open,
  });

  useEffect(() => {
    if (open && scanQuery.isError) {
      inkadeNotifier.error(t("healthAudit.scanFailedToast"), scanQuery.error);
    }
  }, [open, scanQuery.error, scanQuery.errorUpdatedAt, scanQuery.isError, t]);

  const invalidateAfterAuditChange = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "view-query"] }),
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
      queryClient.invalidateQueries({ queryKey: auditQueryKey }),
    ]);
  };

  const applyMutation = useMutation({
    mutationFn: (finding: WorkspaceHealthFinding) =>
      client.maintenance.applyHealthAction({
        action: finding.suggestedAction,
        spaceId: finding.spaceId,
        documentIds: finding.documents.map((d) => d.id),
        ...(finding.primaryDocumentId ? { primaryDocumentId: finding.primaryDocumentId } : {}),
        ...(finding.suggestedTocTitle ? { tocTitle: finding.suggestedTocTitle } : {}),
        ...(finding.tag ? { tag: finding.tag } : {}),
      }),
    onSuccess: async (res) => {
      setLastBatch({ batchId: res.batchId, summary: res.summary });
      await invalidateAfterAuditChange();
      inkadeNotifier.success(t("healthAudit.applySuccessToast"), res.summary);
    },
    onError: (err) => inkadeNotifier.error(t("healthAudit.applyFailedToast"), err),
  });

  const rollbackMutation = useMutation({
    mutationFn: (batchId: AuditBatchId) => client.auditLogs.rollbackBatch(batchId),
    onSuccess: async () => {
      setLastBatch(null);
      await invalidateAfterAuditChange();
      inkadeNotifier.success(t("healthAudit.undoSuccessToast"));
    },
    onError: (err) => inkadeNotifier.error(t("healthAudit.undoFailedToast"), err),
  });

  return {
    scanResult: scanQuery.data ?? null,
    isScanning: scanQuery.isFetching,
    rescan: () => void scanQuery.refetch(),
    lastBatch,
    applyingFindingId: applyMutation.isPending ? (applyMutation.variables?.id ?? null) : null,
    applyFinding: (finding: WorkspaceHealthFinding) => applyMutation.mutate(finding),
    isRollingBack: rollbackMutation.isPending,
    rollbackLastBatch: () => {
      if (lastBatch) rollbackMutation.mutate(lastBatch.batchId);
    },
  };
}
