import {
  asSpaceId,
  type CreateIngestWebhookResponse,
  type IngestWebhookId,
  type RssFeedId,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  WebhookIcon,
} from "@inkade/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { RssIcon } from "@solar-icons/react/linear/rss";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import { parseCommaTags } from "./BackupImportTab.tsx";
import { BackupIngestAudioPanel } from "./BackupIngestAudioPanel.tsx";

export interface BackupIngestTabProps {
  readonly activeSpaces: readonly Space[];
}

export function BackupIngestTab({ activeSpaces }: BackupIngestTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const [ingestTab, setIngestTab] = useState<"rss" | "webhooks" | "audio">("rss");
  const [rssUrl, setRssUrl] = useState("");
  const [rssTitle, setRssTitle] = useState("");
  const [rssSpaceId, setRssSpaceId] = useState<string>("");
  const [rssBusy, setRssBusy] = useState(false);
  const [syncingFeedId, setSyncingFeedId] = useState<RssFeedId | "all" | null>(null);

  const [webhookName, setWebhookName] = useState("");
  const [webhookTags, setWebhookTags] = useState("");
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [justCreatedWebhook, setJustCreatedWebhook] = useState<CreateIngestWebhookResponse | null>(
    null,
  );

  const rssFeedsQuery = useQuery({
    queryKey: inkadeQueryKeys.rssFeeds(),
    queryFn: () => client.rssFeeds.list(),
    staleTime: 20_000,
  });

  const webhooksQuery = useQuery({
    queryKey: inkadeQueryKeys.ingestWebhooks(),
    queryFn: () => client.webhooks.list(),
    staleTime: 20_000,
  });

  const handleAddRss = async (): Promise<void> => {
    if (!rssUrl.trim()) return;
    setRssBusy(true);
    try {
      await client.rssFeeds.create({
        url: rssUrl.trim(),
        ...(rssTitle.trim() ? { title: rssTitle.trim() } : {}),
        ...(rssSpaceId ? { targetSpaceId: asSpaceId(rssSpaceId) } : {}),
      });
      setRssUrl("");
      setRssTitle("");
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() });
      showSuccessToast(t("ingestHub.rssAddedToast"));
    } catch (err) {
      showErrorToast(t("ingestHub.rssErrorToast"), err);
    } finally {
      setRssBusy(false);
    }
  };

  const handleSyncRss = async (feedId: RssFeedId | "all"): Promise<void> => {
    setSyncingFeedId(feedId);
    try {
      if (feedId === "all") {
        const list = await client.rssFeeds.syncAll();
        const created = list.reduce((sum, item) => sum + item.createdCount, 0);
        const skipped = list.reduce((sum, item) => sum + item.skippedCount, 0);
        showSuccessToast(t("ingestHub.rssSyncedToast", { created, skipped }));
      } else {
        const res = await client.rssFeeds.sync(feedId);
        showSuccessToast(
          t("ingestHub.rssSyncedToast", {
            created: res.createdCount,
            skipped: res.skippedCount,
          }),
        );
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() }),
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
      ]);
    } catch (err) {
      showErrorToast(t("ingestHub.rssErrorToast"), err);
    } finally {
      setSyncingFeedId(null);
    }
  };

  const handleDeleteRss = async (feedId: RssFeedId): Promise<void> => {
    try {
      await client.rssFeeds.delete(feedId);
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.rssFeeds() });
      showSuccessToast(t("ingestHub.rssDeletedToast"));
    } catch (err) {
      showErrorToast(t("ingestHub.rssErrorToast"), err);
    }
  };

  const handleCreateWebhook = async (): Promise<void> => {
    if (!webhookName.trim()) return;
    setWebhookBusy(true);
    try {
      const res = await client.webhooks.create({
        name: webhookName.trim(),
        tags: parseCommaTags(webhookTags),
      });
      setJustCreatedWebhook(res);
      setWebhookName("");
      setWebhookTags("");
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.ingestWebhooks() });
      showSuccessToast(t("ingestHub.webhookCreatedToast"));
    } catch (err) {
      showErrorToast(t("ingestHub.webhookErrorToast"), err);
    } finally {
      setWebhookBusy(false);
    }
  };

  const handleDeleteWebhook = async (id: IngestWebhookId): Promise<void> => {
    try {
      await client.webhooks.delete(id);
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.ingestWebhooks() });
      showSuccessToast(t("ingestHub.webhookDeletedToast"));
    } catch (err) {
      showErrorToast(t("ingestHub.webhookErrorToast"), err);
    }
  };

  const webhookFullUrl = justCreatedWebhook
    ? `${client.getConnectionConfig().baseUrl}${justCreatedWebhook.ingestPath}`
    : "";

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-foreground">{t("ingestHub.sectionTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("ingestHub.sectionDesc")}</p>
        </div>
        <SegmentedControl size="sm">
          <SegmentedControlItem
            data-pressed={ingestTab === "rss" ? "" : undefined}
            onClick={() => setIngestTab("rss")}
          >
            {t("ingestHub.tabRss")}
          </SegmentedControlItem>
          <SegmentedControlItem
            data-pressed={ingestTab === "webhooks" ? "" : undefined}
            onClick={() => setIngestTab("webhooks")}
          >
            {t("ingestHub.tabWebhooks")}
          </SegmentedControlItem>
          <SegmentedControlItem
            data-pressed={ingestTab === "audio" ? "" : undefined}
            onClick={() => setIngestTab("audio")}
          >
            {t("ingestHub.tabAudio")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      {ingestTab === "rss" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{t("ingestHub.rssDesc")}</p>
            <Button
              disabled={syncingFeedId === "all"}
              loading={syncingFeedId === "all"}
              onClick={() => void handleSyncRss("all")}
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
            <Select<string>
              onValueChange={(val) => setRssSpaceId(val ?? "")}
              value={rssSpaceId}
            >
              <SelectTrigger aria-label={t("importHub.targetSpaceLabel")} size="sm">
                <SelectValue>
                  {activeSpaces.find((s) => s.id === rssSpaceId)?.name ??
                    t("importHub.defaultSpaceAuto")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{t("importHub.defaultSpaceAuto")}</SelectItem>
                {activeSpaces.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              disabled={rssBusy || !rssUrl.trim()}
              loading={rssBusy}
              onClick={() => void handleAddRss()}
              size="sm"
              type="button"
              variant={rssUrl.trim() ? "default" : "outline"}
            >
              <RssIcon />
              <span>{rssBusy ? t("ingestHub.rssAddingBtn") : t("ingestHub.rssAddBtn")}</span>
            </Button>
          </div>

          {(rssFeedsQuery.data ?? []).length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              {t("ingestHub.rssEmpty")}
            </p>
          ) : (
            <div className="divide-y divide-border/70 rounded-lg border border-border">
              {(rssFeedsQuery.data ?? []).map((feed) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                  key={feed.id}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">{feed.title}</p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {feed.url}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {feed.lastFetchedAt
                        ? t("ingestHub.rssLastSynced", {
                            time: feed.lastFetchedAt.slice(0, 16).replace("T", " "),
                          })
                        : t("ingestHub.rssNeverSynced")}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      disabled={syncingFeedId === feed.id}
                      loading={syncingFeedId === feed.id}
                      onClick={() => void handleSyncRss(feed.id)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <RefreshIcon />
                      <span>
                        {syncingFeedId === feed.id
                          ? t("ingestHub.rssSyncingBtn")
                          : t("ingestHub.rssSyncNowBtn")}
                      </span>
                    </Button>
                    <Button
                      aria-label={t("ingestHub.rssDeleteBtn")}
                      onClick={() => void handleDeleteRss(feed.id)}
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
      )}

      {ingestTab === "webhooks" && (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">{t("ingestHub.webhookDesc")}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              onChange={(e) => setWebhookName(e.target.value)}
              placeholder={t("ingestHub.webhookNamePlaceholder")}
              size="sm"
              value={webhookName}
            />
            <Input
              onChange={(e) => setWebhookTags(e.target.value)}
              placeholder={t("ingestHub.webhookTagsPlaceholder")}
              size="sm"
              value={webhookTags}
            />
            <Button
              disabled={webhookBusy || !webhookName.trim()}
              loading={webhookBusy}
              onClick={() => void handleCreateWebhook()}
              size="sm"
              type="button"
            >
              <WebhookIcon />
              <span>
                {webhookBusy
                  ? t("ingestHub.webhookCreatingBtn")
                  : t("ingestHub.webhookCreateBtn")}
              </span>
            </Button>
          </div>

          {justCreatedWebhook && (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/35 bg-warning/10 p-3 text-xs">
              <p className="font-medium text-warning-foreground dark:text-warning">
                {t("ingestHub.webhookTokenWarning")}
              </p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-background/85 px-2 py-1 font-mono text-[11px] text-foreground">
                  {webhookFullUrl}
                </code>
                <Button
                  onClick={() => {
                    void navigator.clipboard?.writeText?.(webhookFullUrl);
                    showSuccessToast(t("ingestHub.webhookCopiedToast"));
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon />
                  <span>{t("ingestHub.webhookCopyUrlBtn")}</span>
                </Button>
              </div>
            </div>
          )}

          {(webhooksQuery.data ?? []).length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              {t("ingestHub.webhookEmpty")}
            </p>
          ) : (
            <div className="divide-y divide-border/70 rounded-lg border border-border">
              {(webhooksQuery.data ?? []).map((wh) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                  key={wh.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{wh.name}</span>
                      <Badge size="sm" variant="outline">
                        {t("ingestHub.webhookEndpointLabel", { prefix: wh.tokenPrefix })}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {wh.lastUsedAt
                        ? t("ingestHub.webhookLastUsed", {
                            time: wh.lastUsedAt.slice(0, 16).replace("T", " "),
                          })
                        : t("ingestHub.webhookNeverUsed")}
                    </p>
                  </div>
                  <Button
                    aria-label={t("ingestHub.webhookDeleteBtn")}
                    onClick={() => void handleDeleteWebhook(wh.id)}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <TrashBinMinimalisticIcon className="text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {ingestTab === "audio" && <BackupIngestAudioPanel />}
    </section>
  );
}
