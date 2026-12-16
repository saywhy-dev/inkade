import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  AgentBriefingRunRecord,
  ApiTokenRecord,
  AuditBatchDigestSummary,
  AuditLogRecord,
  ConnectPingStatus,
  ProjectScopeRule,
} from "@inkade/core";
import type {
  InkadeClient,
  ListAuditLogsParams,
  ListBriefingJobsResponse,
  ListBriefingRunsParams,
} from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import { applyBaseOptions, type BaseQueryOptions } from "./query-helpers.ts";

export const adminQueryOptions = {
  tokens: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.tokens(),
      queryFn: () => client.tokens.list(),
    }),

  scopeRules: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.scopeRules(),
      queryFn: () => client.scopeRules.list(),
    }),

  auditLogs: (client: InkadeClient, filter: ListAuditLogsParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.auditLogs(filter),
      queryFn: () => client.auditLogs.list(filter),
    }),

  auditBatches: (client: InkadeClient, limit = 20) =>
    queryOptions({
      queryKey: inkadeQueryKeys.auditBatches(limit),
      queryFn: () => client.auditLogs.listBatches(limit),
    }),

  connectStatus: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.connectStatus(),
      queryFn: () => client.connect.status(),
    }),

  briefingJobs: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.briefingJobs(),
      queryFn: () => client.briefings.listJobs(),
    }),

  briefingRuns: (client: InkadeClient, filter: ListBriefingRunsParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.briefingRuns(filter),
      queryFn: () => client.briefings.listRuns(filter),
    }),
};

export function useInkadeTokens(options?: BaseQueryOptions): UseQueryResult<readonly ApiTokenRecord[]> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.tokens(client), ...applyBaseOptions(options) });
}

export function useInkadeScopeRules(
  options?: BaseQueryOptions,
): UseQueryResult<readonly ProjectScopeRule[]> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.scopeRules(client), ...applyBaseOptions(options) });
}

export function useInkadeAuditLogs(
  filter: ListAuditLogsParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly AuditLogRecord[]> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.auditLogs(client, filter), ...applyBaseOptions(options) });
}

export function useInkadeAuditBatches(
  limit = 20,
  options?: BaseQueryOptions,
): UseQueryResult<readonly AuditBatchDigestSummary[]> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.auditBatches(client, limit), ...applyBaseOptions(options) });
}

export function useInkadeConnectStatus(
  options?: BaseQueryOptions,
): UseQueryResult<ConnectPingStatus> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.connectStatus(client), ...applyBaseOptions(options) });
}

export function useInkadeBriefingJobs(
  options?: BaseQueryOptions,
): UseQueryResult<ListBriefingJobsResponse> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.briefingJobs(client), ...applyBaseOptions(options) });
}

export function useInkadeBriefingRuns(
  filter: ListBriefingRunsParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly AgentBriefingRunRecord[]> {
  const client = useInkadeClient();
  return useQuery({ ...adminQueryOptions.briefingRuns(client, filter), ...applyBaseOptions(options) });
}
