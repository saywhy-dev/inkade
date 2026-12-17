import { asSpaceId } from "@inkade/core";
import { useLocalSearchParams } from "expo-router";
import React from "react";
import { MobileSpaceHubScreen } from "../../src/features/spaces/MobileSpaceHubScreen.tsx";
import { parseSpaceHubTabParam } from "../../src/features/spaces/space-hub-helpers.ts";
import { useRequireMobileConnection } from "../../src/shell/useRequireMobileConnection.tsx";

export default function SpaceHubRouteScreen(): React.ReactElement {
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{
    spaceId?: string | string[];
    tab?: string | string[];
  }>();

  if (connectionGate) return connectionGate;

  const rawSpaceId = typeof params.spaceId === "string" ? params.spaceId : params.spaceId?.[0];
  const trimmedId = rawSpaceId?.trim() ?? "";

  return (
    <MobileSpaceHubScreen
      spaceId={trimmedId ? asSpaceId(trimmedId) : undefined}
      initialTab={parseSpaceHubTabParam(params.tab)}
    />
  );
}
