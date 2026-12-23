import {
  ACTOR_TYPES,
  buildInlineReviewModel,
  computeRevisionDiff,
  DOCUMENT_KINDS,
  ignoreExpectedError,
  reconstructMarkdownFromSuggestions,
  type ActorType,
  type AuditBatchId,
  type BatchRollbackResult,
  type DocumentRecord,
  type DocumentRevision,
  type RevisionDiffResult,
  type SuggestionDecision,
  type SuggestionHunk,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, isInkadeApiError } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeRevisionDiff,
  useInkadeRevisions,
} from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileButton,
  MobileChip,
  MobileEmptyState,
  MobileRow,
} from "../components/native/index.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { clearCrashDraft, resolveMobileCrashDraftOwnerKey } from "./crash-drafts.ts";
import { DocumentRevisionDiffView } from "./DocumentRevisionDiffView.tsx";

function isNetworkOfflineError(error: unknown, isOnline: boolean): boolean {
  if (!isOnline) return true;
  if (isInkadeApiError(error)) return false;
  if (!(error instanceof Error)) return false;
  if (error.name === "TypeError" || error.name === "AbortError") return true;
  return /network|fetch|offline|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout/i.test(error.message);
}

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
  if (actorType === ACTOR_TYPES.byKey.Agent) return "common.actorAgent";
  if (actorType === ACTOR_TYPES.byKey.System) return "common.actorSystem";
  return "common.actorHuman";
}

function RevisionHistoryItem({
  rev,
  document,
  isSelected,
  showDivider,
  diff,
  isRestoring,
  isApplyingHunks,
  canApplyHunks,
  hunks,
  hunkDecisions,
  hasBatchConflict,
  isRollingBackBatch,
  onToggleSelect,
  onToggleHunkDecision,
  onApplyHunks,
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
  readonly isApplyingHunks?: boolean | undefined;
  readonly canApplyHunks?: boolean | undefined;
  readonly hunks?: readonly SuggestionHunk[] | undefined;
  readonly hunkDecisions?: Readonly<Record<string, SuggestionDecision>> | undefined;
  readonly hasBatchConflict: boolean;
  readonly isRollingBackBatch: boolean;
  readonly onToggleSelect: () => void;
  readonly onToggleHunkDecision?: ((hunkId: string, next: SuggestionDecision) => void) | undefined;
  readonly onApplyHunks?: (() => void) | undefined;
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
    <View style={{ backgroundColor: theme.colors.canvas }}>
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
        <View
          style={[
            styles.diffContainer,
            { backgroundColor: theme.colors.canvas },
          ]}
        >
          <DocumentRevisionDiffView
            diff={diff}
            oldText={rev.contentMarkdown}
            newText={document.contentMarkdown}
            title={t("mobile.doc.revisionDiffTitle", { version: rev.version })}
            isOutline={document.kind === DOCUMENT_KINDS.byKey.Outline}
            isRestoring={isRestoring}
            isApplyingHunks={isApplyingHunks}
            canApplyHunks={canApplyHunks}
            hunks={hunks}
            hunkDecisions={hunkDecisions}
            batchId={rev.batchId ?? null}
            hasBatchConflict={hasBatchConflict}
            isRollingBackBatch={isRollingBackBatch}
            onToggleHunkDecision={onToggleHunkDecision}
            onApplyHunks={onApplyHunks}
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
  const { theme } = useMobileTheme();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const showToast = useAppStore((s) => s.showToast);
  const isConnected = connectionStatus === "connected";

  const [selectedRevision, setSelectedRevision] = useState<DocumentRevision | null>(null);
  const [conflictBatchId, setConflictBatchId] = useState<AuditBatchId | null>(null);
  const [hunkDecisions, setHunkDecisions] = useState<Record<string, SuggestionDecision>>({});
  const [pendingRemoteConflict, setPendingRemoteConflict] = useState<{
    readonly targetVersion: number;
    readonly remoteVersion: number;
    readonly latestRemoteDocument: DocumentRecord;
    readonly action: "restore" | "applyHunks";
  } | null>(null);
  const precheckInFlightRef = useRef(false);
  const activeContextRef = useRef({
    visible,
    docId: document.id,
    version: document.version,
  });
  useEffect(() => {
    activeContextRef.current = {
      visible,
      docId: document.id,
      version: document.version,
    };
  }, [document.id, document.version, visible]);
  const activeSelectedRevision =
    visible && selectedRevision?.documentId === document.id ? selectedRevision : null;

  useEffect(() => {
    if (!visible) {
      setSelectedRevision(null);
      setConflictBatchId(null);
      setHunkDecisions({});
      setPendingRemoteConflict(null);
    }
  }, [visible]);

  useEffect(() => {
    setSelectedRevision(null);
    setConflictBatchId(null);
    setHunkDecisions({});
    setPendingRemoteConflict(null);
  }, [document.id]);

  useEffect(() => {
    setHunkDecisions({});
    setPendingRemoteConflict(null);
  }, [document.version]);

  const handleClose = useCallback(() => {
    setSelectedRevision(null);
    setConflictBatchId(null);
    setHunkDecisions({});
    setPendingRemoteConflict(null);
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

  const inlineReviewModel = useMemo(() => {
    if (
      document.kind === DOCUMENT_KINDS.byKey.Outline ||
      !activeSelectedRevision ||
      activeSelectedRevision.version === document.version
    ) {
      return null;
    }
    return buildInlineReviewModel(activeSelectedRevision.contentMarkdown, document.contentMarkdown);
  }, [activeSelectedRevision, document.contentMarkdown, document.kind, document.version]);

  const applyHunksMutation = useInkadeMutation<
    DocumentRecord,
    {
      readonly contentMarkdown: string;
      readonly expectedVersion: number;
      readonly changeSummary: string;
    }
  >(
    {
      mutationFn: (client, vars) =>
        client.documents.update(document.id, {
          contentMarkdown: vars.contentMarkdown,
          expectedVersion: vars.expectedVersion,
          changeSummary: vars.changeSummary,
        }),
      onSuccessInvalidate: ({ data: updated, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        return inkadeInvalidations.documentChanged(queryClient, {
          documentId: updated.id,
          kind: updated.kind,
        });
      },
    },
    {
      onSuccess: (updated) => {
        clearCrashDraft(updated.id, resolveMobileCrashDraftOwnerKey());
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.revisionHunkAppliedToast"), tone: "success" });
        onRestored?.(updated);
        handleClose();
      },
      onError: (err) => {
        const isConflict =
          isInkadeApiError(err) &&
          err.code !== "PROTOCOL_MISMATCH_BLOCKED" &&
          (err.status === 409 || err.code === "VERSION_CONFLICT");
        showToast({
          message: isConflict
            ? t("mobile.doc.revisionHunkConflictToast")
            : t("mobile.doc.revisionHunkApplyFailedToast"),
          tone: isConflict ? "warning" : "error",
        });
      },
    },
  );

  const handleToggleHunkDecision = useCallback(
    (hunkId: string, next: SuggestionDecision): void => {
      setHunkDecisions((prev) => ({ ...prev, [hunkId]: next }));
    },
    [],
  );

  const checkRemoteVersionConflict = useCallback(
    async (
      targetVersion: number,
      action: "restore" | "applyHunks",
    ): Promise<"proceed" | "conflict" | "stale" | "error"> => {
      if (precheckInFlightRef.current) return "stale";
      if (!sdkCtx?.client || !isOnline || !isConnected) return "proceed";
      const startedDocId = document.id;
      const startedVersion = document.version;
      precheckInFlightRef.current = true;
      try {
        const latestRemote = await sdkCtx.client.documents.get(startedDocId);
        const current = activeContextRef.current;
        if (!current.visible || current.docId !== startedDocId || current.version !== startedVersion) {
          return "stale";
        }
        if (
          latestRemote &&
          typeof latestRemote.version === "number" &&
          Number.isFinite(latestRemote.version) &&
          latestRemote.version > startedVersion
        ) {
          setPendingRemoteConflict({
            targetVersion,
            remoteVersion: latestRemote.version,
            latestRemoteDocument: latestRemote,
            action,
          });
          showToast({
            message: t("mobile.doc.revisionRemoteConflictTitle", {
              version: latestRemote.version,
            }),
            tone: "warning",
          });
          return "conflict";
        }
      } catch (err) {
        const current = activeContextRef.current;
        if (!current.visible || current.docId !== startedDocId || current.version !== startedVersion) {
          return "stale";
        }
        if (isNetworkOfflineError(err, isOnline)) {
          // Proceed only when truly offline/unreachable; server-side expectedVersion guard still applies.
          ignoreExpectedError(err, "network_offline");
          return "proceed";
        }
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({
          message: formatErrorMessage(err, t, "inspector.restoreRevisionFailed"),
          tone: "error",
        });
        return "error";
      } finally {
        precheckInFlightRef.current = false;
      }
      return "proceed";
    },
    [document.id, document.version, hapticsEnabled, isConnected, isOnline, sdkCtx?.client, showToast, t],
  );

  const handleApplyHunks = useCallback((): void => {
    if (
      document.kind === DOCUMENT_KINDS.byKey.Outline ||
      !activeSelectedRevision ||
      !inlineReviewModel ||
      !isOnline ||
      !isConnected ||
      applyHunksMutation.isPending
    ) {
      return;
    }
    const revertedCount = inlineReviewModel.hunks.filter(
      (hunk) => hunkDecisions[hunk.id] === "rejected",
    ).length;
    if (revertedCount === 0) return;
    const resolvedMarkdown = reconstructMarkdownFromSuggestions(
      inlineReviewModel.segments,
      hunkDecisions,
      "new",
    );
    const submit = (): void => {
      applyHunksMutation.mutate({
        contentMarkdown: resolvedMarkdown,
        expectedVersion: document.version,
        changeSummary: t("mobile.doc.revisionHunkApplySummary", {
          version: activeSelectedRevision.version,
          count: revertedCount,
        }),
      });
    };
    void checkRemoteVersionConflict(activeSelectedRevision.version, "applyHunks")
      .then((outcome) => {
        if (outcome === "proceed") {
          submit();
          return;
        }
        if (outcome === "stale") {
          showToast({ message: t("mobile.doc.revisionCheckStaleToast"), tone: "warning" });
        }
      })
      .catch((err: unknown) => {
        if (isNetworkOfflineError(err, isOnline)) {
          ignoreExpectedError(err, "network_offline");
          return;
        }
        showToast({
          message: formatErrorMessage(err, t, "mobile.doc.revisionHunkApplyFailedToast"),
          tone: "error",
        });
      });
  }, [
    activeSelectedRevision,
    applyHunksMutation,
    checkRemoteVersionConflict,
    document.kind,
    document.version,
    hunkDecisions,
    inlineReviewModel,
    isConnected,
    isOnline,
    showToast,
    t,
  ]);

  const restoreMutation = useInkadeMutation<
    DocumentRecord,
    { readonly version: number; readonly expectedVersion: number }
  >(
    {
      mutationFn: (client, vars) =>
        client.documents.restoreRevision(document.id, vars.version, {
          expectedVersion: vars.expectedVersion,
        }),
      onSuccessInvalidate: ({ data: restored, queryClient: qc }) => {
        qc.setQueryData(inkadeQueryKeys.document(restored.id), restored);
        return inkadeInvalidations.documentChanged(qc, {
          documentId: restored.id,
          kind: restored.kind,
        });
      },
    },
    {
      onSuccess: (restored) => {
        clearCrashDraft(restored.id, resolveMobileCrashDraftOwnerKey());
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: `${t("inspector.restoredToVersion", { version: restored.version })} · ${t("inspector.restoredSnapshotDesc")}`,
          tone: "success",
        });
        onRestored?.(restored);
        handleClose();
      },
      onError: (err) => {
        const isConflict =
          isInkadeApiError(err) &&
          err.code !== "PROTOCOL_MISMATCH_BLOCKED" &&
          (err.status === 409 || err.code === "VERSION_CONFLICT");
        showToast({
          message: isConflict
            ? t("mobile.doc.revisionHunkConflictToast")
            : t("inspector.restoreRevisionFailed"),
          tone: isConflict ? "warning" : "error",
        });
      },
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
        clearCrashDraft(document.id, resolveMobileCrashDraftOwnerKey());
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
      <View style={styles.rowsGroup}>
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
              isApplyingHunks={applyHunksMutation.isPending}
              canApplyHunks={isOnline && isConnected}
              hunks={isSelected ? inlineReviewModel?.hunks : undefined}
              hunkDecisions={isSelected ? hunkDecisions : undefined}
              hasBatchConflict={hasBatchConflict}
              isRollingBackBatch={rollbackBatchMutation.isPending}
              onToggleSelect={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setConflictBatchId(null);
                setPendingRemoteConflict(null);
                setHunkDecisions({});
                setSelectedRevision(isSelected ? null : rev);
              }}
              onToggleHunkDecision={handleToggleHunkDecision}
              onApplyHunks={handleApplyHunks}
              onRestore={() => {
                void checkRemoteVersionConflict(rev.version, "restore")
                  .then((outcome) => {
                    if (outcome === "proceed") {
                      restoreMutation.mutate({
                        version: rev.version,
                        expectedVersion: document.version,
                      });
                      return;
                    }
                    if (outcome === "stale") {
                      showToast({
                        message: t("mobile.doc.revisionCheckStaleToast"),
                        tone: "warning",
                      });
                    }
                  })
                  .catch((err: unknown) => {
                    if (isNetworkOfflineError(err, isOnline)) {
                      ignoreExpectedError(err, "network_offline");
                      return;
                    }
                    showToast({
                      message: formatErrorMessage(err, t, "inspector.restoreRevisionFailed"),
                      tone: "error",
                    });
                  });
              }}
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
      {pendingRemoteConflict ? (
        <View
          testID="doc-revision-remote-conflict-banner"
          style={[
            styles.remoteConflictBanner,
            {
              backgroundColor: theme.colors.warningSubtle,
              borderColor: theme.colors.warning,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text style={[styles.remoteConflictTitle, { color: theme.colors.foreground }]}>
            {t("mobile.doc.revisionRemoteConflictTitle", {
              version: pendingRemoteConflict.remoteVersion,
            })}
          </Text>
          <Text style={[styles.remoteConflictDesc, { color: theme.colors.mutedForeground }]}>
            {t("mobile.doc.revisionRemoteConflictDesc")}
          </Text>
          <View style={styles.remoteConflictActions}>
            <MobileButton
              testID="doc-revision-remote-conflict-cancel-btn"
              variant="secondary"
              size="sm"
              label={t("mobile.common.cancel")}
              onPress={() => setPendingRemoteConflict(null)}
            />
            <MobileButton
              testID="doc-revision-remote-conflict-confirm-btn"
              variant={pendingRemoteConflict.action === "restore" ? "destructive" : "primary"}
              size="sm"
              label={
                pendingRemoteConflict.action === "restore"
                  ? t("mobile.doc.revisionRemoteConflictConfirm")
                  : t("common.refresh")
              }
              onPress={() => {
                const pending = pendingRemoteConflict;
                setPendingRemoteConflict(null);
                if (pending.action === "restore") {
                  restoreMutation.mutate({
                    version: pending.targetVersion,
                    expectedVersion: pending.remoteVersion,
                  });
                } else {
                  // Never blindly submit stale hunk reconstructions with the newer remote
                  // version; refresh to the latest remote document so the user re-reviews diff.
                  queryClient.setQueryData(
                    inkadeQueryKeys.document(pending.latestRemoteDocument.id),
                    pending.latestRemoteDocument,
                  );
                  void inkadeInvalidations.documentChanged(queryClient, {
                    documentId: pending.latestRemoteDocument.id,
                    kind: pending.latestRemoteDocument.kind,
                  });
                  setHunkDecisions({});
                  onRestored?.(pending.latestRemoteDocument);
                }
              }}
            />
          </View>
        </View>
      ) : null}
      {content}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  rowsGroup: { gap: 2 },
  markReadRow: { flexDirection: "row", justifyContent: "flex-end", paddingBottom: 8 },
  timestamp: { fontSize: 12.5, lineHeight: 17 },
  diffContainer: { paddingHorizontal: 12, paddingBottom: 12 },
  remoteConflictBanner: {
    marginBottom: 10,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  remoteConflictTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  remoteConflictDesc: { fontSize: 12.5, lineHeight: 17 },
  remoteConflictActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 },
});
