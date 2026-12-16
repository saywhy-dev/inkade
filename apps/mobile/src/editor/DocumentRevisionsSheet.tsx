import {
  computeRevisionDiff,
  type ActorType,
  type AuditBatchId,
  type BatchRollbackResult,
  type DocumentRecord,
  type DocumentRevision,
  type RevisionDiffResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeRevisionDiff,
  useInkadeRevisions,
} from "@inkade/sdk/react";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileChip,
  MobileEmptyState,
  MobileRow,
} from "../components/native/index.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { clearCrashDraft } from "./crash-drafts.ts";
import { DocumentRevisionDiffView } from "./DocumentRevisionDiffView.tsx";

export interface DocumentRevisionsSheetProps {
  readonly visible: boolean;
  readonly document: DocumentRecord;
  readonly onRestored?: ((restored: DocumentRecord) => void) | undefined;
  readonly onClose: () => void;
}

function formatRevisionTimestamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return date.toLocaleString();
  }
}

function resolveActorLabelKey(
  actorType: ActorType,
): "common.actorHuman" | "common.actorAgent" | "common.actorSystem" {
  if (actorType === "agent") return "common.actorAgent";
  if (actorType === "system") return "common.actorSystem";
  return "common.actorHuman";
}

function RevisionHistoryItem({
  rev,
  document,
  isSelected,
  showDivider,
  diff,
  isRestoring,
  hasBatchConflict,
  isRollingBackBatch,
  onToggleSelect,
  onRestore,
  onRollbackBatch,
  onForceRollbackBatch,
}: {
  readonly rev: DocumentRevision;
  readonly document: DocumentRecord;
  readonly isSelected: boolean;
  readonly showDivider: boolean;
  readonly diff: RevisionDiffResult | null;
  readonly isRestoring: boolean;
  readonly hasBatchConflict: boolean;
  readonly isRollingBackBatch: boolean;
  readonly onToggleSelect: () => void;
  readonly onRestore: () => void;
  readonly onRollbackBatch?: (() => void) | undefined;
  readonly onForceRollbackBatch?: (() => void) | undefined;
}): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isCurrent = rev.version === document.version;
  const versionTitle = t("common.version", { version: rev.version });
  const actorLabel = t(resolveActorLabelKey(rev.actorType));
  const subtitle = rev.changeSummary?.trim()
    ? `${actorLabel} · ${rev.changeSummary.trim()}`
    : actorLabel;

  return (
    <View>
      <MobileRow
        testID={`doc-revision-row-v${rev.version}`}
        surface="popover"
        selected={isSelected}
        title={isCurrent ? `${versionTitle} · ${t("common.current")}` : versionTitle}
        subtitle={subtitle}
        leading={
          <ClockCircleIcon
            size={18}
            color={isCurrent ? theme.colors.actionTint : theme.colors.statusIconForeground}
          />
        }
        trailing={
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.timestamp,
              theme.typography.tabularNums,
              { color: theme.colors.mutedForeground },
            ]}
          >
            {formatRevisionTimestamp(rev.createdAt, i18n.language)}
          </Text>
        }
        showDivider={showDivider && !isSelected}
        onPress={onToggleSelect}
      />
      {isSelected && !isCurrent ? (
        <View style={styles.diffContainer}>
          <DocumentRevisionDiffView
            diff={diff}
            oldText={rev.contentMarkdown}
            newText={document.contentMarkdown}
            title={t("mobile.doc.revisionDiffTitle", { version: rev.version })}
            isOutline={document.kind === "outline"}
            isRestoring={isRestoring}
            batchId={rev.batchId ?? null}
            hasBatchConflict={hasBatchConflict}
            isRollingBackBatch={isRollingBackBatch}
            onRestore={onRestore}
            onRollbackBatch={onRollbackBatch}
            onForceRollbackBatch={onForceRollbackBatch}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Native 2026 Liquid Craft Revision History bottom sheet displaying document snapshots,
 * inline line-level diff preview, and one-tap server-synced version restore.
 */
export function DocumentRevisionsSheet({
  visible,
  document,
  onRestored,
  onClose,
}: DocumentRevisionsSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const showToast = useAppStore((s) => s.showToast);
  const isConnected = connectionStatus === "connected";

  const [selectedRevision, setSelectedRevision] = useState<DocumentRevision | null>(null);
  const [conflictBatchId, setConflictBatchId] = useState<AuditBatchId | null>(null);
  const activeSelectedRevision =
    visible && selectedRevision?.documentId === document.id ? selectedRevision : null;

  useEffect(() => {
    if (!visible) {
      setSelectedRevision(null);
      setConflictBatchId(null);
    }
  }, [visible]);

  useEffect(() => {
    setSelectedRevision(null);
    setConflictBatchId(null);
  }, [document.id]);

  const handleClose = useCallback(() => {
    setSelectedRevision(null);
    setConflictBatchId(null);
    onClose();
  }, [onClose]);

  const revisionsQuery = useInkadeRevisions(visible ? document.id : undefined, {
    enabled: visible && isConnected,
  });

  const canFetchRemoteDiff =
    visible &&
    isConnected &&
    isOnline &&
    activeSelectedRevision !== null &&
    activeSelectedRevision.version !== document.version;

  const diffQuery = useInkadeRevisionDiff(
    canFetchRemoteDiff ? document.id : undefined,
    activeSelectedRevision?.version,
    document.version,
    { enabled: canFetchRemoteDiff },
  );

  const resolvedDiff = useMemo<RevisionDiffResult | null>(() => {
    if (!activeSelectedRevision || activeSelectedRevision.version === document.version) {
      return null;
    }
    if (diffQuery.data?.diff) return diffQuery.data.diff;
    return computeRevisionDiff(activeSelectedRevision.contentMarkdown, document.contentMarkdown, {
      context: 2,
    });
  }, [activeSelectedRevision, diffQuery.data?.diff, document.contentMarkdown, document.version]);

  const restoreMutation = useInkadeMutation<DocumentRecord, number>(
    {
      mutationFn: (client, version) => client.documents.restoreRevision(document.id, version),
      onSuccessInvalidate: ({ data: restored, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.document(restored.id), restored);
        return inkadeInvalidations.documentChanged(queryClient, {
          documentId: restored.id,
          kind: restored.kind,
        });
      },
    },
    {
      onSuccess: (restored) => {
        clearCrashDraft(restored.id);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: `${t("inspector.restoredToVersion", { version: restored.version })} · ${t("inspector.restoredSnapshotDesc")}`,
          tone: "success",
        });
        onRestored?.(restored);
        handleClose();
      },
      onError: () => showToast({ message: t("inspector.restoreRevisionFailed"), tone: "error" }),
    },
  );

  const markReadMutation = useInkadeMutation<DocumentRecord, void>(
    {
      mutationFn: (client) => client.documents.markAgentUpdateRead(document.id),
      onSuccessInvalidate: ({ data: updated, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        return inkadeInvalidations.documentChanged(queryClient, {
          documentId: updated.id,
          kind: updated.kind,
        });
      },
    },
    {
      onSuccess: () => {
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("document.markedAgentRead"), tone: "success" });
      },
      onError: () => showToast({ message: t("document.actionFailed"), tone: "error" }),
    },
  );

  const rollbackBatchMutation = useInkadeMutation<
    BatchRollbackResult,
    { readonly batchId: AuditBatchId; readonly force?: boolean | undefined }
  >(
    {
      mutationFn: (client, vars) =>
        client.auditLogs.rollbackBatch(vars.batchId, vars.force ? { force: true } : undefined),
      onSuccessInvalidate: ({ data, variables, queryClient }) => {
        if (data.conflicts.length > 0 && !variables.force) return [];
        for (const item of data.items) {
          if (item.document && item.document.id === document.id) {
            queryClient.setQueryData(inkadeQueryKeys.document(item.document.id), item.document);
          }
        }
        return [
          ...inkadeInvalidations.documentChanged(queryClient, {
            documentId: document.id,
            kind: document.kind,
          }),
          ...inkadeInvalidations.auditChanged(queryClient),
        ];
      },
    },
    {
      onSuccess: (result, vars) => {
        if (result.conflicts.length > 0 && !vars.force) {
          setConflictBatchId(vars.batchId);
          showToast({ message: t("inbox.undoBatchConflictDesc"), tone: "warning" });
          return;
        }
        setConflictBatchId(null);
        clearCrashDraft(document.id);
        const restored = result.items.find((item) => item.document?.id === document.id)?.document;
        if (restored) onRestored?.(restored);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: t("inbox.undoBatchSuccess", { count: result.rolledBackCount }),
          tone: "success",
        });
        handleClose();
      },
      onError: () => showToast({ message: t("inbox.undoBatchFailed"), tone: "error" }),
    },
  );

  const revisions = revisionsQuery.data ?? [];
  let content: React.ReactElement;
  if (revisionsQuery.isLoading && revisions.length === 0) {
    content = <MobileEmptyState compact variant="loading" title={t("mobile.common.loading")} />;
  } else if (revisionsQuery.isError && revisions.length === 0) {
    content = (
      <MobileEmptyState
        testID="doc-revisions-error"
        compact
        variant="error"
        title={t("inspector.loadFailed")}
        onAction={() => void revisionsQuery.refetch()}
      />
    );
  } else if (revisions.length === 0) {
    content = <MobileEmptyState compact title={t("inspector.noRevisionsTitle")} />;
  } else {
    content = (
      <View style={styles.edgeToEdge}>
        {revisions.map((rev, idx) => {
          const isSelected = activeSelectedRevision?.id === rev.id;
          const batchId = rev.batchId ?? null;
          const hasBatchConflict = Boolean(batchId && conflictBatchId === batchId);
          return (
            <RevisionHistoryItem
              key={rev.id}
              rev={rev}
              document={document}
              isSelected={isSelected}
              showDivider={idx < revisions.length - 1}
              diff={isSelected ? resolvedDiff : null}
              isRestoring={restoreMutation.isPending}
              hasBatchConflict={hasBatchConflict}
              isRollingBackBatch={rollbackBatchMutation.isPending}
              onToggleSelect={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setConflictBatchId(null);
                setSelectedRevision(isSelected ? null : rev);
              }}
              onRestore={() => restoreMutation.mutate(rev.version)}
              onRollbackBatch={
                batchId ? () => rollbackBatchMutation.mutate({ batchId }) : undefined
              }
              onForceRollbackBatch={
                batchId ? () => rollbackBatchMutation.mutate({ batchId, force: true }) : undefined
              }
            />
          );
        })}
      </View>
    );
  }

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={handleClose}
      title={t("inspector.activityFilterRevisions")}
      detent="tall"
      testID="doc-revisions-sheet"
    >
      {document.unreadAgentUpdate ? (
        <View style={styles.markReadRow}>
          <MobileChip
            testID="doc-revision-mark-read-btn"
            label={t("reader.markRead")}
            tone="accent"
            onPress={() => markReadMutation.mutate()}
          />
        </View>
      ) : null}
      {content}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  edgeToEdge: { marginHorizontal: -16 },
  markReadRow: { flexDirection: "row", justifyContent: "flex-end", paddingBottom: 8 },
  timestamp: { fontSize: 12.5, lineHeight: 17 },
  diffContainer: { paddingHorizontal: 16, paddingBottom: 12 },
});
