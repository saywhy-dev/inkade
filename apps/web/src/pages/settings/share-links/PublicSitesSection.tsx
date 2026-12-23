import type { PublicSite } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeletePublicSiteMutation,
  useInkadeMutation,
  useInkadePublicSites,
  useSessionCapabilities,
} from "@inkade/client-runtime";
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
  presentUserFacingError,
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
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";
import { PUBLIC_SITE_SOURCE_TYPES } from "@inkade/core";

interface PublicSiteRowProps {
  readonly site: PublicSite;
  readonly canManage: boolean;
  readonly exporting: boolean;
  readonly deleting: boolean;
  readonly onExportZip: (site: PublicSite) => void;
  readonly onEdit: (site: PublicSite) => void;
  readonly onDelete: (site: PublicSite) => void;
}

function PublicSiteRow({
  site,
  canManage,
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
    <SettingRow
      badge={
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={site.enabled ? "success" : "outline"}>
            {site.enabled ? t("garden.statusLive") : t("garden.statusPaused")}
          </Badge>
          <Badge size="sm" variant="secondary">
            {site.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space ? t("garden.sourceSpace") : t("garden.sourceSavedView")}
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
        {canManage ? (
          <Button onClick={() => onEdit(site)} size="xs" variant="outline">
            <PencilIcon />
            <span>{t("garden.editButton")}</span>
          </Button>
        ) : null}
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
            {canManage ? (
              <>
                <MenuSeparator />
                <MenuItem disabled={deleting} onClick={() => onDelete(site)} variant="destructive">
                  <TrashIcon />
                  <span>{t("garden.deleteButton")}</span>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </SettingRow>
  );
}

export function PublicSitesSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canManageSites = capabilities.isUnrestrictedAdmin;
  const [gardenDialogOpen, setGardenDialogOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<PublicSite | null>(null);

  const publicSitesQuery = useInkadePublicSites();
  const publicSites = useMemo(() => {
  const raw = publicSitesQuery.data ? [...publicSitesQuery.data] : [];
  return raw.sort((a, b) => Number(b.enabled) - Number(a.enabled));
  }, [publicSitesQuery.data]);
  const liveCount = publicSites.filter((site) => site.enabled).length;
  const pausedCount = publicSites.length - liveCount;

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
          <div className="flex flex-wrap items-center gap-1.5">
            {publicSites.length > 0 ? (
              <Badge size="sm" variant="secondary">
                {t("garden.previewStatusCount", { live: liveCount, paused: pausedCount })}
              </Badge>
            ) : null}
            {canManageSites ? (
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
            ) : null}
          </div>
        }
        description={t("garden.sectionDesc")}
        title={t("garden.sectionTitle")}
      >
        {!canManageSites && !publicSitesQuery.isPending && !publicSitesQuery.isError ? (
          <SettingsReadOnlyNotice
            message={t("settings.panelAdminRequiredHint")}
            testId="public-sites-panel-readonly-hint"
          />
        ) : null}
        <SettingsPanelStateShell
          emptyIcon={<GlobeIcon className="size-4 shrink-0 text-muted-foreground/70" />}
          emptyLabel={t("garden.emptyList")}
          emptyTestId="public-sites-panel-empty"
          error={publicSitesQuery.error}
          errorTestId="public-sites-panel-error"
          isEmpty={publicSites.length === 0}
          isError={publicSitesQuery.isError}
          isPending={publicSitesQuery.isPending}
          onRetry={() => {
            void publicSitesQuery.refetch();
          }}
          skeleton={<SettingsGroupSkeleton rows={2} variant="share" />}
        >
          {publicSites.map((site) => (
            <PublicSiteRow
              canManage={canManageSites}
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
          ))}
        </SettingsPanelStateShell>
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
