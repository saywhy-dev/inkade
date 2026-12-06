import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@inkade/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { getInkadeClient, setEmbedAccessToken, setEmbedSessionId } from "../lib/api.ts";
import { consumeEmbedTicketFromUrl, useEmbedConfig } from "../lib/embed-config.ts";
import { isNativeMobileShell, postToNativeShell } from "../lib/mobile-shell.ts";
import { AuthLoadingSkeleton } from "./auth/AuthLoadingSkeleton.tsx";
import { FirstRunSetupView } from "./auth/FirstRunSetupView.tsx";
import { SignInView } from "./auth/SignInView.tsx";

export function AuthGate({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const embedConfig = useEmbedConfig();
  const [exchangingTicket, setExchangingTicket] = useState(() =>
    Boolean(embedConfig.embedTicket),
  );
  const [ticketError, setTicketError] = useState<string | null>(null);
  const consumedTicketRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const ticket = embedConfig.embedTicket;
    if (!ticket || consumedTicketRef.current === ticket) {
      return;
    }
    consumedTicketRef.current = ticket;
    setExchangingTicket(true);
    setTicketError(null);

    void getInkadeClient()
      .auth.exchangeEmbedTicket(ticket)
      .then((res) => {
        if (!mountedRef.current) return;
        setEmbedSessionId(res.embedSessionId ?? null);
        setEmbedAccessToken(res.accessToken);
        // Clear exchanging state before stripping ?embedTicket= so re-renders never orphan loading UI
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        setTicketError(err instanceof Error ? err.message : t("auth.authFailed"));
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
      });
  }, [embedConfig.embedTicket, queryClient, t]);

  const client = useInkadeClient();

  const bootstrapQuery = useQuery({
    ...inkadeQueries.bootstrap(client),
    retry: 1,
  });

  const isInitialized = bootstrapQuery.data?.initialized ?? false;

  const whoamiQuery = useQuery({
    ...inkadeQueries.whoami(client),
    enabled: isInitialized && !exchangingTicket,
    retry: false,
  });

  useEffect(() => {
    if (!isNativeMobileShell()) return;
    if (bootstrapQuery.isError) {
      postToNativeShell({
        kind: "server_unreachable",
        message:
          bootstrapQuery.error instanceof Error ? bootstrapQuery.error.message : undefined,
      });
      return;
    }
    if (bootstrapQuery.isSuccess) {
      postToNativeShell({
        kind: "ready",
        path: window.location.pathname || "/daily",
      });
    }
  }, [bootstrapQuery.isError, bootstrapQuery.isSuccess, bootstrapQuery.error]);

  if (bootstrapQuery.isPending || exchangingTicket) {
    return <AuthLoadingSkeleton />;
  }

  if (bootstrapQuery.isError) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.cannotConnectTitle")}</CardTitle>
            <CardDescription>
              {bootstrapQuery.error instanceof Error
                ? bootstrapQuery.error.message
                : t("auth.cannotConnectFallback")}
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Button onClick={() => void bootstrapQuery.refetch()}>
              {t("auth.retryConnect")}
            </Button>
          </CardPanel>
        </Card>
      </div>
    );
  }

  if (!bootstrapQuery.data.initialized) {
    return (
      <FirstRunSetupView
        onComplete={() => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.bootstrap() });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
        }}
      />
    );
  }

  if (whoamiQuery.isPending) {
    return <AuthLoadingSkeleton />;
  }

  if (whoamiQuery.isError) {
    const err = whoamiQuery.error;
    const isUnauthorized = err instanceof InkadeApiError && err.status === 401;
    if (isUnauthorized || bootstrapQuery.data.authMode === "better-auth") {
      return (
        <SignInView
          allowSignup={bootstrapQuery.data.allowSignup ?? true}
          compact={embedConfig.embed}
          initialError={ticketError}
          onAuthenticated={() => {
            setTicketError(null);
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
          }}
        />
      );
    }

    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.sessionVerifyFailed")}</CardTitle>
            <CardDescription>
              {err instanceof Error ? err.message : t("common.unknownError")}
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Button onClick={() => void whoamiQuery.refetch()}>{t("common.retry")}</Button>
          </CardPanel>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
