import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaceSummary } from "@inkade/sdk/react";
import { SettingsGroup, SettingsSectionHeader, Skeleton, TagPill } from "@inkade/ui";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { TemplatesSettings } from "./TemplatesSettings.tsx";

const TAG_SKELETON_WIDTHS = ["w-14", "w-20", "w-16", "w-24", "w-12", "w-18"] as const;

export function TagsTemplatesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const summaryQuery = useInkadeWorkspaceSummary();
  const tags = summaryQuery.data?.tags ?? [];

  return (
    <div className="flex flex-col gap-8">
      <SettingsSectionHeader
        description={t("settings.sectionTagsTemplatesDesc")}
        title={t("settings.sectionTagsTemplatesLabel")}
      />

      <SettingsGroup title={t("settings.tagsOverviewTitle", { count: tags.length })}>
        <div className="px-4 py-3.5 sm:px-5">
          {summaryQuery.isPending ? (
            <div aria-busy="true" className="flex flex-wrap gap-1.5">
              {TAG_SKELETON_WIDTHS.map((wClass, idx) => (
                <Skeleton className={`h-5 rounded-full ${wClass}`} key={idx} />
              ))}
            </div>
          ) : tags.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("settings.tagsOverviewEmpty")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {tags.slice(0, 60).map((entry) => (
                <Link key={entry.tag} search={{ tag: entry.tag }} to="/library">
                  <TagPill count={entry.count} tag={entry.tag} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <TemplatesSettings />
    </div>
  );
}
