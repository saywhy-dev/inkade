import {
  canPerformHardDelete,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeleteDocumentMutation,
  useInfiniteInkadeDocuments,
  useInkadeWhoami,
  useLocalFirstTrashRestoreDocument,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { LockIcon } from "@solar-icons/react-native/linear/lock";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  ConfirmActionSheet,
  formatDocumentExcerptPreview,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
} from "../../components/native/index.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../../theme/tokens.ts";
import { buildDocumentMetaSignals, filterAndSortLibraryDocuments } from "./library-helpers.ts";

interface TrashDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly locale: string;
  readonly allowHardDelete: boolean;
  readonly onRestore: (doc: DocumentSummary) => void;
  readonly onRequestHardDelete: (doc: DocumentSummary) => void;
}

function TrashDocumentRow({
  doc,
  spaceById,
  kindLabels,
  locale,
  allowHardDelete,
  onRestore,
  onRequestHardDelete,
}: TrashDocumentRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const cleanedSubtitle = formatDocumentExcerptPreview(doc.excerpt, title);
  const signals = buildDocumentMetaSignals(doc, {
    spaceById,
    resolveColor: resolveSpaceColor,
    kindLabels,
    locale,
    timestampIso: doc.trashedAt ?? doc.updatedAt,
  });

  return (
    <View style={[styles.cardWrap, { paddingHorizontal: theme.spacing.screenX }]}>
      <MobileCard testID={`trash-row-${doc.id}`} surface="canvas" padding={14} style={styles.card}>
        <View style={styles.cardRow}>
          <View style={styles.cardMain}>
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
              style={[
                styles.title,
                {
                  color: theme.colors.foreground,
                  fontSize: theme.typography.rowTitle.fontSize,
                  lineHeight: theme.typography.rowTitle.lineHeight,
                },
              ]}
            >
              {title}
            </Text>
            {cleanedSubtitle ? (
              <Text
                numberOfLines={2}
                maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
                style={[
                  {
                    color: theme.colors.mutedForeground,
                    fontSize: theme.typography.bodySecondary.fontSize,
                    lineHeight: theme.typography.bodySecondary.lineHeight,
                  },
                ]}
              >
                {cleanedSubtitle}
              </Text>
            ) : null}
            <View style={styles.metaRow}>
              {signals.map((sig) => (
                <View key={sig.key} style={styles.metaItem}>
                  {sig.dotColor ? (
                    <View style={[styles.spaceDot, { backgroundColor: sig.dotColor }]} />
                  ) : null}
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                    style={{
                      color: theme.colors.mutedForeground,
                      fontSize: theme.typography.caption.fontSize,
                      lineHeight: theme.typography.caption.lineHeight,
                    }}
                  >
                    {sig.label}
                  </Text>
                </View>
              ))}
            </View>
          </View>
          <View style={styles.trailingActions}>
            <MobileButton
              testID={`trash-restore-${doc.id}`}
              variant="tonal"
              size="compact"
              label={t("mobile.library.restore")}
              accessibilityLabel={t("mobile.library.restore")}
              icon={<UndoLeftRoundIcon size={15} color={theme.colors.actionTint} />}
              onPress={() => onRestore(doc)}
            />
            {allowHardDelete ? (
              <MobileButton
                testID={`trash-hard-delete-${doc.id}`}
                variant="destructive"
                size="compact"
                iconOnly
                accessibilityLabel={t("trash.hardDelete")}
                icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
                onPress={() => onRequestHardDelete(doc)}
              />
            ) : null}
          </View>
        </View>
      </MobileCard>
    </View>
  );
}

function useTrashRestoreUndo(hapticsEnabled: boolean) {
  const { t } = useInkadeTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const trashRestore = useLocalFirstTrashRestoreDocument();

  const restoreDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await trashRestore.mutateAsync({ documentId: doc.id, action: "restore" });
        showToast(
          {
            message: t("trash.restoredToast"),
            tone: "success",
            haptic: "none",
            onUndo: () => {
              void trashRestore
                .mutateAsync({ documentId: doc.id, action: "trash" })
                .catch(() => {
                  void triggerOutcomeHaptic(hapticsEnabled, "error");
                });
            },
          },
          5000,
        );
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("trash.restoreFailed"), tone: "error" });
      }
    },
    [hapticsEnabled, showToast, t, trashRestore],
  );

  return { restoreDoc };
}

export interface LibraryTrashListProps {
  readonly spaceId: SpaceId | null;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly bottomPadding?: number | undefined;
}

export function LibraryTrashList({
  spaceId,
  spaceById,
  bottomPadding = 96,
}: LibraryTrashListProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const cachedSummary = useAppStore((s) =>
    s.connection.status === "connected" ? s.connection.whoami.effectiveSummary : null,
  );
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingHardDeleteDoc, setPendingHardDeleteDoc] = useState<DocumentSummary | null>(null);
  const [hardDeleting, setHardDeleting] = useState(false);
  const [hardDeleteError, setHardDeleteError] = useState<string | null>(null);

  const whoamiQuery = useInkadeWhoami({ enabled: isConnected && isOnline });
  const effectiveSummary = whoamiQuery.data?.effectiveSummary ?? cachedSummary;
  const allowHardDelete = canPerformHardDelete(effectiveSummary, {
    isReadOnly: !isOnline || !isConnected,
  });

  const trashQuery = useInfiniteInkadeDocuments(
    { trashedOnly: true, ...(spaceId ? { spaceId } : {}) },
    { enabled: isConnected },
  );
  const deleteDocMutation = useDeleteDocumentMutation();
  const { restoreDoc } = useTrashRestoreUndo(hapticsEnabled);

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );
  const docs = useMemo(
    () =>
      filterAndSortLibraryDocuments(trashQuery.documents, {
        spaceId,
        trashed: true,
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [spaceId, t, trashQuery.documents],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void trashQuery.refetch().finally(() => setRefreshing(false));
  }, [trashQuery]);

  const handleRestorePress = useCallback(
    (doc: DocumentSummary) => {
      void restoreDoc(doc);
    },
    [restoreDoc],
  );

  const handleConfirmHardDelete = useCallback(async () => {
    if (!pendingHardDeleteDoc || !allowHardDelete || hardDeleting) return;
    setHardDeleting(true);
    setHardDeleteError(null);
    try {
      await deleteDocMutation.mutateAsync({ documentId: pendingHardDeleteDoc.id, hard: true });
      await trashQuery.refetch().catch(() => undefined);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("trash.hardDeletedToast"), tone: "success", haptic: "none" });
      setHardDeleteError(null);
      setPendingHardDeleteDoc(null);
    } catch {
      const msg = t("trash.hardDeleteFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setHardDeleteError(msg);
      showToast({ message: msg, tone: "error" });
    } finally {
      setHardDeleting(false);
    }
  }, [allowHardDelete, deleteDocMutation, hapticsEnabled, hardDeleting, pendingHardDeleteDoc, showToast, t, trashQuery]);

  const renderTrashRow = useCallback(
    ({ item: doc }: { readonly item: DocumentSummary }) => (
      <TrashDocumentRow
        doc={doc}
        spaceById={spaceById}
        kindLabels={kindLabels}
        locale={i18n.language}
        allowHardDelete={allowHardDelete}
        onRestore={handleRestorePress}
        onRequestHardDelete={(target) => {
          if (allowHardDelete) {
            setHardDeleteError(null);
            setPendingHardDeleteDoc(target);
          }
        }}
      />
    ),
    [allowHardDelete, handleRestorePress, i18n.language, kindLabels, spaceById],
  );

  const trashListExtraData = useMemo(
    () => ({
      themeKey: buildThemeListExtraData(theme),
      allowHardDelete,
    }),
    [allowHardDelete, theme],
  );

  if (trashQuery.isPending && docs.length === 0) return <MobileEmptyState variant="loading" />;
  if (trashQuery.isError && docs.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void trashQuery.refetch()} />;
  }

  const pendingTitle = pendingHardDeleteDoc
    ? resolveDocumentDisplayTitle(pendingHardDeleteDoc, t("document.untitledPlaceholder"))
    : "";

  return (
    <View style={styles.root}>
      {!allowHardDelete && docs.length > 0 ? (
        <View style={styles.blockedBanner}>
          <MobileBadge
            testID="trash-hard-delete-blocked-badge"
            size="md"
            icon={<LockIcon size={13} color={theme.colors.mutedForeground} />}
            label={t("mobile.library.hardDeleteBlocked")}
          />
        </View>
      ) : null}
      <LegendList
        data={docs}
        extraData={trashListExtraData}
        keyExtractor={(item) => item.id}
        estimatedItemSize={86}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (trashQuery.hasNextPage && !trashQuery.isFetchingNextPage) {
            void trashQuery.fetchNextPage();
          }
        }}
        renderItem={renderTrashRow}
        contentContainerStyle={{ paddingBottom: bottomPadding }}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.trashEmpty")}
            description={t("trash.emptyDesc")}
            icon={<TrashBinMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />

      <ConfirmActionSheet
        visible={pendingHardDeleteDoc !== null}
        policyId="document.hard_delete"
        title={t("trash.hardDeleteConfirmTitle", { title: pendingTitle })}
        description={t("trash.hardDeleteConfirmDesc")}
        confirmLabel={t("trash.hardDelete")}
        loading={hardDeleting}
        errorMessage={hardDeleteError}
        testID="trash-hard-delete-confirm-sheet"
        confirmTestID="trash-hard-delete-confirm-btn"
        cancelTestID="trash-hard-delete-cancel-btn"
        onConfirm={handleConfirmHardDelete}
        onClose={() => {
          if (!hardDeleting) {
            setHardDeleteError(null);
            setPendingHardDeleteDoc(null);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  blockedBanner: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 8, alignItems: "flex-start" },
  cardWrap: { paddingBottom: 10 },
  card: {},
  cardRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  cardMain: { flex: 1, minWidth: 0, gap: 4 },
  title: { fontWeight: "600" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap", paddingTop: 2 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  trailingActions: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  spaceDot: { width: 7, height: 7, borderRadius: 3.5 },
});
