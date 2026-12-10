import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaceSummary } from "@inkade/sdk/react";
import { SettingsGroup, SettingsSectionHeader, Skeleton, TagPill } from "@inkade/ui";
import { MoreHorizontalIcon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useState } from "react";
import { TagGovernanceDialog } from "./tags/TagGovernanceDialog.tsx";
import { TemplatesSettings } from "./TemplatesSettings.tsx";

const TAG_SKELETON_WIDTHS = ["w-14", "w-20", "w-16", "w-24", "w-12", "w-18"] as const;
const MAX_VISIBLE_TAGS = 60;

export function TagsTemplatesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const summaryQuery = useInkadeWorkspaceSummary();
  const tags = summaryQuery.data?.tags ?? [];
  const [governedTag, setGovernedTag] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-8">
      <SettingsSectionHeader
        description={t("settings.sectionTagsTemplatesDesc")}
        title={t("settings.sectionTagsTemplatesLabel")}
      />

      <div data-setting-id="tags-management">
        <SettingsGroup
          description={t("settings.tagsOverviewDesc")}
          title={t("settings.tagsOverviewTitle", { count: tags.length })}
        >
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
                {tags.slice(0, MAX_VISIBLE_TAGS).map((entry) => (
                  <span className="inline-flex items-center gap-0.5" key={entry.tag}>
                    <Link search={{ tag: entry.tag }} to="/library">
                      <TagPill count={entry.count} tag={entry.tag} />
                    </Link>
                    <button
                      aria-label={t("settings.tagsManageAria", { tag: entry.tag })}
                      className="inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
                      data-tag-manage={entry.tag}
                      onClick={() => setGovernedTag(entry.tag)}
                      title={t("settings.tagsManageTitle")}
                      type="button"
                    >
                      <MoreHorizontalIcon className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </SettingsGroup>
      </div>

      <TemplatesSettings embedded />

      <TagGovernanceDialog
        availableTags={tags.map((entry) => entry.tag)}
        onOpenChange={(open) => {
          if (!open) setGovernedTag(null);
        }}
        open={governedTag !== null}
        sourceTag={governedTag ?? ""}
      />
    </div>
  );
}
