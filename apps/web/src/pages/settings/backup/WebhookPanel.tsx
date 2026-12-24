import {
  type CreateIngestWebhookResponse,
  type IngestWebhookId,
} from "@inkade/core";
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
  presentUserFacingError,
  SettingRow,
  TagChipsInput,
  WebhookIcon,
} from "@inkade/ui";
import { CopyIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { copyTextWithHostFallback } from "../../../features/shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "../settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

type IngestWebhookItem = Awaited<ReturnType<ReturnType<typeof useInkadeClient>["webhooks"]["list"]>>[number];

function WebhookList({
  webhooks,
  canManage,
  deleting,
  onDelete,
}: {
  readonly webhooks: readonly IngestWebhookItem[];
  readonly canManage: boolean;
  readonly deleting: boolean;
  readonly onDelete: (id: IngestWebhookId) => Promise<unknown>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const deleteConfirm = usePendingConfirm<IngestWebhookItem>(
    (wh) => onDelete(wh.id),
    { externalPending: deleting },
  );
  return (
    <>
    <div className="divide-y divide-border/70">
      {webhooks.map((wh) => (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" key={wh.id}>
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
                    time: formatTimestamp(wh.lastUsedAt, { variant: "local-short" }),
                  })
                : t("ingestHub.webhookNeverUsed")}
            </p>
          </div>
          {canManage ? (
            <Button
              aria-label={t("ingestHub.webhookDeleteBtn")}
              disabled={deleteConfirm.pending}
              onClick={() => deleteConfirm.requestOpen(wh)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <TrashIcon className="text-destructive-text" />
            </Button>
          ) : null}
        </div>
      ))}
    </div>
    <ConfirmActionDialog
      confirmLabel={t("common.delete")}
      description={t("ingestHub.webhookDeleteConfirmDesc")}
      destructive
      onConfirm={deleteConfirm.confirm}
      onOpenChange={deleteConfirm.handleOpenChange}
      open={deleteConfirm.open}
      pending={deleteConfirm.pending}
      testId="webhook-delete-confirm"
      title={t("ingestHub.webhookDeleteConfirmTitle")}
    />
    </>
  );
}

function WebhookJustCreatedBanner({
  webhookFullUrl,
  onCopy,
}: {
  readonly webhookFullUrl: string;
  readonly onCopy: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs">
      <p className="font-medium text-warning-text">{t("ingestHub.webhookTokenWarning")}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-background/85 px-2 py-1 font-mono text-[11px] text-foreground">
          {webhookFullUrl}
        </code>
        <Button onClick={onCopy} size="xs" type="button" variant="outline">
          <CopyIcon />
          <span>{t("ingestHub.webhookCopyUrlBtn")}</span>
        </Button>
      </div>
    </div>
  );
}

function WebhookCreateDialog({
  open,
  onOpenChange,
  webhookName,
  onNameChange,
  webhookTags,
  onTagsChange,
  pending,
  onCreate,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly webhookName: string;
  readonly onNameChange: (val: string) => void;
  readonly webhookTags: readonly string[];
  readonly onTagsChange: (val: readonly string[]) => void;
  readonly pending: boolean;
  readonly onCreate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ingestHub.webhookCreateBtn")}</DialogTitle>
          <DialogDescription>{t("ingestHub.webhookDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <Input
            aria-label={t("ingestHub.webhookNamePlaceholder")}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder={t("ingestHub.webhookNamePlaceholder")}
            size="sm"
            value={webhookName}
          />
          <TagChipsInput
            onChange={onTagsChange}
            placeholder={t("ingestHub.webhookTagsPlaceholder")}
            tags={webhookTags}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            disabled={pending || !webhookName.trim()}
            loading={pending}
            onClick={onCreate}
            size="sm"
            type="button"
          >
            <WebhookIcon className="size-3.5" />
            <span>
              {pending ? t("ingestHub.webhookCreatingBtn") : t("ingestHub.webhookCreateBtn")}
            </span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function WebhookPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const capabilities = useSessionCapabilities();
  const canManageWebhooks = capabilities.isUnrestrictedAdmin;
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [webhookName, setWebhookName] = useState("");
  const [webhookTags, setWebhookTags] = useState<readonly string[]>([]);
  const [justCreatedWebhook, setJustCreatedWebhook] =
    useState<CreateIngestWebhookResponse | null>(null);

  const webhooksQuery = useQuery({
    queryKey: inkadeQueryKeys.ingestWebhooks(),
    queryFn: () => client.webhooks.list(),
    staleTime: 20_000,
  });

  const createMutation = useInkadeMutation(
    {
      mutationFn: (sdkClient) =>
        sdkClient.webhooks.create({
          name: webhookName.trim(),
          tags: [...webhookTags],
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.ingestWebhookChanged(queryClient),
    },
    {
      onSuccess: (res) => {
        setJustCreatedWebhook(res);
        setWebhookName("");
        setWebhookTags([]);
        setDialogOpen(false);
        inkadeNotifier.success(t("ingestHub.webhookCreatedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("ingestHub.webhookErrorToast"), err),
    },
  );

  const deleteMutation = useInkadeMutation(
    {
      mutationFn: (sdkClient, id: IngestWebhookId) => sdkClient.webhooks.delete(id),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.ingestWebhookChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("ingestHub.webhookDeletedToast")),
      onError: (err) => inkadeNotifier.error(t("ingestHub.webhookErrorToast"), err),
    },
  );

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
        presentUserFacingError(undefined, {
          notifier: inkadeNotifier,
          title: t("controlUi.copyFailed"),
          fallbackDescription: t("common.pleaseRetry"),
        });
      }
    } catch (err) {
      inkadeNotifier.error(t("controlUi.copyFailed"), err);
    }
  };

  return (
    <div ref={(el) => registry?.registerSettingAnchor("integrations-webhook", el)}>
      <SettingRow
        badge={
          webhooks.length > 0 ? (
            <Badge size="sm" variant="secondary">
              {webhooks.length}
            </Badge>
          ) : null
        }
        description={t("ingestHub.webhookDesc")}
        highlighted={highlightedSettingId === "integrations-webhook"}
        layout="vertical"
        settingId="integrations-webhook"
        title={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <WebhookIcon className="size-4 text-muted-foreground" />
              <span>{t("ingestHub.tabWebhooks")}</span>
            </span>
            {canManageWebhooks ? (
              <Button onClick={() => setDialogOpen(true)} size="xs" type="button" variant="outline">
                <PlusIcon className="size-3.5" />
                <span>{t("ingestHub.webhookCreateBtn")}</span>
              </Button>
            ) : null}
          </div>
        }
      >
        {justCreatedWebhook ? (
          <WebhookJustCreatedBanner
            onCopy={() => void handleCopyWebhookUrl()}
            webhookFullUrl={webhookFullUrl}
          />
        ) : null}

        {!canManageWebhooks && !webhooksQuery.isPending && !webhooksQuery.isError ? (
          <SettingsReadOnlyNotice
            message={t("settings.panelAdminRequiredHint")}
            testId="webhook-panel-readonly-hint"
          />
        ) : null}

        <SettingsPanelStateShell
          embedded={false}
          emptyContent={
            <p className="text-xs text-muted-foreground" data-testid="webhook-panel-empty">
              {t("ingestHub.webhookEmpty")}
            </p>
          }
          error={webhooksQuery.error}
          errorTestId="webhook-panel-error"
          isEmpty={webhooks.length === 0}
          isError={webhooksQuery.isError}
          isPending={webhooksQuery.isPending}
          onRetry={() => {
            void webhooksQuery.refetch();
          }}
          skeleton={<SettingsGroupSkeleton rows={2} variant="share" />}
        >
          <WebhookList
            canManage={canManageWebhooks}
            deleting={deleteMutation.isPending}
            onDelete={(id) => deleteMutation.mutateAsync(id)}
            webhooks={webhooks}
          />
        </SettingsPanelStateShell>
      </SettingRow>

      <WebhookCreateDialog
        onCreate={() => createMutation.mutate(undefined)}
        onNameChange={setWebhookName}
        onOpenChange={setDialogOpen}
        onTagsChange={setWebhookTags}
        open={dialogOpen}
        pending={createMutation.isPending}
        webhookName={webhookName}
        webhookTags={webhookTags}
      />
    </div>
  );
}
