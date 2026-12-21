import {
  AUDIT_PRINCIPAL_KINDS,
  ignoreExpectedError,
  INKADE_ERROR_CODES,
  InkadeError,
  SANDBOX_ISOLATION_MODES,
  tryParseOrigin,
  type ArtifactSandboxResolvedPayload,
  type ArtifactSandboxTicket,
  type DocumentArtifact,
  type DocumentArtifactId,
  type SandboxIsolationMode,
} from "@inkade/core";
import { resolveCurrentPrincipalScope } from "../../auth/principal.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import { randomBase64Url } from "../../lib/crypto-tokens.ts";
import type { EphemeralTicketStore } from "../../lib/ephemeral-ticket-store.ts";
import {
  buildSandboxArtifactOrigin,
  buildSandboxCspHeader,
  isLocalDevSandboxHostname,
  isLoopbackHostname,
  normalizeHostnameInput,
} from "../../lib/sandbox-origin.ts";
import type { Principal } from "../../types.ts";
import { loadAuthorizedArtifactRecord } from "./auth.ts";
import { resolveArtifactSourceSnapshots } from "./source-handlers.ts";
import type {
  ArtifactServiceDeps,
  ArtifactServiceKernel,
  SandboxRuntimeConfig,
  SandboxTicketEntry,
} from "./types.ts";

function resolveArtifactTicketOrigins(
  cfg: SandboxRuntimeConfig,
  artifactId: DocumentArtifactId,
  requestContext?: {
    readonly serverOrigin?: string | undefined;
    readonly clientOrigin?: string | undefined;
  },
): {
  readonly appOrigin: string;
  readonly sandboxOrigin: string;
  readonly mode: SandboxIsolationMode;
  readonly sameSite: boolean;
} {
  if (
    (cfg.mode === SANDBOX_ISOLATION_MODES.byKey.DevLocalhost || (cfg.sameSite && isLoopbackHostname(cfg.appHostname))) &&
    isLoopbackHostname(cfg.appHostname)
  ) {
    const parsedServer = tryParseOrigin(requestContext?.serverOrigin);
    const parsedClient = tryParseOrigin(requestContext?.clientOrigin);
    const isLoopbackNonSandbox = (u: URL | null): u is URL =>
      Boolean(
        u &&
          isLoopbackHostname(u.hostname) &&
          !isLocalDevSandboxHostname(normalizeHostnameInput(u.hostname)),
      );
    const effectiveServerOrigin = isLoopbackNonSandbox(parsedServer)
      ? parsedServer.origin
      : cfg.appOrigin;
    const effectiveAppOrigin = isLoopbackNonSandbox(parsedClient)
      ? parsedClient.origin
      : effectiveServerOrigin;

    const resolved = buildSandboxArtifactOrigin(artifactId, {
      appOrigin: effectiveServerOrigin,
      sandboxOrigin: cfg.configuredSandboxOrigin,
      sameSiteOptIn: cfg.sameSite,
    });

    return {
      appOrigin: effectiveAppOrigin,
      sandboxOrigin: resolved.origin,
      mode: cfg.sameSite ? "same_site" : resolved.mode,
      sameSite: cfg.sameSite,
    };
  }

  const resolved = buildSandboxArtifactOrigin(artifactId, {
    appOrigin: cfg.appOrigin,
    sandboxOrigin: cfg.configuredSandboxOrigin,
    sameSiteOptIn: cfg.sameSite,
  });

  return {
    appOrigin: cfg.appOrigin,
    sandboxOrigin: resolved.origin,
    mode: cfg.sameSite ? "same_site" : resolved.mode,
    sameSite: cfg.sameSite,
  };
}

export async function issueArtifactSandboxTicketOp(params: {
  readonly kernel: ArtifactServiceKernel;
  readonly deps: ArtifactServiceDeps;
  readonly tickets: EphemeralTicketStore<SandboxTicketEntry>;
  readonly ticketTtlMs: number;
  readonly principal: Principal;
  readonly artifactId: DocumentArtifactId;
  readonly requestContext?:
    | {
        readonly serverOrigin?: string | undefined;
        readonly clientOrigin?: string | undefined;
      }
    | undefined;
}): Promise<ArtifactSandboxTicket> {
  const { kernel, deps, tickets, ticketTtlMs, principal, artifactId, requestContext } = params;
  const { artifact } = await loadAuthorizedArtifactRecord(kernel, principal, artifactId, "read");
  const origins = resolveArtifactTicketOrigins(deps.runtimeConfig, artifact.id, requestContext);

  const ticket = `sbx_${randomBase64Url(24)}`;
  const hash = await sha256Hex(ticket);
  const { expiresAtMs } = tickets.set(hash, {
    principal,
    artifactId: artifact.id,
    documentId: artifact.documentId,
    appOrigin: origins.appOrigin,
    sandboxOrigin: origins.sandboxOrigin,
    mode: origins.mode,
    sameSite: origins.sameSite,
  });

  return {
    ticket,
    sandboxUrl: `${origins.sandboxOrigin}/sandbox/${ticket}`,
    sandboxOrigin: origins.sandboxOrigin,
    appOrigin: origins.appOrigin,
    mode: origins.mode,
    sameSite: origins.sameSite,
    expiresAt: new Date(expiresAtMs).toISOString(),
    ttlSeconds: Math.max(1, Math.round(ticketTtlMs / 1000)),
    artifactId: artifact.id,
    documentId: artifact.documentId,
    title: artifact.title,
    heightPx: artifact.heightPx,
    capabilities: artifact.capabilities,
    sources: artifact.sources,
    fallbackMarkdown: artifact.fallbackMarkdown,
    sha256: artifact.sha256,
  };
}

export async function resolveArtifactSandboxRenderDataOp(params: {
  readonly kernel: ArtifactServiceKernel;
  readonly deps: ArtifactServiceDeps;
  readonly tickets: EphemeralTicketStore<SandboxTicketEntry>;
  readonly rawTicket: string;
}): Promise<ArtifactSandboxResolvedPayload | null> {
  const trimmed = params.rawTicket.trim();
  if (!trimmed.startsWith("sbx_")) return null;

  const hash = await sha256Hex(trimmed);
  const entry = params.tickets.get(hash);
  if (!entry) return null;

  let effectivePrincipal = entry.principal;
  if (effectivePrincipal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
    const liveScope = await resolveCurrentPrincipalScope(effectivePrincipal, params.kernel);
    if (!liveScope) {
      params.tickets.delete(hash);
      return null;
    }
    effectivePrincipal = { ...effectivePrincipal, scope: liveScope };
  }

  let artifact: DocumentArtifact;
  try {
    const loaded = await loadAuthorizedArtifactRecord(
      params.kernel,
      effectivePrincipal,
      entry.artifactId,
      "read",
    );
    artifact = loaded.artifact;
  } catch (err) {
    if (
      err instanceof InkadeError &&
      (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
        err.code === INKADE_ERROR_CODES.byKey.Forbidden)
    ) {
      ignoreExpectedError(err, "not_found");
      return null;
    }
    throw err;
  }

  const allowedConnectSet = new Set(params.deps.runtimeConfig.allowedNetworkOrigins);
  const allowedHttpsOrigins = Array.isArray(artifact.capabilities.network)
    ? artifact.capabilities.network.filter((origin) => {
        const parsed = tryParseOrigin(origin);
        return Boolean(parsed && allowedConnectSet.has(parsed.origin));
      })
    : [];

  const cspHeader = buildSandboxCspHeader({
    appOrigin: entry.appOrigin,
    allowedHttpsOrigins,
    extraFrameAncestors: params.deps.runtimeConfig.extraFrameAncestors,
    sameSite: entry.sameSite,
  });

  const sources = await resolveArtifactSourceSnapshots(
    { kernel: params.kernel, deps: params.deps, principal: effectivePrincipal },
    artifact,
  );

  return {
    artifactId: artifact.id,
    documentId: artifact.documentId,
    title: artifact.title,
    htmlSource: artifact.htmlSource,
    capabilities: artifact.capabilities,
    sources,
    fallbackMarkdown: artifact.fallbackMarkdown,
    heightPx: artifact.heightPx,
    sha256: artifact.sha256,
    appOrigin: entry.appOrigin,
    sandboxOrigin: entry.sandboxOrigin,
    cspHeader,
    mode: entry.mode,
    sameSite: entry.sameSite,
  };
}
