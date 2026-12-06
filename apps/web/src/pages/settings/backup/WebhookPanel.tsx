import {
  type CreateIngestWebhookResponse,
  type IngestWebhookId,
  parseTagListInput,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button, Input, WebhookIcon } from "@inkade/ui";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { copyTextWithHostFallback } from "../../../features/shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";

export function WebhookPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const [webhookName, setWebhookName] = useState("");
  const [webhookTags, setWebhookTags] = useState("");
  const [justCreatedWebhook, setJustCreatedWebhook] =
    useState<CreateIngestWebhookResponse | null>(null);

  const webhooksQuery = useQuery({
    queryKey: inkadeQueryKeys.ingestWebhooks(),
    queryFn: () => client.webhooks.list(),
    staleTime: 20_000,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      client.webhooks.create({
        name: webhookName.trim(),
        tags: parseTagListInput(webhookTags),
      }),
    onSuccess: async (res) => {
      setJustCreatedWebhook(res);
      setWebhookName("");
      setWebhookTags("");
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.ingestWebhooks() });
      inkadeNotifier.success(t("ingestHub.webhookCreatedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.webhookErrorToast"), err),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: IngestWebhookId) => client.webhooks.delete(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.ingestWebhooks() });
      inkadeNotifier.success(t("ingestHub.webhookDeletedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.webhookErrorToast"), err),
  });

  const webhookFullUrl = justCreatedWebhook
    ? `${client.getConnectionConfig().baseUrl}${justCreatedWebhook.ingestPath}`
    : "";
  const webhooks = webhooksQuery.data ?? [];

  const handleCopyWebhookUrl = async (): Promise<void> => {
    try {
      const copied = await copyTextWithHostFallback(webhookFullUrl);
      if (copied) {
        inkadeNotifier.success(t("ingestHub.webhookCopiedToast"));
      } else {
        inkadeNotifier.error(t("controlUi.copyFailed"), t("common.pleaseRetry"));
      }
    } catch (err) {
      inkadeNotifier.error(t("controlUi.copyFailed"), err);
    }
  };

  return (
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
          disabled={createMutation.isPending || !webhookName.trim()}
          loading={createMutation.isPending}
          onClick={() => createMutation.mutate()}
          size="sm"
          type="button"
        >
          <WebhookIcon />
          <span>
            {createMutation.isPending ? t("ingestHub.webhookCreatingBtn") : t("ingestHub.webhookCreateBtn")}
          </span>
        </Button>
      </div>

      {justCreatedWebhook && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/35 bg-warning/10 p-3 text-xs">
          <p className="font-medium text-warning-text">{t("ingestHub.webhookTokenWarning")}</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-background/85 px-2 py-1 font-mono text-[11px] text-foreground">
              {webhookFullUrl}
            </code>
            <Button onClick={() => void handleCopyWebhookUrl()} size="xs" type="button" variant="outline">
              <CopyIcon />
              <span>{t("ingestHub.webhookCopyUrlBtn")}</span>
            </Button>
          </div>
        </div>
      )}

      {webhooks.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          {t("ingestHub.webhookEmpty")}
        </p>
      ) : (
        <div className="divide-y divide-border/70 rounded-lg border border-border">
          {webhooks.map((wh) => (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs" key={wh.id}>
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
                        time: formatTimestamp(wh.lastUsedAt, { variant: "iso-short" }),
                      })
                    : t("ingestHub.webhookNeverUsed")}
                </p>
              </div>
              <Button
                aria-label={t("ingestHub.webhookDeleteBtn")}
                onClick={() => deleteMutation.mutate(wh.id)}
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
  );
}
