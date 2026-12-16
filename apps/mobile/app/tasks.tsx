import { Redirect, useLocalSearchParams } from "expo-router";
import React from "react";
import { buildMobileTasksTabRoutePath } from "../src/shell/deep-link-mapper.ts";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Legacy `/tasks` deep-link redirect shell into the primary `/(tabs)/tasks` tab. */
export default function LegacyTasksRedirectScreen(): React.ReactElement {
  const params = useLocalSearchParams<{
    readonly projectId?: string | string[];
    readonly taskId?: string | string[];
    readonly commentId?: string | string[];
  }>();
  const projectId = firstParam(params.projectId)?.trim() || undefined;
  const taskId = firstParam(params.taskId)?.trim() || undefined;
  const commentId = firstParam(params.commentId)?.trim() || undefined;
  return <Redirect href={buildMobileTasksTabRoutePath({ projectId, taskId, commentId })} />;
}
