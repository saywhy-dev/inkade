import { keepPreviousData, queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  CalendarEventInstance,
  CalendarSubscription,
  DocumentId,
  ListCalendarEventsQuery,
  OutlineNode,
  WorkspaceTaskItem,
} from "@inkade/core";
import type { DailyOutlineResponse, InkadeClient, ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedTaskFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const outlineTaskQueryOptions = {
  dailyOutline: (client: InkadeClient, date: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.dailyOutline(date),
      queryFn: () => client.documents.getDaily(date),
    }),

  outlineNodes: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.outlineNodes(documentId),
      queryFn: () => client.outlineNodes.list(documentId),
    }),

  tasks: (client: InkadeClient, params: ListTasksParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.tasks(pickDefinedTaskFilter(params)),
      queryFn: () => client.tasks.list(params),
    }),

  calendarSubscriptions: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.calendarSubscriptions(),
      queryFn: () => client.calendar.listSubscriptions(),
    }),

  calendarEvents: (client: InkadeClient, params: ListCalendarEventsQuery) =>
    queryOptions({
      queryKey: inkadeQueryKeys.calendarEvents(params),
      queryFn: () => client.calendar.listEvents(params),
    }),
};

export function useInkadeOutlineNodes(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly OutlineNode[]> {
  const client = useInkadeClient();
  return useQuery<readonly OutlineNode[]>(
    nullableIdQuery<readonly OutlineNode[], DocumentId>(
      documentId,
      inkadeQueryKeys.outlineNodesPrefix(),
      "documentId is required",
      (id) => outlineTaskQueryOptions.outlineNodes(client, id),
      options,
    ),
  );
}

export function useInkadeDailyOutline(
  date: string,
  options?: BaseQueryOptions,
): UseQueryResult<DailyOutlineResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.dailyOutline(client, date),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options, Boolean(date)),
  });
}

export function useInkadeTasks(
  params: ListTasksParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly WorkspaceTaskItem[]> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.tasks(client, params),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options),
  });
}

export function useInkadeCalendarSubscriptions(
  options?: BaseQueryOptions,
): UseQueryResult<readonly CalendarSubscription[]> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.calendarSubscriptions(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeCalendarEvents(
  params: ListCalendarEventsQuery,
  options?: BaseQueryOptions,
): UseQueryResult<readonly CalendarEventInstance[]> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.calendarEvents(client, params),
    ...applyBaseOptions(options, Boolean(params.start && params.end)),
  });
}
