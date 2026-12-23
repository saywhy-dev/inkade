import type {
  AuditBatchId,
  SpaceId,
  WorkspaceHealthAction,
  WorkspaceHealthApplyResult,
  WorkspaceHealthFinding,
  WorkspaceHealthIssueKind,
  WorkspaceHealthScanResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation, useRollbackAuditBatchMutation } from "@inkade/client-runtime";
import { useEffect, useRef, useState } from "react";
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

/** SDK-backed scan, apply, and rollback orchestration for workspace health audit. */
export function useLibraryHealthAudit({
  open,
  spaceId,
}: {
  readonly open: boolean;
  readonly spaceId?: SpaceId | undefined;
}) {
  const { t } = useInkadeTranslation();
  const [lastBatch, setLastBatch] = useState<{
    readonly batchId: AuditBatchId;
    readonly summary: string;
  } | null>(null);
  const [scanState, setScanState] = useState<{
    readonly scopeKey: string;
    readonly result: WorkspaceHealthScanResult;
  } | null>(null);
  const lastRequestedScopeRef = useRef<string | null>(null);
  const scopeKey = spaceId ?? "workspace";

  const scanMutation = useInkadeMutation<WorkspaceHealthScanResult, SpaceId | undefined>(
    {
      mutationFn: (client, targetSpaceId) =>
        client.maintenance.scanHealth({
          ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
          staleDays: 90,
        }),
    },
    {
      onSuccess: (result, targetSpaceId) => {
        setScanState({ scopeKey: targetSpaceId ?? "workspace", result });
      },
      onError: (err) => inkadeNotifier.error(t("healthAudit.scanFailedToast"), err),
    },
  );
  const { mutate: triggerScan, isPending: isScanning } = scanMutation;

  useEffect(() => {
    if (!open) {
      lastRequestedScopeRef.current = null;
      return;
    }
    if (lastRequestedScopeRef.current === scopeKey) return;
    lastRequestedScopeRef.current = scopeKey;
    triggerScan(spaceId);
  }, [open, scopeKey, spaceId, triggerScan]);

  const applyMutation = useInkadeMutation<WorkspaceHealthApplyResult, WorkspaceHealthFinding>(
    {
      mutationFn: (client, finding) =>
        client.maintenance.applyHealthAction({
          action: finding.suggestedAction,
          spaceId: finding.spaceId,
          documentIds: finding.documents.map((d) => d.id),
          ...(finding.primaryDocumentId ? { primaryDocumentId: finding.primaryDocumentId } : {}),
          ...(finding.suggestedTocTitle ? { tocTitle: finding.suggestedTocTitle } : {}),
          ...(finding.tag ? { tag: finding.tag } : {}),
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
    },
    {
      onSuccess: (res) => {
        setLastBatch({ batchId: res.batchId, summary: res.summary });
        triggerScan(spaceId);
        inkadeNotifier.success(t("healthAudit.applySuccessToast"), res.summary);
      },
      onError: (err) => inkadeNotifier.error(t("healthAudit.applyFailedToast"), err),
    },
  );

  const rollbackMutation = useRollbackAuditBatchMutation({
    onSuccess: () => {
      setLastBatch(null);
      triggerScan(spaceId);
      inkadeNotifier.success(t("healthAudit.undoSuccessToast"));
    },
    onError: (err) => inkadeNotifier.error(t("healthAudit.undoFailedToast"), err),
  });

  return {
    scanResult: scanState?.scopeKey === scopeKey ? scanState.result : null,
    isScanning,
    rescan: () => triggerScan(spaceId),
    lastBatch,
    applyingFindingId: applyMutation.isPending ? (applyMutation.variables?.id ?? null) : null,
    applyFinding: (finding: WorkspaceHealthFinding) => applyMutation.mutate(finding),
    isRollingBack: rollbackMutation.isPending,
    rollbackLastBatch: () => {
      if (lastBatch) rollbackMutation.mutate({ batchId: lastBatch.batchId });
    },
  };
}
