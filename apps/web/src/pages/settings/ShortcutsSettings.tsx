import { useInkadeTranslation } from "@inkade/i18n";
import { Input, KbdChordGroup, SettingsEmptyCard, SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import type React from "react";
import { useMemo, useState } from "react";
import {
  type ShortcutSettingsCategory,
  WORKSPACE_SHORTCUT_SPECS,
} from "../../features/shell/workspace-commands.ts";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";
import type { SettingsTranslationKey } from "./types.ts";

const CATEGORY_ORDER: readonly ShortcutSettingsCategory[] = [
  "navigation",
  "outliner",
  "editor",
  "review",
];

const CATEGORY_TITLE_KEYS: Readonly<Record<ShortcutSettingsCategory, SettingsTranslationKey>> = {
  navigation: "settings.shortcutCatNavigation",
  outliner: "settings.shortcutCatOutliner",
  editor: "settings.shortcutCatEditor",
  review: "settings.shortcutCatReviewCenter",
};

const SETTINGS_SHORTCUT_SPECS = WORKSPACE_SHORTCUT_SPECS.filter(
  (item): item is (typeof WORKSPACE_SHORTCUT_SPECS)[number] & {
    readonly settingsCategory: ShortcutSettingsCategory;
  } => item.settingsCategory !== undefined,
);

export function ShortcutsSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [search, setSearch] = useState("");

  const filteredByCategory = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matched = SETTINGS_SHORTCUT_SPECS.filter((item) => {
      if (!query) return true;
      const label = t(item.settingsLabelKey ?? item.labelKey).toLowerCase();
      const keyStr = item.keys.join(" ").toLowerCase();
      return label.includes(query) || keyStr.includes(query);
    });

    return CATEGORY_ORDER.map((category) => ({
      category,
      items: matched.filter((item) => item.settingsCategory === category),
    })).filter((group) => group.items.length > 0);
  }, [search, t]);

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionShortcutsDesc")}
        title={t("settings.sectionShortcutsLabel")}
      />

      <SettingsGroup title={t("settings.motionGroupTitle")}>
        <DescriptorSettingRows group="shortcuts-behavior" />
      </SettingsGroup>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-foreground">
              {t("settings.shortcutsSheetTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("settings.shortcutsSheetDesc")}
            </p>
          </div>
          <div className="w-full sm:w-56">
            <Input
              aria-label={t("settings.shortcutsSearchPlaceholder")}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("settings.shortcutsSearchPlaceholder")}
              size="sm"
              startAddon={<MagnifierIcon />}
              value={search}
            />
          </div>
        </div>

        {filteredByCategory.length === 0 ? (
          <SettingsEmptyCard title={t("settings.shortcutsNoResults")} />
        ) : (
          <div className="flex flex-col gap-4">
            {filteredByCategory.map(({ category, items }) => (
              <SettingsGroup key={category} title={t(CATEGORY_TITLE_KEYS[category])}>
                {items.map((item) => (
                  <div
                    className="flex items-center justify-between gap-4 px-4 py-2.5 sm:px-5"
                    key={item.id}
                  >
                    <span className="text-sm text-foreground">
                      {t(item.settingsLabelKey ?? item.labelKey)}
                    </span>
                    <KbdChordGroup className="shrink-0" keys={item.keys} />
                  </div>
                ))}
              </SettingsGroup>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
