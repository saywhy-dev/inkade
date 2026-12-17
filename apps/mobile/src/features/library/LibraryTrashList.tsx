import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useDeleteDocumentMutation,
  useInfiniteInkadeDocuments,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { LegendList } from "@legendapp/list/react-native";
import { LockIcon } from "@solar-icons/react-native/linear/lock";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import {
  ConfirmActionSheet,
  formatDocumentExcerptPreview,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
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

function updateInfiniteTrashCache(
  queryClient: ReturnType<typeof useQueryClient>,
  doc: DocumentSummary,
  action: "remove" | "prepend",
): void {
  const queries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() });
  for (const query of queries) {
    const key = query.queryKey;
    if (key[3] !== "infinite") continue;
    const filter = key[2] as { readonly trashedOnly?: boolean; readonly spaceId?: SpaceId } | undefined;
    if (!filter?.trashedOnly) continue;
    if (filter.spaceId && filter.spaceId !== doc.spaceId) continue;
    queryClient.setQueryData<InfiniteData<PaginatedDocumentListResponse>>(key, (prev) => {
      if (!prev || prev.pages.length === 0) return prev;
      if (action === "remove") {
        let removed = false;
        const pages = prev.pages.map((page) => {
          const nextDocs = page.documents.filter((item) => item.id !== doc.id);
          if (nextDocs.length !== page.documents.length) removed = true;
          return {
            ...page,
            documents: nextDocs,
            total: Math.max(0, page.total - (page.documents.length - nextDocs.length)),
          };
        });
        return removed ? { ...prev, pages } : prev;
      }
      const alreadyPresent = prev.pages.some((p) => p.documents.some((item) => item.id === doc.id));
      if (alreadyPresent) return prev;
      const restoredEntry: DocumentSummary = {
        ...doc,
        trashedAt: doc.trashedAt ?? new Date().toISOString(),
      };
      const [firstPage, ...restPages] = prev.pages;
      if (!firstPage) return prev;
      return {
        ...prev,
        pages: [
          {
            ...firstPage,
            documents: [restoredEntry, ...firstPage.documents],
            total: firstPage.total + 1,
          },
          ...restPages,
        ],
      };
    });
  }
}

function useTrashRestoreUndo(options: {
  readonly hapticsEnabled: boolean;
  readonly isOnline: boolean;
  readonly refetchTrash: () => Promise<unknown>;
}) {
  const { hapticsEnabled, isOnline, refetchTrash } = options;
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const showToast = useAppStore((s) => s.showToast);
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const [optimisticRestoredIds, setOptimisticRestoredIds] = useState<ReadonlySet<DocumentId>>(
    () => new Set(),
  );
  const [optimisticTrashedDocs, setOptimisticTrashedDocs] = useState<
    ReadonlyMap<DocumentId, DocumentSummary>
  >(() => new Map());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearOptimisticState = useCallback(() => {
    if (!mountedRef.current) return;
    setOptimisticRestoredIds(new Set());
    setOptimisticTrashedDocs(new Map());
  }, []);

  const syncAndRefetchTrash = useCallback(async () => {
    if (isOnline && syncCtx?.engine) {
      await syncCtx.engine.syncNow().catch(() => undefined);
    }
    await refetchTrash().catch(() => undefined);
  }, [isOnline, refetchTrash, syncCtx?.engine]);

  const restoreDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await trashRestore.mutateAsync({ documentId: doc.id, action: "restore" });
        updateInfiniteTrashCache(queryClient, doc, "remove");
        if (mountedRef.current) {
          setOptimisticRestoredIds((prev) => {
            const next = new Set(prev);
            next.add(doc.id);
            return next;
          });
          setOptimisticTrashedDocs((prev) => {
            if (!prev.has(doc.id)) return prev;
            const next = new Map(prev);
            next.delete(doc.id);
            return next;
          });
        }
        void syncAndRefetchTrash();
        showToast(
          {
            message: t("trash.restoredToast"),
            tone: "success",
            haptic: "none",
            onUndo: () => {
              const trashedDoc: DocumentSummary = {
                ...doc,
                trashedAt: doc.trashedAt ?? new Date().toISOString(),
              };
              updateInfiniteTrashCache(queryClient, trashedDoc, "prepend");
              if (mountedRef.current) {
                setOptimisticRestoredIds((prev) => {
                  if (!prev.has(doc.id)) return prev;
                  const next = new Set(prev);
                  next.delete(doc.id);
                  return next;
                });
                setOptimisticTrashedDocs((prev) => {
                  const next = new Map(prev);
                  next.set(doc.id, trashedDoc);
                  return next;
                });
              }
              void trashRestore
                .mutateAsync({ documentId: doc.id, action: "trash" })
                .then(() => syncAndRefetchTrash())
                .catch((err) => {
                  if (mountedRef.current) {
                    setOptimisticTrashedDocs((prev) => {
                      const next = new Map(prev);
                      next.delete(doc.id);
                      return next;
                    });
                  }
                  void triggerOutcomeHaptic(hapticsEnabled, "error");
                  showToast({ message: formatErrorMessage(err, t), tone: "error" });
                });
            },
          },
          5000,
        );
      } catch (err) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        const formatted = formatErrorMessage(err, t);
        showToast({
          message: formatted === t("common.unknownError") ? t("trash.restoreFailed") : formatted,
          tone: "error",
        });
      }
    },
    [hapticsEnabled, queryClient, showToast, syncAndRefetchTrash, t, trashRestore],
  );

  return { restoreDoc, optimisticRestoredIds, optimisticTrashedDocs, clearOptimisticState };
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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingHardDeleteDoc, setPendingHardDeleteDoc] = useState<DocumentSummary | null>(null);
  const [hardDeleting, setHardDeleting] = useState(false);
  const [hardDeleteError, setHardDeleteError] = useState<string | null>(null);

  const writeAccess = useMobileWriteAccess({ entityType: "document" });
  const allowHardDelete = writeAccess.canHardDelete;

  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const trashQuery = useInfiniteInkadeDocuments(
    { trashedOnly: true, ...(spaceId ? { spaceId } : {}) },
    { enabled: isConnected },
  );
  const deleteDocMutation = useDeleteDocumentMutation();
  const { restoreDoc, optimisticRestoredIds, optimisticTrashedDocs, clearOptimisticState } =
    useTrashRestoreUndo({
      hapticsEnabled,
      isOnline,
      refetchTrash: trashQuery.refetch,
    });

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );
  const mergedTrashCandidates = useMemo(() => {
    const byId = new Map<DocumentId, DocumentSummary>();
    for (const doc of trashQuery.documents) {
      if (!optimisticRestoredIds.has(doc.id)) {
        byId.set(doc.id, doc);
      }
    }
    for (const [docId, doc] of optimisticTrashedDocs) {
      if (!optimisticRestoredIds.has(docId) && !byId.has(docId)) {
        byId.set(docId, doc);
      }
    }
    return [...byId.values()];
  }, [optimisticRestoredIds, optimisticTrashedDocs, trashQuery.documents]);

  const docs = useMemo(
    () =>
      filterAndSortLibraryDocuments(mergedTrashCandidates, {
        spaceId,
        trashed: true,
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [mergedTrashCandidates, spaceId, t],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    clearOptimisticState();
    void trashQuery.refetch().finally(() => setRefreshing(false));
  }, [clearOptimisticState, trashQuery]);

  const handleRestorePress = useCallback(
    (doc: DocumentSummary) => {
      void restoreDoc(doc);
    },
    [restoreDoc],
  );

  const handleConfirmHardDelete = useCallback(async () => {
    if (!pendingHardDeleteDoc || !allowHardDelete || hardDeleting) return;
    const targetDoc = pendingHardDeleteDoc;
    setHardDeleting(true);
    setHardDeleteError(null);
    try {
      await deleteDocMutation.mutateAsync({ documentId: targetDoc.id, hard: true });
      updateInfiniteTrashCache(queryClient, targetDoc, "remove");
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.document(targetDoc.id) });
      if (syncCtx?.replicaStore) {
        await syncCtx.replicaStore.deleteByRoot("document", targetDoc.id).catch(() => undefined);
      }
      await getActiveMobileSyncStores()
        .then(async (stores) => {
          if (stores.replicaStore !== syncCtx?.replicaStore) {
            await stores.replicaStore.deleteByRoot("document", targetDoc.id).catch(() => undefined);
          }
          await stores.searchIndex.removeDocuments([targetDoc.id]).catch(() => undefined);
        })
        .catch(() => undefined);
      await trashQuery.refetch().catch(() => undefined);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("trash.hardDeletedToast"), tone: "success", haptic: "none" });
      setHardDeleteError(null);
      setPendingHardDeleteDoc(null);
    } catch (err) {
      const formatted = formatErrorMessage(err, t);
      const msg = formatted === t("common.unknownError") ? t("trash.hardDeleteFailed") : formatted;
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setHardDeleteError(msg);
      showToast({ message: msg, tone: "error" });
    } finally {
      setHardDeleting(false);
    }
  }, [
    allowHardDelete,
    deleteDocMutation,
    hapticsEnabled,
    hardDeleting,
    pendingHardDeleteDoc,
    queryClient,
    showToast,
    syncCtx?.replicaStore,
    t,
    trashQuery,
  ]);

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
