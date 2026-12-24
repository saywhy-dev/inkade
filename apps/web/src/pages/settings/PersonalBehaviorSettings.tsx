import { DEFAULT_USER_PREFERENCES, SIDEBAR_BADGE_STYLES } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import { RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import { SidebarCustomizePanel } from "../../components/workspace-sidebar/SidebarCustomizePopover.tsx";
import { QuickCaptureShortcutRow } from "../../features/desktop/DesktopModePanels.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useUserPreferences } from "../../features/shell/preferences-store.ts";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";

export function PersonalBehaviorSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preferences, updatePreferences } = useUserPreferences();
  const osPrefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const noHoverDevice = useMediaQuery("(hover: none)");

  const hiddenCount =
    preferences.sidebar.hiddenPrimaryNav.length +
    (preferences.layout.showAiShortcuts ? 0 : 1) +
    (preferences.sidebar.badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Hidden ? 1 : 0);

  const handleRestoreHidden = (): void => {
    updatePreferences({
      layout: { showAiShortcuts: DEFAULT_USER_PREFERENCES.layout.showAiShortcuts },
      sidebar: {
        primaryNavOrder: [...DEFAULT_USER_PREFERENCES.sidebar.primaryNavOrder],
        hiddenPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.hiddenPrimaryNav],
        badgedPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.badgedPrimaryNav],
        badgeStyle: DEFAULT_USER_PREFERENCES.sidebar.badgeStyle,
      },
    });
    inkadeNotifier.success(t("settings.behaviorRestoreHiddenToast"));
  };

  return (
    <div className="flex flex-col gap-4">
      <SettingsSectionHeader
        description={t("settings.sectionBehaviorDesc")}
        title={t("settings.sectionBehaviorLabel")}
      />

      {hiddenCount > 0 ? (
        <InlineCallout
          actions={
            <Button
              data-testid="behavior-restore-hidden-btn"
              onClick={handleRestoreHidden}
              size="xs"
              type="button"
              variant="outline"
            >
              <RotateCcwIcon className="size-3.5" />
              <span>{t("settings.behaviorRestoreHiddenBtn")}</span>
            </Button>
          }
          testId="behavior-hidden-items-callout"
          tone="info"
        >
          {t("settings.behaviorHiddenItemsHint", { count: hiddenCount })}
        </InlineCallout>
      ) : null}

      <SettingsGroup title={t("settings.motionGroupTitle")}>
        <DescriptorSettingRows group="shortcuts-behavior" />
        <QuickCaptureShortcutRow />
        <div className="flex flex-col gap-1 px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
          <span data-testid="behavior-os-motion-note">
            {osPrefersReducedMotion
              ? t("settings.behaviorReducedMotionOsActive")
              : t("settings.behaviorReducedMotionOsNormal")}
          </span>
          {noHoverDevice ? (
            <span data-testid="behavior-touch-no-hover-note">
              {t("settings.behaviorTouchNoHoverNote")}
            </span>
          ) : null}
          <span data-testid="behavior-ai-shortcuts-personal-note">
            {t("settings.behaviorAiShortcutsPersonalNote")}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("nav.customizeSidebarTitle")}>
        <div className="px-4 py-3 sm:px-5">
          <SidebarCustomizePanel
            onUpdatePreferences={updatePreferences}
            sidebarPrefs={preferences.sidebar}
          />
        </div>
      </SettingsGroup>
    </div>
  );
}
