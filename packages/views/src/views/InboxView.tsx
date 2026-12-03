import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Kbd,
  ResizeHandle,
  useResizablePane,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import type React from "react";
import { useRef } from "react";
import { DispatchAdeDialog } from "../components/DispatchAdeDialog.tsx";
import { PageHeaderSlot } from "../components/PageHeaderSlot.tsx";
import { InboxDetailPane } from "./inbox/InboxDetailPane.tsx";
import { InboxQueuePane } from "./inbox/InboxQueuePane.tsx";
import type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams } from "./inbox/types.ts";
import { useInboxTriage } from "./inbox/useInboxTriage.ts";

export type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams };

export function InboxView(props: InboxViewProps = {}): React.ReactElement {
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const triage = useInboxTriage({ ...props, scrollToIndexRef });
  const { t, navigation, hostActions } = triage;

  const listPane = useResizablePane({
    storageKey: "inkade:pane:inbox-list",
    defaultWidth: 360,
    minWidth: 272,
    maxWidth: 480,
    side: "left",
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeaderSlot
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              disabled={triage.isEmptyInboxZero || triage.clearReadMutation.isPending}
              onClick={() => triage.clearReadMutation.mutate()}
              size="xs"
              title={t("inbox.clearReadConfirmAria")}
              variant="ghost"
            >
              <span className="hidden sm:inline">{t("inbox.clearRead")}</span>
            </Button>
            <Button
              onClick={() => hostActions.openQuickCapture?.({ target: "inbox" })}
              size="xs"
              variant="outline"
            >
              <AddIcon />
              {t("inbox.addQuickCapture")}
            </Button>
          </div>
        }
        testId="inbox-header"
        title={
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
              {t("inbox.title")}
            </h1>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              {triage.isEmptyInboxZero ? 0 : triage.filteredItems.length}
            </span>
          </div>
        }
      />

      {triage.isEmptyInboxZero ? (
        <div className="mx-auto flex w-full max-w-3xl flex-1 items-center justify-center px-4 py-10">
          <Empty className="w-full rounded-lg border border-dashed bg-background py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CheckCircleIcon className="text-emerald-600 dark:text-emerald-400" />
              </EmptyMedia>
              <EmptyTitle>{t("inbox.inboxZeroTitle")}</EmptyTitle>
              <EmptyDescription>{t("inbox.inboxZeroDesc")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row flex-wrap justify-center gap-2">
              <Button onClick={() => hostActions.openQuickCapture?.({ target: "inbox" })} size="sm">
                <AddIcon />
                {t("inbox.recordOne")}
                <Kbd className="ml-1">C</Kbd>
              </Button>
              <Button onClick={() => navigation.openDaily()} size="sm" variant="outline">
                <CalendarIcon />
                {t("nav.dailyToday")}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <InboxQueuePane
            activeTab={triage.activeTab}
            approvePending={triage.approveBindingMutation.isPending}
            clearReadPending={triage.clearReadMutation.isPending}
            exitingItemIds={triage.exitingItemIds}
            filterText={triage.filterText}
            filteredItems={triage.filteredItems}
            isLoading={triage.isLoadingAll}
            onChangeFilterText={triage.setFilterText}
            onChangeTab={triage.setActiveTab}
            onClearRead={() => triage.clearReadMutation.mutate()}
            onOpenQuickCapture={() => hostActions.openQuickCapture?.({ target: "inbox" })}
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
            onSelectItem={triage.selectItemAndSyncUrl}
            scrollToIndexRef={scrollToIndexRef}
            selectedItemId={triage.selectedItemId}
            snoozedCount={triage.snoozedItems.length}
            tabCounts={triage.tabCounts}
            widthPx={triage.isMdUp ? listPane.width : undefined}
          />

          <ResizeHandle
            ariaLabel={t("inbox.resizeQueueAria")}
            className="hidden md:block"
            onResizeDelta={listPane.resizeByDelta}
            onResizeEnd={() => listPane.setIsResizing(false)}
            onResizeStart={() => listPane.setIsResizing(true)}
            onReset={listPane.resetWidth}
            orientation="vertical"
            valueMax={480}
            valueMin={272}
            valueNow={listPane.width}
          />

          <section
            className={`min-w-0 flex-1 overflow-hidden ${
              triage.selectedItemId ? "flex flex-col" : "hidden md:flex md:flex-col"
            }`}
          >
            <InboxDetailPane triage={triage} />
          </section>
        </div>
      )}

      <DispatchAdeDialog
        onClose={() => triage.setDispatchTarget(null)}
        target={triage.dispatchTarget}
      />
    </div>
  );
}
