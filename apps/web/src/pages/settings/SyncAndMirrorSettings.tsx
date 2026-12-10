import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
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

export function SyncAndMirrorSettings(): React.ReactElement {
  const client = useInkadeClient();
  const webSync = useOptionalWebSyncContext();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);
  const [initialMirrorState] = useState(() => readPersistedMirrorState());

  return (
    <div className="flex flex-col gap-6">
      <OfflineSyncSettings />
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
    </div>
  );
}
