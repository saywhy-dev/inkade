import type {
  EmbedCommandInput,
  EmbedShellEventInput,
  EmbedTicketExchangeResponse,
  EmbedTicketResponse,
  UserId,
  WhoAmIResponse,
  Workspace,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface HealthResponse {
  readonly ok: boolean;
  readonly service: string;
  readonly dialect: string;
  readonly timestamp: string;
}

/**
 * Unauthenticated-safe projection of the default workspace returned by `GET /api/v1/bootstrap`.
 * The endpoint is public, so it never exposes `ownerUserId` or the internal `slug`/`name`.
 */
export interface BootstrapWorkspaceSummary {
  readonly id: WorkspaceId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BootstrapResponse {
  readonly initialized: boolean;
  readonly hasUsers: boolean;
  readonly allowSignup?: boolean | undefined;
  readonly authMode: "local-auto" | "better-auth";
  readonly workspace: BootstrapWorkspaceSummary | null;
}

export interface SetupOwnerInput {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

export interface SetupOwnerResponse {
  readonly initialized: boolean;
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly email: string;
  };
  readonly workspace: Workspace;
}

export type WhoAmIScopeResponse = WhoAmIResponse;

export interface AuthEmailSignInInput {
  readonly email: string;
  readonly password: string;
}

export interface AuthEmailSignUpInput {
  readonly email: string;
  readonly password: string;
  readonly name: string;
}

export interface AuthEmailSessionResponse {
  readonly token?: string | null | undefined;
  readonly user?: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  } | undefined;
}

export interface BootstrapResource {
  health(): Promise<HealthResponse>;
  status(): Promise<BootstrapResponse>;
  setupOwner(input: SetupOwnerInput): Promise<SetupOwnerResponse>;
}

export interface EmbedChannelAckResponse {
  readonly ok: boolean;
  readonly eventId: string;
  readonly seq: number;
  readonly embedSessionId: string | null;
}

export interface AuthResource {
  whoami(): Promise<WhoAmIScopeResponse>;
  signInEmail(input: AuthEmailSignInInput): Promise<AuthEmailSessionResponse>;
  signUpEmail(input: AuthEmailSignUpInput): Promise<AuthEmailSessionResponse>;
  signOut(): Promise<void>;
  createEmbedTicket(): Promise<EmbedTicketResponse>;
  exchangeEmbedTicket(ticket: string): Promise<EmbedTicketExchangeResponse>;
  sendEmbedCommand(input: EmbedCommandInput): Promise<EmbedChannelAckResponse>;
  emitEmbedShellEvent(input: EmbedShellEventInput): Promise<EmbedChannelAckResponse>;
}

async function postBetterAuthJson(
  transport: InkadeHttpTransport,
  path: string,
  body: Record<string, unknown>,
): Promise<AuthEmailSessionResponse> {
  const response = await transport.requestRaw(path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!text.trim()) {
    return {};
  }
  return JSON.parse(text) as AuthEmailSessionResponse;
}

export function createBootstrapResource(transport: InkadeHttpTransport): BootstrapResource {
  return {
    health: () => transport.requestJson<HealthResponse>("/api/v1/health"),
    status: () => transport.requestJson<BootstrapResponse>("/api/v1/bootstrap"),
    setupOwner: (input) =>
      transport.requestJson<SetupOwnerResponse>("/api/v1/bootstrap/setup", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  };
}

export function createAuthResource(transport: InkadeHttpTransport): AuthResource {
  return {
    whoami: () => transport.requestJson<WhoAmIScopeResponse>("/api/v1/whoami"),
    signInEmail: (input) => postBetterAuthJson(transport, "/api/auth/sign-in/email", { ...input }),
    signUpEmail: (input) => postBetterAuthJson(transport, "/api/auth/sign-up/email", { ...input }),
    async signOut() {
      await transport.requestRaw("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    },
    createEmbedTicket: () =>
      transport.requestJson<EmbedTicketResponse>("/api/v1/auth/embed-ticket", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    exchangeEmbedTicket: (ticket) =>
      transport.requestJson<EmbedTicketExchangeResponse>("/api/v1/auth/embed-ticket/exchange", {
        method: "POST",
        body: JSON.stringify({ ticket }),
      }),
    sendEmbedCommand: (input) =>
      transport.requestJson<EmbedChannelAckResponse>("/api/v1/embed/command", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    emitEmbedShellEvent: (input) =>
      transport.requestJson<EmbedChannelAckResponse>("/api/v1/embed/shell-event", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  };
}
