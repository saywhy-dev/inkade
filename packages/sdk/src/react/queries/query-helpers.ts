import type { ListDocumentsParams, ListTasksParams } from "../../client.ts";

export interface BaseQueryOptions {
  readonly enabled?: boolean | undefined;
  readonly staleTime?: number | undefined;
  readonly refetchInterval?: number | false | undefined;
}

const DOCUMENT_FILTER_KEYS = [
  "spaceId",
  "kind",
  "tag",
  "pinnedOnly",
  "includeTrashed",
  "trashedOnly",
  "unreadOnly",
  "q",
  "cursor",
  "limit",
] as const satisfies readonly (keyof ListDocumentsParams)[];

const TASK_FILTER_KEYS = [
  "spaceId",
  "projectId",
  "milestoneId",
  "parentTaskId",
  "statusId",
  "statusCategory",
  "priority",
  "assigneeId",
  "delegatedBindingId",
  "tag",
  "scheduledDate",
  "dueDate",
  "includeCompleted",
  "includeTrashed",
  "q",
  "filterRules",
  "dateBucket",
  "scheduledState",
  "today",
  "cursor",
  "limit",
] as const satisfies readonly (keyof ListTasksParams)[];

/** Picks only keys whose value is not `undefined` so query keys omit unset filter fields. */
export function pickDefinedFields<T extends object>(
  source: T,
  keys: readonly (keyof T)[],
): Partial<T> {
  const out: Partial<T> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out;
}

export function pickDefinedDocumentFilter(params: ListDocumentsParams = {}): ListDocumentsParams {
  return pickDefinedFields(params, DOCUMENT_FILTER_KEYS);
}

export function pickDefinedTaskFilter(params: ListTasksParams = {}): ListTasksParams {
  return pickDefinedFields(params, TASK_FILTER_KEYS);
}

/** Merges optional React Query flags with an optional readiness gate (`requiredReady`). */
export function applyBaseOptions(
  options?: BaseQueryOptions,
  requiredReady = true,
  fallbackStaleTime?: number,
) {
  const staleTime = options?.staleTime ?? fallbackStaleTime;
  return {
    ...(options?.enabled !== undefined || !requiredReady
      ? { enabled: requiredReady && (options?.enabled ?? true) }
      : {}),
    ...(staleTime !== undefined ? { staleTime } : {}),
    ...(options?.refetchInterval !== undefined
      ? { refetchInterval: options.refetchInterval }
      : {}),
  };
}

/**
 * Builds `useQuery` options for an ID-scoped resource that stays disabled with a `null` key
 * sentinel until `id` is provided.
 */
export function nullableIdQuery<TData, TId extends string>(
  id: TId | undefined,
  scopePrefix: readonly unknown[],
  missingMessage: string,
  buildOptions: (id: TId) => {
    readonly queryKey: readonly unknown[];
    readonly queryFn?: unknown;
  },
  options?: BaseQueryOptions,
) {
  const resolved = id ? buildOptions(id) : null;
  const queryKey: readonly unknown[] = resolved ? resolved.queryKey : [...scopePrefix, null];
  const queryFn: () => Promise<TData> = resolved
    ? (resolved.queryFn as () => Promise<TData>)
    : () => Promise.reject(new Error(missingMessage));
  return {
    queryKey,
    queryFn,
    ...applyBaseOptions(options, Boolean(id)),
  };
}

export function nullableStringKey(
  prefix: readonly unknown[],
  meta: Readonly<Record<string, unknown>>,
): readonly unknown[] {
  return [...prefix, null, meta];
}

