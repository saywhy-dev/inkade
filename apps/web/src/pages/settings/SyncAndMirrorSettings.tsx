import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsGroup, SettingsSectionHeader, cn } from "@inkade/ui";
import type React from "react";
import {
  MarkdownMirrorPanel,
  useAppMirrorSchedulerRuntime,
  useAppMirrorSchedulerState,
} from "../../features/desktop/index.ts";
import { useWebMirrorExport } from "../../features/desktop/use-web-mirror-export.ts";
import { OfflineSyncSections } from "./OfflineSyncSettings.tsx";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

export function SyncAndMirrorSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  // The runtime belongs to the app shell; this page only subscribes and forwards config edits.
  const runtime = useAppMirrorSchedulerRuntime();
  const scheduler = useAppMirrorSchedulerState();
  const webExport = useWebMirrorExport();
  const isDesktop = scheduler.support === "desktop";

  const mirrorGroup = (
    <div
      className={cn(
        "rounded-[var(--radius-panel)]",
        highlightedSettingId === "sync-markdown-mirror" && "ring-2 ring-primary/40",
      )}
      data-setting-id="sync-markdown-mirror"
      ref={(el) => registry?.registerSettingAnchor("sync-markdown-mirror", el)}
    >
      <SettingsGroup
        description={t("settings.itemsMarkdownMirrorDesc")}
        title={t("settings.itemsMarkdownMirrorTitle")}
      >
        <MarkdownMirrorPanel
          bare
          config={scheduler.config}
          conflictCount={scheduler.conflictCount}
          errorMessage={isDesktop ? scheduler.lastError : webExport.errorMessage}
          exporting={webExport.exporting}
          lastExport={webExport.lastExport}
          lastMirroredAt={scheduler.lastMirroredAt}
          lastSummary={scheduler.lastSummary}
          onConfigChange={(config) => runtime.updateConfig(config)}
          onExportSnapshot={(mode) => void webExport.exportSnapshot(mode)}
          onRunMirrorNow={() => void runtime.runNow().catch(() => { /* shown in runtime state */ })}
          running={scheduler.status === "running"}
          support={scheduler.support}
        />
      </SettingsGroup>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionSyncDesc")}
        title={t("settings.sectionSyncLabel")}
      />
      <OfflineSyncSections afterPrimaryGroup={mirrorGroup} />
    </div>
  );
}
