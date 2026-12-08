import {
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useLocalFirstTrashRestoreDocument,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  formatDocumentExcerptPreview,
  MobileEmptyState,
  MobileRow,
  MobileUndoToast,
  type MobileRowMetaItem,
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
  readonly onRestore: (doc: DocumentSummary) => void;
}

function TrashDocumentRow({
  doc,
  spaceById,
  kindLabels,
  locale,
  onRestore,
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
  const meta: MobileRowMetaItem[] = signals.map((sig) => ({
    key: sig.key,
    label: sig.label,
    icon: sig.dotColor ? (
      <View style={[styles.spaceDot, { backgroundColor: sig.dotColor }]} />
    ) : undefined,
  }));

  return (
    <MobileRow
      testID={`trash-row-${doc.id}`}
      density="card"
      surface="canvas"
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta}
      trailing={
        <Pressable
          testID={`trash-restore-${doc.id}`}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.library.restore")}
          hitSlop={6}
          onPress={() => onRestore(doc)}
          style={({ pressed }) => [
            styles.restoreBtn,
            {
              minHeight: Math.max(44, theme.spacing.touchTarget),
              backgroundColor: pressed ? theme.colors.actionTintSubtle : "transparent",
              borderRadius: theme.radii.control,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <UndoLeftRoundIcon size={16} color={theme.colors.actionTint} />
          <Text
            maxFontSizeMultiplier={1.2}
            style={[styles.restoreLabel, { color: theme.colors.actionTint }]}
          >
            {t("mobile.library.restore")}
          </Text>
        </Pressable>
      }
    />
  );
}

interface TrashUndoState {
  readonly message: string;
  readonly tone: "success" | "error";
  readonly onUndo?: (() => void | Promise<void>) | undefined;
}

function useTrashRestoreUndo(hapticsEnabled: boolean) {
  const { t } = useInkadeTranslation();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const [undoToast, setUndoToast] = useState<TrashUndoState | null>(null);

  const restoreDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await trashRestore.mutateAsync({ documentId: doc.id, action: "restore" });
        setUndoToast({
          message: t("trash.restoredToast"),
          tone: "success",
          onUndo: () => {
            setUndoToast(null);
            void trashRestore
              .mutateAsync({ documentId: doc.id, action: "trash" })
              .catch(() => {
                void triggerOutcomeHaptic(hapticsEnabled, "error");
              });
          },
        });
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({ message: t("trash.restoreFailed"), tone: "error" });
      }
    },
    [hapticsEnabled, t, trashRestore],
  );

  return { undoToast, setUndoToast, restoreDoc };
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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [refreshing, setRefreshing] = useState(false);

  const trashQuery = useInfiniteInkadeDocuments(
    { trashedOnly: true, ...(spaceId ? { spaceId } : {}) },
    { enabled: isConnected },
  );
  const { undoToast, setUndoToast, restoreDoc } = useTrashRestoreUndo(hapticsEnabled);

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

  const renderTrashRow = useCallback(
    ({ item: doc }: { readonly item: DocumentSummary }) => (
      <TrashDocumentRow
        doc={doc}
        spaceById={spaceById}
        kindLabels={kindLabels}
        locale={i18n.language}
        onRestore={handleRestorePress}
      />
    ),
    [handleRestorePress, i18n.language, kindLabels, spaceById],
  );

  if (trashQuery.isPending && docs.length === 0) return <MobileEmptyState variant="loading" />;
  if (trashQuery.isError && docs.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void trashQuery.refetch()} />;
  }

  return (
    <View style={styles.root}>
      <LegendList
        data={docs}
        extraData={buildThemeListExtraData(theme)}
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
      <MobileUndoToast
        visible={Boolean(undoToast)}
        message={undoToast?.message ?? ""}
        tone={undoToast?.tone}
        onUndo={undoToast?.onUndo}
        onDismiss={() => setUndoToast(null)}
        bottomOffset={84}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  spaceDot: { width: 7, height: 7, borderRadius: 3.5 },
  restoreBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  restoreLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
});
