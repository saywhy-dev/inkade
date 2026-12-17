import { asProjectId } from "@inkade/core";
import { useLocalSearchParams } from "expo-router";
import React from "react";
import { MobileProjectDetailScreen } from "../../src/features/projects/MobileProjectDetailScreen.tsx";
import { useRequireMobileConnection } from "../../src/shell/useRequireMobileConnection.tsx";

export default function ProjectDetailRouteScreen(): React.ReactElement {
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{ projectId?: string | string[] }>();

  if (connectionGate) return connectionGate;

  const rawProjectId =
    typeof params.projectId === "string" ? params.projectId : params.projectId?.[0];
  const trimmedId = rawProjectId?.trim() ?? "";

  return (
    <MobileProjectDetailScreen
      projectId={trimmedId ? asProjectId(trimmedId) : undefined}
    />
  );
}
