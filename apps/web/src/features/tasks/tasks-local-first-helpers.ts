import { type TaskId } from "@inkade/core";
import { inkadeInvalidations } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";

export function invalidateAllTaskDomainCaches(
  queryClient: QueryClient,
  taskId?: TaskId,
): readonly unknown[] {
  return [
    ...inkadeInvalidations.taskChanged(queryClient, taskId),
    ...inkadeInvalidations.threadBindingChanged(queryClient),
  ];
}
