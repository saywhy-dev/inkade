import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { AppShell } from "../components/AppShell.tsx";
import { WebSyncProvider } from "../features/sync/WebSyncProvider.tsx";

export function AuthenticatedWorkspaceRoot(): React.ReactElement {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  return (
    <WebSyncProvider client={client} queryClient={queryClient}>
      <AppShell />
    </WebSyncProvider>
  );
}
