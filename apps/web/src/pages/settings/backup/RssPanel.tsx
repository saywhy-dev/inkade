import type { RssFeedId, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Button, Input, OptionalSelect } from "@inkade/ui";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { RssIcon } from "@solar-icons/react/linear/rss";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";

export interface RssPanelProps {
  readonly activeSpaces: readonly Space[];
}

export function RssPanel({ activeSpaces }: RssPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const [rssUrl, setRssUrl] = useState("");
  const [rssTitle, setRssTitle] = useState("");
  const [rssSpaceId, setRssSpaceId] = useState<SpaceId | null>(null);

  const rssFeedsQuery = useQuery({
    queryKey: inkadeQueryKeys.rssFeeds(),
    queryFn: () => client.rssFeeds.list(),
    staleTime: 20_000,
  });

  const addMutation = useMutation({
    mutationFn: () =>
      client.rssFeeds.create({
        url: rssUrl.trim(),
        ...(rssTitle.trim() ? { title: rssTitle.trim() } : {}),
        ...(rssSpaceId ? { targetSpaceId: rssSpaceId } : {}),
      }),
    onSuccess: async () => {
      setRssUrl("");
      setRssTitle("");
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() });
      inkadeNotifier.success(t("ingestHub.rssAddedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
  });

  const syncMutation = useMutation({
    mutationFn: async (feedId: RssFeedId | "all") => {
      if (feedId === "all") {
        const list = await client.rssFeeds.syncAll();
        return {
          created: list.reduce((sum, item) => sum + item.createdCount, 0),
          skipped: list.reduce((sum, item) => sum + item.skippedCount, 0),
        };
      }
      const res = await client.rssFeeds.sync(feedId);
      return { created: res.createdCount, skipped: res.skippedCount };
    },
    onSuccess: async ({ created, skipped }) => {
      inkadeNotifier.success(t("ingestHub.rssSyncedToast", { created, skipped }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() }),
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
      ]);
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
  });

  const deleteMutation = useMutation({
    mutationFn: (feedId: RssFeedId) => client.rssFeeds.delete(feedId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() });
      inkadeNotifier.success(t("ingestHub.rssDeletedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.rssErrorToast"), err),
  });

  const spaceOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );
  const feeds = rssFeedsQuery.data ?? [];
  const syncingTarget = syncMutation.isPending ? syncMutation.variables : null;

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
          onClick={() => addMutation.mutate()}
          size="sm"
          type="button"
          variant={rssUrl.trim() ? "default" : "outline"}
        >
          <RssIcon />
          <span>{addMutation.isPending ? t("ingestHub.rssAddingBtn") : t("ingestHub.rssAddBtn")}</span>
        </Button>
      </div>

      {feeds.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          {t("ingestHub.rssEmpty")}
        </p>
      ) : (
        <div className="divide-y divide-border/70 rounded-lg border border-border">
          {feeds.map((feed) => (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs" key={feed.id}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">{feed.title}</p>
                <p className="truncate font-mono text-[11px] text-muted-foreground">{feed.url}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {feed.lastFetchedAt
                    ? t("ingestHub.rssLastSynced", {
                        time: formatTimestamp(feed.lastFetchedAt, { variant: "iso-short" }),
                      })
                    : t("ingestHub.rssNeverSynced")}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  disabled={syncingTarget === feed.id}
                  loading={syncingTarget === feed.id}
                  onClick={() => syncMutation.mutate(feed.id)}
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
                  onClick={() => deleteMutation.mutate(feed.id)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <TrashBinMinimalisticIcon className="text-destructive" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
