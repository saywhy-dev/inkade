import { StructureIcon } from "@inkade/ui/icons";
import type { ViewDisplayActionItem, ViewDisplayToggleItem } from "../shell/ViewDisplayPopover.tsx";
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

export function buildLibraryDisplayFooterActions(params: {
  readonly onOpenGraph: (() => void) | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly label: string;
}): readonly ViewDisplayActionItem[] | undefined {
  const { label, onOpenChange, onOpenGraph } = params;
  if (!onOpenGraph) return undefined;
  return [
    {
      key: "open-graph",
      label,
      icon: <StructureIcon className="size-3.5" />,
      onClick: () => {
        onOpenChange(false);
        onOpenGraph();
      },
    },
  ];
}
