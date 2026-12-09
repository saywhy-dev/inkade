import {
  computeRevisionDiff,
  type ActorType,
  type DocumentRecord,
  type DocumentRevision,
  type RevisionDiffResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeRevisionDiff,
  useInkadeRevisions,
} from "@inkade/sdk/react";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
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
  diffLoading,
  isRestoring,
  onToggleSelect,
  onRestore,
}: {
  readonly rev: DocumentRevision;
  readonly document: DocumentRecord;
  readonly isSelected: boolean;
  readonly showDivider: boolean;
  readonly diff: RevisionDiffResult | null;
  readonly diffLoading: boolean;
  readonly isRestoring: boolean;
  readonly onToggleSelect: () => void;
  readonly onRestore: () => void;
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
            isOutline={document.kind === "outline"}
            isLoading={diffLoading}
            isRestoring={isRestoring}
            onRestore={onRestore}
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
  const revisionsQuery = useInkadeRevisions(visible ? document.id : undefined, {
    enabled: visible && isConnected,
  });

  const canFetchRemoteDiff =
    visible &&
    isConnected &&
    isOnline &&
    selectedRevision !== null &&
    selectedRevision.version !== document.version;

  const diffQuery = useInkadeRevisionDiff(
    canFetchRemoteDiff ? document.id : undefined,
    selectedRevision?.version,
    document.version,
    { enabled: canFetchRemoteDiff },
  );

  const resolvedDiff = useMemo<RevisionDiffResult | null>(() => {
    if (!selectedRevision || selectedRevision.version === document.version) return null;
    if (diffQuery.data?.diff) return diffQuery.data.diff;
    return computeRevisionDiff(selectedRevision.contentMarkdown, document.contentMarkdown, {
      context: 2,
    });
  }, [diffQuery.data?.diff, document.contentMarkdown, document.version, selectedRevision]);

  const restoreMutation = useInkadeMutation<DocumentRecord, number>(
    {
      mutationFn: (client, version) => client.documents.restoreRevision(document.id, version),
      onSuccessInvalidate: ({ data: restored, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, {
          documentId: restored.id,
          kind: restored.kind,
        }),
    },
    {
      onSuccess: (restored) => {
        clearCrashDraft(restored.id);
        setSelectedRevision(null);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: `${t("inspector.restoredToVersion", { version: restored.version })} · ${t("inspector.restoredSnapshotDesc")}`,
          tone: "success",
        });
        onRestored?.(restored);
        onClose();
      },
      onError: () => showToast({ message: t("inspector.restoreRevisionFailed"), tone: "error" }),
    },
  );

  const revisions = revisionsQuery.data ?? [];
  let content: React.ReactElement;
  if (revisionsQuery.isLoading && revisions.length === 0) {
    content = <MobileEmptyState compact variant="loading" title={t("mobile.common.loading")} />;
  } else if (revisions.length === 0) {
    content = <MobileEmptyState compact title={t("inspector.noRevisionsTitle")} />;
  } else {
    content = (
      <View style={styles.edgeToEdge}>
        {revisions.map((rev, idx) => {
          const isSelected = selectedRevision?.id === rev.id;
          return (
            <RevisionHistoryItem
              key={rev.id}
              rev={rev}
              document={document}
              isSelected={isSelected}
              showDivider={idx < revisions.length - 1}
              diff={isSelected ? resolvedDiff : null}
              diffLoading={diffQuery.isLoading}
              isRestoring={restoreMutation.isPending}
              onToggleSelect={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setSelectedRevision(isSelected ? null : rev);
              }}
              onRestore={() => restoreMutation.mutate(rev.version)}
            />
          );
        })}
      </View>
    );
  }

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t("inspector.activityFilterRevisions")}
      detent="tall"
      testID="doc-revisions-sheet"
    >
      {content}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  edgeToEdge: { marginHorizontal: -16 },
  timestamp: { fontSize: 12.5, lineHeight: 17 },
  diffContainer: { paddingHorizontal: 16, paddingBottom: 12 },
});
