import { useInkadeTranslation } from "@inkade/i18n";
import { SettingRow, SettingsGroup, SettingsSectionHeader } from "@inkade/ui/composites";
import { PlusIcon } from "@inkade/ui/icons";
import { Badge, Button, Textarea } from "@inkade/ui/primitives";
import { useEffect, useState } from "react";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

const BUILTIN_ADAPTER_NAMES = [
  "WeChat (mp.weixin.qq.com)",
  "Zhihu (zhihu.com)",
  "Xiaohongshu (xiaohongshu.com)",
  "Jike (web.okjike.com)",
  "Douban (douban.com)",
  "V2EX (v2ex.com)",
  "Xiaoyuzhou (xiaoyuzhoufm.com)",
  "Video Transcript (YouTube / Bilibili)",
] as const;

const COMMON_RICH_WEB_APPS = [
  "docs.google.com",
  "www.figma.com",
  "www.notion.so",
  "mail.google.com",
  "miro.com",
  "excalidraw.com",
] as const;

function parseDomainsText(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\r\n,]+/)
        .map((line) => line.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export interface OptionsSitesSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
}

export function OptionsSitesSection({ capture, onUpdatePatch }: OptionsSitesSectionProps) {
  const { t } = useInkadeTranslation();
  const [domainsDraft, setDomainsDraft] = useState(() =>
    capture.disabledToolbarDomains.join("\n"),
  );

  useEffect(() => {
    setDomainsDraft(capture.disabledToolbarDomains.join("\n"));
  }, [capture.disabledToolbarDomains]);

  const commitDomains = (raw: string) => {
    const parsed = parseDomainsText(raw);
    onUpdatePatch({ disabledToolbarDomains: parsed });
  };

  const handleAddCommonApps = () => {
    const merged = [
      ...new Set([...parseDomainsText(domainsDraft), ...COMMON_RICH_WEB_APPS]),
    ];
    setDomainsDraft(merged.join("\n"));
    onUpdatePatch({ disabledToolbarDomains: merged });
  };

  return (
    <div className="flex flex-col gap-5">
      <SettingsSectionHeader
        description={t("clipper.optionsSiteRulesDesc")}
        title={t("clipper.optionsSiteRulesTitle")}
      />

      <SettingsGroup>
        <SettingRow
          layout="vertical"
          settingId="builtin-site-adapters"
          title={t("clipper.optionsBuiltInAdaptersLabel", {
            count: BUILTIN_ADAPTER_NAMES.length,
          })}
        >
          <div className="flex flex-wrap gap-1.5">
            {BUILTIN_ADAPTER_NAMES.map((adapter) => (
              <Badge key={adapter} size="sm" variant="secondary">
                {adapter}
              </Badge>
            ))}
          </div>
        </SettingRow>

        <SettingRow
          description={t("clipper.optionsDisabledDomainsDesc")}
          layout="vertical"
          settingId="disabled-toolbar-domains"
          title={t("clipper.optionsDisabledDomainsLabel")}
        >
          <div className="flex w-full flex-col gap-2">
            <Textarea
              className="min-h-24 w-full font-mono text-xs"
              id="opt-disabled-domains"
              onBlur={() => commitDomains(domainsDraft)}
              onChange={(e) => setDomainsDraft(e.target.value)}
              placeholder={t("clipper.optionsDisabledDomainsPlaceholder")}
              size="sm"
              value={domainsDraft}
            />
            <div className="flex justify-end">
              <Button onClick={handleAddCommonApps} size="xs" type="button" variant="outline">
                <PlusIcon className="size-3" />
                <span>{t("clipper.optionsAddCommonBlockedBtn")}</span>
              </Button>
            </div>
          </div>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
