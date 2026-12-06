import type { LibraryViewMode, WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { StructureIcon } from "@solar-icons/react/linear/structure";
import type React from "react";
import { ViewDisplayPopover } from "../../shell/ViewDisplayPopover.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

export interface LibraryDisplayOptionsPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly viewMode: LibraryViewMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly displayOptions: LibraryDisplayOptions;
  readonly onUpdateDisplayOptions: (patch: Partial<LibraryDisplayOptions>) => void;
  readonly onOpenGraph?: (() => void) | undefined;
}

export function LibraryDisplayOptionsPopover({
  open,
  onOpenChange,
  viewMode,
  canvasWidth,
  onCanvasWidthChange,
  displayOptions,
  onUpdateDisplayOptions,
  onOpenGraph,
}: LibraryDisplayOptionsPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <ViewDisplayPopover
      compact
      densityValue={displayOptions.density}
      footerActions={
        onOpenGraph
          ? [
              {
                key: "open-graph",
                label: t("library.openGraphLink"),
                icon: <StructureIcon className="size-3.5" />,
                onClick: () => {
                  onOpenChange(false);
                  onOpenGraph();
                },
              },
            ]
          : undefined
      }
      onDensityChange={(next) => onUpdateDisplayOptions({ density: next })}
      onOpenChange={onOpenChange}
      open={open}
      toggles={[
        {
          key: "showExcerpt",
          label: t("library.showExcerpt"),
          checked: displayOptions.showExcerpt,
          onCheckedChange: (checked) => onUpdateDisplayOptions({ showExcerpt: checked }),
        },
        {
          key: "showTags",
          label: t("library.showTags"),
          checked: displayOptions.showTags,
          onCheckedChange: (checked) => onUpdateDisplayOptions({ showTags: checked }),
        },
        {
          key: "showAdeBadge",
          label: t("library.showAdeBadge"),
          checked: displayOptions.showAdeBadge,
          onCheckedChange: (checked) => onUpdateDisplayOptions({ showAdeBadge: checked }),
        },
        {
          key: "showProperties",
          label: t("library.showProperties"),
          checked: displayOptions.showProperties,
          onCheckedChange: (checked) => onUpdateDisplayOptions({ showProperties: checked }),
        },
        {
          key: "showEmptyDailies",
          label: t("library.showEmptyDailies"),
          checked: displayOptions.showEmptyDailies,
          onCheckedChange: (checked) => onUpdateDisplayOptions({ showEmptyDailies: checked }),
        },
      ]}
      triggerAriaLabel={t("library.displayOptionsAria")}
      triggerTitle={t("library.displayOptionsAria")}
      widthControl={
        viewMode === "grid"
          ? {
              kind: "canvas",
              value: canvasWidth,
              onChange: onCanvasWidthChange,
            }
          : { kind: "none" }
      }
    />
  );
}
