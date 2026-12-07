import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
import { SettingsSectionHeader } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import {
  LocalToRemoteMigrationWizard,
  MarkdownMirrorPanel,
} from "../../features/desktop/index.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useOptionalWebSyncContext } from "../../features/sync/index.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import { BackupExportTab } from "./BackupExportTab.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import { BackupIngestTab } from "./BackupIngestTab.tsx";
import {
  executeWebMarkdownMirror,
  readPersistedMirrorState,
  writePersistedMirrorState,
} from "./backup/desktop-mirror-adapter.ts";

export function BackupSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const webSync = useOptionalWebSyncContext();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);
  const [initialMirrorState] = useState(() => readPersistedMirrorState());
  const configuredRemoteUrl = getEffectiveServerBaseUrl();

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.backupDesc")}
        title={t("settings.backupTitle")}
      />
      <BackupExportTab />
      <BackupImportTab activeSpaces={activeSpaces} />
      <BackupIngestTab activeSpaces={activeSpaces} />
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
      <LocalToRemoteMigrationWizard
        initialRemoteUrl={/^https?:\/\//i.test(configuredRemoteUrl) ? configuredRemoteUrl : ""}
        localClient={client}
        onCompleted={() => {
          inkadeNotifier.success(t("desktop.migrationCompleteTitle"));
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
        }}
      />
    </div>
  );
}
