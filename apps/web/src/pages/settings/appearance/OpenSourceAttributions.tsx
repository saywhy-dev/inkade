import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SettingRow, SettingsGroup } from "@inkade/ui";
import { ExternalLinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { openExternalUrlWithHostFallback } from "../../../features/shell/embed-host-bridge.ts";
import type { SettingsTranslationKey } from "../types.ts";

interface AttributionSpec {
  readonly key: string;
  readonly titleKey: SettingsTranslationKey;
  readonly descKey: SettingsTranslationKey;
  readonly badgeKey: SettingsTranslationKey;
  readonly badgeVariant: "info" | "secondary";
  readonly repoUrl: string;
  readonly licenseUrl?: string | undefined;
}

const ATTRIBUTION_ITEMS: readonly AttributionSpec[] = [
  {
    key: "solar",
    titleKey: "settings.openSourceSolarTitle",
    descKey: "settings.openSourceSolarDesc",
    badgeKey: "settings.openSourceCcBy4Badge",
    badgeVariant: "info",
    repoUrl: "https://github.com/480-Design/Solar-Icon-Set",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  },
  {
    key: "lucide",
    titleKey: "settings.openSourceLucideTitle",
    descKey: "settings.openSourceLucideDesc",
    badgeKey: "settings.openSourceIscBadge",
    badgeVariant: "secondary",
    repoUrl: "https://github.com/lucide-icons/lucide",
  },
  {
    key: "phosphor",
    titleKey: "settings.openSourcePhosphorTitle",
    descKey: "settings.openSourcePhosphorDesc",
    badgeKey: "settings.openSourceMitBadge",
    badgeVariant: "secondary",
    repoUrl: "https://github.com/phosphor-icons/react",
  },
  {
    key: "pixelart",
    titleKey: "settings.openSourcePixelTitle",
    descKey: "settings.openSourcePixelDesc",
    badgeKey: "settings.openSourceMitBadge",
    badgeVariant: "secondary",
    repoUrl: "https://github.com/halfmage/pixelarticons",
  },
  {
    key: "kubai",
    titleKey: "settings.openSourceKubaiTitle",
    descKey: "settings.openSourceKubaiDesc",
    badgeKey: "settings.openSourceMitBadge",
    badgeVariant: "secondary",
    repoUrl: "https://github.com/kubai087/kubai-icons",
  },
  {
    key: "lobe",
    titleKey: "settings.openSourceLobeTitle",
    descKey: "settings.openSourceLobeDesc",
    badgeKey: "settings.openSourceMitBadge",
    badgeVariant: "secondary",
    repoUrl: "https://github.com/lobehub/lobe-icons",
  },
];

export function OpenSourceAttributions(): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingsGroup
      description={t("settings.openSourceGroupDesc")}
      title={t("settings.openSourceGroupTitle")}
    >
      {ATTRIBUTION_ITEMS.map((item) => (
        <SettingRow
          badge={
            <Badge size="sm" variant={item.badgeVariant}>
              {t(item.badgeKey)}
            </Badge>
          }
          description={t(item.descKey)}
          key={item.key}
          title={t(item.titleKey)}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {item.licenseUrl ? (
              <Button
                render={
                  <a
                    href={item.licenseUrl}
                    onClick={(event) => {
                      event.preventDefault();
                      openExternalUrlWithHostFallback(item.licenseUrl!);
                    }}
                    rel="noopener noreferrer"
                    target="_blank"
                  />
                }
                size="xs"
                variant="outline"
              >
                <ExternalLinkIcon />
                <span>{t("settings.openSourceLicenseLink")}</span>
              </Button>
            ) : null}
            <Button
              render={
                <a
                  href={item.repoUrl}
                  onClick={(event) => {
                    event.preventDefault();
                    openExternalUrlWithHostFallback(item.repoUrl);
                  }}
                  rel="noopener noreferrer"
                  target="_blank"
                />
              }
              size="xs"
              variant="outline"
            >
              <ExternalLinkIcon />
              <span>{t("settings.openSourceRepoLink")}</span>
            </Button>
          </div>
        </SettingRow>
      ))}
    </SettingsGroup>
  );
}
