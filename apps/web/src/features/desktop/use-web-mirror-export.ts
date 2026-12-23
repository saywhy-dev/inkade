import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeSpaces } from "@inkade/client-runtime";
import { useCallback, useState } from "react";
import { useWebSyncActions } from "../sync/index.ts";
import {
  executeWebMarkdownExport,
  type WebMirrorExportBaselineScope,
  type WebMirrorExportMode,
} from "../../pages/settings/backup/desktop-mirror-adapter.ts";
import type { MarkdownMirrorExportStatus } from "./MarkdownMirrorPanel.tsx";

export interface WebMirrorExportController {
  readonly exporting: boolean;
  readonly lastExport: MarkdownMirrorExportStatus | null;
  readonly errorMessage: string | null;
  exportSnapshot(mode: WebMirrorExportMode): Promise<void>;
}

/** User-triggered Web export state; it is deliberately not a background scheduler. */
export function useWebMirrorExport(): WebMirrorExportController {
  const client = useInkadeClient();
  const spacesQuery = useInkadeSpaces();
  const webSync = useWebSyncActions();
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<MarkdownMirrorExportStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const exportSnapshot = useCallback(
    async (mode: WebMirrorExportMode): Promise<void> => {
      const namespace = webSync?.runtime.namespace?.trim();
      const workspaceId = spacesQuery.data?.[0]?.workspaceId?.trim();
      let scope: WebMirrorExportBaselineScope | null = null;
      if (namespace) scope = { namespace };
      else if (workspaceId) scope = { workspaceId };

      setExporting(true);
      setErrorMessage(null);
      try {
        const result = await executeWebMarkdownExport({
          client,
          spaces: spacesQuery.data ?? [],
          replicaStore: webSync?.runtime.replicaStore ?? null,
          mode,
          scope,
        });
        setLastExport({
          mode: result.mode,
          seq: result.seq,
          documentCount: result.manifest.documentCount,
          fileCount: result.manifest.files.length,
          exportedAt: result.manifest.exportedAt,
          changed: result.changed,
        });
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      } finally {
        setExporting(false);
      }
    },
    [client, spacesQuery.data, webSync?.runtime.namespace, webSync?.runtime.replicaStore],
  );

  return { exporting, lastExport, errorMessage, exportSnapshot };
}
