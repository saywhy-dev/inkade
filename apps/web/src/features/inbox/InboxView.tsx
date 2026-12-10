import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import { AlertTriangleIcon, CalendarIcon, CheckCircleIcon, MoreHorizontalIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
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

function computeSnoozeIso(preset: InboxSnoozePreset): string {
  const now = new Date();
  if (preset === "1h") return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  if (preset === "later_today") {
    const d = new Date(now);
    d.setHours(Math.max(d.getHours() + 3, 18), 0, 0, 0);
    return d.toISOString();
  }
  if (preset === "tomorrow") {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.toISOString();
  }
  const d = new Date(now);
  const daysToMonday = (8 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + daysToMonday);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

function InboxHeaderActions({
  triage,
  hasEmptyQueueError,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasEmptyQueueError: boolean;
}): React.ReactElement | null {
  const { t } = triage;
  if (triage.isReadOnly) return null;
  return (
    <div className="flex items-center gap-1">
      <Button
        aria-pressed={triage.activeTab === "exceptions"}
        onClick={() =>
          triage.setActiveTab(triage.activeTab === "exceptions" ? "digest" : "exceptions")
        }
        size="xs"
        title={t("inbox.unreadOnlyToggle")}
        variant={triage.activeTab === "exceptions" ? "secondary" : "ghost"}
      >
        <span>{t("inbox.unreadOnlyToggle")}</span>
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button aria-label={t("common.moreActions")} size="icon-sm" title={t("common.moreActions")} variant="ghost" />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={triage.isEmptyInboxZero || hasEmptyQueueError || triage.clearReadMutation.isPending}
            onClick={() => triage.clearReadMutation.mutate()}
          >
            <TrashIcon />
            <span>{t("inbox.clearRead")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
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
      actions={<InboxHeaderActions hasEmptyQueueError={hasEmptyQueueError} triage={triage} />}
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
