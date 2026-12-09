import type { RssFeedId, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeMutation } from "@inkade/sdk/react";
import { Button, Input, OptionalSelect } from "@inkade/ui";
import { RefreshIcon, RssIcon, TrashIcon } from "@inkade/ui/icons";
import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";

export interface RssPanelProps {
  readonly activeSpaces: readonly Space[];
}

type RssFeedItem = Awaited<ReturnType<ReturnType<typeof useInkadeClient>["rssFeeds"]["list"]>>[number];

interface RssFeedsListProps {
  readonly feeds: readonly RssFeedItem[];
  readonly syncingTarget: RssFeedId | "all" | null;
  readonly onSync: (feedId: RssFeedId) => void;
  readonly onDelete: (feedId: RssFeedId) => void;
}

function RssFeedsList({
  feeds,
  syncingTarget,
  onSync,
  onDelete,
}: RssFeedsListProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (feeds.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
        {t("ingestHub.rssEmpty")}
      </p>
    );
  }
  return (
    <div className="divide-y divide-border/70 rounded-lg border border-border">
      {feeds.map((feed) => (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs" key={feed.id}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-foreground">{feed.title}</p>
            <p className="truncate font-mono text-[11px] text-muted-foreground">{feed.url}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {feed.lastFetchedAt
                ? t("ingestHub.rssLastSynced", {
                    time: formatTimestamp(feed.lastFetchedAt, { variant: "local-short" }),
                  })
                : t("ingestHub.rssNeverSynced")}
            </p>
          </div>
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
              onClick={() => onDelete(feed.id)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <TrashIcon className="text-destructive" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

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

export function RssPanel({ activeSpaces }: RssPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();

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
    },
  );

  const spaceOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );
  const feeds = rssFeedsQuery.data ?? [];
  const syncingTarget = syncMutation.isPending ? (syncMutation.variables ?? null) : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t("ingestHub.rssDesc")}</p>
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
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1.5fr_1fr_1fr_auto]">
        <Input
          onChange={(e) => setRssUrl(e.target.value)}
          placeholder={t("ingestHub.rssUrlPlaceholder")}
          size="sm"
          type="url"
          value={rssUrl}
        />
        <Input
          onChange={(e) => setRssTitle(e.target.value)}
          placeholder={t("ingestHub.rssTitlePlaceholder")}
          size="sm"
          value={rssTitle}
        />
        <OptionalSelect<SpaceId>
          ariaLabel={t("importHub.targetSpaceLabel")}
          emptyLabel={t("importHub.defaultSpaceAuto")}
          onValueChange={setRssSpaceId}
          options={spaceOptions}
          size="sm"
          value={rssSpaceId}
        />
        <Button
          disabled={addMutation.isPending || !rssUrl.trim()}
          loading={addMutation.isPending}
          onClick={() => addMutation.mutate(undefined)}
          size="sm"
          type="button"
          variant={rssUrl.trim() ? "default" : "outline"}
        >
          <RssIcon />
          <span>{addMutation.isPending ? t("ingestHub.rssAddingBtn") : t("ingestHub.rssAddBtn")}</span>
        </Button>
      </div>

      <RssFeedsList
        feeds={feeds}
        onDelete={(feedId) => deleteMutation.mutate(feedId)}
        onSync={(feedId) => syncMutation.mutate(feedId)}
        syncingTarget={syncingTarget}
      />
    </div>
  );
}
