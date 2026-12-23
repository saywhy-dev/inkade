import {
  DEFAULT_USER_PREFERENCES,
  normalizePrimaryNavOrder,
  SIDEBAR_BADGE_STYLES,
  type PrimaryNavItemId,
  type SidebarBadgeStyle,
  type UserPreferences,
  type UserPreferencesPatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Separator,
} from "@inkade/ui";
import { ArrowDownIcon, ArrowUpIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";

export interface SidebarCustomizePopoverProps {
  readonly sidebarPrefs: UserPreferences["sidebar"];
  readonly onUpdatePreferences: (patch: UserPreferencesPatch) => void;
}

type NavVisibilityMode = "always" | "badged" | "hidden";

function resolveNavVisibility(
  id: PrimaryNavItemId,
  hiddenSet: ReadonlySet<PrimaryNavItemId>,
  badgedSet: ReadonlySet<PrimaryNavItemId>,
): NavVisibilityMode {
  if (hiddenSet.has(id)) return "hidden";
  if (badgedSet.has(id)) return "badged";
  return "always";
}

function SidebarNavOrderList({
  orderedIds,
  hiddenSet,
  badgedSet,
  navLabels,
  onChangeVisibility,
  onMoveItem,
}: {
  readonly orderedIds: readonly PrimaryNavItemId[];
  readonly hiddenSet: ReadonlySet<PrimaryNavItemId>;
  readonly badgedSet: ReadonlySet<PrimaryNavItemId>;
  readonly navLabels: Readonly<Record<PrimaryNavItemId, string>>;
  readonly onChangeVisibility: (id: PrimaryNavItemId, mode: NavVisibilityMode) => void;
  readonly onMoveItem: (index: number, delta: -1 | 1) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const visibilityLabels: Readonly<Record<NavVisibilityMode, string>> = {
    always: t("nav.sidebarVisibilityAlways"),
    badged: t("nav.sidebarVisibilityBadged"),
    hidden: t("nav.sidebarVisibilityHidden"),
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("nav.customizeSidebarNavLabel")}
      </span>
      <div className="flex flex-col gap-0.5">
        {orderedIds.map((id, idx) => {
          const mode = resolveNavVisibility(id, hiddenSet, badgedSet);
          const disableHide = mode !== "hidden" && orderedIds.length - hiddenSet.size <= 1;
          return (
            <div
              className="flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1 hover:bg-muted/50"
              data-testid={`sidebar-customize-item-${id}`}
              key={id}
            >
              <span className="min-w-0 flex-1 truncate text-xs text-foreground">{navLabels[id]}</span>
              <Select<NavVisibilityMode>
                onValueChange={(next) => {
                  if (next) onChangeVisibility(id, next);
                }}
                value={mode}
              >
                <SelectTrigger aria-label={navLabels[id]} className="w-28 text-[11px]" size="xs">
                  <SelectValue>{visibilityLabels[mode]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="always">{visibilityLabels.always}</SelectItem>
                  <SelectItem value="badged">{visibilityLabels.badged}</SelectItem>
                  <SelectItem disabled={disableHide} value="hidden">{visibilityLabels.hidden}</SelectItem>
                </SelectPopup>
              </Select>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button aria-label={t("nav.customizeSidebarMoveUp", { name: navLabels[id] })} disabled={idx === 0} onClick={() => onMoveItem(idx, -1)} size="icon-xs" type="button" variant="ghost">
                  <ArrowUpIcon className="size-3" />
                </Button>
                <Button aria-label={t("nav.customizeSidebarMoveDown", { name: navLabels[id] })} disabled={idx === orderedIds.length - 1} onClick={() => onMoveItem(idx, 1)} size="icon-xs" type="button" variant="ghost">
                  <ArrowDownIcon className="size-3" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Shared Sidebar customization panel (used both inside Preferences -> Behavior and as popover).
 */
export function SidebarCustomizePanel({
  sidebarPrefs,
  onUpdatePreferences,
}: SidebarCustomizePopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const orderedIds = normalizePrimaryNavOrder(sidebarPrefs.primaryNavOrder);
  const hiddenSet = new Set<PrimaryNavItemId>(sidebarPrefs.hiddenPrimaryNav);
  const badgedSet = new Set<PrimaryNavItemId>(sidebarPrefs.badgedPrimaryNav);
  // PrimaryNavItemId now includes "projects"; derive the full label map from the nav catalog
  // and narrow once, so hidden/reordered projects entries keep a real label in this panel.
  const navLabels: Readonly<Record<PrimaryNavItemId, string>> = Object.fromEntries(
    WORKSPACE_NAV_ITEMS.map((item) => [item.id, t(item.labelKey)]),
  ) as Record<PrimaryNavItemId, string>;

  const handleChangeVisibility = (id: PrimaryNavItemId, mode: NavVisibilityMode): void => {
    const nextHidden = new Set(hiddenSet);
    const nextBadged = new Set(badgedSet);
    nextHidden.delete(id);
    nextBadged.delete(id);
    if (mode === "hidden") {
      if (orderedIds.length - nextHidden.size <= 1) return;
      nextHidden.add(id);
    } else if (mode === "badged") {
      nextBadged.add(id);
    }
    onUpdatePreferences({
      sidebar: {
        hiddenPrimaryNav: [...nextHidden],
        badgedPrimaryNav: [...nextBadged],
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
    onUpdatePreferences({ sidebar: { primaryNavOrder: nextOrder } });
  };

  const setBadgeStyle = (badgeStyle: SidebarBadgeStyle): void => {
    onUpdatePreferences({ sidebar: { badgeStyle } });
  };

  const resetDefaults = (): void => {
    onUpdatePreferences({
      sidebar: {
        primaryNavOrder: [...DEFAULT_USER_PREFERENCES.sidebar.primaryNavOrder],
        hiddenPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.hiddenPrimaryNav],
        badgedPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.badgedPrimaryNav],
        collapsedSections: [...DEFAULT_USER_PREFERENCES.sidebar.collapsedSections],
        badgeStyle: DEFAULT_USER_PREFERENCES.sidebar.badgeStyle,
      },
    });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="sidebar-customize-popover">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("nav.customizeSidebarTitle")}</span>
        <button className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground" onClick={resetDefaults} type="button">
          {t("nav.customizeSidebarReset")}
        </button>
      </div>
      <SidebarNavOrderList
        badgedSet={badgedSet}
        hiddenSet={hiddenSet}
        navLabels={navLabels}
        onChangeVisibility={handleChangeVisibility}
        onMoveItem={moveItem}
        orderedIds={orderedIds}
      />
      <Separator />
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">{t("nav.customizeSidebarBadgesLabel")}</span>
        <SegmentedControl className="w-full" size="sm">
          <SegmentedControlItem className="flex-1 justify-center" onClick={() => setBadgeStyle(SIDEBAR_BADGE_STYLES.byKey.Count)} pressed={sidebarPrefs.badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Count}>{t("nav.customizeSidebarBadgeCount")}</SegmentedControlItem>
          <SegmentedControlItem className="flex-1 justify-center" onClick={() => setBadgeStyle(SIDEBAR_BADGE_STYLES.byKey.Dot)} pressed={sidebarPrefs.badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Dot}>{t("nav.customizeSidebarBadgeDot")}</SegmentedControlItem>
          <SegmentedControlItem className="flex-1 justify-center" onClick={() => setBadgeStyle(SIDEBAR_BADGE_STYLES.byKey.Hidden)} pressed={sidebarPrefs.badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Hidden}>{t("nav.customizeSidebarBadgeHidden")}</SegmentedControlItem>
        </SegmentedControl>
      </div>
    </div>
  );
}

export function SidebarCustomizePopover(
  props: SidebarCustomizePopoverProps,
): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button aria-label={t("nav.customizeSidebarAria")} data-testid="sidebar-customize-trigger" size="icon-xs" title={t("nav.customizeSidebarAria")} variant="ghost" />
        }
      >
        <SlidersHorizontalIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-76 p-3" density="flush" side="top">
        <SidebarCustomizePanel {...props} />
      </PopoverPopup>
    </Popover>
  );
}
