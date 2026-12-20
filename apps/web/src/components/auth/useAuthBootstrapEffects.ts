import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { inkadeQueryKeys } from "@inkade/sdk";
import { resolveUserFacingError } from "@inkade/ui";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { getInkadeClient, setEmbedAccessToken, setEmbedSessionId } from "../../lib/api.ts";
import {
  bootstrapDesktopSidecarIfNeeded,
  readDesktopModePreference,
} from "../../lib/desktop-runtime.ts";
import { consumeEmbedTicketFromUrl } from "../../lib/embed-config.ts";
import type { DesktopGateState } from "./AuthGateSupport.tsx";

export function useDesktopSidecarGate(): {
  readonly isTauriDesktop: boolean;
  readonly desktopGate: DesktopGateState;
  readonly markReady: () => void;
} {
  const [isTauriDesktop] = useState(() => detectTauriRuntime() !== null);
  const [desktopGate, setDesktopGate] = useState<DesktopGateState>(() =>
    detectTauriRuntime() !== null ? { kind: "checking" } : { kind: "ready" },
  );

  useEffect(() => {
    if (desktopGate.kind !== "checking") return;
    let cancelled = false;
    void bootstrapDesktopSidecarIfNeeded()
      .then((result) => {
        if (cancelled) return;
        if (result.kind === "needs_onboarding") {
          setDesktopGate({
            kind: "needs_onboarding",
            initialMode: result.initialMode,
            ...(result.error ? { error: result.error } : {}),
          });
          return;
        }
        setDesktopGate({ kind: "ready" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setDesktopGate({
          kind: "needs_onboarding",
          initialMode: readDesktopModePreference() ?? "local",
          error: resolveUserFacingError(error).description,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [desktopGate.kind]);

  return {
    isTauriDesktop,
    desktopGate,
    markReady: () => setDesktopGate({ kind: "ready" }),
  };
}

export function useEmbedTicketExchange(
  embedTicket: string | null,
  queryClient: QueryClient,
  fallbackErrorMessage: string,
): {
  readonly exchangingTicket: boolean;
  readonly ticketError: string | null;
  readonly clearTicketError: () => void;
} {
  const [exchangingTicket, setExchangingTicket] = useState(() => Boolean(embedTicket));
  const [ticketError, setTicketError] = useState<string | null>(null);
  const consumedTicketRef = useRef<string | null>(null);

  useEffect(() => {
    if (!embedTicket || consumedTicketRef.current === embedTicket) return;
    consumedTicketRef.current = embedTicket;
    let active = true;
    setExchangingTicket(true);
    setTicketError(null);

    void getInkadeClient()
      .auth.exchangeEmbedTicket(embedTicket)
      .then((res) => {
        if (!active) return;
        setEmbedSessionId(res.embedSessionId ?? null);
        setEmbedAccessToken(res.accessToken);
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setTicketError(
          resolveUserFacingError(err, { fallbackDescription: fallbackErrorMessage }).description,
        );
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
      });
    return () => {
      active = false;
    };
  }, [embedTicket, fallbackErrorMessage, queryClient]);

  return {
    exchangingTicket,
    ticketError,
    clearTicketError: () => setTicketError(null),
  };
}
