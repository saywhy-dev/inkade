import type { AdeThreadBinding, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileHeader,
  useSerialSheetTransition,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { ClipReaderSheet } from "../../src/features/inbox/ClipReaderSheet.tsx";
import { InboxArchiveNoteSheet } from "../../src/features/inbox/InboxArchiveNoteSheet.tsx";
import { InboxFilterBar } from "../../src/features/inbox/InboxFilterBar.tsx";
import { InboxSpacePickerSheet } from "../../src/features/inbox/InboxSpacePickerSheet.tsx";
import { InboxSyncPanel } from "../../src/features/inbox/InboxSyncPanel.tsx";
import { InboxTriageList } from "../../src/features/inbox/InboxTriageList.tsx";
import type {
  MobileInboxCommentReplyEntry,
  MobileInboxConflictEntry,
} from "../../src/features/inbox/inbox-helpers.ts";
import { useInboxTabState } from "../../src/features/inbox/useInboxTabState.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  buildMobileTasksTabRoutePath,
  buildMobileThreadsRoutePath,
} from "../../src/shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

export default function InboxTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const state = useInboxTabState();

  const handleStartCapture = useCallback(() => {
    router.push("/capture?target=inbox");
  }, []);

  const handleOpenThread = useCallback((binding: AdeThreadBinding) => {
    router.push(buildMobileThreadsRoutePath({ threadId: binding.id }));
  }, []);

  const handleOpenConflict = useCallback((entry: MobileInboxConflictEntry) => {
    if (entry.origin === "sync") {
      router.push("/settings/conflicts");
      return;
    }
    router.push("/threads");
  }, []);

  const handleOpenCommentReply = useCallback((entry: MobileInboxCommentReplyEntry) => {
    const reply = entry.reply;
    if (reply.targetType === "document") {
      router.push(
        buildMobileDocumentRoutePath(reply.targetId, { commentId: reply.commentId }),
      );
      return;
    }
    if (reply.targetType === "task") {
      router.dismissTo(
        buildMobileTasksTabRoutePath({
          taskId: reply.targetId,
          commentId: reply.commentId,
        }),
      );
      return;
    }
    if (reply.targetType === "project") {
      router.push(buildMobileProjectRoutePath(reply.targetId));
      return;
    }
    if (reply.targetType === "space") {
      router.push(buildMobileSpaceRoutePath(reply.targetId));
    }
  }, []);

  const handleOpenDigest = useCallback((doc: DocumentSummary) => {
    void triggerSelectionHaptic(state.hapticsEnabled);
    router.push(buildMobileDocumentRoutePath(doc.id));
  }, [state.hapticsEnabled]);

  let desiredSheet: "archiveNote" | "move" | "clip" | null = null;
  if (state.archiveNoteTarget) desiredSheet = "archiveNote";
  else if (state.movingDoc) desiredSheet = "move";
  else if (state.activeClip) desiredSheet = "clip";
  const activeSheet = useSerialSheetTransition(desiredSheet);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "inbox-search-btn",
        onPress: () => router.push("/search"),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "inbox-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [t, theme.colors.statusIconForeground],
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.inbox")}
        syncStatus={state.syncStatus}
        actions={headerActions}
        testID="inbox-header"
      />

      <InboxFilterBar
        segmentOptions={state.segmentOptions}
        segment={state.segment}
        onSelectSegment={state.setSegment}
      />

      <View style={styles.content}>
        {state.segment === "sync" ? (
          <InboxSyncPanel />
        ) : (
          <InboxTriageList
            isPending={state.docsQuery.isPending}
            isError={state.docsQuery.isError}
            totalItemsCount={state.totalItemsCount}
            visibleItems={state.visibleItems}
            spaceById={state.spaceById}
            readingProgressMap={state.readingProgressMap}
            hapticsEnabled={state.hapticsEnabled}
            refreshing={state.refreshing}
            hasNextPage={state.docsQuery.hasNextPage}
            isFetchingNextPage={state.docsQuery.isFetchingNextPage}
            onRefresh={state.handleRefresh}
            onRetry={() => void state.docsQuery.refetch()}
            onLoadMore={() => void state.docsQuery.fetchNextPage()}
            onOpenClip={state.setActiveClip}
            onArchive={(doc) => void state.actions.archiveDoc(doc)}
            onMove={state.setMovingDoc}
            onTrash={(doc) => void state.actions.trashDoc(doc)}
            onSnooze={(doc) => void state.actions.snoozeForLater(doc)}
            onUnsnooze={(doc) => void state.actions.unsnoozeDoc(doc)}
            onApproveBinding={(binding) => void state.actions.approveBinding(binding)}
            onRejectBinding={(binding) => void state.actions.rejectBinding(binding)}
            onUndoBindingApproval={(binding) => void state.actions.undoBindingApproval(binding)}
            onRetryBinding={(binding) => void state.actions.retryBinding(binding)}
            onArchiveBinding={(binding) => void state.actions.archiveBinding(binding)}
            onOpenThread={handleOpenThread}
            onOpenConflict={handleOpenConflict}
            onOpenDigest={handleOpenDigest}
            onUndoDigestBatch={(batchId) => void state.actions.undoDigestBatch(batchId)}
            onOpenCommentReply={handleOpenCommentReply}
            onShowAll={() => state.setSegment("pending")}
            onStartCapture={handleStartCapture}
          />
        )}
      </View>

      <ClipReaderSheet
        clip={state.activeClip}
        visible={activeSheet === "clip"}
        onClose={() => state.setActiveClip(null)}
        onArchive={(doc) => void state.actions.archiveDoc(doc)}
        onReadLater={(doc) => void state.actions.snoozeForLater(doc)}
        onMoveSpace={state.handleMoveFromClipSheet}
        onOpenFullDoc={(clip) => router.push(buildMobileDocumentRoutePath(clip.id))}
      />

      <InboxSpacePickerSheet
        visible={activeSheet === "move"}
        spaces={state.activeSpaces}
        currentSpaceId={state.movingDoc?.spaceId ?? null}
        onClose={() => state.setMovingDoc(null)}
        onSelectSpace={(space) => {
          if (state.movingDoc) {
            void state.actions.moveToSpace(state.movingDoc, space);
          }
        }}
      />

      <InboxArchiveNoteSheet
        visible={activeSheet === "archiveNote"}
        document={state.archiveNoteTarget}
        saving={state.savingArchiveNote}
        errorMessage={state.archiveNoteError}
        onSave={state.handleSaveArchiveNote}
        onClose={state.closeArchiveNote}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1 },
});
