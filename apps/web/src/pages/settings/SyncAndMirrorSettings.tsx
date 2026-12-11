import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
import { SettingsGroup, SettingsSectionHeader, cn } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { MarkdownMirrorPanel } from "../../features/desktop/index.ts";
import { useOptionalWebSyncContext } from "../../features/sync/index.ts";
import {
  executeWebMarkdownMirror,
  readPersistedMirrorState,
  writePersistedMirrorState,
} from "./backup/desktop-mirror-adapter.ts";
import { OfflineSyncSettings } from "./OfflineSyncSettings.tsx";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

export function SyncAndMirrorSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const webSync = useOptionalWebSyncContext();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);
  const [initialMirrorState] = useState(() => readPersistedMirrorState());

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
        className="[&_[data-control-ui=card][data-slot=content]]:p-4 [&_[data-control-ui=card][data-slot=content]]:sm:p-5 [&_[data-control-ui=card][data-slot=header]]:hidden [&_[data-control-ui=card][data-slot=root]]:rounded-none [&_[data-control-ui=card][data-slot=root]]:border-0 [&_[data-control-ui=card][data-slot=root]]:bg-transparent [&_[data-control-ui=card][data-slot=root]]:shadow-none"
        description={t("settings.itemsMarkdownMirrorDesc")}
        title={t("settings.itemsMarkdownMirrorTitle")}
      >
        <MarkdownMirrorPanel
          initialEnabled={initialMirrorState.enabled}
          initialIntervalMinutes={initialMirrorState.intervalMinutes}
          initialLastMirroredAt={initialMirrorState.lastMirroredAt}
          initialTargetDir={initialMirrorState.targetDir}
          onConfigChange={(config) =>
            writePersistedMirrorState({
              ...config,
              lastMirroredAt: readPersistedMirrorState().lastMirroredAt,
            })
          }
          onRunMirrorNow={({ targetDir }) =>
            executeWebMarkdownMirror({
              client,
              spaces: activeSpaces,
              targetDir,
              replicaStore: webSync?.runtime.replicaStore,
            })
          }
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
      <OfflineSyncSettings afterPrimaryGroup={mirrorGroup} embedded />
    </div>
  );
}
