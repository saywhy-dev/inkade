import { isPlainRecord } from "@inkade/core/pure";
import type {
  BootstrapResponse as CoreBootstrapResponse,
  SetupOwnerRequest,
  SessionBootAuthStatus as CoreSessionBootAuthStatus,
  SessionBootAuthenticatedResponse as CoreSessionBootAuthenticatedResponse,
  SessionBootResponse as CoreSessionBootResponse,
  SessionBootUnauthenticatedResponse as CoreSessionBootUnauthenticatedResponse,
  SessionBootUnauthenticatedStatus as CoreSessionBootUnauthenticatedStatus,
  WhoAmIResponse,
} from "@inkade/core";
import type {
  EmbedCommandInput,
  EmbedShellEventInput,
  EmbedTicketExchangeResponse,
  EmbedTicketResponse,
} from "@inkade/core/embed-bridge";
import { InkadeApiError } from "../errors.ts";
import {
  GET_BOOTSTRAP_ENDPOINT,
  GET_HEALTH_ENDPOINT,
  GET_SESSION_BOOT_ENDPOINT,
  GET_WHOAMI_ENDPOINT,
  POST_AUTH_EMBED_TICKET_ENDPOINT,
  POST_BOOTSTRAP_SETUP_ENDPOINT,
  POST_EMBED_COMMAND_ENDPOINT,
  POST_EMBED_SHELL_EVENT_ENDPOINT,
  POST_EMBED_TICKET_EXCHANGE_ENDPOINT,
} from "@inkade/core/contracts";
import type {
  EmbedChannelAckResponse as CoreEmbedChannelAckResponse,
  HealthResponse as CoreHealthResponse,
  SetupOwnerResponse as CoreSetupOwnerResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type HealthResponse = CoreHealthResponse;

/**
 * Unauthenticated-safe projection of the default workspace returned by `GET /api/v1/bootstrap`.
 * The endpoint is public, so it never exposes `ownerUserId` or the internal `slug`/`name`.
 */
export type BootstrapResponse = CoreBootstrapResponse;
export type SessionBootAuthStatus = CoreSessionBootAuthStatus;
export type SessionBootUnauthenticatedStatus = CoreSessionBootUnauthenticatedStatus;
export type SessionBootAuthenticatedResponse = CoreSessionBootAuthenticatedResponse;
export type SessionBootUnauthenticatedResponse = CoreSessionBootUnauthenticatedResponse;
export type SessionBootResponse = CoreSessionBootResponse;

export type SetupOwnerInput = SetupOwnerRequest;

export type SetupOwnerResponse = CoreSetupOwnerResponse;

export type WhoAmIScopeResponse = WhoAmIResponse;

// Better Auth `/api/auth/*` protocol types (not part of the `/api/v1/*` endpoint contracts).
export interface AuthEmailSignInInput {
  readonly email: string;
  readonly password: string;
}

// Better Auth `/api/auth/*` protocol types (not part of the `/api/v1/*` endpoint contracts).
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
  sessionBoot(): Promise<SessionBootResponse>;
  setupOwner(input: SetupOwnerInput): Promise<SetupOwnerResponse>;
}

export type EmbedChannelAckResponse = CoreEmbedChannelAckResponse;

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

/** Validates Better Auth email session JSON payloads without runtime schema libraries. */
export function parseAuthEmailSessionResponse(text: string): AuthEmailSessionResponse {
  if (!text.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InkadeApiError(502, "INTERNAL_ERROR", "Malformed auth session JSON response");
  }
  if (!isPlainRecord(parsed)) {
    throw new InkadeApiError(502, "INTERNAL_ERROR", "Invalid auth session response: expected object");
  }
  const token = parsed.token;
  if (token !== undefined && token !== null && typeof token !== "string") {
    throw new InkadeApiError(502, "INTERNAL_ERROR", "Invalid auth session response: token must be string or null");
  }
  let user: AuthEmailSessionResponse["user"];
  if (parsed.user !== undefined) {
    if (
      !isPlainRecord(parsed.user) ||
      typeof parsed.user.id !== "string" ||
      typeof parsed.user.email !== "string" ||
      typeof parsed.user.name !== "string"
    ) {
      throw new InkadeApiError(502, "INTERNAL_ERROR", "Invalid auth session response: malformed user object");
    }
    user = {
      id: parsed.user.id,
      email: parsed.user.email,
      name: parsed.user.name,
    };
  }
  return {
    ...(token !== undefined ? { token } : {}),
    ...(user !== undefined ? { user } : {}),
  };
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
  return parseAuthEmailSessionResponse(await response.text());
}

export function createBootstrapResource(transport: InkadeHttpTransport): BootstrapResource {
  return {
    health: () => transport.requestContract(GET_HEALTH_ENDPOINT, {}),
    status: () => transport.requestContract(GET_BOOTSTRAP_ENDPOINT, {}),
    sessionBoot: () => transport.requestContract(GET_SESSION_BOOT_ENDPOINT, {}),
    setupOwner: (input) =>
      transport.requestContract(POST_BOOTSTRAP_SETUP_ENDPOINT, { body: input }),
  };
}

export function createAuthResource(transport: InkadeHttpTransport): AuthResource {
  return {
    whoami: () => transport.requestContract(GET_WHOAMI_ENDPOINT, {}),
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
      transport.requestContract(POST_AUTH_EMBED_TICKET_ENDPOINT, {}),
    exchangeEmbedTicket: (ticket) =>
      transport.requestContract(POST_EMBED_TICKET_EXCHANGE_ENDPOINT, {
        body: { ticket },
      }),
    sendEmbedCommand: (input) =>
      transport.requestContract(POST_EMBED_COMMAND_ENDPOINT, { body: input }),
    emitEmbedShellEvent: (input) =>
      transport.requestContract(POST_EMBED_SHELL_EVENT_ENDPOINT, { body: input }),
  };
}
