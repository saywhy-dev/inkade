import { filterSettingsItems } from "./descriptors.ts";
import {
  filterSettingsSections,
  getSettingsSectionEntry,
  groupSettingsSections,
  type SettingsSectionEntry,
} from "./registry.ts";
import type { SettingsGroupId, SettingsItemMeta, SettingsSectionMeta } from "./types.ts";

export interface SettingsSearchViewModel {
  readonly matchingItems: readonly SettingsItemMeta[];
  readonly filteredSections: readonly SettingsSectionEntry[];
  readonly groupedSections: ReadonlyArray<{
    readonly group: SettingsGroupId;
    readonly items: readonly SettingsSectionEntry[];
  }>;
}

export function computeSettingsSearchViewModel({
  query,
  getSectionText,
  getItemText,
}: {
  readonly query: string;
  readonly getSectionText?: ((meta: SettingsSectionMeta) => string) | undefined;
  readonly getItemText?: ((item: SettingsItemMeta) => string) | undefined;
}): SettingsSearchViewModel {
  const matchingItems = filterSettingsItems(query, getItemText);
  const directSections = filterSettingsSections(query, getSectionText);

  if (!query.trim()) {
    return {
      matchingItems,
      filteredSections: directSections,
      groupedSections: groupSettingsSections(directSections),
    };
  }

  const matchedSectionIds = new Set(matchingItems.map((item) => item.sectionId));
  const directIds = new Set(directSections.map((section) => section.id));
  const missingSections = [...matchedSectionIds]
    .filter((id) => !directIds.has(id))
    .map((id) => getSettingsSectionEntry(id));

  const filteredSections = [...directSections, ...missingSections];
  return {
    matchingItems,
    filteredSections,
    groupedSections: groupSettingsSections(filteredSections),
  };
}
