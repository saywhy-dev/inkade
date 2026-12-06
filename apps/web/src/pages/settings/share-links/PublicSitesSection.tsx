import type { PublicSite } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeletePublicSiteMutation,
  useInkadeClient,
  useInkadePublicSites,
} from "@inkade/sdk/react";
import { Badge, Button, CopyButton, SettingsGroup } from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { GlobeIcon } from "@solar-icons/react/linear/globe";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { useMutation } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import {
  buildGardenPublicUrl,
  buildGardenRssUrl,
  DigitalGardenDialog,
} from "../../../components/DigitalGardenDialog.tsx";
import { openExternalUrlWithHostFallback } from "../../../features/shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { downloadBinaryFile } from "../../../lib/download.ts";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";

export function PublicSitesSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [gardenDialogOpen, setGardenDialogOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<PublicSite | null>(null);

  const publicSitesQuery = useInkadePublicSites();
  const publicSites = useMemo(() => publicSitesQuery.data ?? [], [publicSitesQuery.data]);

  const deleteSiteMutation = useDeletePublicSiteMutation({
    onSuccess: () => inkadeNotifier.success(t("garden.deletedToast")),
    onError: (err) => inkadeNotifier.error(t("garden.deleteFailedToast"), err),
  });

  const exportZipMutation = useMutation({
    mutationFn: async (site: PublicSite) => {
      const bytes = await client.publicSites.exportZip(site.id);
      downloadBinaryFile(bytes, `${site.slug}-garden.zip`, "application/zip");
    },
    onSuccess: () => inkadeNotifier.success(t("garden.exportedToast")),
    onError: (err) => inkadeNotifier.error(t("garden.exportFailedToast"), err),
  });

  return (
    <>
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="space-y-0.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t("garden.sectionTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">{t("garden.sectionDesc")}</p>
          </div>
          <Button
            onClick={() => {
              setEditingSite(null);
              setGardenDialogOpen(true);
            }}
            size="xs"
            variant="outline"
          >
            <AddIcon />
            <span>{t("garden.createButton")}</span>
          </Button>
        </div>

        <SettingsGroup>
          {publicSitesQuery.isPending ? (
            <SettingsGroupSkeleton rows={2} variant="share" />
          ) : publicSites.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              {t("garden.emptyList")}
            </div>
          ) : (
            publicSites.map((site) => (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" key={site.id}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <GlobeIcon className="size-3.5 text-primary" />
                    <span className="truncate text-sm font-medium text-foreground">{site.title}</span>
                    <Badge size="sm" variant={site.enabled ? "default" : "outline"}>
                      {site.enabled ? t("garden.statusLive") : t("garden.statusPaused")}
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      {site.sourceType === "space"
                        ? t("garden.sourceSpace")
                        : t("garden.sourceSavedView")}
                    </Badge>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                    {`/site/${site.slug}`}
                    {site.subtitle ? ` · ${site.subtitle}` : ""}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <CopyButton
                    label={t("garden.copyUrlButton")}
                    showLabel
                    size="xs"
                    value={buildGardenPublicUrl(site.slug)}
                    variant="outline"
                  />
                  {site.enableRss ? (
                    <CopyButton
                      label={t("garden.copyRssButton")}
                      showLabel
                      size="xs"
                      value={buildGardenRssUrl(site.slug)}
                      variant="outline"
                    />
                  ) : null}
                  <Button
                    onClick={() => openExternalUrlWithHostFallback(buildGardenPublicUrl(site.slug))}
                    size="xs"
                    variant="ghost"
                  >
                    <SquareTopDownIcon />
                    <span>{t("garden.openPublicButton")}</span>
                  </Button>
                  <Button
                    loading={exportZipMutation.isPending && exportZipMutation.variables?.id === site.id}
                    onClick={() => exportZipMutation.mutate(site)}
                    size="xs"
                    variant="secondary"
                  >
                    <DownloadIcon />
                    <span>{t("garden.exportZipButton")}</span>
                  </Button>
                  <Button
                    onClick={() => {
                      setEditingSite(site);
                      setGardenDialogOpen(true);
                    }}
                    size="xs"
                    variant="ghost"
                  >
                    <Pen2Icon />
                    <span>{t("garden.editButton")}</span>
                  </Button>
                  <Button
                    loading={deleteSiteMutation.isPending}
                    onClick={() => deleteSiteMutation.mutate(site.id)}
                    size="xs"
                    variant="destructive-outline"
                  >
                    <TrashBinMinimalisticIcon />
                    <span>{t("garden.deleteButton")}</span>
                  </Button>
                </div>
              </div>
            ))
          )}
        </SettingsGroup>
      </section>

      <DigitalGardenDialog
        initialSite={editingSite}
        onOpenChange={setGardenDialogOpen}
        open={gardenDialogOpen}
      />
    </>
  );
}
