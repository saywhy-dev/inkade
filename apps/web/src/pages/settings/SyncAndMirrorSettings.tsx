import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, CopyButton, SettingsGroup, SettingsSectionHeader, cn, resolveUserFacingError } from "@inkade/ui";
import type React from "react";
import {
  MarkdownMirrorPanel,
  MIRROR_SCHEDULER_SUPPORTS,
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
  const isDesktop = scheduler.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop;
  const rawMirrorError = isDesktop ? scheduler.lastError : webExport.errorMessage;
  const resolvedMirrorError = rawMirrorError ? resolveUserFacingError(rawMirrorError) : null;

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
          errorMessage={resolvedMirrorError?.description ?? null}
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
        {resolvedMirrorError?.technicalDetail ? (
          <details className="border-t border-border/70 px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
            <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
            <div className="mt-1 flex flex-col gap-1.5">
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono">
                {resolvedMirrorError.technicalDetail}
              </pre>
              <div className="flex justify-end">
                <CopyButton
                  copiedLabel={t("errors.technicalDetailsCopied")}
                  label={t("errors.copyTechnicalDetails")}
                  showLabel
                  size="xs"
                  value={resolvedMirrorError.technicalDetail}
                  variant="outline"
                />
              </div>
            </div>
          </details>
        ) : null}
      </SettingsGroup>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionSyncDesc")}
        title={t("settings.sectionSyncLabel")}
      />
      <section className="flex flex-col gap-4" data-testid="sync-panel-section">
        <div className="flex items-center gap-2">
          <Badge size="sm" variant="outline">{t("settings.syncPanelBadge")}</Badge>
        </div>
        <OfflineSyncSections />
      </section>
      <section className="flex flex-col gap-4 border-t border-border/70 pt-6" data-testid="mirror-panel-section">
        <div className="flex items-center gap-2">
          <Badge size="sm" variant="outline">{t("settings.mirrorPanelBadge")}</Badge>
        </div>
        {mirrorGroup}
      </section>
    </div>
  );
}
