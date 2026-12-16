import { filterSettingsItems } from "./descriptors.ts";
import {
  filterSettingsSections,
  getSettingsSectionEntry,
  getSettingsSectionsForTrack,
  groupSettingsSections,
  type SettingsSectionEntry,
} from "./registry.ts";
import type { SettingsGroupId, SettingsItemMeta, SettingsSectionMeta, SettingsTrack } from "./types.ts";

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
  track,
  getSectionText,
  getItemText,
}: {
  readonly query: string;
  readonly track?: SettingsTrack | undefined;
  readonly getSectionText?: ((meta: SettingsSectionMeta) => string) | undefined;
  readonly getItemText?: ((item: SettingsItemMeta) => string) | undefined;
}): SettingsSearchViewModel {
  const allowedSectionIds = track
    ? new Set(getSettingsSectionsForTrack(track).map((entry) => entry.id))
    : undefined;
  const matchingItems = filterSettingsItems(query, getItemText, allowedSectionIds);
  const directSections = filterSettingsSections(query, getSectionText, track);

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
