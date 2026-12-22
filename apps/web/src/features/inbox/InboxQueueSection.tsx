import type React from "react";
import { InboxQueuePane } from "./InboxQueuePane.tsx";
import {
  getBindingDocumentId,
  getConflictDocumentId,
  openInboxDocument,
  openInboxEntityTarget,
  resolveBindingDocumentOpenOptions,
  resolveConflictDocumentOpenOptions,
} from "./inbox-binding-helpers.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
import type { UnifiedInboxItem } from "./types.ts";
import type { useInboxTriage } from "./useInboxTriage.ts";

/** Snooze presets resolve to an absolute ISO instant at click time, never at render time. */
function computeSnoozeIso(preset: InboxSnoozePreset): string {
  const now = new Date();
  if (preset === "1h") return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  if (preset === "later_today") {
    const later = new Date(now);
    later.setHours(Math.max(later.getHours() + 3, 18), 0, 0, 0);
    return later.toISOString();
  }
  if (preset === "tomorrow") {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    return tomorrow.toISOString();
  }
  const nextWeek = new Date(now);
  const daysToMonday = (8 - nextWeek.getDay()) % 7 || 7;
  nextWeek.setDate(nextWeek.getDate() + daysToMonday);
  nextWeek.setHours(9, 0, 0, 0);
  return nextWeek.toISOString();
}

/**
 * The queue pane's full action wiring. Kept as one unit so every row affordance (approve, dismiss,
 * dispatch, open, snooze, unread, retry, select) is provably bound to the same triage handle.
 */
export function InboxQueueSection({
  triage,
  hasFilteredOutItems,
  scrollToIndexRef,
  filterSlot,
  onCustomSnoozeItem,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasFilteredOutItems: boolean;
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly onCustomSnoozeItem?: ((item: UnifiedInboxItem) => void) | undefined;
}): React.ReactElement {
  return (
    <InboxQueuePane
      activeTab={triage.activeTab}
      approvePending={triage.approveBindingMutation.isPending}
      exitingItemIds={triage.exitingItemIds}
      filterSlot={triage.isReadOnly ? undefined : filterSlot}
      filterText={triage.filterText}
      filteredItems={triage.filteredItems}
      hasFilterRules={triage.filterRules.length > 0}
      hasFilteredOutItems={hasFilteredOutItems}
      isError={triage.isQueueSourcesError}
      isLoading={triage.isLoadingAll}
      onApproveItem={
        triage.isReadOnly
          ? undefined
          : (item, decision, note) => {
              if (triage.isReadOnly || item.kind !== "blocking_question" || !item.binding.pendingApproval) {
                return;
              }
              void triage.approveBindingMutation
                .mutateAsync({
                  bindingId: item.binding.id,
                  approvalId: item.binding.pendingApproval.id,
                  decision,
                  ...(note ? { note } : {}),
                })
                .catch(() => undefined);
            }
      }
      onChangeFilterText={triage.setFilterText}
      onChangeTab={triage.setActiveTab}
      onClearUnreadOnly={() => triage.setUnreadOnly(false)}
      onConvertToArticleItem={(item) => {
        if (!triage.isReadOnly && item.kind === "clip") {
          triage.convertToArticleMutation.mutate({ doc: item.doc, itemId: item.id });
        }
      }}
      onCustomSnoozeItem={onCustomSnoozeItem}
      onDismissItem={triage.handleDismissItem}
      onDispatchAdeItem={triage.handleDispatchItem}
      onMoveToSpaceItem={(item, spaceId) => {
        if (!triage.isReadOnly && isDocBackedInboxItem(item)) {
          triage.moveToSpaceMutation.mutate({ doc: item.doc, spaceId, itemId: item.id });
        }
      }}
      onOpenItemDocument={(item) => {
        if (isDocBackedInboxItem(item)) {
          openInboxDocument(
            triage.navigation,
            item.doc.id,
            item.kind === "digest" ? { reviewDiff: true } : undefined,
          );
          return;
        }
        if (item.kind === "comment_reply") {
          openInboxEntityTarget(
            triage.navigation,
            { entityType: item.commentReply.targetType, entityId: item.commentReply.targetId },
            { comment: item.commentReply.commentId },
          );
          return;
        }
        if (item.kind === "conflict") {
          const docId = getConflictDocumentId(item.conflict);
          const conflictOptions = resolveConflictDocumentOpenOptions(item.conflict, {
            reviewDiff: true,
          });
          if (docId) {
            openInboxDocument(triage.navigation, docId, conflictOptions);
            return;
          }
          openInboxEntityTarget(triage.navigation, item.conflict.target, conflictOptions);
          return;
        }
        if ("binding" in item) {
          const docId = getBindingDocumentId(item.binding);
          const bindingOptions = resolveBindingDocumentOpenOptions(item.binding);
          if (docId) {
            openInboxDocument(triage.navigation, docId, bindingOptions);
            return;
          }
          openInboxEntityTarget(triage.navigation, item.binding.target, bindingOptions);
        }
      }}
      onResetAllFilters={triage.resetAllFilters}
      onRetry={triage.retryQueueSources}
      onSelectItem={triage.selectItemAndSyncUrl}
      onSnoozeItem={(item, preset) => {
        if (!triage.isReadOnly) {
          triage.snoozeItemMutation.mutate({ item, untilIso: computeSnoozeIso(preset) });
        }
      }}
      onToggleUnreadItem={(item) => {
        if (!triage.isReadOnly) triage.toggleUnreadMutation.mutate(item);
      }}
      onToggleUnreadOnly={
        triage.isReadOnly ? undefined : () => triage.setUnreadOnly((prev) => !prev)
      }
      onTrashItem={(item) => {
        if (!triage.isReadOnly && isDocBackedInboxItem(item)) {
          triage.trashMutation.mutate(item.doc.id);
        }
      }}
      onWakeUpItem={(item) => {
        if (!triage.isReadOnly) {
          triage.snoozeItemMutation.mutate({ item, untilIso: null });
        }
      }}
      scrollToIndexRef={scrollToIndexRef}
      selectedItemId={triage.selectedItemId}
      snoozedCount={triage.snoozedItems.length}
      systemCount={triage.systemCount}
      tabCounts={triage.tabCounts}
      targetSpaces={triage.targetSpaces}
      unreadOnly={triage.unreadOnly}
    />
  );
}
