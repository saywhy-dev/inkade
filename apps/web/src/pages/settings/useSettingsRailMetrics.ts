import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";

export interface SettingsRailMetrics {
  readonly railTotalDocs: number;
  readonly railIndexedDocs: number;
  readonly railUsedBytes: number | null;
  readonly railActiveTokens: number;
}

export function useSettingsRailMetrics(): SettingsRailMetrics {
  const client = useInkadeClient();

  const summaryQuery = useQuery({
    ...inkadeQueries.workspaceSummary(client),
    retry: false,
    staleTime: 30_000,
  });

  const bucketsQuery = useQuery({
    ...inkadeQueries.storageBuckets(client),
    retry: false,
    staleTime: 30_000,
  });

  const tokensQuery = useQuery({
    ...inkadeQueries.tokens(client),
    retry: false,
    staleTime: 30_000,
  });

  const railTotalDocs =
    bucketsQuery.data?.totalDocumentCount ??
    (summaryQuery.data?.spaces ?? []).reduce((sum, entry) => sum + entry.activeCount, 0);
  const railIndexedDocs = bucketsQuery.data?.indexedCount ?? railTotalDocs;
  const railUsedBytes = bucketsQuery.data?.totalUsedBytes ?? null;
  const railActiveTokens = (tokensQuery.data ?? []).filter(
    (tok) => tok.revokedAt === null,
  ).length;

  return {
    railTotalDocs,
    railIndexedDocs,
    railUsedBytes,
    railActiveTokens,
  };
}
