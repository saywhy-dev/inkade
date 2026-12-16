import type { DocumentKind } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import { FileTextIcon, FolderKanbanIcon, HashtagIcon, LayersIcon, MailIcon, PinIcon } from "@inkade/ui/icons";
import { useMemo } from "react";
import type { FilterDimensionDefinition } from "../shell/UnifiedFilterBuilder.tsx";
import {
  LIBRARY_ADE_HAS_VALUE,
  LIBRARY_ADE_NONE_VALUE,
  LIBRARY_PINNED_VALUE,
  LIBRARY_RULE_ADE,
  LIBRARY_RULE_KIND,
  LIBRARY_RULE_PINNED,
  LIBRARY_RULE_SPACE,
  LIBRARY_RULE_TAG,
  LIBRARY_RULE_UNREAD,
  LIBRARY_UNPINNED_VALUE,
  LIBRARY_UNREAD_VALUE,
} from "./library-filter-rules.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

/**
 * The single canonical Library filter surface: six Linear-grade dimensions shared by the header
 * trigger, the active chips bar, and the saved-view round-trip. Every dimension except the boolean
 * ones supports true multi-select (`is_any_of`) and exclusion (`is_not`).
 */
export function useLibraryFilterDimensions(
  state: Pick<
    LibraryWorkspaceState,
    "allWorkspaceTags" | "activeSpaces" | "kindLabels" | "isSpaceScopeLocked"
  >,
): readonly FilterDimensionDefinition[] {
  const { t } = useInkadeTranslation();
  const { allWorkspaceTags, activeSpaces, kindLabels, isSpaceScopeLocked } = state;

  return useMemo<readonly FilterDimensionDefinition[]>(
    () => [
      {
        id: LIBRARY_RULE_KIND,
        label: t("library.dimensionKind"),
        icon: <FileTextIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: (["article", "clip", "outline"] as const satisfies readonly DocumentKind[]).map(
          (kind) => ({ value: kind, label: kindLabels[kind] }),
        ),
      },
      ...(isSpaceScopeLocked
        ? []
        : [
            {
              id: LIBRARY_RULE_SPACE,
              label: t("library.dimensionSpace"),
              icon: <FolderKanbanIcon className="size-3.5" />,
              multiple: true,
              allowExclude: true,
              options: activeSpaces.map((space) => ({
                value: space.id,
                label: space.name,
                icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" />,
              })),
            } satisfies FilterDimensionDefinition,
          ]),
      {
        id: LIBRARY_RULE_TAG,
        label: t("common.contextTags"),
        icon: <HashtagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: allWorkspaceTags.map((tag) => ({ value: tag, label: `#${tag}` })),
      },
      {
        id: LIBRARY_RULE_PINNED,
        label: t("library.dimensionPinned"),
        icon: <PinIcon className="size-3.5" />,
        multiple: false,
        allowExclude: true,
        options: [
          { value: LIBRARY_PINNED_VALUE, label: t("library.pinnedValuePinned") },
          { value: LIBRARY_UNPINNED_VALUE, label: t("library.pinnedValueUnpinned") },
        ],
      },
      {
        id: LIBRARY_RULE_UNREAD,
        label: t("library.dimensionUnread"),
        icon: <MailIcon className="size-3.5" />,
        multiple: false,
        allowExclude: true,
        options: [{ value: LIBRARY_UNREAD_VALUE, label: t("library.dimensionUnread") }],
      },
      {
        id: LIBRARY_RULE_ADE,
        label: t("library.dimensionAde"),
        icon: <LayersIcon className="size-3.5" />,
        multiple: false,
        allowExclude: true,
        options: [
          { value: LIBRARY_ADE_HAS_VALUE, label: t("library.adeValueHas") },
          { value: LIBRARY_ADE_NONE_VALUE, label: t("library.adeValueNone") },
        ],
      },
    ],
    [activeSpaces, allWorkspaceTags, isSpaceScopeLocked, kindLabels, t],
  );
}
