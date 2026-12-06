import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  DocumentKind,
  DocumentTemplate,
  SavedView,
  Space,
  SpaceId,
  SpacePropertySchema,
  StorageBucketsResponse,
  TemplateId,
  UserPreferencesRecord,
  WorkspaceSummary,
} from "@inkade/core";
import type { BootstrapResponse, InkadeClient, WhoAmIScopeResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import { applyBaseOptions, nullableStringKey, type BaseQueryOptions } from "./query-helpers.ts";

export const workspaceQueryOptions = {
  bootstrap: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.bootstrap(),
      queryFn: () => client.bootstrap.status(),
    }),

  whoami: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.whoami(),
      queryFn: () => client.auth.whoami(),
    }),

  spaces: (client: InkadeClient, includeArchived = false) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaces(includeArchived),
      queryFn: () => client.spaces.list({ includeArchived }),
    }),

  space: (client: InkadeClient, spaceId: SpaceId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.space(spaceId),
      queryFn: () => client.spaces.get(spaceId),
    }),

  spaceSchemas: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaceSchemas(),
      queryFn: () => client.spaces.listSchemas(),
    }),

  spaceSchema: (client: InkadeClient, spaceId: SpaceId, templateId?: TemplateId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaceSchema(spaceId, templateId),
      queryFn: () => client.spaces.getSchema(spaceId, templateId ? { templateId } : undefined),
    }),

  workspaceSummary: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaceSummary(),
      queryFn: () => client.workspace.summary(),
    }),

  storageBuckets: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.storageBuckets(),
      queryFn: () => client.workspace.storageBuckets(),
    }),

  templates: (client: InkadeClient, kind?: DocumentKind) =>
    queryOptions({
      queryKey: inkadeQueryKeys.templates(kind),
      queryFn: () => client.templates.list(kind),
    }),

  savedViews: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.savedViews(),
      queryFn: () => client.savedViews.list(),
    }),

  preferences: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.preferences(),
      queryFn: () => client.preferences.get(),
    }),
};

export function useInkadeBootstrap(options?: BaseQueryOptions): UseQueryResult<BootstrapResponse> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.bootstrap(client), ...applyBaseOptions(options) });
}

export function useInkadeWhoami(options?: BaseQueryOptions): UseQueryResult<WhoAmIScopeResponse> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.whoami(client), ...applyBaseOptions(options) });
}

export function useInkadeSpaces(
  options?: BaseQueryOptions & { readonly includeArchived?: boolean | undefined },
): UseQueryResult<readonly Space[]> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceQueryOptions.spaces(client, options?.includeArchived ?? false),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSpaceSchemas(
  options?: BaseQueryOptions,
): UseQueryResult<readonly SpacePropertySchema[]> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.spaceSchemas(client), ...applyBaseOptions(options) });
}

export function useInkadeSpaceSchema(
  spaceId: SpaceId | undefined,
  templateId?: TemplateId,
  options?: BaseQueryOptions,
): UseQueryResult<SpacePropertySchema | null> {
  const client = useInkadeClient();
  return useQuery({
    queryKey: spaceId
      ? inkadeQueryKeys.spaceSchema(spaceId, templateId)
      : nullableStringKey(inkadeQueryKeys.spaceSchemaPrefix(), { templateId }),
    queryFn: () => {
      if (!spaceId) return null;
      return client.spaces.getSchema(spaceId, templateId ? { templateId } : undefined);
    },
    ...applyBaseOptions(options, Boolean(spaceId)),
  });
}

export function useInkadeWorkspaceSummary(
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceSummary> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceQueryOptions.workspaceSummary(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSavedViews(options?: BaseQueryOptions): UseQueryResult<readonly SavedView[]> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.savedViews(client), ...applyBaseOptions(options) });
}

export function useInkadeTemplates(
  kind?: DocumentKind,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentTemplate[]> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.templates(client, kind), ...applyBaseOptions(options) });
}

export function useInkadeStorageBuckets(
  options?: BaseQueryOptions,
): UseQueryResult<StorageBucketsResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceQueryOptions.storageBuckets(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadePreferences(
  options?: BaseQueryOptions,
): UseQueryResult<UserPreferencesRecord> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.preferences(client), ...applyBaseOptions(options) });
}
