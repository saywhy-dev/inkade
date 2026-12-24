import type { RssFeedId, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeMutation, useSessionCapabilities } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  SettingRow,
} from "@inkade/ui";
import { PlusIcon, RefreshIcon, RssIcon, TrashIcon } from "@inkade/ui/icons";
import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { SpacePicker } from "../../../features/shell/pickers/SpacePicker.tsx";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "../settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

export interface RssPanelProps {
  readonly activeSpaces: readonly Space[];
}

type RssFeedItem = Awaited<ReturnType<ReturnType<typeof useInkadeClient>["rssFeeds"]["list"]>>[number];

function useRssFeedMutations(
  rssUrl: string,
  rssTitle: string,
  rssSpaceId: SpaceId | null,
  onAdded: () => void,
) {
  const { t } = useInkadeTranslation();

  const addMutation = useInkadeMutation(
    {
      mutationFn: (sdkClient) =>
        sdkClient.rssFeeds.create({
          url: rssUrl.trim(),
          ...(rssTitle.trim() ? { title: rssTitle.trim() } : {}),
          ...(rssSpaceId ? { targetSpaceId: rssSpaceId } : {}),
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.rssFeedChanged(queryClient),
    },
    {
      onSuccess: () => {
        onAdded();
        inkadeNotifier.success(t("ingestHub.rssAddedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
    },
  );

  const syncMutation = useInkadeMutation(
    {
      mutationFn: async (sdkClient, feedId: RssFeedId | "all") => {
        if (feedId === "all") {
          const list = await sdkClient.rssFeeds.syncAll();
          return {
            created: list.reduce((sum, item) => sum + item.createdCount, 0),
            skipped: list.reduce((sum, item) => sum + item.skippedCount, 0),
          };
        }
        const res = await sdkClient.rssFeeds.sync(feedId);
        return { created: res.createdCount, skipped: res.skippedCount };
      },
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.rssFeedChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient),
      ],
    },
    {
      onSuccess: ({ created, skipped }) =>
        inkadeNotifier.success(t("ingestHub.rssSyncedToast", { created, skipped })),
      onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
    },
  );

  const deleteMutation = useInkadeMutation(
    {
      mutationFn: (sdkClient, feedId: RssFeedId) => sdkClient.rssFeeds.delete(feedId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.rssFeedChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("ingestHub.rssDeletedToast")),
      onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
    },
  );

  return { addMutation, syncMutation, deleteMutation };
}

function RssFeedsList({
  feeds,
  spaceNameById,
  canManage,
  syncingTarget,
  deleting,
  onSync,
  onDelete,
}: {
  readonly feeds: readonly RssFeedItem[];
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly canManage: boolean;
  readonly syncingTarget: RssFeedId | "all" | null;
  readonly deleting: boolean;
  readonly onSync: (feedId: RssFeedId) => void;
  readonly onDelete: (feedId: RssFeedId) => Promise<unknown>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const deleteConfirm = usePendingConfirm<RssFeedItem>(
    (feed) => onDelete(feed.id),
    { externalPending: deleting },
  );
  return (
    <>
    <div className="divide-y divide-border/70">
      {feeds.map((feed) => {
        const resolvedSpaceName = feed.targetSpaceId ? spaceNameById.get(feed.targetSpaceId) : undefined;
        const targetSpaceLabel = resolvedSpaceName
          ? resolvedSpaceName
          : t("settings.captureDefaultSpaceAuto");
        return (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" key={feed.id}>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="truncate font-medium text-foreground">{feed.title}</p>
              <Badge size="sm" variant="outline">
                {t("settings.captureTargetSpaceLabel", { space: targetSpaceLabel })}
              </Badge>
            </div>
            <p className="truncate font-mono text-[11px] text-muted-foreground">{feed.url}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {feed.lastFetchedAt
                ? t("ingestHub.rssLastSynced", {
                    time: formatTimestamp(feed.lastFetchedAt, { variant: "local-short" }),
                  })
                : t("ingestHub.rssNeverSynced")}
            </p>
          </div>
          {canManage ? (
            <div className="flex items-center gap-1.5">
              <Button
                disabled={syncingTarget === feed.id}
                loading={syncingTarget === feed.id}
                onClick={() => onSync(feed.id)}
                size="xs"
                type="button"
                variant="outline"
              >
                <RefreshIcon />
                <span>
                  {syncingTarget === feed.id ? t("ingestHub.rssSyncingBtn") : t("ingestHub.rssSyncNowBtn")}
                </span>
              </Button>
              <Button
                aria-label={t("ingestHub.rssDeleteBtn")}
                disabled={deleteConfirm.pending}
                onClick={() => deleteConfirm.requestOpen(feed)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <TrashIcon className="text-destructive-text" />
              </Button>
            </div>
          ) : null}
        </div>
        );
      })}
    </div>
    <ConfirmActionDialog
      confirmLabel={t("common.delete")}
      description={t("ingestHub.rssDeleteConfirmDesc")}
      destructive
      onConfirm={deleteConfirm.confirm}
      onOpenChange={deleteConfirm.handleOpenChange}
      open={deleteConfirm.open}
      pending={deleteConfirm.pending}
      testId="rss-feed-delete-confirm"
      title={t("ingestHub.rssDeleteConfirmTitle")}
    />
    </>
  );
}

function RssAddFeedDialog({
  open,
  onOpenChange,
  rssUrl,
  onUrlChange,
  rssTitle,
  onTitleChange,
  rssSpaceId,
  onSpaceChange,
  spaces,
  pending,
  onAdd,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly rssUrl: string;
  readonly onUrlChange: (url: string) => void;
  readonly rssTitle: string;
  readonly onTitleChange: (title: string) => void;
  readonly rssSpaceId: SpaceId | null;
  readonly onSpaceChange: (spaceId: SpaceId | null) => void;
  readonly spaces: readonly Space[];
  readonly pending: boolean;
  readonly onAdd: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ingestHub.rssAddBtn")}</DialogTitle>
          <DialogDescription>{t("ingestHub.rssDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <Input
            aria-label={t("ingestHub.rssUrlPlaceholder")}
            onChange={(e) => onUrlChange(e.target.value)}
            placeholder={t("ingestHub.rssUrlPlaceholder")}
            size="sm"
            type="url"
            value={rssUrl}
          />
          <Input
            aria-label={t("ingestHub.rssTitlePlaceholder")}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder={t("ingestHub.rssTitlePlaceholder")}
            size="sm"
            value={rssTitle}
          />
          <SpacePicker
            allowClear
            ariaLabel={t("importHub.targetSpaceLabel")}
            clearLabel={t("importHub.defaultSpaceAuto")}
            onChange={onSpaceChange}
            spaces={spaces}
            value={rssSpaceId}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            disabled={pending || !rssUrl.trim()}
            loading={pending}
            onClick={onAdd}
            size="sm"
            type="button"
          >
            <RssIcon className="size-3.5" />
            <span>{pending ? t("ingestHub.rssAddingBtn") : t("ingestHub.rssAddBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function RssPanel({ activeSpaces }: RssPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const capabilities = useSessionCapabilities();
  const canManageFeeds = !capabilities.isOperatorReadOnly;
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [rssUrl, setRssUrl] = useState("");
  const [rssTitle, setRssTitle] = useState("");
  const [rssSpaceId, setRssSpaceId] = useState<SpaceId | null>(null);

  const rssFeedsQuery = useQuery({
    queryKey: inkadeQueryKeys.rssFeeds(),
    queryFn: () => client.rssFeeds.list(),
    staleTime: 20_000,
  });

  const { addMutation, syncMutation, deleteMutation } = useRssFeedMutations(
    rssUrl,
    rssTitle,
    rssSpaceId,
    () => {
      setRssUrl("");
      setRssTitle("");
      setRssSpaceId(null);
      setDialogOpen(false);
    },
  );

  const feeds = rssFeedsQuery.data ?? [];
  const syncingTarget = syncMutation.isPending ? (syncMutation.variables ?? null) : null;
  const spaceNameById = new Map(activeSpaces.map((s) => [s.id, s.name]));

  return (
    <div ref={(el) => registry?.registerSettingAnchor("integrations-rss", el)}>
      <SettingRow
        badge={
          feeds.length > 0 ? (
            <Badge size="sm" variant="secondary">
              {feeds.length}
            </Badge>
          ) : null
        }
        description={t("ingestHub.rssDesc")}
        highlighted={highlightedSettingId === "integrations-rss"}
        layout="vertical"
        settingId="integrations-rss"
        title={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <RssIcon className="size-4 text-muted-foreground" />
              <span>{t("ingestHub.tabRss")}</span>
            </span>
            {canManageFeeds ? (
              <div className="flex items-center gap-1.5">
                {feeds.length > 0 ? (
                  <Button
                    disabled={syncingTarget === "all"}
                    loading={syncingTarget === "all"}
                    onClick={() => syncMutation.mutate("all")}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <RefreshIcon />
                    <span>{t("ingestHub.rssSyncAllBtn")}</span>
                  </Button>
                ) : null}
                <Button onClick={() => setDialogOpen(true)} size="xs" type="button" variant="outline">
                  <PlusIcon className="size-3.5" />
                  <span>{t("ingestHub.rssAddBtn")}</span>
                </Button>
              </div>
            ) : null}
          </div>
        }
      >
        {!canManageFeeds && !rssFeedsQuery.isPending && !rssFeedsQuery.isError ? (
          <SettingsReadOnlyNotice testId="rss-panel-readonly-hint" />
        ) : null}
        <SettingsPanelStateShell
          embedded={false}
          emptyContent={
            <p className="text-xs text-muted-foreground" data-testid="rss-panel-empty">
              {t("ingestHub.rssEmpty")}
            </p>
          }
          error={rssFeedsQuery.error}
          errorTestId="rss-panel-error"
          isEmpty={feeds.length === 0}
          isError={rssFeedsQuery.isError}
          isPending={rssFeedsQuery.isPending}
          onRetry={() => {
            void rssFeedsQuery.refetch();
          }}
          skeleton={<SettingsGroupSkeleton rows={2} variant="share" />}
        >
          <RssFeedsList
            canManage={canManageFeeds}
            deleting={deleteMutation.isPending}
            feeds={feeds}
            onDelete={(feedId) => deleteMutation.mutateAsync(feedId)}
            onSync={(feedId) => syncMutation.mutate(feedId)}
            spaceNameById={spaceNameById}
            syncingTarget={syncingTarget}
          />
        </SettingsPanelStateShell>
      </SettingRow>

      <RssAddFeedDialog
        onAdd={() => addMutation.mutate(undefined)}
        onOpenChange={setDialogOpen}
        onSpaceChange={setRssSpaceId}
        onTitleChange={setRssTitle}
        onUrlChange={setRssUrl}
        open={dialogOpen}
        pending={addMutation.isPending}
        rssSpaceId={rssSpaceId}
        rssTitle={rssTitle}
        rssUrl={rssUrl}
        spaces={activeSpaces}
      />
    </div>
  );
}
