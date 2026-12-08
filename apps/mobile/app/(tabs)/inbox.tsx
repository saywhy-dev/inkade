import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeSpaces,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileEmptyState,
  MobileHeader,
  MobileRow,
  MobileSegmentedControl,
  MobileUndoToast,
  type MobileHeaderAction,
  type MobileHeaderSyncStatus,
  type MobileRowMetaItem,
  type MobileSegmentedOption,
} from "../../src/components/native/index.ts";
import { ClipReaderSheet } from "../../src/features/inbox/ClipReaderSheet.tsx";
import {
  buildMobileInboxItems,
  filterInboxItemsBySegment,
  formatInboxExcerptPreview,
  resolveInboxSpaceId,
  type MobileInboxItem,
  type MobileInboxSegment,
} from "../../src/features/inbox/inbox-helpers.ts";
import { InboxSpacePickerSheet } from "../../src/features/inbox/InboxSpacePickerSheet.tsx";
import { InboxSyncPanel } from "../../src/features/inbox/InboxSyncPanel.tsx";
import { useMobileInboxActions } from "../../src/features/inbox/useMobileInboxActions.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { selectActiveSpaces } from "../../src/lib/view-models.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../../src/theme/tokens.ts";

interface InboxTriageRowProps {
  readonly item: MobileInboxItem;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
}

function InboxTriageRow({
  item,
  space,
  kindLabel,
  locale,
  hapticsEnabled,
  onOpenClip,
  onArchive,
  onMove,
  onTrash,
}: InboxTriageRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { doc, isClip, isUnread, sourceHost } = item;
  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const cleanedSubtitle = formatInboxExcerptPreview(doc.excerpt, title);
  const meta: MobileRowMetaItem[] = [];

  if (sourceHost) {
    meta.push({
      key: "source",
      label: sourceHost,
      tone: "accent",
      icon: <LinkRoundIcon size={13} color={theme.colors.mutedForeground} />,
    });
  } else if (space) {
    meta.push({
      key: "space",
      label: space.name,
      icon: (
        <View
          style={[
            styles.spaceDot,
            { backgroundColor: resolveSpaceColor(space.color) },
          ]}
        />
      ),
    });
  }

  meta.push({
    key: "time",
    label: formatRelativeTime(doc.updatedAt, { locale }),
  });

  meta.push({
    key: "badge",
    label: isUnread ? t("common.unread") : kindLabel,
    tone: isUnread ? "accent" : "default",
  });

  return (
    <MobileRow
      testID={`inbox-row-${doc.id}`}
      density="card"
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta.slice(0, 3)}
      leading={
        isUnread ? (
          <View style={[styles.unreadDot, { backgroundColor: theme.colors.primary }]} />
        ) : undefined
      }
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        if (isClip) {
          onOpenClip(doc);
        } else {
          router.push(`/doc/${doc.id}`);
        }
      }}
      leftSwipeActions={[
        {
          key: "archive",
          label: t("mobile.inbox.swipeArchive"),
          tone: "success",
          icon: <ArchiveDownIcon size={20} color="#ffffff" />,
          onPress: () => onArchive(doc),
        },
      ]}
      rightSwipeActions={[
        {
          key: "move",
          label: t("mobile.inbox.swipeMove"),
          tone: "primary",
          icon: <MoveToFolderIcon size={20} color={theme.colors.onPrimary} />,
          onPress: () => onMove(doc),
        },
        {
          key: "trash",
          label: t("mobile.inbox.swipeTrash"),
          tone: "destructive",
          icon: (
            <TrashBinMinimalisticIcon
              size={20}
              color={theme.isDark ? "#18181b" : "#ffffff"}
            />
          ),
          onPress: () => onTrash(doc),
        },
      ]}
    />
  );
}

function resolveInboxSyncStatus(input: {
  readonly isOnline: boolean;
  readonly isSyncing: boolean;
  readonly conflictCount: number;
}): MobileHeaderSyncStatus {
  if (input.conflictCount > 0) return "conflicts";
  if (!input.isOnline) return "offline";
  if (input.isSyncing) return "syncing";
  return "synced";
}

export default function InboxTabScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [segment, setSegment] = useState<MobileInboxSegment>("all");
  const [activeClip, setActiveClip] = useState<DocumentSummary | null>(null);
  const [movingDoc, setMovingDoc] = useState<DocumentSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isConnected });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const actions = useMobileInboxActions();

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );
  const inboxSpaceId = useMemo(() => resolveInboxSpaceId(activeSpaces), [activeSpaces]);

  const allItems = useMemo(
    () => buildMobileInboxItems(docsQuery.data ?? [], { inboxSpaceId }),
    [docsQuery.data, inboxSpaceId],
  );
  const clipsCount = useMemo(
    () => allItems.filter((item) => item.isClip).length,
    [allItems],
  );
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const syncIssueCount =
    conflictCount + Math.max(deadLetterMutationCount, syncState?.deadLetterCount ?? 0);

  const visibleItems = useMemo(
    () => filterInboxItemsBySegment(allItems, segment),
    [allItems, segment],
  );

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const segmentOptions = useMemo<readonly MobileSegmentedOption<MobileInboxSegment>[]>(
    () => [
      {
        value: "all",
        label: t("mobile.inbox.tabAll"),
        count: allItems.length > 0 ? allItems.length : undefined,
        testID: "inbox-seg-all",
      },
      {
        value: "clips",
        label: t("mobile.inbox.tabClips"),
        count: clipsCount > 0 ? clipsCount : undefined,
        testID: "inbox-seg-clips",
      },
      {
        value: "sync",
        label: t("mobile.inbox.tabSync"),
        count: syncIssueCount > 0 ? syncIssueCount : undefined,
        testID: "inbox-seg-sync",
      },
    ],
    [allItems.length, clipsCount, syncIssueCount, t],
  );

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={22} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "inbox-search-btn",
        onPress: () => router.push("/search"),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={22} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "inbox-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [t, theme.colors.foreground],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void docsQuery.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [docsQuery]);

  const handleArchiveDoc = useCallback(
    (doc: DocumentSummary) => {
      void actions.archiveDoc(doc);
    },
    [actions],
  );
  const handleTrashDoc = useCallback(
    (doc: DocumentSummary) => {
      void actions.trashDoc(doc);
    },
    [actions],
  );
  const themeExtraData = buildThemeListExtraData(theme);

  const renderInboxRow = useCallback(
    ({ item }: { readonly item: MobileInboxItem }) => (
      <InboxTriageRow
        item={item}
        space={spaceById.get(item.doc.spaceId)}
        kindLabel={kindLabels[item.doc.kind]}
        locale={i18n.language}
        hapticsEnabled={hapticsEnabled}
        onOpenClip={setActiveClip}
        onArchive={handleArchiveDoc}
        onMove={setMovingDoc}
        onTrash={handleTrashDoc}
      />
    ),
    [handleArchiveDoc, handleTrashDoc, hapticsEnabled, i18n.language, kindLabels, spaceById],
  );

  const syncStatus = resolveInboxSyncStatus({
    isOnline,
    isSyncing: isSyncingQueue || syncState?.phase === "syncing",
    conflictCount,
  });

  const renderTriageList = (): React.ReactElement => {
    if (docsQuery.isPending && allItems.length === 0) {
      return <MobileEmptyState variant="loading" />;
    }
    if (docsQuery.isError && allItems.length === 0) {
      return <MobileEmptyState variant="error" onAction={() => void docsQuery.refetch()} />;
    }
    return (
      <LegendList
        data={visibleItems}
        extraData={themeExtraData}
        keyExtractor={(item) => item.doc.id}
        estimatedItemSize={90}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderInboxRow}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.inbox.emptyInbox")}
            icon={<InboxIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.inbox")}
        syncStatus={syncStatus}
        actions={headerActions}
        testID="inbox-header"
      />

      <View
        style={[
          styles.segmentedWrap,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileSegmentedControl
          options={segmentOptions}
          value={segment}
          onChange={setSegment}
          accessibilityLabel={t("mobile.tabs.inbox")}
          testID="inbox-segmented-control"
        />
      </View>

      <View style={styles.content}>
        {segment === "sync" ? <InboxSyncPanel /> : renderTriageList()}
      </View>

      <ClipReaderSheet
        clip={activeClip}
        visible={Boolean(activeClip)}
        onClose={() => setActiveClip(null)}
        onEdit={(clip) => router.push(`/doc/${clip.id}`)}
        onArchive={(clip) => void actions.archiveDoc(clip)}
      />

      <InboxSpacePickerSheet
        visible={Boolean(movingDoc)}
        spaces={activeSpaces}
        currentSpaceId={movingDoc?.spaceId ?? null}
        onClose={() => setMovingDoc(null)}
        onSelectSpace={(space) => {
          if (movingDoc) {
            void actions.moveToSpace(movingDoc, space);
          }
        }}
      />

      <MobileUndoToast
        visible={Boolean(actions.undoToast)}
        message={actions.undoToast?.message ?? ""}
        tone={actions.undoToast?.tone}
        onUndo={actions.undoToast?.onUndo}
        onDismiss={actions.dismissUndoToast}
        bottomOffset={84}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  segmentedWrap: {
    paddingBottom: 10,
  },
  content: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 96,
  },
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  unreadDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
});
