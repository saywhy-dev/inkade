import { type ErrorComponentProps, useNavigate, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo } from "react";
import { ViewErrorFallback } from "../components/shell/ViewErrorBoundary.tsx";
import { useOptionalWebSyncContext } from "../features/sync/web-sync-context.ts";
import { recordClientError } from "../lib/error-telemetry.ts";

export function InkadeRouteErrorFallback({
  error,
  reset,
}: ErrorComponentProps): React.ReactElement {
  const router = useRouter();
  const navigate = useNavigate();
  const webSync = useOptionalWebSyncContext();
  const normalizedError = useMemo(
    () => (error instanceof Error ? error : new Error(String(error))),
    [error],
  );

  useEffect(() => {
    recordClientError(normalizedError, { kind: "route-error" });
  }, [normalizedError]);

  return (
    <ViewErrorFallback
      error={normalizedError}
      onGoToday={() => {
        void navigate({ to: "/daily" });
      }}
      onReloadApp={() => {
        if (webSync) {
          return webSync.applyPwaUpdateSafely();
        }
        if (typeof window !== "undefined") {
          window.location.reload();
        }
        return undefined;
      }}
      onReset={() => {
        reset();
        void router.invalidate();
      }}
    />
  );
}
