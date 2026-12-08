import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Kbd,
} from "@inkade/ui";
import { AlertTriangleIcon, CalendarIcon, CheckCircleIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { InboxDetailPane } from "./InboxDetailPane.tsx";
import { InboxQueuePane } from "./InboxQueuePane.tsx";
import type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams } from "./types.ts";
import { useInboxTriage } from "./useInboxTriage.ts";

export type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams };

function InboxEmptyOrErrorState({
  triage,
  hasEmptyQueueError,
  openQuickCapture,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasEmptyQueueError: boolean;
  readonly openQuickCapture: (opts: { readonly target: "inbox" }) => void;
}): React.ReactElement {
  const { t, navigation } = triage;
  if (hasEmptyQueueError) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-1 items-center justify-center px-4 py-10">
        <Empty className="w-full rounded-lg border border-destructive/30 bg-background py-16" role="alert">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertTriangleIcon className="text-destructive-text" />
            </EmptyMedia>
            <EmptyTitle>{t("inbox.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>{t("inbox.loadFailedDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row flex-wrap justify-center gap-2">
            <Button onClick={triage.retryQueueSources} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }
  return (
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
          {!triage.isReadOnly ? (
            <Button onClick={() => openQuickCapture({ target: "inbox" })} size="sm">
              <PlusIcon />
              {t("inbox.recordOne")}
              <Kbd className="ml-1 hidden sm:inline-flex">C</Kbd>
            </Button>
          ) : null}
          <Button onClick={() => navigation.openDaily()} size="sm" variant="outline">
            <CalendarIcon />
            {t("nav.dailyToday")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

export function InboxView(props: InboxViewProps = {}): React.ReactElement {
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const triage = useInboxTriage({ ...props, scrollToIndexRef });
  const { t } = triage;
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);

  const hasEmptyQueueError =
    triage.isQueueSourcesError &&
    triage.unifiedItems.length === 0 &&
    triage.snoozedItems.length === 0;

  const header = (
    <ViewHeaderBar
      actions={
        !triage.isReadOnly ? (
          <div className="flex items-center gap-1.5">
            <Button
              disabled={triage.isEmptyInboxZero || hasEmptyQueueError || triage.clearReadMutation.isPending}
              onClick={() => triage.clearReadMutation.mutate()}
              size="xs"
              title={t("inbox.clearReadConfirmAria")}
              variant="ghost"
            >
              <span className="hidden sm:inline">{t("inbox.clearRead")}</span>
            </Button>
            <Button onClick={() => openQuickCapture({ target: "inbox" })} size="xs" variant="outline">
              <PlusIcon />
              {t("inbox.addQuickCapture")}
            </Button>
          </div>
        ) : null
      }
      testId="inbox-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">{t("inbox.title")}</h1>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {triage.isEmptyInboxZero ? 0 : triage.filteredItems.length}
          </span>
        </div>
      }
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged rightRail={{ inspectorDocument: triage.selectedFullDoc ?? null }}>
      <div className="flex h-full min-h-0 flex-col">
        {triage.isEmptyInboxZero || hasEmptyQueueError ? (
          <InboxEmptyOrErrorState
            hasEmptyQueueError={hasEmptyQueueError}
            openQuickCapture={openQuickCapture}
            triage={triage}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <InboxQueuePane
              activeTab={triage.activeTab}
              approvePending={triage.approveBindingMutation.isPending}
              exitingItemIds={triage.exitingItemIds}
              filterText={triage.filterText}
              filteredItems={triage.filteredItems}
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
              onRetry={triage.retryQueueSources}
              onSelectItem={triage.selectItemAndSyncUrl}
              scrollToIndexRef={scrollToIndexRef}
              selectedItemId={triage.selectedItemId}
              snoozedCount={triage.snoozedItems.length}
              tabCounts={triage.tabCounts}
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
        <DispatchAdeDialog onClose={() => triage.setDispatchTarget(null)} target={triage.dispatchTarget} />
      </div>
    </WorkspaceLayout>
  );
}
