import {
  DEFAULT_USER_PREFERENCES,
  normalizePrimaryNavOrder,
  type PrimaryNavItemId,
  type SidebarBadgeStyle,
  type UserPreferences,
  type UserPreferencesPatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Separator,
} from "@inkade/ui";
import { ArrowDownIcon } from "@solar-icons/react/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react/linear/arrow-up";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import type React from "react";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";

export interface SidebarCustomizePopoverProps {
  readonly sidebarPrefs: UserPreferences["sidebar"];
  readonly onUpdatePreferences: (patch: UserPreferencesPatch) => void;
}

export function SidebarCustomizePopover({
  sidebarPrefs,
  onUpdatePreferences,
}: SidebarCustomizePopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const orderedIds = normalizePrimaryNavOrder(sidebarPrefs.primaryNavOrder);
  const hiddenSet = new Set<PrimaryNavItemId>(sidebarPrefs.hiddenPrimaryNav);

  const navLabels = Object.fromEntries(
    WORKSPACE_NAV_ITEMS.filter((item) => item.inPrimarySidebar).map((item) => [
      item.id,
      t(item.labelKey),
    ]),
  ) as Readonly<Record<PrimaryNavItemId, string>>;

  const toggleVisibility = (id: PrimaryNavItemId): void => {
    const nextHidden = new Set(hiddenSet);
    if (nextHidden.has(id)) {
      nextHidden.delete(id);
    } else {
      // Keep at least one primary nav item visible at all times.
      if (orderedIds.length - nextHidden.size <= 1) return;
      nextHidden.add(id);
    }
    onUpdatePreferences({
      sidebar: {
        hiddenPrimaryNav: [...nextHidden],
      },
    });
  };

  const moveItem = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= orderedIds.length) return;
    const nextOrder = [...orderedIds];
    const current = nextOrder[index];
    const swapped = nextOrder[target];
    if (!current || !swapped) return;
    nextOrder[index] = swapped;
    nextOrder[target] = current;
    onUpdatePreferences({
      sidebar: {
        primaryNavOrder: nextOrder,
      },
    });
  };

  const setBadgeStyle = (badgeStyle: SidebarBadgeStyle): void => {
    onUpdatePreferences({
      sidebar: { badgeStyle },
    });
  };

  const resetDefaults = (): void => {
    onUpdatePreferences({
      sidebar: {
        primaryNavOrder: [...DEFAULT_USER_PREFERENCES.sidebar.primaryNavOrder],
        hiddenPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.hiddenPrimaryNav],
        collapsedSections: [...DEFAULT_USER_PREFERENCES.sidebar.collapsedSections],
        badgeStyle: DEFAULT_USER_PREFERENCES.sidebar.badgeStyle,
      },
    });
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("nav.customizeSidebarAria")}
            data-testid="sidebar-customize-trigger"
            size="icon-xs"
            title={t("nav.customizeSidebarAria")}
            variant="ghost"
          />
        }
      >
        <SliderHorizontalIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-64" side="top" viewportClassName="p-3">
        <div className="flex flex-col gap-3" data-testid="sidebar-customize-popover">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {t("nav.customizeSidebarTitle")}
            </span>
            <button
              className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              onClick={resetDefaults}
              type="button"
            >
              {t("nav.customizeSidebarReset")}
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("nav.customizeSidebarNavLabel")}
            </span>
            <div className="flex flex-col gap-0.5">
              {orderedIds.map((id, idx) => {
                const isVisible = !hiddenSet.has(id);
                const disableHide = isVisible && orderedIds.length - hiddenSet.size <= 1;
                return (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-muted/50"
                    data-testid={`sidebar-customize-item-${id}`}
                    key={id}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Checkbox
                        aria-label={navLabels[id]}
                        checked={isVisible}
                        disabled={disableHide}
                        onCheckedChange={() => toggleVisibility(id)}
                      />
                      <span className="truncate">{navLabels[id]}</span>
                    </label>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        aria-label={t("nav.customizeSidebarMoveUp", { name: navLabels[id] })}
                        disabled={idx === 0}
                        onClick={() => moveItem(idx, -1)}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <ArrowUpIcon className="size-3" />
                      </Button>
                      <Button
                        aria-label={t("nav.customizeSidebarMoveDown", { name: navLabels[id] })}
                        disabled={idx === orderedIds.length - 1}
                        onClick={() => moveItem(idx, 1)}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <ArrowDownIcon className="size-3" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <Separator />

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("nav.customizeSidebarBadgesLabel")}
            </span>
            <SegmentedControl className="w-full" size="sm">
              <SegmentedControlItem
                className="flex-1 justify-center"
                onClick={() => setBadgeStyle("count")}
                pressed={sidebarPrefs.badgeStyle === "count"}
              >
                {t("nav.customizeSidebarBadgeCount")}
              </SegmentedControlItem>
              <SegmentedControlItem
                className="flex-1 justify-center"
                onClick={() => setBadgeStyle("dot")}
                pressed={sidebarPrefs.badgeStyle === "dot"}
              >
                {t("nav.customizeSidebarBadgeDot")}
              </SegmentedControlItem>
              <SegmentedControlItem
                className="flex-1 justify-center"
                onClick={() => setBadgeStyle("hidden")}
                pressed={sidebarPrefs.badgeStyle === "hidden"}
              >
                {t("nav.customizeSidebarBadgeHidden")}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
