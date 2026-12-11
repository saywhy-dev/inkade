import type { ViewDisplayToggleItem } from "../shell/ViewDisplayPopover.tsx";
import type { LibraryDisplayOptions } from "./types.ts";

export type LibraryPropertyToggleKey =
  | "showExcerpt"
  | "showTags"
  | "showAdeBadge"
  | "showProperties"
  | "showEmptyDailies";

export type LibraryPropertyToggleLabels = Readonly<Record<LibraryPropertyToggleKey, string>>;

const LIBRARY_PROPERTY_TOGGLE_KEYS: readonly LibraryPropertyToggleKey[] = [
  "showExcerpt",
  "showTags",
  "showAdeBadge",
  "showProperties",
  "showEmptyDailies",
];

/**
 * Builds the Library property visibility switches rendered under the "Display Properties"
 * section inside `LibraryDisplayOptionsPopover`.
 */
export function buildLibraryPropertyToggles(params: {
  readonly displayOptions: LibraryDisplayOptions;
  readonly onUpdateDisplayOptions: (patch: Partial<LibraryDisplayOptions>) => void;
  readonly labels: LibraryPropertyToggleLabels;
}): readonly ViewDisplayToggleItem[] {
  const { displayOptions, labels, onUpdateDisplayOptions } = params;
  return LIBRARY_PROPERTY_TOGGLE_KEYS.map((key) => ({
    key,
    label: labels[key],
    checked: Boolean(displayOptions[key]),
    onCheckedChange: (checked: boolean) => onUpdateDisplayOptions({ [key]: checked }),
  }));
}
