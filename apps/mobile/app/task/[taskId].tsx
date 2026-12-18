import { useLocalSearchParams } from "expo-router";
import React from "react";
import { MobileTaskDetailScreen } from "../../src/features/tasks/MobileTaskDetailScreen.tsx";
import { useRequireMobileConnection } from "../../src/shell/useRequireMobileConnection.tsx";

function firstSearchParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Thin native route shell (`/task/[taskId]`) for cross-stack task drill-down from Space,
 * Project, Inbox, Highlights, and Search.
 */
export default function TaskDetailRouteScreen(): React.ReactElement {
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{
    readonly taskId?: string | string[];
    readonly commentId?: string | string[];
    readonly projectId?: string | string[];
  }>();

  if (connectionGate) return connectionGate;

  const taskId = firstSearchParam(params.taskId)?.trim() || undefined;
  const commentId = firstSearchParam(params.commentId)?.trim() || undefined;
  const projectId = firstSearchParam(params.projectId)?.trim() || undefined;

  return <MobileTaskDetailScreen taskId={taskId} commentId={commentId} projectId={projectId} />;
}
