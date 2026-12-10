import type { LibraryViewMode } from "@inkade/core";
import { StructureIcon } from "@inkade/ui/icons";
import type { ViewDisplayActionItem, ViewDisplayToggleItem } from "../shell/ViewDisplayPopover.tsx";
import type { LibraryDisplayOptions } from "./types.ts";

type LibraryDisplayToggleKey =
  | "showSplitPreview"
  | "showExcerpt"
  | "showTags"
  | "showAdeBadge"
  | "showProperties"
  | "showEmptyDailies";

export type LibraryDisplayToggleLabels = Readonly<Record<LibraryDisplayToggleKey, string>>;

const BASE_LIBRARY_TOGGLE_KEYS: readonly LibraryDisplayToggleKey[] = [
  "showExcerpt",
  "showTags",
  "showAdeBadge",
  "showProperties",
  "showEmptyDailies",
];

/**
 * Split preview only exists for `list`; every other mode omits the toggle instead of disabling it,
 * so the popover never shows a control that cannot do anything.
 */
export function buildLibraryDisplayToggles(params: {
  readonly viewMode: LibraryViewMode;
  readonly displayOptions: LibraryDisplayOptions;
  readonly onUpdateDisplayOptions: (patch: Partial<LibraryDisplayOptions>) => void;
  readonly labels: LibraryDisplayToggleLabels;
}): readonly ViewDisplayToggleItem[] {
  const { displayOptions, labels, onUpdateDisplayOptions, viewMode } = params;
  const keys =
    viewMode === "list"
      ? (["showSplitPreview", ...BASE_LIBRARY_TOGGLE_KEYS] as const)
      : BASE_LIBRARY_TOGGLE_KEYS;

  return keys.map((key) => ({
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
