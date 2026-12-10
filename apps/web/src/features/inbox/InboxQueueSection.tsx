import type React from "react";
import { InboxQueuePane } from "./InboxQueuePane.tsx";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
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
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasFilteredOutItems: boolean;
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
}): React.ReactElement {
  return (
    <InboxQueuePane
      activeTab={triage.activeTab}
      approvePending={triage.approveBindingMutation.isPending}
      exitingItemIds={triage.exitingItemIds}
      filterText={triage.filterText}
      filteredItems={triage.filteredItems}
      hasFilteredOutItems={hasFilteredOutItems}
      isError={triage.isQueueSourcesError}
      isLoading={triage.isLoadingAll}
      onApproveItem={(item, decision, note) => {
        if (item.kind !== "blocking_question" || !item.binding.pendingApproval) return;
        void triage.approveBindingMutation
          .mutateAsync({
            bindingId: item.binding.id,
            approvalId: item.binding.pendingApproval.id,
            decision,
            ...(note ? { note } : {}),
          })
          .catch(() => undefined);
      }}
      onChangeFilterText={triage.setFilterText}
      onChangeTab={triage.setActiveTab}
      onClearUnreadOnly={() => triage.setUnreadOnly(false)}
      onDismissItem={triage.handleDismissItem}
      onDispatchAdeItem={triage.handleDispatchItem}
      onOpenItemDocument={(item) => {
        if (isDocBackedInboxItem(item)) triage.navigation.openDocument(item.doc.id);
      }}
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
      scrollToIndexRef={scrollToIndexRef}
      selectedItemId={triage.selectedItemId}
      snoozedCount={triage.snoozedItems.length}
      tabCounts={triage.tabCounts}
      unreadOnly={triage.unreadOnly}
    />
  );
}
