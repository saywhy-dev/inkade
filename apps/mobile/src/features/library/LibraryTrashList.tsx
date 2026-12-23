import {
  resolveDocumentDisplayTitle,
  trashGenerationSchema,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  readPendingDocumentLifecycleIds,
  updateInfiniteTrashedDocumentsCache,
  useDeleteDocumentMutation,
  useInfiniteInkadeDocuments,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
  usePendingDocumentLifecycle,
  useSyncEngineState,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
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
  MobileBottomSheet,
  MobileButton,
  MobileCard,
  MobileEmptyState,
  useSerialSheetTransition,
  useTabDockBottomPadding,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { readLocalVaultDocuments, useLocalVaultReplicaValue } from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../../theme/tokens.ts";
import { buildDocumentMetaSignals, filterAndSortLibraryDocuments } from "./library-helpers.ts";

interface MobileTrashDeleteTarget {
  readonly doc: DocumentSummary;
  readonly trashGeneration: string;
  readonly title: string;
}

function toMobileTrashDeleteTarget(
  doc: DocumentSummary,
  untitledFallback: string,
): MobileTrashDeleteTarget | null {
  if (!doc.trashedAt) return null;
  const parsedGeneration = trashGenerationSchema.safeParse(doc.trashGeneration);
  if (!parsedGeneration.success) return null;
  return {
    doc,
    trashGeneration: parsedGeneration.data,
    title: resolveDocumentDisplayTitle(doc, untitledFallback),
  };
}

async function runHardDeleteLocalCleanup(params: {
  readonly documentId: DocumentId;
  readonly replicaStore: {
    deleteByRoot(entityType: "document", id: DocumentId): Promise<unknown>;
  } | null | undefined;
  readonly refetchTrash: () => Promise<unknown>;
}): Promise<unknown> {
  const errors: unknown[] = [];
  if (params.replicaStore) {
    try {
      await params.replicaStore.deleteByRoot("document", params.documentId);
    } catch (err) {
      errors.push(err);
    }
  }
  try {
    const stores = await getActiveMobileSyncStores();
    if (stores.replicaStore !== params.replicaStore) {
      try {
        await stores.replicaStore.deleteByRoot("document", params.documentId);
      } catch (err) {
        errors.push(err);
      }
    }
    try {
      await stores.searchIndex.removeDocuments([params.documentId]);
    } catch (err) {
      errors.push(err);
    }
  } catch (err) {
    errors.push(err);
  }
  try {
    await params.refetchTrash();
  } catch (err) {
    errors.push(err);
  }
  return errors.length > 0 ? errors[0] : null;
}

interface TrashDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly locale: string;
  readonly allowHardDelete: boolean;
  readonly onPreview: (doc: DocumentSummary) => void;
  readonly onRestore: (doc: DocumentSummary) => void;
  readonly onRequestHardDelete: (doc: DocumentSummary) => void;
}

function TrashDocumentRow({
  doc,
  spaceById,
  kindLabels,
  locale,
  allowHardDelete,
  onPreview,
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
      <MobileCard
        testID={`trash-row-${doc.id}`}
        surface="canvas"
        padding={14}
        style={styles.card}
        onPress={() => onPreview(doc)}
      >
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

function useTrashRestoreUndo(options: {
  readonly hapticsEnabled: boolean;
  readonly isOnline: boolean;
  readonly isLocalOnly: boolean;
  readonly localVaultSession: ReturnType<typeof useOptionalLocalVaultSession>;
  readonly refetchTrash: () => Promise<unknown>;
}) {
  const { hapticsEnabled, isOnline, isLocalOnly, localVaultSession, refetchTrash } = options;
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
    const errors: unknown[] = [];
    if (isOnline && syncCtx?.engine) {
      try {
        await syncCtx.engine.syncNow();
      } catch (err) {
        errors.push(err);
      }
    }
    try {
      await refetchTrash();
    } catch (err) {
      errors.push(err);
    }
    if (errors.length > 0 && mountedRef.current) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({
        message: formatErrorMessage(errors[0], t, "trash.restoreFailed"),
        tone: "error",
        haptic: "none",
      });
    }
  }, [hapticsEnabled, isOnline, refetchTrash, showToast, syncCtx?.engine, t]);

  const restoreDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        if (isLocalOnly && localVaultSession) {
          await localVaultSession.writer.restoreDocument(doc.id);
        } else {
          await trashRestore.mutateAsync({ documentId: doc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore });
        }
        updateInfiniteTrashedDocumentsCache(queryClient, doc, "remove");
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
              updateInfiniteTrashedDocumentsCache(queryClient, trashedDoc, "prepend");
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
              const undoPromise =
                isLocalOnly && localVaultSession
                  ? localVaultSession.writer.trashDocument(doc.id, trashedDoc.trashedAt ?? undefined)
                  : trashRestore.mutateAsync({ documentId: doc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
              void undoPromise
                .then(() => syncAndRefetchTrash())
                .catch((err) => {
                  updateInfiniteTrashedDocumentsCache(queryClient, trashedDoc, "remove");
                  if (mountedRef.current) {
                    setOptimisticTrashedDocs((prev) => {
                      const next = new Map(prev);
                      next.delete(doc.id);
                      return next;
                    });
                    setOptimisticRestoredIds((prev) => {
                      const next = new Set(prev);
                      next.add(doc.id);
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
        showToast({
          message: formatErrorMessage(err, t, "trash.restoreFailed"),
          tone: "error",
        });
      }
    },
    [hapticsEnabled, isLocalOnly, localVaultSession, queryClient, showToast, syncAndRefetchTrash, t, trashRestore],
  );

  return { restoreDoc, optimisticRestoredIds, optimisticTrashedDocs, clearOptimisticState };
}

export interface LibraryTrashListProps {
  readonly spaceId: SpaceId | null;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly bottomPadding?: number | undefined;
}

function TrashStatusBanners({
  isLocalOnly,
  isOnline,
  hasAnyHardDeletableDoc,
  docCount,
}: {
  readonly isLocalOnly: boolean;
  readonly isOnline: boolean;
  readonly hasAnyHardDeletableDoc: boolean;
  readonly docCount: number;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (docCount === 0) return null;
  if (isLocalOnly) {
    return (
      <View style={styles.blockedBanner}>
        <MobileBadge
          testID="trash-local-only-hint"
          size="md"
          icon={<LockIcon size={13} color={theme.colors.mutedForeground} />}
          label={t("mobile.library.trashLocalOnlyHint")}
        />
      </View>
    );
  }
  return (
    <>
      {!isOnline ? (
        <View style={styles.blockedBanner}>
          <MobileBadge
            testID="trash-offline-hard-delete-hint"
            size="md"
            icon={<LockIcon size={13} color={theme.colors.warning} />}
            label={t("mobile.library.trashOfflineHardDeleteHint")}
          />
        </View>
      ) : null}
      {!hasAnyHardDeletableDoc ? (
        <View style={styles.blockedBanner}>
          <MobileBadge
            testID="trash-hard-delete-blocked-badge"
            size="md"
            icon={<LockIcon size={13} color={theme.colors.mutedForeground} />}
            label={t("mobile.library.hardDeleteBlocked")}
          />
        </View>
      ) : null}
    </>
  );
}

export function LibraryTrashList({
  spaceId,
  spaceById,
  bottomPadding,
}: LibraryTrashListProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const resolvedBottomPadding = useTabDockBottomPadding(bottomPadding);
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [refreshing, setRefreshing] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<DocumentSummary | null>(null);
  const [pendingHardDeleteTarget, setPendingHardDeleteTarget] =
    useState<MobileTrashDeleteTarget | null>(null);
  const [hardDeleting, setHardDeleting] = useState(false);
  const [hardDeleteError, setHardDeleteError] = useState<string | null>(null);
  let desiredTrashSheet: "preview" | "confirm" | null = null;
  if (pendingHardDeleteTarget !== null) {
    desiredTrashSheet = "confirm";
  } else if (previewDoc !== null) {
    desiredTrashSheet = "preview";
  }
  const activeTrashSheet = useSerialSheetTransition(desiredTrashSheet);

  const writeAccess = useMobileWriteAccess({ spaceId, entityType: "document" });

  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const pendingLifecycle = usePendingDocumentLifecycle();
  const hasEngineWithoutOutbox = Boolean(syncCtx?.engine && !syncCtx.outboxStore);
  let engineOnline = true;
  if (syncCtx?.engine) {
    engineOnline = syncState ? syncState.online : syncCtx.engine.getState().online;
  }
  const hardDeleteReady =
    !isLocalOnly &&
    pendingLifecycle.isLoaded &&
    pendingLifecycle.error === null &&
    !hasEngineWithoutOutbox &&
    isOnline &&
    engineOnline;
  const trashQuery = useInfiniteInkadeDocuments(
    { trashedOnly: true, ...(spaceId ? { spaceId } : {}) },
    { enabled: remoteEnabled },
  );
  const localTrashReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultDocuments(replica, { trashedOnly: true, ...(spaceId ? { spaceId } : {}) }),
    [spaceId],
  );
  const localTrash = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localTrashReader,
    [],
    `trash:${spaceId ? spaceId : "all"}`,
  );
  const deleteDocMutation = useDeleteDocumentMutation();
  const { restoreDoc, optimisticRestoredIds, optimisticTrashedDocs, clearOptimisticState } =
    useTrashRestoreUndo({
      hapticsEnabled,
      isOnline,
      isLocalOnly,
      localVaultSession,
      refetchTrash: isLocalOnly ? localTrash.refetch : trashQuery.refetch,
    });

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );
  const trashSourceDocs = isLocalOnly ? localTrash.data : trashQuery.documents;
  const mergedTrashCandidates = useMemo(() => {
    const byId = new Map<DocumentId, DocumentSummary>();
    for (const doc of trashSourceDocs) {
      if (!optimisticRestoredIds.has(doc.id) && !pendingLifecycle.pendingRestoreIds.has(doc.id)) {
        byId.set(doc.id, doc);
      }
    }
    for (const [docId, doc] of optimisticTrashedDocs) {
      if (
        !optimisticRestoredIds.has(docId) &&
        !pendingLifecycle.pendingRestoreIds.has(docId) &&
        !byId.has(docId)
      ) {
        byId.set(docId, doc);
      }
    }
    return [...byId.values()];
  }, [optimisticRestoredIds, optimisticTrashedDocs, pendingLifecycle.pendingRestoreIds, trashSourceDocs]);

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
    const task = isLocalOnly ? localTrash.refetch() : trashQuery.refetch();
    void task.finally(() => setRefreshing(false));
  }, [clearOptimisticState, isLocalOnly, localTrash, trashQuery]);

  const handleRestorePress = useCallback(
    (doc: DocumentSummary) => {
      void restoreDoc(doc);
    },
    [restoreDoc],
  );

  const handleConfirmHardDelete = useCallback(async () => {
    if (!pendingHardDeleteTarget || hardDeleting) return;
    const target = pendingHardDeleteTarget;
    if (!writeAccess.canHardDeleteInSpace(target.doc.spaceId)) return;
    if (!isOnline || (syncCtx?.engine && !syncCtx.engine.getState().online)) {
      const msg = t("trash.offlineUnavailable");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setHardDeleteError(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    if (syncCtx?.engine && !syncCtx.outboxStore) {
      const msg = t("trash.hardDeleteFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setHardDeleteError(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    setHardDeleting(true);
    setHardDeleteError(null);
    try {
      if (syncCtx?.outboxStore) {
        const latest = await readPendingDocumentLifecycleIds(syncCtx.outboxStore);
        if (latest.pendingRestoreIds.has(target.doc.id)) {
          throw new Error(t("trash.hardDeleteFailed"));
        }
      }
      await deleteDocMutation.mutateAsync({
        documentId: target.doc.id,
        hard: true,
        expectedTrashGeneration: target.trashGeneration,
      });
      updateInfiniteTrashedDocumentsCache(queryClient, target.doc, "remove");
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.document(target.doc.id) });
      const cleanupError = await runHardDeleteLocalCleanup({
        documentId: target.doc.id,
        replicaStore: syncCtx?.replicaStore,
        refetchTrash: trashQuery.refetch,
      });
      if (cleanupError !== null) {
        const msg = formatErrorMessage(cleanupError, t, "trash.hardDeleteFailed");
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setHardDeleteError(msg);
        showToast({ message: msg, tone: "error", haptic: "none" });
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("trash.hardDeletedToast"), tone: "success", haptic: "none" });
      setHardDeleteError(null);
      setPendingHardDeleteTarget(null);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "trash.hardDeleteFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setHardDeleteError(msg);
      showToast({ message: msg, tone: "error" });
    } finally {
      setHardDeleting(false);
    }
  }, [
    deleteDocMutation,
    hapticsEnabled,
    hardDeleting,
    isOnline,
    pendingHardDeleteTarget,
    queryClient,
    showToast,
    syncCtx?.engine,
    syncCtx?.outboxStore,
    syncCtx?.replicaStore,
    t,
    trashQuery,
    writeAccess,
  ]);

  const renderTrashRow = useCallback(
    ({ item: doc }: { readonly item: DocumentSummary }) => {
      const deleteTarget = toMobileTrashDeleteTarget(doc, t("document.untitledPlaceholder"));
      const rowCanHardDelete =
        writeAccess.canHardDeleteInSpace(doc.spaceId) &&
        hardDeleteReady &&
        deleteTarget !== null &&
        !pendingLifecycle.pendingRestoreIds.has(doc.id);
      return (
        <TrashDocumentRow
          doc={doc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale={i18n.language}
          allowHardDelete={rowCanHardDelete}
          onPreview={(target) => setPreviewDoc(target)}
          onRestore={handleRestorePress}
          onRequestHardDelete={(target) => {
            const snapshot = toMobileTrashDeleteTarget(target, t("document.untitledPlaceholder"));
            if (
              snapshot &&
              hardDeleteReady &&
              !pendingLifecycle.pendingRestoreIds.has(snapshot.doc.id) &&
              writeAccess.canHardDeleteInSpace(snapshot.doc.spaceId)
            ) {
              setPreviewDoc(null);
              setHardDeleteError(null);
              setPendingHardDeleteTarget(snapshot);
            }
          }}
        />
      );
    },
    [
      handleRestorePress,
      hardDeleteReady,
      i18n.language,
      kindLabels,
      pendingLifecycle.pendingRestoreIds,
      spaceById,
      t,
      writeAccess,
    ],
  );

  const trashListExtraData = useMemo(
    () => ({
      themeKey: buildThemeListExtraData(theme),
      permission: writeAccess.permission,
      canHardDeleteGlobal: writeAccess.canHardDelete,
      hardDeleteReady,
      isOnline,
    }),
    [hardDeleteReady, isOnline, theme, writeAccess.canHardDelete, writeAccess.permission],
  );

  const effectiveTrashPending = isLocalOnly ? localTrash.isPending : trashQuery.isPending;
  const effectiveTrashError = isLocalOnly ? false : trashQuery.isError;
  if (effectiveTrashPending && docs.length === 0) return <MobileEmptyState variant="loading" />;
  if (effectiveTrashError && docs.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void trashQuery.refetch()} />;
  }

  const pendingTitle = pendingHardDeleteTarget ? pendingHardDeleteTarget.title : "";
  const previewTitle = previewDoc
    ? resolveDocumentDisplayTitle(previewDoc, t("document.untitledPlaceholder"))
    : "";
  const previewExcerpt = previewDoc
    ? formatDocumentExcerptPreview(previewDoc.excerpt, previewTitle)
    : "";
  const hasAnyHardDeletableDoc = docs.some((doc) => writeAccess.canHardDeleteInSpace(doc.spaceId));

  return (
    <View style={styles.root}>
      <TrashStatusBanners
        isLocalOnly={isLocalOnly}
        isOnline={isOnline}
        hasAnyHardDeletableDoc={hasAnyHardDeletableDoc}
        docCount={docs.length}
      />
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
        contentContainerStyle={{ paddingBottom: resolvedBottomPadding }}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.trashEmpty")}
            description={t("trash.emptyDesc")}
            icon={<TrashBinMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />

      <MobileBottomSheet
        visible={activeTrashSheet === "preview" && previewDoc !== null}
        onClose={() => setPreviewDoc(null)}
        detent="half"
        testID="trash-preview-sheet"
        title={previewTitle || t("mobile.library.trashPreviewTitle")}
        footer={
          previewDoc ? (
            <MobileButton
              testID="trash-preview-restore-btn"
              variant="primary"
              fullWidth
              label={t("mobile.library.restore")}
              onPress={() => {
                const target = previewDoc;
                setPreviewDoc(null);
                handleRestorePress(target);
              }}
            />
          ) : undefined
        }
      >
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: theme.typography.bodySecondary.fontSize,
            lineHeight: theme.typography.bodySecondary.lineHeight,
          }}
        >
          {previewExcerpt || t("mobile.common.empty")}
        </Text>
      </MobileBottomSheet>

      <ConfirmActionSheet
        visible={activeTrashSheet === "confirm" && pendingHardDeleteTarget !== null}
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
            setPendingHardDeleteTarget(null);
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
