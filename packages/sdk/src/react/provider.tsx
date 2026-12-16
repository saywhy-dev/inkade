import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import type React from "react";
import { createContext, useContext, useEffect, useRef } from "react";
import type { InkadeClient } from "../client.ts";
import type { InkadeSseConfig } from "../sse.ts";

export interface InkadeSdkSseDefaults
  extends Omit<InkadeSseConfig, "baseUrl" | "token"> {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface InkadeSdkContextValue {
  readonly client: InkadeClient;
  readonly sseConfig?: InkadeSdkSseDefaults | undefined;
}

const InkadeSdkContext = createContext<InkadeSdkContextValue | null>(null);

export interface InkadeSdkProviderProps {
  readonly client: InkadeClient;
  readonly sseConfig?: InkadeSdkSseDefaults | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly children: React.ReactNode;
}

function getClientIdentityKey(client: InkadeClient): string {
  const cfg = client.getConnectionConfig();
  return `${cfg.baseUrl}\0${cfg.token ?? ""}\0${cfg.workspaceId ?? ""}`;
}

function InkadeSdkCacheIsolation({
  client,
  queryClient,
}: {
  readonly client: InkadeClient;
  readonly queryClient?: QueryClient | undefined;
}): null {
  const contextQueryClient = useContext(QueryClientContext);
  const resolvedQueryClient = queryClient ?? contextQueryClient;
  const identityKey = getClientIdentityKey(client);
  const prevRef = useRef<{
    readonly client: InkadeClient;
    readonly identityKey: string;
  } | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { client, identityKey };
    if (!prev || !resolvedQueryClient) {
      return;
    }
    if (prev.client !== client || prev.identityKey !== identityKey) {
      resolvedQueryClient.clear();
      resolvedQueryClient.getMutationCache().clear();
    }
  }, [client, identityKey, resolvedQueryClient]);

  return null;
}

export function InkadeSdkProvider({
  client,
  sseConfig,
  queryClient,
  children,
}: InkadeSdkProviderProps): React.ReactElement {
  return (
    <InkadeSdkContext.Provider value={{ client, sseConfig }}>
      <InkadeSdkCacheIsolation client={client} queryClient={queryClient} />
      {children}
    </InkadeSdkContext.Provider>
  );
}

export function useOptionalInkadeSdkContext(): InkadeSdkContextValue | null {
  return useContext(InkadeSdkContext);
}

export function useInkadeClient(): InkadeClient {
  const ctx = useContext(InkadeSdkContext);
  if (!ctx) {
    throw new Error("useInkadeClient must be used inside <InkadeSdkProvider>");
  }
  return ctx.client;
}

export function useInkadeSseDefaults(): InkadeSdkSseDefaults | undefined {
  return useContext(InkadeSdkContext)?.sseConfig;
}
