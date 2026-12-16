import type { PublicSite } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeletePublicSiteMutation,
  useInkadeMutation,
  useInkadePublicSites,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import {
  DownloadIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RssIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  buildGardenPublicUrl,
  buildGardenRssUrl,
  DigitalGardenDialog,
} from "../../../components/DigitalGardenDialog.tsx";
import {
  copyTextWithHostFallback,
  openExternalUrlWithHostFallback,
} from "../../../features/shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { downloadBinaryFile } from "../../../lib/download.ts";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

interface PublicSiteRowProps {
  readonly site: PublicSite;
  readonly exporting: boolean;
  readonly deleting: boolean;
  readonly onExportZip: (site: PublicSite) => void;
  readonly onEdit: (site: PublicSite) => void;
  readonly onDelete: (site: PublicSite) => void;
}

function PublicSiteRow({
  site,
  exporting,
  deleting,
  onExportZip,
  onEdit,
  onDelete,
}: PublicSiteRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const publicUrl = buildGardenPublicUrl(site.slug);
  const rssUrl = buildGardenRssUrl(site.slug);

  const handleCopyRss = async (): Promise<void> => {
    try {
      const ok = await copyTextWithHostFallback(rssUrl);
      if (ok) {
        inkadeNotifier.success(t("garden.copiedRssToast"));
      } else {
        inkadeNotifier.error(t("controlUi.copyFailed"), t("common.pleaseRetry"));
      }
    } catch (err) {
      inkadeNotifier.error(t("controlUi.copyFailed"), err);
    }
  };

  return (
    <SettingRow
      badge={
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={site.enabled ? "default" : "outline"}>
            {site.enabled ? t("garden.statusLive") : t("garden.statusPaused")}
          </Badge>
          <Badge size="sm" variant="secondary">
            {site.sourceType === "space" ? t("garden.sourceSpace") : t("garden.sourceSavedView")}
          </Badge>
        </div>
      }
      description={
        <span className="font-mono text-[11px]">
          {`/site/${site.slug}`}
          {site.subtitle ? ` · ${site.subtitle}` : ""}
        </span>
      }
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <GlobeIcon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">{site.title}</span>
        </span>
      }
    >
      <div className="flex shrink-0 items-center gap-1.5">
        <CopyButton label={t("garden.copyUrlButton")} showLabel size="xs" value={publicUrl} variant="outline" />
        <Button onClick={() => onEdit(site)} size="xs" variant="outline">
          <PencilIcon />
          <span>{t("garden.editButton")}</span>
        </Button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label={t("common.moreActions")}
                size="icon-xs"
                title={t("common.moreActions")}
                variant="ghost"
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => openExternalUrlWithHostFallback(publicUrl)}>
              <ExternalLinkIcon />
              <span>{t("garden.openPublicButton")}</span>
            </MenuItem>
            {site.enableRss ? (
              <MenuItem onClick={() => void handleCopyRss()}>
                <RssIcon />
                <span>{t("garden.copyRssButton")}</span>
              </MenuItem>
            ) : null}
            <MenuItem disabled={exporting} onClick={() => onExportZip(site)}>
              <DownloadIcon />
              <span>{t("garden.exportZipButton")}</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem disabled={deleting} onClick={() => onDelete(site)} variant="destructive">
              <TrashIcon />
              <span>{t("garden.deleteButton")}</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </SettingRow>
  );
}

export function PublicSitesSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [gardenDialogOpen, setGardenDialogOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<PublicSite | null>(null);

  const publicSitesQuery = useInkadePublicSites();
  const publicSites = useMemo(() => publicSitesQuery.data ?? [], [publicSitesQuery.data]);

  const deleteSiteMutation = useDeletePublicSiteMutation({
    onSuccess: () => inkadeNotifier.success(t("garden.deletedToast")),
    onError: (err) => inkadeNotifier.error(t("garden.deleteFailedToast"), err),
  });
  const deleteConfirm = usePendingConfirm<PublicSite>(
    (site) => deleteSiteMutation.mutateAsync(site.id),
    { externalPending: deleteSiteMutation.isPending },
  );

  const exportZipMutation = useInkadeMutation(
    {
      mutationFn: async (client, site: PublicSite) => {
        const bytes = await client.publicSites.exportZip(site.id);
        downloadBinaryFile(bytes, `${site.slug}-garden.zip`, "application/zip");
      },
    },
    {
      onSuccess: () => inkadeNotifier.success(t("garden.exportedToast")),
      onError: (err) => inkadeNotifier.error(t("garden.exportFailedToast"), err),
    },
  );

  return (
    <>
      <SettingsGroup
        action={
          <Button
            onClick={() => {
              setEditingSite(null);
              setGardenDialogOpen(true);
            }}
            size="xs"
            variant="outline"
          >
            <PlusIcon />
            <span>{t("garden.createButton")}</span>
          </Button>
        }
        description={t("garden.sectionDesc")}
        title={t("garden.sectionTitle")}
      >
        {publicSitesQuery.isPending ? <SettingsGroupSkeleton rows={2} variant="share" /> : null}
        {!publicSitesQuery.isPending && publicSites.length === 0 ? (
          <div className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5">
            <GlobeIcon className="size-4 shrink-0 text-muted-foreground/70" />
            <span>{t("garden.emptyList")}</span>
          </div>
        ) : null}
        {!publicSitesQuery.isPending && publicSites.length > 0
          ? publicSites.map((site) => (
              <PublicSiteRow
                deleting={deleteConfirm.pending}
                exporting={exportZipMutation.isPending && exportZipMutation.variables?.id === site.id}
                key={site.id}
                onDelete={deleteConfirm.requestOpen}
                onEdit={(target) => {
                  setEditingSite(target);
                  setGardenDialogOpen(true);
                }}
                onExportZip={(target) => exportZipMutation.mutate(target)}
                site={site}
              />
            ))
          : null}
      </SettingsGroup>

      <DigitalGardenDialog initialSite={editingSite} onOpenChange={setGardenDialogOpen} open={gardenDialogOpen} />
      <ConfirmActionDialog
        confirmLabel={t("garden.deleteButton")}
        description={t("garden.deleteConfirmDesc", { name: deleteConfirm.target?.title ?? "" })}
        destructive
        onConfirm={deleteConfirm.confirm}
        onOpenChange={deleteConfirm.handleOpenChange}
        open={deleteConfirm.open}
        pending={deleteConfirm.pending}
        testId="public-site-delete-confirm"
        title={t("garden.deleteConfirmTitle")}
      />
    </>
  );
}
