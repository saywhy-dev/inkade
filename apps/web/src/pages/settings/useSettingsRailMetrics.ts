import {
  useInkadeStorageBuckets,
  useInkadeTokens,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";

export interface SettingsRailMetrics {
  readonly railTotalDocs: number;
  readonly railIndexedDocs: number;
  readonly railUsedBytes: number | null;
  readonly railActiveTokens: number;
}

export function useSettingsRailMetrics(): SettingsRailMetrics {
  const summaryQuery = useInkadeWorkspaceSummary({ staleTime: 30_000 });
  const bucketsQuery = useInkadeStorageBuckets({ staleTime: 30_000 });
  const tokensQuery = useInkadeTokens({ staleTime: 30_000 });

  const railTotalDocs =
    bucketsQuery.data?.totalDocumentCount ??
    (summaryQuery.data?.spaces ?? []).reduce((sum, entry) => sum + entry.activeCount, 0);
  const railIndexedDocs = bucketsQuery.data?.indexedCount ?? railTotalDocs;
  const railUsedBytes = bucketsQuery.data?.totalUsedBytes ?? null;
  const railActiveTokens = (tokensQuery.data ?? []).filter((tok) => tok.revokedAt === null).length;

  return {
    railTotalDocs,
    railIndexedDocs,
    railUsedBytes,
    railActiveTokens,
  };
}
